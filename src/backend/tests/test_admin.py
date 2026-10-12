"""Админ-панель: пользователи, настройки интеграций, синхронизации, импорт (ТЗ 5/6.5)."""
from __future__ import annotations

from sqlalchemy import select

from app.models import IntegrationSetting, Notification, SyncRun, User

from .conftest import DEV_PASSWORD


# ---------------------------------------------------------------------------
# Пользователи
# ---------------------------------------------------------------------------
def test_users_list_admin_only(client, auth):
    assert client.get("/api/admin/users", headers=auth("engineer")).status_code == 403
    response = client.get("/api/admin/users", headers=auth("admin"))
    assert response.status_code == 200
    assert {"admin", "engineer", "helpdesk"} <= {u["username"] for u in response.json()}


def test_create_user_and_login(client, auth):
    payload = {
        "username": "newbie",
        "full_name": "Новый Инженер",
        "role": "engineer",
        "password": "password123",
    }
    created = client.post("/api/admin/users", json=payload, headers=auth("admin"))
    assert created.status_code == 201
    assert created.json()["role"] == "engineer"

    assert client.post(
        "/api/admin/users", json=payload, headers=auth("admin")
    ).status_code == 409

    assert client.post(
        "/api/auth/login",
        json={"username": "newbie", "password": "password123"},
    ).status_code == 200


def test_update_user_role_and_password(client, auth):
    user = client.post(
        "/api/admin/users",
        json={"username": "newbie2", "role": "viewer", "password": "password123"},
        headers=auth("admin"),
    ).json()

    updated = client.patch(
        f"/api/admin/users/{user['id']}",
        json={"role": "engineer", "password": "password456"},
        headers=auth("admin"),
    )
    assert updated.status_code == 200
    assert updated.json()["role"] == "engineer"

    assert client.post(
        "/api/auth/login",
        json={"username": "newbie2", "password": "password456"},
    ).status_code == 200


def test_self_lockout_protected(client, auth, db):
    admin = db.scalar(select(User).where(User.username == "admin"))
    assert client.patch(
        f"/api/admin/users/{admin.id}", json={"role": "viewer"}, headers=auth("admin")
    ).status_code == 422
    assert client.patch(
        f"/api/admin/users/{admin.id}", json={"is_active": False}, headers=auth("admin")
    ).status_code == 422
    # смена собственного пароля разрешена
    assert client.patch(
        f"/api/admin/users/{admin.id}",
        json={"password": "newadminpass"},
        headers=auth("admin"),
    ).status_code == 200


# ---------------------------------------------------------------------------
# Настройки интеграций (маскировка секретов)
# ---------------------------------------------------------------------------
def test_zabbix_settings_masking(client, auth, db):
    payload = {"url": "http://zabbix.local", "api_token": "sekret", "enabled": True}
    saved = client.put("/api/admin/integrations/zabbix", json=payload, headers=auth("admin"))
    assert saved.status_code == 200
    assert saved.json()["api_token"] == "***"

    fetched = client.get("/api/admin/integrations/zabbix", headers=auth("admin")).json()
    assert fetched["url"] == "https://zabbix.local"   # http -> https (ТЗ)
    assert fetched["api_token"] == "***"

    assert client.put(
        "/api/admin/integrations/zabbix", json=payload, headers=auth("engineer")
    ).status_code == 403

    # повторное сохранение с "***" не затирает секрет
    client.put(
        "/api/admin/integrations/zabbix",
        json={"url": "http://zabbix.local", "api_token": "***", "enabled": True},
        headers=auth("admin"),
    )
    db.expire_all()
    assert db.get(IntegrationSetting, "zabbix").value["api_token"] == "sekret"


def test_auth_settings_masking_and_mode(client, auth, db):
    saved = client.put(
        "/api/admin/integrations/auth",
        json={
            "auth_mode": "ldap",
            "ldap_server": "dc01.corp.local",
            "ldap_bind_password": "bind-secret",
        },
        headers=auth("admin"),
    )
    assert saved.status_code == 200
    assert saved.json()["ldap_bind_password"] == "***"

    assert client.put(
        "/api/admin/integrations/auth",
        json={"auth_mode": "ldap"},
        headers=auth("engineer"),
    ).status_code == 403

    assert client.put(
        "/api/admin/integrations/auth",
        json={"auth_mode": "kerberos"},
        headers=auth("admin"),
    ).status_code == 422

    db.expire_all()
    assert db.get(IntegrationSetting, "auth").value["auth_mode"] == "ldap"


