"""Интеграционный доступ: список КЕ по ответственному (JWT из настроек).

Эндпоинт для внешних скриптов/систем: Bearer-токен — сервисный JWT,
выпускаемый админом в «Настройках» (typ/sub='integration'; полный токен
нигде не хранится — только sha256 в integration_setting). Пользовательские
JWT отклоняются — независимая схема аутентификации.

Путь версионирован: ``/api/integration/v1/...`` — версия в URL сейчас
бесплатна, позже ломала бы потребителей.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import and_, func, select

from app import integration_tokens
from app.deps import DbSession
from app.metrics import INTEGRATION_REQUESTS
from app.models import CI, CIType, CIStatus, Employee
from app.ratelimit import integration_limiter
from app.schemas import IntegrationCIOut, IntegrationResponsibleOut, Page
from app.security import decode_integration_token

router = APIRouter(prefix="/api/integration/v1", tags=["integration"])

bearer = HTTPBearer(auto_error=False)

_SUB_INTEGRATION = "integration"
_TYP_INTEGRATION = "integration"

# Нормализация ФИО: схлопнуть любые пробельные серии в один пробел + lower.
# Применяется к колонке и к значению параметра — «Иванов  И.И.» и
# «иванов и.и.» считаются одним ответственным.
_WS_RE = r"\s+"


def _norm_expr(column):
    return func.lower(func.btrim(func.regexp_replace(column, _WS_RE, " ", "g")))


def _norm_value(value: str) -> str:
    return " ".join((value or "").split()).lower()


def integration_token(
    db: DbSession,
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> dict:
    """Проверка сервисного JWT: подпись + typ/sub + scope + не отозван."""
    if creds is None or not creds.credentials:
        raise HTTPException(
            401,
            "Требуется Bearer-токен интеграции (выпуск — в Настройках)",
            headers={"WWW-Authenticate": "Bearer"},
        )
    payload = decode_integration_token(creds.credentials)
    if payload is None:
        raise HTTPException(
            401, "Недействительный или просроченный токен",
            headers={"WWW-Authenticate": "Bearer"},
        )
    # Обе метки обязательны: пользовательский JWT (sub=username, без typ)
    # не должен приниматься даже в fallback-конфигурации с общим секретом.
    if (
        payload.get("typ") != _TYP_INTEGRATION
        or payload.get("sub") != _SUB_INTEGRATION
    ):
        raise HTTPException(
            401, "Требуется сервисный токен интеграции (не пользовательский JWT)"
        )
    entry = integration_tokens.verify(db, creds.credentials, payload)
    if entry is None:
        raise HTTPException(401, "Токен отозван, заменён или истёк")
    # scopes/fields — из записи (источник истины); для легаси-записи scopes
    # неизвестны (None) → берём из payload, а fields — набор по умолчанию.
    scopes = entry.get("scopes")
    if scopes is None:
        scopes = payload.get("scopes") or []

    # Rate limit по jti: утечка токена не превращается в бесконтрольную
    # выгрузку всей базы (60 req/мин по умолчанию; 429 + Retry-After).
    jti = str(payload.get("jti") or "unknown")
    INTEGRATION_REQUESTS.labels(jti).inc()
    retry_after = integration_limiter.check(jti)
    if retry_after > 0:
        raise HTTPException(
            429,
            "Превышен лимит запросов к API интеграций. Повторите позже.",
            headers={"Retry-After": str(retry_after)},
        )

    # Отметка использования — не чаще раза в минуту (иначе WAL на каждый GET).
    integration_tokens.touch_last_used(db, entry)

    return {
        **payload,
        "scopes": list(scopes),
        "fields": list(entry.get("fields") or []),
        "entry": entry,
    }


def require_scope(scope: str):
    """Фабрика зависимости: у токена должен быть указанный scope.

    Токен с валидной подписью, но без нужного scope получает 403 (в отличие
    от 401 «не тот тип токена/отозван») — это различимо на стороне клиента.
    """

    def checker(payload: dict = Depends(integration_token)) -> dict:
        if scope not in (payload.get("scopes") or []):
            raise HTTPException(
                403, f"Недостаточно прав токена: требуется scope '{scope}'"
            )
        return payload

    return checker


def _ci_out(ci: CI, type_name: str, fields: list[str]) -> IntegrationCIOut:
    attrs = ci.attributes or {}
    inv = attrs.get("inv") or attrs.get("inv_no") or attrs.get("inventory_no")
    return IntegrationCIOut(
        id=ci.id,
        name=ci.name,
        type=type_name,
        status=str(ci.status.value) if hasattr(ci.status, "value") else str(ci.status),
        managed_by=ci.managed_by,
        inv=str(inv) if inv not in (None, "") else None,
        location=attrs.get("locations") or attrs.get("location"),
        # ip — PII (сеть + ФИО): отдаётся только если включён в fields токена.
        ip=(attrs.get("ip") or None) if "ip" in fields else None,
    )


def _parse_statuses(raw: str | None) -> list[CIStatus]:
    """CSV ключей статуса → список CIStatus; неизвестный ключ → 422."""
    if not raw:
        return []
    out: list[CIStatus] = []
    for token in raw.split(","):
        key = token.strip().lower()
        if not key:
            continue
        try:
            status = CIStatus(key)
        except ValueError:
            allowed = ", ".join(s.value for s in CIStatus)
            raise HTTPException(
                422, f"Неизвестный статус '{key}' (доступны: {allowed})"
            )
        if status not in out:
            out.append(status)
    return out


def _aware(value: datetime | None) -> datetime | None:
    """Naive datetime трактуем как UTC (updated_since в БД — TIMESTAMPTZ)."""
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


@router.get(
    "/cis",
    response_model=Page[IntegrationCIOut],
    summary="Список КЕ по ответственному (Bearer-токен интеграции)",
)
def list_cis_by_responsible(
    db: DbSession,
    managed_by: str | None = Query(
        default=None, min_length=1,
        description="ФИО ответственного (нормализация пробелов и регистра)",
    ),
    employee_id: int | None = Query(
        default=None, ge=1,
        description="Стабильный ключ: id сотрудника из справочника",
    ),
    employee_email: str | None = Query(
        default=None,
        description=(
            "Точный email сотрудника (без учёта регистра); "
            "резолвится в employee_id по справочнику"
        ),
    ),
    match: Literal["exact", "contains"] = Query(
        default="exact",
        description="exact — полное совпадение ФИО, contains — подстрока",
    ),
    status: str | None = Query(
        default=None,
        description="CSV ключей статуса: purchased,deployment,in_service,repair,archive",
    ),
    updated_since: datetime | None = Query(
        default=None,
        description="КЕ, изменённые не раньше момента (ISO 8601, TIMESTAMPTZ)",
    ),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    token_payload: dict = Depends(require_scope("ci:read")),
):
    """КЕ по ответственному: ``managed_by`` (ФИО), ``employee_id`` и/или
    ``employee_email`` (точный email, резолвится в ``employee_id``).

    Хотя бы один из трёх параметров обязателен. Остальные фильтры
    (``status``, ``updated_since``) комбинируются по AND. Поле ``ip``
    отдаётся только если оно включено в ``fields`` токена.
    """
    conditions = []

    if managed_by is not None:
        value = _norm_value(managed_by)
        if not value:
            raise HTTPException(422, "managed_by: пустое значение")
        norm = _norm_expr(CI.managed_by)
        conditions.append(norm == value if match == "exact" else norm.contains(value))

    if employee_id is not None:
        conditions.append(CI.employee_id == employee_id)

    if employee_email is not None:
        key = employee_email.strip().lower()
        if not key:
            raise HTTPException(422, "employee_email: пустое значение")
        emp = db.scalar(
            select(Employee).where(func.lower(Employee.email) == key)
        )
        if emp is None:
            raise HTTPException(
                422, f"Сотрудник с email {employee_email!r} не найден"
            )
        dups = db.scalar(
            select(func.count(Employee.id)).where(
                func.lower(Employee.email) == key, Employee.id != emp.id
            )
        ) or 0
        if dups:
            raise HTTPException(
                422,
                f"Email {employee_email!r} встречается у {dups + 1} "
                "сотрудников — используйте employee_id",
            )
        conditions.append(CI.employee_id == emp.id)

    if not conditions:
        raise HTTPException(
            422, "Укажите ответственного: managed_by, employee_id или employee_email"
        )

    statuses = _parse_statuses(status)
    if statuses:
        conditions.append(CI.status.in_(statuses))

    since = _aware(updated_since)
    if since is not None:
        conditions.append(CI.updated_at >= since)

    where = and_(*conditions)
    total = db.scalar(select(func.count(CI.id)).where(where)) or 0
    stmt = (
        select(CI, CIType.name)
        .join(CIType, CI.ci_type_id == CIType.id)
        .where(where)
        .order_by(CI.name.asc(), CI.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    fields = list(token_payload.get("fields") or [])
    items = [_ci_out(ci, tname, fields) for ci, tname in db.execute(stmt).all()]
    return Page[IntegrationCIOut](
        items=items, total=total, page=page, page_size=page_size
    )


@router.get(
    "/responsibles",
    response_model=Page[IntegrationResponsibleOut],
    summary="Ответственные: значения поля, счётчики КЕ, employee_id",
)
def list_responsibles(
    db: DbSession,
    q: str | None = Query(
        default=None, description="Подстрока ФИО (contains, без учёта регистра)"
    ),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=200, ge=1, le=500),
    token_payload: dict = Depends(require_scope("ci:read")),
):
    """Уникальные ответственные (нормализованные) + число КЕ.

    Позволяет потребителю не угадывать написание ФИО: тот же ключ
    ``employee_id``, что принимает ``/cis``. Только непустые ``managed_by``.
    """
    norm = _norm_expr(CI.managed_by)
    grouped = (
        select(
            norm.label("normalized"),
            func.min(CI.managed_by).label("managed_by"),
            func.count(CI.id).label("count"),
        )
        .where(CI.managed_by.isnot(None), func.btrim(CI.managed_by) != "")
        .group_by(norm)
    )
    if q and q.strip():
        grouped = grouped.having(norm.contains(_norm_value(q)))
    sub = grouped.subquery()

    # Сопоставление со справочником: correlated scalar subquery (не JOIN),
    # чтобы дубликаты ФИО в employee не размножали строки.
    emp_norm = _norm_expr(Employee.full_name)
    emp_id = (
        select(func.min(Employee.id))
        .where(emp_norm == sub.c.normalized)
        .scalar_subquery()
    )

    total = db.scalar(select(func.count()).select_from(sub)) or 0
    stmt = (
        select(
            sub.c.normalized,
            sub.c.managed_by,
            sub.c.count,
            emp_id.label("employee_id"),
        )
        .order_by(sub.c.managed_by.asc(), sub.c.normalized.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    items = [
        IntegrationResponsibleOut(
            managed_by=name,
            normalized=normalized,
            count=count,
            employee_id=employee_id,
        )
        for normalized, name, count, employee_id in db.execute(stmt).all()
    ]
    return Page[IntegrationResponsibleOut](
        items=items, total=total, page=page, page_size=page_size
    )
