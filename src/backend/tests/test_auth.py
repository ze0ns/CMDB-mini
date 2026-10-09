"""Аутентификация (ТЗ 7.3): пароли, JWT, local/LDAP, RBAC, dev-заголовок."""
from __future__ import annotations

import time

import pytest
from sqlalchemy import select

from app.models import AuditAction, AuditLog, IntegrationSetting, Role, User

from .conftest import DEV_PASSWORD


# ---------------------------------------------------------------------------
# Пароли и JWT (unit)
# ---------------------------------------------------------------------------
def test_password_hash_roundtrip():
    from app.security import hash_password, verify_password

    h = hash_password("S3cret!pass")
    assert h.startswith("pbkdf2_sha256$")
    assert verify_password("S3cret!pass", h)
    assert not verify_password("other", h)
    assert not verify_password("S3cret!pass", None)
    assert not verify_password("x", "corrupted$hash")


def test_jwt_issue_decode_expiry_and_tampering():
    import jwt

    from app.security import decode_token, get_secret

    now = int(time.time())
    good = jwt.encode({"sub": "x", "exp": now + 60}, get_secret(), algorithm="HS256")
    assert decode_token(good)["sub"] == "x"

    expired = jwt.encode({"sub": "x", "exp": now - 1}, get_secret(), algorithm="HS256")
    assert decode_token(expired) is None

    tampered = jwt.encode({"sub": "x", "exp": now + 60}, "wrong-secret", algorithm="HS256")
    assert decode_token(tampered) is None
    assert decode_token("not-a-jwt") is None


# ---------------------------------------------------------------------------
# Локальный вход
# ---------------------------------------------------------------------------
def test_login_ok(client):
    response = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": DEV_PASSWORD},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["token_type"] == "bearer"
    assert body["access_token"]
    assert body["user"]["username"] == "admin"
    assert body["user"]["role"] == "admin"


def test_login_wrong_password(client):
    response = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "definitely-wrong"},
    )
    assert response.status_code == 401


def test_login_unknown_user(client):
    response = client.post(
        "/api/auth/login",
        json={"username": "ghost", "password": "whatever12"},
    )
    assert response.status_code == 401


def test_login_inactive_user(client, db):
    from app.security import hash_password

    db.add(
        User(
            username="disabled",
            role=Role.VIEWER,
            password_hash=hash_password("disabled-pass"),
            is_active=False,
        )
    )
    db.commit()
    response = client.post(
        "/api/auth/login",
        json={"username": "disabled", "password": "disabled-pass"},
    )
    assert response.status_code == 401


def test_login_writes_audit(client, db):
    client.post("/api/auth/login", json={"username": "admin", "password": DEV_PASSWORD})
    client.post("/api/auth/login", json={"username": "admin", "password": "bad"})
    actions = set(db.scalars(select(AuditLog.action)).all())
    assert AuditAction.LOGIN in actions
    assert AuditAction.LOGIN_FAILED in actions


# ---------------------------------------------------------------------------
# Профиль и смена пароля
# ---------------------------------------------------------------------------
def test_me_requires_token(client):
    assert client.get("/api/auth/me").status_code == 401


def test_me_returns_current_user(client, auth):
    response = client.get("/api/auth/me", headers=auth("engineer"))
    assert response.status_code == 200
    assert response.json()["username"] == "engineer"
    assert response.json()["role"] == "engineer"


def test_me_rejects_bad_token(client):
    response = client.get("/api/auth/me", headers={"Authorization": "Bearer garbage"})
    assert response.status_code == 401


def test_change_password(client, auth):
    headers = auth("engineer")
    wrong = client.post(
        "/api/auth/change-password",
        json={"old_password": "nope", "new_password": "newpass123"},
        headers=headers,
    )
    assert wrong.status_code == 400

    ok = client.post(
        "/api/auth/change-password",
        json={"old_password": DEV_PASSWORD, "new_password": "newpass123"},
        headers=headers,
    )
    assert ok.status_code == 200

    assert client.post(
        "/api/auth/login",
        json={"username": "engineer", "password": "newpass123"},
    ).status_code == 200
    assert client.post(
        "/api/auth/login",
        json={"username": "engineer", "password": DEV_PASSWORD},
    ).status_code == 401


