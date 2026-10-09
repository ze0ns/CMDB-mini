"""Общая обвязка pytest (Этап 7).

Принципы:
- тесты работают на ИЗОЛИРОВАННОЙ БД ``cmdb_test`` — рабочая ``cmdb_db``
  не затрагивается (URL принудительно переписывается до импорта ``app.*``);
- перед сессией БД создаётся (если нужно) и накатывается ``alembic upgrade head``;
- перед каждым тестом все таблицы очищаются и засевается базовый справочник
  (типы КЕ, атрибуты, пользователи admin/engineer/helpdesk).

Запуск:
    docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests
"""
from __future__ import annotations

import os
from urllib.parse import urlsplit, urlunsplit

import pytest

# --- изоляция тестовой БД ДО импорта app.* ---------------------------------
os.environ.setdefault("SEED_USER_PASSWORD", "cmdb-dev-pass")
os.environ.setdefault("AUTH_SECRET", "test-secret-change-me-0123456789abcdef")
os.environ.setdefault("DATA_ENCRYPTION_KEY", "test-data-key-change-me-0123456789abcdef")

_SOURCE_DATABASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql://cmdb_user:cmdb_pass@db/cmdb_db"
)


def _with_dbname(url: str, dbname: str) -> str:
    parts = urlsplit(url)
    return urlunsplit(parts._replace(path="/" + dbname))


TEST_DATABASE_URL = _with_dbname(_SOURCE_DATABASE_URL, "cmdb_test")
ADMIN_DATABASE_URL = _with_dbname(_SOURCE_DATABASE_URL, "postgres")
os.environ["DATABASE_URL"] = TEST_DATABASE_URL

DEV_PASSWORD = os.environ["SEED_USER_PASSWORD"]

from sqlalchemy import create_engine, select, text  # noqa: E402

_PASSWORD_HASH: str | None = None


def _dev_password_hash() -> str:
    """Один pbkdf2-хеш на всю сессию (пароль у всех dev-пользователей один)."""
    global _PASSWORD_HASH
    if _PASSWORD_HASH is None:
        from app.security import hash_password

        _PASSWORD_HASH = hash_password(DEV_PASSWORD)
    return _PASSWORD_HASH


# ---------------------------------------------------------------------------
# Жизненный цикл тестовой БД
# ---------------------------------------------------------------------------
@pytest.fixture(scope="session", autouse=True)
def _database():
    admin = create_engine(ADMIN_DATABASE_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        exists = conn.execute(
            text("SELECT 1 FROM pg_database WHERE datname = :n"),
            {"n": "cmdb_test"},
        ).scalar()
        if not exists:
            conn.execute(text('CREATE DATABASE "cmdb_test"'))
    admin.dispose()

    from alembic import command
    from alembic.config import Config

    cfg = Config("alembic.ini")
    cfg.set_main_option("script_location", "alembic")
    cfg.set_main_option("sqlalchemy.url", TEST_DATABASE_URL)
    command.upgrade(cfg, "head")
    yield


def _truncate_all() -> None:
    from app.db import engine

    with engine.begin() as conn:
        names = conn.execute(
            text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
        ).scalars().all()
        targets = [n for n in names if n != "alembic_version"]
        if targets:
            quoted = ", ".join(f'"{n}"' for n in targets)
            conn.execute(text(f"TRUNCATE TABLE {quoted} RESTART IDENTITY CASCADE"))


def _seed_base() -> None:
    from app.db import SessionLocal
    from app.models import AttributeDef, CIType, User
    from app.seed import ATTRIBUTES, CI_TYPES, DEFAULT_USERS

    db = SessionLocal()
    try:
        type_ids: dict[str, int] = {}
        for code, name in CI_TYPES:
            t = CIType(code=code, name=name)
            db.add(t)
            db.flush()
            type_ids[code] = t.id
        for code, attrs in ATTRIBUTES.items():
            for a in attrs:
                db.add(AttributeDef(ci_type_id=type_ids[code], **a))
        pw_hash = _dev_password_hash()
        for username, full_name, role in DEFAULT_USERS:
            db.add(
                User(
                    username=username,
                    full_name=full_name,
                    role=role,
                    password_hash=pw_hash,
                )
            )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def db_reset(_database):
    """Чистая БД + базовый справочник перед каждым тестом."""
    _truncate_all()
    _seed_base()
    # не переносить счётчики неудачных входов между тестами
    from app.ratelimit import login_limiter

    login_limiter.clear()
    yield


# ---------------------------------------------------------------------------
# Клиенты и авторизация
# ---------------------------------------------------------------------------
@pytest.fixture(scope="session")
def client(_database):
    from fastapi.testclient import TestClient

    from app.main import app

    # Без контекстного менеджера lifespan не выполняется — планировщик не стартует.
    return TestClient(app)


@pytest.fixture
def db(db_reset):
    from app.db import SessionLocal

    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


_ROLE_TO_USERNAME = {
    "admin": "admin",
    "engineer": "engineer",
    "viewer": "helpdesk",
    "helpdesk": "helpdesk",
}


@pytest.fixture
def user_tokens(db_reset):
    from app.db import SessionLocal
    from app.models import User
    from app.security import issue_token

    session = SessionLocal()
    try:
        return {
            u.username: issue_token(u)
            for u in session.scalars(select(User)).all()
        }
    finally:
        session.close()


@pytest.fixture
def auth(user_tokens):
    """auth('admin'|'engineer'|'viewer') -> headers с Bearer-токеном."""

    def _headers(role: str = "admin") -> dict[str, str]:
        username = _ROLE_TO_USERNAME.get(role, role)
        return {"Authorization": f"Bearer {user_tokens[username]}"}

    return _headers


# ---------------------------------------------------------------------------
# Хелперы для подготовки данных
# ---------------------------------------------------------------------------
@pytest.fixture
def ci_type_id(db):
    from app.models import CIType

    def _get(code: str) -> int:
        return db.scalar(select(CIType.id).where(CIType.code == code))

    return _get


@pytest.fixture
def create_ci(client, auth, ci_type_id):
    def _create(
        name: str,
        type_code: str = "server",
        *,
        status: str = "in_service",
        attributes: dict | None = None,
        description: str | None = None,
        role: str = "engineer",
    ) -> dict:
        response = client.post(
            "/api/ci",
            json={
                "name": name,
                "ci_type_id": ci_type_id(type_code),
                "status": status,
                "attributes": attributes or {},
                "description": description,
            },
            headers=auth(role),
        )
        assert response.status_code == 201, response.text
        return response.json()

    return _create
