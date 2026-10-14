"""Пароли сид-учёток в продакшене (находка C-4).

`make seed` раньше создавал admin/engineer/helpdesk с публично известным
паролем `cmdb-dev-pass` независимо от APP_ENV: в продакшене это открытый
админ-доступ для любого, кто читал репозиторий.
"""
from __future__ import annotations

import logging

import pytest
from sqlalchemy import delete, select

from app.models import User
from app.seed import DEFAULT_USERS, resolve_seed_password, seed
from app.security import (
    DEV_SEED_PASSWORD,
    assert_no_known_dev_passwords,
    hash_password,
    verify_password,
)

STRONG_PASSWORD = "S7rong-Seed#Passw0rd"


def _clear_users(db) -> None:
    db.execute(delete(User))
    db.commit()


def _prod_env(monkeypatch, password: str | None) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("AUTH_SECRET", "s" * 48)
    monkeypatch.setenv("DATA_ENCRYPTION_KEY", "d" * 48)
    if password is None:
        monkeypatch.delenv("SEED_USER_PASSWORD", raising=False)
    else:
        monkeypatch.setenv("SEED_USER_PASSWORD", password)


# ---------------------------------------------------------------------------
# prod: пароль-заглушка не принимается, локальный вход без пароля не создаётся
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    "weak",
    [DEV_SEED_PASSWORD, "short", "Change-Me-2026!!", "placeholder-pass-1"],
)
def test_prod_seed_rejects_weak_password(monkeypatch, db, weak):
    _prod_env(monkeypatch, weak)
    with pytest.raises(RuntimeError):
        resolve_seed_password()

    # отказ до любых записей: частичного сида быть не должно
    _clear_users(db)
    with pytest.raises(RuntimeError):
        seed()
    assert db.scalar(select(User).where(User.username == "admin")) is None


def test_prod_seed_without_password_creates_no_local_login(monkeypatch, db, caplog):
    """Пустой SEED_USER_PASSWORD в проде => учётки без локального пароля."""
    _prod_env(monkeypatch, None)
    _clear_users(db)

    with caplog.at_level(logging.WARNING, logger="cmdb.seed"):
        seed()

    users = {u.username: u for u in db.scalars(select(User)).all()}
    assert set(users) >= {name for name, _, _ in DEFAULT_USERS}
    for name, _, _ in DEFAULT_USERS:
        assert users[name].password_hash is None
        assert verify_password(DEV_SEED_PASSWORD, users[name].password_hash) is False
    assert "SEED_USER_PASSWORD не задан" in caplog.text


def test_prod_seed_without_password_forbids_login(monkeypatch, db, client):
    """Сквозная проверка: dev-пароль в проде не пускает."""
    _prod_env(monkeypatch, None)
    _clear_users(db)
    seed()

    response = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": DEV_SEED_PASSWORD},
    )
    assert response.status_code == 401


def test_prod_seed_with_strong_password_sets_only_it(monkeypatch, db, client):
    _prod_env(monkeypatch, STRONG_PASSWORD)
    _clear_users(db)
    seed()

    admin = db.scalar(select(User).where(User.username == "admin"))
    assert verify_password(STRONG_PASSWORD, admin.password_hash) is True
    assert verify_password(DEV_SEED_PASSWORD, admin.password_hash) is False

    assert (
        client.post(
            "/api/auth/login",
            json={"username": "admin", "password": STRONG_PASSWORD},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/auth/login",
            json={"username": "admin", "password": DEV_SEED_PASSWORD},
        ).status_code
        == 401
    )


# ---------------------------------------------------------------------------
# dev: `make seed` продолжает работать из коробки
# ---------------------------------------------------------------------------
def test_dev_seed_keeps_working_without_env(monkeypatch, db):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.delenv("SEED_USER_PASSWORD", raising=False)
    assert resolve_seed_password() == DEV_SEED_PASSWORD

    _clear_users(db)
    seed()

    admin = db.scalar(select(User).where(User.username == "admin"))
    assert verify_password(DEV_SEED_PASSWORD, admin.password_hash) is True