def test_change_password_ldap_account_forbidden(client, db, auth):
    user = db.scalar(select(User).where(User.username == "helpdesk"))
    user.auth_source = "ldap"
    user.password_hash = None
    db.commit()
    response = client.post(
        "/api/auth/change-password",
        json={"old_password": "x", "new_password": "newpass123"},
        headers=auth("viewer"),
    )
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# LDAP-режим
# ---------------------------------------------------------------------------
def _set_auth_settings(db, **value):
    db.merge(IntegrationSetting(key="auth", value=value))
    db.commit()


def test_ldap_login_autoprovisions(client, db, monkeypatch):
    from app import security

    _set_auth_settings(db, auth_mode="ldap", default_role="engineer")
    monkeypatch.setattr(
        security,
        "ldap_authenticate",
        lambda settings, username, password: (
            {
                "dn": "CN=AD,DC=corp",
                "username": username,
                "full_name": "AD User",
                "email": "ad.user@corp.local",
            }
            if password == "adpass"
            else None
        ),
    )

    response = client.post(
        "/api/auth/login", json={"username": "aduser", "password": "adpass"}
    )
    assert response.status_code == 200
    assert response.json()["user"]["role"] == "engineer"

    user = db.scalar(select(User).where(User.username == "aduser"))
    assert user is not None
    assert user.auth_source == "ldap"
    assert user.full_name == "AD User"

    denied = client.post(
        "/api/auth/login", json={"username": "aduser", "password": "wrong"}
    )
    assert denied.status_code == 401


def test_ldap_unavailable_returns_503(client, db, monkeypatch):
    from app import security

    _set_auth_settings(db, auth_mode="ldap")

    def boom(settings, username, password):
        raise RuntimeError("LDAP down")

    monkeypatch.setattr(security, "ldap_authenticate", boom)
    response = client.post(
        "/api/auth/login", json={"username": "aduser", "password": "adpass"}
    )
    assert response.status_code == 503


# ---------------------------------------------------------------------------
# Dev-заголовок X-Username (по умолчанию выключен, включается явно)
# ---------------------------------------------------------------------------
def test_dev_header_disabled_by_default(client):
    response = client.get("/api/auth/me", headers={"X-Username": "admin"})
    assert response.status_code == 401


def test_dev_header_requires_env_and_setting(client, db, monkeypatch):
    # включено в БД, но env-флаг не выставлен -> всё равно 401
    _set_auth_settings(db, allow_dev_header=True)
    assert client.get(
        "/api/auth/me", headers={"X-Username": "admin"}
    ).status_code == 401

    # выставлен env-флаг -> доступ разрешён
    monkeypatch.setenv("AUTH_ALLOW_DEV_HEADER", "true")
    ok = client.get("/api/auth/me", headers={"X-Username": "admin"})
    assert ok.status_code == 200
    assert ok.json()["username"] == "admin"


def test_dev_header_rejected_in_production(client, db, monkeypatch):
    _set_auth_settings(db, allow_dev_header=True)
    monkeypatch.setenv("AUTH_ALLOW_DEV_HEADER", "true")
    monkeypatch.setenv("APP_ENV", "production")
    assert client.get(
        "/api/auth/me", headers={"X-Username": "admin"}
    ).status_code == 401


def test_dev_header_inactive_user_denied(client, db, monkeypatch):
    _set_auth_settings(db, allow_dev_header=True)
    monkeypatch.setenv("AUTH_ALLOW_DEV_HEADER", "true")
    user = db.scalar(select(User).where(User.username == "helpdesk"))
    user.is_active = False
    db.commit()
    assert client.get(
        "/api/auth/me", headers={"X-Username": "helpdesk"}
    ).status_code == 401


