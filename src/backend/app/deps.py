"""Общие зависимости FastAPI (аутентификация — Этап 4, ТЗ 7.3)."""
from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Header, HTTPException, Query
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Role, User

DbSession = Annotated[Session, Depends(get_db)]


def get_current_user(
    db: DbSession,
    authorization: Annotated[str | None, Header()] = None,
    x_username: Annotated[str | None, Header()] = None,
) -> User | None:
    """Извлечь пользователя из Bearer-JWT.

    Fallback: заголовок X-Username допускается только если в настройках
    аутентификации включён allow_dev_header (dev; в проде выключить).
    """
    if authorization and authorization.lower().startswith("bearer "):
        from app.security import decode_token

        payload = decode_token(authorization[7:].strip())
        if payload is None:
            raise HTTPException(
                status_code=401,
                detail="Недействительный или просроченный токен",
                headers={"WWW-Authenticate": "Bearer"},
            )
        # Сервисный токен интеграции (typ='integration') не даёт пользовательской
        # сессии — даже если подписан тем же ключом (fallback-конфигурация).
        if payload.get("typ") == "integration":
            raise HTTPException(
                status_code=401,
                detail="Пользовательский вход не принимает сервисные токены интеграции",
                headers={"WWW-Authenticate": "Bearer"},
            )
        user = db.get(User, payload.get("uid"))
        if user is None or not user.is_active:
            raise HTTPException(status_code=401, detail="Пользователь недоступен")
        return user

    # dev-заглушка (Этапы 1–3); только вне прода и при явных флагах
    if x_username:
        from app.security import is_dev_header_allowed

        if is_dev_header_allowed(db):
            dev_user = db.query(User).filter(User.username == x_username).first()
            if dev_user is not None and dev_user.is_active:
                return dev_user

    return None


CurrentUser = Annotated[User | None, Depends(get_current_user)]


def require_auth(user: CurrentUser) -> User:
    """Любая аутентификация обязательна (для эндпоинтов, требующих вход)."""
    if user is None:
        raise HTTPException(
            status_code=401,
            detail="Требуется аутентификация",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def require_role(*roles: Role):
    """Фабрика зависимости: доступ только к указанным ролям."""

    def checker(user: CurrentUser) -> User:
        if user is None:
            raise HTTPException(
                status_code=401,
                detail="Требуется аутентификация",
                headers={"WWW-Authenticate": "Bearer"},
            )
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="Недостаточно прав")
        return user

    return Depends(checker)


# Пагинация
PageParam = Annotated[int, Query(ge=1)]
PageSizeParam = Annotated[int, Query(ge=1, le=500)]
