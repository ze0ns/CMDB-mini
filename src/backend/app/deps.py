"""Общие зависимости FastAPI."""
from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Header, HTTPException, Query
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Role, User

DbSession = Annotated[Session, Depends(get_db)]


def get_current_user(
    db: DbSession,
    x_username: Annotated[str | None, Header()] = "anonymous",
) -> User | None:
    """Заглушка до этапа аутентификации (Этап 4).

    Пока пользователь определяется по заголовку X-Username; если пользователя
    нет в БД — создаётся «read-only» аноним. Этап 4 заменит это на AD/LDAP.
    """
    if not x_username or x_username == "anonymous":
        return None
    user = db.query(User).filter(User.username == x_username).first()
    return user


CurrentUser = Annotated[User | None, Depends(get_current_user)]


def require_role(*roles: Role):
    """Фабрика зависимости: доступ только к указанным ролям."""

    def checker(user: CurrentUser) -> User:
        if user is None or user.role not in roles:
            raise HTTPException(status_code=403, detail="Недостаточно прав")
        return user

    return Depends(checker)


# Пагинация
PageParam = Annotated[int, Query(ge=1)]
PageSizeParam = Annotated[int, Query(ge=1, le=500)]