# ---------------------------------------------------------------------------
# Защита от перебора паролей (Блок 1 аудита)
# ---------------------------------------------------------------------------
def test_login_rate_limited_after_failures(client, monkeypatch):
    from app.ratelimit import login_limiter

    monkeypatch.setattr(login_limiter, "max_attempts", 3)
    monkeypatch.setattr(login_limiter, "lockout_seconds", 60)

    for _ in range(3):
        r = client.post(
            "/api/auth/login", json={"username": "admin", "password": "bad"}
        )
        assert r.status_code == 401

    blocked = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": DEV_PASSWORD},
    )
    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers


def test_login_rate_limit_reset_on_success(client, monkeypatch):
    from app.ratelimit import login_limiter

    monkeypatch.setattr(login_limiter, "max_attempts", 3)
    assert client.post(
        "/api/auth/login", json={"username": "admin", "password": "bad"}
    ).status_code == 401
    ok = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": DEV_PASSWORD},
    )
    assert ok.status_code == 200
    # счётчик пользователя сброшен: снова доступны неудачные попытки без 429
    assert client.post(
        "/api/auth/login", json={"username": "admin", "password": "bad"}
    ).status_code == 401


def test_login_rejects_injection_username(client):
    response = client.post(
        "/api/auth/login",
        json={"username": "a*)(|(sAMAccountName=*)", "password": "x"},
    )
    assert response.status_code == 422


def test_ldap_search_filter_escaped():
    from app.security import build_ldap_search_filter

    f = build_ldap_search_filter(None, "a*)(|(sAMAccountName=*)")
    assert f.startswith("(sAMAccountName=")
    assert "\\2a" in f and "\\28" in f and "\\29" in f
    assert "*)(|" not in f


# ---------------------------------------------------------------------------
# Стартовая проверка конфигурации безопасности (продукшен)
# ---------------------------------------------------------------------------
def test_validate_security_config(monkeypatch):
    from app import security

    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("AUTH_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        security.validate_security_config()

    monkeypatch.setenv("AUTH_SECRET", "short")
    with pytest.raises(RuntimeError):
        security.validate_security_config()

    monkeypatch.setenv("AUTH_SECRET", "x" * 40)
    monkeypatch.setenv("AUTH_ALLOW_DEV_HEADER", "true")
    with pytest.raises(RuntimeError):
        security.validate_security_config()

    # dev-заголовок выключен, но отсутствует ключ шифрования -> всё равно ошибка
    monkeypatch.setenv("AUTH_ALLOW_DEV_HEADER", "false")
    monkeypatch.delenv("DATA_ENCRYPTION_KEY", raising=False)
    with pytest.raises(RuntimeError):
        security.validate_security_config()

    monkeypatch.setenv("DATA_ENCRYPTION_KEY", "y" * 40)
    security.validate_security_config()  # не бросает

    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.delenv("AUTH_SECRET", raising=False)
    monkeypatch.delenv("DATA_ENCRYPTION_KEY", raising=False)
    security.validate_security_config()  # вне прода — no-op


# ---------------------------------------------------------------------------
# RBAC (ТЗ 5)
# ---------------------------------------------------------------------------
def test_rbac_ci_management(client, auth, ci_type_id):
    payload = {"name": "rbac-ci", "ci_type_id": ci_type_id("server")}
    assert client.post("/api/ci", json=payload, headers=auth("viewer")).status_code == 403

    created = client.post("/api/ci", json=payload, headers=auth("engineer"))
    assert created.status_code == 201
    ci_id = created.json()["id"]

    assert client.delete(f"/api/ci/{ci_id}", headers=auth("engineer")).status_code == 403
    assert client.delete(f"/api/ci/{ci_id}", headers=auth("admin")).status_code == 204


def test_rbac_anonymous(client):
    assert client.get("/api/assets/software").status_code == 401
    assert client.get("/api/audit").status_code == 401
    assert client.get("/api/dashboard").status_code == 401