def test_dev_seed_warns_on_weak_env_password(monkeypatch, caplog):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.setenv("SEED_USER_PASSWORD", "qwerty")
    with caplog.at_level(logging.WARNING, logger="cmdb.seed"):
        assert resolve_seed_password() == "qwerty"
    assert "только вне продакшена" in caplog.text


# ---------------------------------------------------------------------------
# Уже развёрнутая БД с dev-паролем: приложение не стартует в проде
# ---------------------------------------------------------------------------
def test_prod_startup_blocked_by_known_dev_password(monkeypatch, db):
    monkeypatch.setenv("APP_ENV", "production")
    db.execute(delete(User))
    db.add(User(username="admin", full_name="Администратор", password_hash=hash_password(DEV_SEED_PASSWORD)))
    db.commit()

    with pytest.raises(RuntimeError) as exc:
        assert_no_known_dev_passwords()
    assert "cmdb-dev-pass" in str(exc.value)
    assert "password_hash = NULL" in str(exc.value)


def test_prod_startup_allows_rotated_password(monkeypatch, db):
    monkeypatch.setenv("APP_ENV", "production")
    db.execute(delete(User))
    db.add(User(username="admin", full_name="Администратор", password_hash=hash_password(STRONG_PASSWORD)))
    db.commit()

    assert_no_known_dev_passwords()  # не бросает


def test_dev_startup_is_noop(monkeypatch, db):
    """В dev сид-пароль штатен (conftest создаёт учётки именно с ним)."""
    monkeypatch.delenv("APP_ENV", raising=False)
    assert db.scalar(select(User).where(User.username == "admin")) is not None
    assert_no_known_dev_passwords()  # не бросает


def test_prod_startup_audit_is_capped(monkeypatch, db, caplog):
    """Число pbkdf2-проверок при старте ограничено (стоимость ~0.25 c каждая)."""
    monkeypatch.setenv("APP_ENV", "production")
    db.execute(delete(User))
    for i in range(3):
        db.add(User(username=f"u{i}", full_name="—", password_hash=hash_password(STRONG_PASSWORD)))
    db.commit()

    with caplog.at_level(logging.WARNING, logger="cmdb.security"):
        assert_no_known_dev_passwords()
    # 3 пользователя < потолка => предупреждения об усечении нет
    assert "ограничена" not in caplog.text


# ---------------------------------------------------------------------------
# Тот же класс находки на записи: админ не может завести dev-пароль
# ---------------------------------------------------------------------------
def test_admin_cannot_create_user_with_dev_password(client, auth):
    response = client.post(
        "/api/admin/users",
        json={"username": "devpass-user", "password": DEV_SEED_PASSWORD},
        headers=auth("admin"),
    )
    assert response.status_code == 422
    assert "публично известен" in response.json()["detail"]
    # пользователь не создан
    users = client.get("/api/admin/users", headers=auth("admin")).json()
    assert "devpass-user" not in {u["username"] for u in users}


def test_admin_cannot_set_dev_password(client, auth):
    created = client.post(
        "/api/admin/users",
        json={"username": "devpass-user2", "password": "password123"},
        headers=auth("admin"),
    )
    assert created.status_code == 201

    response = client.patch(
        f"/api/admin/users/{created.json()['id']}",
        json={"password": DEV_SEED_PASSWORD},
        headers=auth("admin"),
    )
    assert response.status_code == 422

    # смена на обычный пароль по-прежнему работает
    ok = client.patch(
        f"/api/admin/users/{created.json()['id']}",
        json={"password": "password456"},
        headers=auth("admin"),
    )
    assert ok.status_code == 200
    assert (
        client.post(
            "/api/auth/login",
            json={"username": "devpass-user2", "password": "password456"},
        ).status_code
        == 200
    )
