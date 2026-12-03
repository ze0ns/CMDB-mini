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
from app.models import CI, CIType, IntegrationSetting
from app.schemas import IntegrationCIOut, Page
from app.security import decode_token, token_sha256

router = APIRouter(prefix="/api/integration", tags=["integration"])

bearer = HTTPBearer(auto_error=False)

_TOKEN_KEY = "ci_list"
_SUB_INTEGRATION = "integration"


def _get_token_row(db: DbSession) -> dict | None:
    row = db.get(IntegrationSetting, _TOKEN_KEY)
    return (row.value or {}) if row else None


def integration_token(
    db: DbSession,
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
):
    """Проверка сервисного JWT: подпись + sub='integration' + не отозван."""
    if creds is None or not creds.credentials:
        raise HTTPException(
            401,
            "Требуется Bearer-токен интеграции (выпуск — в Настройках)",
            headers={"WWW-Authenticate": "Bearer"},
        )
    payload = decode_token(creds.credentials)
    if payload is None:
        raise HTTPException(
            401, "Недействительный или просроченный токен",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if payload.get("sub") != _SUB_INTEGRATION:
        raise HTTPException(
            401, "Требуется сервисный токен интеграции (не пользовательский JWT)"
        )
    stored = _get_token_row(db) or {}
    if stored.get("sha") != token_sha256(creds.credentials):
        raise HTTPException(401, "Токен отозван или заменён")
    return payload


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
    token_payload: dict = Depends(integration_token),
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
