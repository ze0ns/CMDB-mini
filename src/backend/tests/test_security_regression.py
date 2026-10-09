"""Регрессионные тесты по итогам аудита — Блок 1 (AuthN/AuthZ).

Фиксируют закрытие критичных находок:
- триггеры ручных синхронизаций доступны только администратору;
- dev-заголовок X-Username выключен по умолчанию и в продакшене;
- в продакшене нельзя включить dev-заголовок через админ-API;
- настройки аутентификации редактирует только администратор.
"""
from __future__ import annotations

from sqlalchemy import select

from app.models import IntegrationSetting


SYNC_ENDPOINTS = (
    "/api/admin/integrations/zabbix/sync",
    "/api/admin/integrations/zabbix/alarms",
    "/api/admin/integrations/ad/sync",
)


def test_sync_triggers_require_admin(client, auth):
    for path in SYNC_ENDPOINTS:
        assert client.post(path, headers=auth("viewer")).status_code == 403
        assert client.post(path, headers=auth("engineer")).status_code == 403
        # анонимно — 401
        assert client.post(path).status_code == 401

    # администратору разрешено (интеграции не настроены -> status=skipped)
    for path in SYNC_ENDPOINTS:
        response = client.post(path, headers=auth("admin"))
        assert response.status_code == 200
        assert response.json().get("status") == "skipped"


def test_auth_settings_write_requires_admin(client, auth):
    payload = {"auth_mode": "local"}
    assert client.put(
        "/api/admin/integrations/auth", json=payload, headers=auth("viewer")
    ).status_code == 403
    assert client.put(
        "/api/admin/integrations/auth", json=payload, headers=auth("engineer")
    ).status_code == 403


def test_dev_header_cannot_be_enabled_in_production(client, auth, monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    response = client.put(
        "/api/admin/integrations/auth",
        json={"auth_mode": "local", "allow_dev_header": True},
        headers=auth("admin"),
    )
    assert response.status_code == 422

    # в development — разрешено (dev-удобство)
    monkeypatch.setenv("APP_ENV", "development")
    ok = client.put(
        "/api/admin/integrations/auth",
        json={"auth_mode": "local", "allow_dev_header": True},
        headers=auth("admin"),
    )
    assert ok.status_code == 200


def test_auth_settings_get_masks_bind_password(client, auth, db):
    db.merge(
        IntegrationSetting(
            key="auth",
            value={"auth_mode": "ldap", "ldap_bind_password": "s3cret-bind"},
        )
    )
    db.commit()
    response = client.get("/api/admin/integrations/auth", headers=auth("admin"))
    assert response.status_code == 200
    assert response.json()["ldap_bind_password"] == "***"
