"""Интеграционный доступ: список КЕ по ответственному (JWT из настроек).

Эндпоинт для внешних скриптов/систем: Bearer-токен — сервисный JWT,
выпускаемый админом в «Настройках» (sub='integration'; полный токен
нигде не хранится — только sha256 в integration_setting). Пользовательские
JWT (sub=username) отклоняются — независимая схема аутентификации.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import func, select

from app.deps import DbSession
from app.models import CI, CIType
from app.schemas import IntegrationCIOut, Page
from app.security import decode_integration_token
from app import integration_tokens

router = APIRouter(prefix="/api/integration", tags=["integration"])

bearer = HTTPBearer(auto_error=False)

_SUB_INTEGRATION = "integration"
_TYP_INTEGRATION = "integration"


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


def _ci_out(ci: CI, type_name: str) -> IntegrationCIOut:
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
        ip=attrs.get("ip") or None,
    )


@router.get(
    "/cis",
    response_model=Page[IntegrationCIOut],
    summary="Список КЕ по ответственному (Bearer-токен интеграции)",
)
def list_cis_by_responsible(
    db: DbSession,
    managed_by: str = Query(
        ..., min_length=1,
        description="ФИО ответственного (точное совпадение без учёта регистра)",
    ),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    token_payload: dict = Depends(require_scope("ci:read")),
):
    """КЕ, у которых поле «Ответственный» совпадает с запрошенным (точное,
    без учёта регистра). Все статусы; фильтруйте по status на своей стороне.
    Пагинация стандартная (page/page_size ≤ 200)."""
    where = func.lower(CI.managed_by) == managed_by.strip().lower()
    count_stmt = select(func.count(CI.id)).where(where)
    stmt = (
        select(CI, CIType.name)
        .join(CIType, CI.ci_type_id == CIType.id)
        .where(where)
        .order_by(CI.name.asc(), CI.id.asc())
    )
    total = db.scalar(count_stmt) or 0
    rows = db.execute(stmt.offset((page - 1) * page_size).limit(page_size)).all()
    items = [_ci_out(ci, tname) for ci, tname in rows]
    return Page[IntegrationCIOut](
        items=items, total=total, page=page, page_size=page_size
    )
