"""Smoke-тест аутентификации (Этап 4): пароли, JWT, local/LDAP вход, RBAC.

Запуск: python -m scripts.smoke_auth
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.db import SessionLocal
from app.models import AuditAction, AuditLog, Role, User
from app.security import (
    AuthError,
    AuthUnavailable,
    authenticate,
    decode_token,
    hash_password,
    issue_token,
    verify_password,
)


def main() -> None:
    # --- пароли ---
    h = hash_password("S3cret!pass")
    assert h.startswith("pbkdf2_sha256$"), h
    assert verify_password("S3cret!pass", h), "валидный пароль не принят"
    assert not verify_password("other", h), "чужой пароль принят"
    assert not verify_password("S3cret!pass", None), "None-хеш принял пароль"
    assert not verify_password("x", "corrupted$hash"), "битый хеш не отклонён"
    print("[ok] hash/verify_password")

    # --- JWT ---
    db = SessionLocal()
    try:
        admin = db.scalar(select(User).where(User.username == "admin"))
        assert admin and admin.password_hash, "seed не установил пароль admin"

        token = issue_token(admin)
        payload = decode_token(token)
        assert payload is not None and payload["sub"] == "admin", payload
        assert payload["role"] == "admin"
        assert decode_token(token + "x") is None, "подделанный токен принят"
        assert decode_token("garbage") is None
        # просроченный токен
        import jwt as pyjwt

        from app.security import get_secret

        expired = pyjwt.encode(
            {"sub": "admin", "uid": admin.id,
             "exp": datetime.now(timezone.utc) - timedelta(minutes=1)},
            get_secret(), algorithm="HS256",
        )
        assert decode_token(expired) is None, "просроченный токен принят"
        print("[ok] JWT: выпуск/проверка/подделка/просрочка")

        # --- local вход (пароль админа выставляется здесь же, идемпотентно) ---
        admin.password_hash = hash_password("cmdb-dev-pass")
        db.commit()
        u = authenticate(db, "admin", "cmdb-dev-pass")
        assert u.id == admin.id
        print("[ok] local: верный пароль")

        for bad in (("admin", "wrong"), ("ghost", "whatever1")):
            try:
                authenticate(db, *bad)
                raise AssertionError(f"неверные данные приняты: {bad}")
            except AuthError:
                pass
        print("[ok] local: неверный пароль/пользователь отклонены")

        # аудит входов записан
        actions = set(
            db.scalars(
                select(AuditLog.action).where(
                    AuditLog.entity_type == "user",
                    AuditLog.action.in_([AuditAction.LOGIN, AuditAction.LOGIN_FAILED]),
                )
            ).all()
        )
        assert AuditAction.LOGIN in actions and AuditAction.LOGIN_FAILED in actions, actions
        print("[ok] аудит: LOGIN и LOGIN_FAILED в journal")

        # --- LDAP режим с фейковым сервером ---
        from app.models import IntegrationSetting
        from app import security

        db.merge(IntegrationSetting(
            key="auth",
            value={"auth_mode": "ldap", "ldap_server": "fake", "ldap_base_dn": "DC=x",
                   "default_role": "viewer"},
        ))
        db.commit()

        fake_profile = {"dn": "CN=New User,DC=x", "username": "newuser",
                        "full_name": "Новый Пользователь", "email": "n@x"}
        calls = {}

        def fake_ldap(settings, username, password):
            calls["u"] = username
            if password == "ldap-pass":
                return fake_profile
            if password == "server-down":
                raise RuntimeError("connection refused")
            return None

        orig = security.ldap_authenticate
        security.ldap_authenticate = fake_ldap
        try:
            # новый пользователь создаётся с default_role
            u = authenticate(db, "newuser", "ldap-pass")
            assert u.auth_source == "ldap" and u.role == Role.VIEWER, (u.auth_source, u.role)
            assert u.full_name == "Новый Пользователь"
            print("[ok] ldap: автосоздание пользователя (default_role=viewer)")

            # повторный вход без создания дубля
            authenticate(db, "newuser", "ldap-pass")
            n = len(db.scalars(select(User).where(User.username == "newuser")).all())
            assert n == 1, f"дубль пользователя: {n}"
            print("[ok] ldap: повторный вход без дублей")

            # неверный пароль
            try:
                authenticate(db, "newuser", "bad")
                raise AssertionError("неверный ldap-пароль принят")
            except AuthError as exc:
                assert not isinstance(exc, AuthUnavailable)
            print("[ok] ldap: неверный пароль отклонён")

            # сервер недоступен -> AuthUnavailable (503), не 401
            try:
                authenticate(db, "newuser", "server-down")
                raise AssertionError("недоступный LDAP не обработан")
            except AuthUnavailable:
                pass
            print("[ok] ldap: недоступность сервера -> AuthUnavailable (503)")

            # отключённый пользователь
            gu = db.scalar(select(User).where(User.username == "newuser"))
            gu.is_active = False
            db.commit()
            try:
                authenticate(db, "newuser", "ldap-pass")
                raise AssertionError("отключённый аккаунт вошёл")
            except AuthError:
                pass
            print("[ok] ldap: отключённый аккаунт отклонён")
        finally:
            security.ldap_authenticate = orig

        # возврат в local режим и очистка
        db.delete(db.get(IntegrationSetting, "auth"))
        db.delete(db.scalar(select(User).where(User.username == "newguy")) or User(id=-1))
        db.delete(db.scalar(select(User).where(User.username == "newuser")) or User(id=-1))
        db.commit()

        print("\nSMOKE AUTH: ALL PASSED")
    finally:
        db.close()


if __name__ == "__main__":
    main()
