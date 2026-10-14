"""Эндпоинты аутентификации (ТЗ 7.3): логин, профиль, смена пароля."""
from __future__ import annotations

import logging
from datetime import datetime

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.audit import log_action
from app.clientip import resolve_client
from app.deps import DbSession, require_auth
from app.models import AuditAction, Role, User
from app.ratelimit import login_limiter
from app.security import (
    AuthError,
    AuthUnavailable,
    authenticate,
    hash_password,
    issue_token,
    verify_password,
)
from typing import Annotated
from fastapi import Depends

router = APIRouter(prefix="/api/auth", tags=["auth"])

log = logging.getLogger(__name__)


class LoginRequest(BaseModel):
    # строгий паттерн: исключает LDAP-инъекцию через имя пользователя
    username: str = Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_.@-]+$")
    password: str = Field(min_length=1, max_length=256)


class UserBrief(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    full_name: str | None
    role: Role
    is_active: bool
    auth_source: str
    last_login_at: datetime | None


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserBrief


class ChangePasswordRequest(BaseModel):
    old_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


@router.post(
    "/login",
    response_model=LoginResponse,
    summary="Вход в портал (local или AD/LDAP)",
)
def login(payload: LoginRequest, request: Request, db: DbSession) -> LoginResponse:
    client = resolve_client(request)
    keys = [f"user:{payload.username.lower()}"]
    if client.ip is None:
        # Все прыжки — доверенные прокси: реальный клиент неизвестен. По IP не
        # ключуемся, иначе общий ключ прокси заблокирует вход всему порталу (C-2).
        log.warning(
            "не удалось определить IP клиента (source=%s): лимитер входа "
            "учитывает только логин — проверьте TRUSTED_PROXIES",
            client.source,
        )
    else:
        keys.append(f"ip:{client.ip}")
    retry_after = max(login_limiter.retry_after(key) for key in keys)
    if retry_after > 0:
        raise HTTPException(
            status_code=429,
            detail="Слишком много неудачных попыток входа. Повторите позже.",
            headers={"Retry-After": str(retry_after)},
        )

    try:
        user = authenticate(db, payload.username, payload.password)
    except AuthUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except AuthError as exc:
        for key in keys:
            login_limiter.register_failure(key)
        raise HTTPException(status_code=401, detail=str(exc)) from exc

    for key in keys:
        login_limiter.reset(key)
    return LoginResponse(access_token=issue_token(user), user=UserBrief.model_validate(user))


@router.get("/me", response_model=UserBrief, summary="Текущий пользователь")
def me(
    user: Annotated[User, Depends(require_auth)],
) -> UserBrief:
    return UserBrief.model_validate(user)


@router.post(
    "/change-password",
    summary="Смена собственного пароля (только локальные учётки)",
)
def change_password(
    payload: ChangePasswordRequest,
    db: DbSession,
    user: Annotated[User, Depends(require_auth)],
) -> dict:
    if user.auth_source == "ldap":
        raise HTTPException(
            status_code=400,
            detail="Пароль управляется в Active Directory",
        )
    if not verify_password(payload.old_password, user.password_hash):
        log_action(
            db, action=AuditAction.LOGIN_FAILED, entity_type="user",
            entity_id=user.id, username=user.username,
            field_name="change_password", new_value="failed", commit=True,
        )
        raise HTTPException(status_code=400, detail="Неверный текущий пароль")

    user.password_hash = hash_password(payload.new_password)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="user", entity_id=user.id,
        username=user.username, field_name="password", new_value="changed",
    )
    db.commit()
    return {"status": "ok"}