# ---------------------------------------------------------------------------
# Журналы синхронизаций и уведомления
# ---------------------------------------------------------------------------
def test_sync_runs_listing(client, auth, db):
    db.add(SyncRun(kind="zabbix_hosts", status="success", processed=3, created=2, updated=1))
    db.add(SyncRun(kind="ad_workstations", status="success", processed=1, created=1))
    db.commit()

    all_runs = client.get("/api/admin/sync-runs", headers=auth()).json()
    assert all_runs["total"] == 2

    filtered = client.get(
        "/api/admin/sync-runs", params={"kind": "zabbix_hosts"}, headers=auth()
    ).json()
    assert filtered["total"] == 1
    assert filtered["items"][0]["created"] == 2


def test_notifications_and_mark_read(client, auth, db):
    note = Notification(kind="ad_stale", title="ПК PC-9 устарел", body="120 дней")
    db.add(note)
    db.commit()
    db.refresh(note)

    assert len(client.get("/api/admin/notifications", headers=auth()).json()) == 1
    assert client.post(
        f"/api/admin/notifications/{note.id}/read", headers=auth("engineer")
    ).status_code == 403

    marked = client.post(
        f"/api/admin/notifications/{note.id}/read", headers=auth("admin")
    )
    assert marked.status_code == 200
    assert marked.json()["is_read"] is True

    unread = client.get(
        "/api/admin/notifications", params={"unread_only": True}, headers=auth()
    ).json()
    assert unread == []


# ---------------------------------------------------------------------------
# Ручной импорт из CSV (ТЗ 6.5)
# ---------------------------------------------------------------------------
def test_import_ci_csv_create_then_update(client, auth):
    content = (
        "name,type_code,status,ip,os\n"
        "imp-1,server,in_service,10.9.9.1,Ubuntu\n"
        "imp-2,server,,10.9.9.2,Debian\n"
    )
    first = client.post(
        "/api/admin/import", json={"kind": "ci", "content": content}, headers=auth("admin")
    )
    assert first.status_code == 200
    assert first.json() == {
        "kind": "ci",
        "processed": 2,
        "created": 2,
        "updated": 0,
        "errors": [],
        "status": "success",
    }

    second = client.post(
        "/api/admin/import", json={"kind": "ci", "content": content}, headers=auth("admin")
    ).json()
    assert second["created"] == 0
    assert second["updated"] == 2


def test_import_ci_errors(client, auth):
    content = (
        "name,type_code,bogus\n"
        ",server,x\n"
        "bad,unknown_type,y\n"
        "ok,server,z\n"
    )
    body = client.post(
        "/api/admin/import", json={"kind": "ci", "content": content}, headers=auth("admin")
    ).json()
    assert body["processed"] == 3
    assert body["created"] == 0
    assert len(body["errors"]) == 3
    assert body["errors"][0].startswith("строка 2")
    assert body["status"] == "error"


def test_import_software_csv(client, auth):
    content = (
        "name,sw_type,vendor,version\n"
        "Office,application,Microsoft,2021\n"
        "Linux,system,,6.1\n"
    )
    body = client.post(
        "/api/admin/import",
        json={"kind": "software", "content": content},
        headers=auth("admin"),
    ).json()
    assert body["created"] == 2

    bad = client.post(
        "/api/admin/import",
        json={"kind": "software", "content": "name,sw_type\nBad,weird\n"},
        headers=auth("admin"),
    ).json()
    assert any("sw_type" in e for e in bad["errors"])


def test_import_permissions_and_kind_validation(client, auth):
    assert client.post(
        "/api/admin/import",
        json={"kind": "ci", "content": "name,type_code\nx,server\n"},
        headers=auth("engineer"),
    ).status_code == 403
    assert client.post(
        "/api/admin/import",
        json={"kind": "users", "content": "a,b\n1,2\n"},
        headers=auth("admin"),
    ).status_code == 422


def test_sample_csv_templates_are_valid(client, auth):
    """Шаблоны из docs/samples импортируются без ошибок (защита от рассинхрона)."""
    from pathlib import Path

    samples = Path(__file__).resolve().parents[1] / "docs" / "samples"
    files = {
        "ci_import_servers.csv": "ci",
        "ci_import_network_devices.csv": "ci",
        "ci_import_workstations.csv": "ci",
        "ci_import_business_services.csv": "ci",
        "software_import.csv": "software",
    }
    for filename, kind in files.items():
        content = (samples / filename).read_text(encoding="utf-8")
        body = client.post(
            "/api/admin/import",
            json={"kind": kind, "content": content},
            headers=auth("admin"),
        ).json()
        assert body["errors"] == [], f"{filename}: {body['errors']}"
        assert body["created"] > 0, filename
