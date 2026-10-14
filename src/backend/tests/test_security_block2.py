"""Регрессионные тесты Блока 2 аудита.

Проверяют:
- 2.1 неизменяемость журнала аудита (UPDATE/DELETE запрещены триггером);
- 2.3 секреты (license_key) не попадают в аудит;
- 2.4 ключ лицензии скрыт от не-админов и зашифрован в БД (pgcrypto);
- 2.6 TLS-проверка LDAP/AD включена по умолчанию.
"""
from __future__ import annotations

import os

import pytest
from sqlalchemy import text

from app.models import AuditAction, AuditLog


# ---------------------------------------------------------------------------
# 2.1 Audit append-only
# ---------------------------------------------------------------------------
def test_audit_log_blocks_update_and_delete(db):
    db.add(AuditLog(username="tester", action=AuditAction.CREATE, entity_type="ci"))
    db.commit()

    with pytest.raises(Exception):
        db.execute(text("UPDATE audit_log SET username = 'hacker'"))
    db.rollback()

    with pytest.raises(Exception):
        db.execute(text("DELETE FROM audit_log"))
    db.rollback()

    # запись осталась неизменной
    assert db.execute(text("SELECT username FROM audit_log")).scalar() == "tester"


# ---------------------------------------------------------------------------
# 2.3 Секреты не попадают в аудит
# ---------------------------------------------------------------------------
def test_audit_excludes_license_key(client, auth):
    sw = client.post(
        "/api/assets/software", json={"name": "SecretApp"}, headers=auth("engineer")
    ).json()
    lic = client.post(
        "/api/assets/licenses",
        json={
            "software_id": sw["id"],
            "license_key": "SUPER-SECRET-KEY",
            "purchase_qty": 1,
        },
        headers=auth("engineer"),
    ).json()
    client.patch(
        f"/api/assets/licenses/{lic['id']}",
        json={"license_key": "ROTATED-SECRET"},
        headers=auth("engineer"),
    )

    page = client.get(
        "/api/audit", params={"entity_type": "license"}, headers=auth("admin")
    ).json()
    blob = " ".join(str(item) for item in page["items"])
    assert "SUPER-SECRET-KEY" not in blob
    assert "ROTATED-SECRET" not in blob


# ---------------------------------------------------------------------------
# 2.4 Маскировка и шифрование ключа лицензии
# ---------------------------------------------------------------------------
def test_license_key_masked_for_non_admin(client, auth):
    sw = client.post(
        "/api/assets/software", json={"name": "MaskApp"}, headers=auth("engineer")
    ).json()
    client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "license_key": "PLAIN-KEY", "purchase_qty": 1},
        headers=auth("engineer"),
    )

    viewer = client.get("/api/assets/licenses", headers=auth("viewer")).json()
    assert viewer["items"][0]["license_key"] == "***"

    engineer = client.get("/api/assets/licenses", headers=auth("engineer")).json()
    assert engineer["items"][0]["license_key"] == "***"

    admin = client.get("/api/assets/licenses", headers=auth("admin")).json()
    assert admin["items"][0]["license_key"] == "PLAIN-KEY"


def test_license_key_sentinel_patch_keeps_real_key(client, auth):
    """R0-1 (D1): PATCH с замаскированным '***' не затирает реальный ключ."""
    sw = client.post(
        "/api/assets/software", json={"name": "SentinelApp"}, headers=auth("engineer")
    ).json()
    lic = client.post(
        "/api/assets/licenses",
        json={
            "software_id": sw["id"],
            "license_key": "REAL-SENTINEL-KEY",
            "purchase_qty": 1,
        },
        headers=auth("admin"),
    ).json()

    # инженер редактирует лицензию, отправляя маску «как есть» + др. поле
    patched = client.patch(
        f"/api/assets/licenses/{lic['id']}",
        json={"license_key": "***", "purchase_qty": 2},
        headers=auth("engineer"),
    ).json()
    assert patched["purchase_qty"] == 2
    assert patched["license_key"] == "***"  # в ответе инженеру — по-прежнему маска

    rows = client.get(
        "/api/assets/licenses",
        params={"software_id": sw["id"]},
        headers=auth("admin"),
    ).json()["items"]
    assert rows[0]["license_key"] == "REAL-SENTINEL-KEY"

    # реальное значение администратором меняется штатно
    client.patch(
        f"/api/assets/licenses/{lic['id']}",
        json={"license_key": "NEW-KEY"},
        headers=auth("admin"),
    )
    rows = client.get(
        "/api/assets/licenses",
        params={"software_id": sw["id"]},
        headers=auth("admin"),
    ).json()["items"]
    assert rows[0]["license_key"] == "NEW-KEY"


def test_license_key_encrypted_at_rest(client, auth, db):
    key = os.environ.get("DATA_ENCRYPTION_KEY")
    assert key, "тест требует DATA_ENCRYPTION_KEY"

    sw = client.post(
        "/api/assets/software", json={"name": "CryptApp"}, headers=auth("engineer")
    ).json()
    client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "license_key": "TOP-SECRET", "purchase_qty": 1},
        headers=auth("engineer"),
    )

    # сырое значение в БД — base64-шифротекст, открытого текста нет
    raw = db.execute(text("SELECT license_key FROM license")).scalar()
    assert raw and "TOP-SECRET" not in raw
    # и корректно расшифровывается ключом (pgp_sym_decrypt -> text)
    decrypted = db.execute(
        text("SELECT pgp_sym_decrypt(decode(:raw, 'base64'), :k)"),
        {"raw": raw, "k": key},
    ).scalar()
    assert decrypted == "TOP-SECRET"


# ---------------------------------------------------------------------------
# 2.6 TLS LDAP/AD
# ---------------------------------------------------------------------------
def test_ldap_tls_validation_default():
    import ssl

    from app.ldap_tls import build_tls

    assert build_tls(True).validate == ssl.CERT_REQUIRED
    assert build_tls(False).validate == ssl.CERT_NONE


def test_tls_defaults_enabled_in_settings():
    from app.integrations.ad import DEFAULT_AD_SETTINGS
    from app.security import DEFAULT_AUTH_SETTINGS

    assert DEFAULT_AUTH_SETTINGS["ldap_tls_verify"] is True
    assert DEFAULT_AD_SETTINGS["tls_verify"] is True
