"""ПО и лицензии: справочники, утилизация, экспирация, назначение на КЕ (ТЗ 4.5)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone


def _iso(days: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()


def _make_software(client, auth, name: str, **extra) -> dict:
    response = client.post(
        "/api/assets/software",
        json={"name": name, **extra},
        headers=auth("engineer"),
    )
    assert response.status_code == 201, response.text
    return response.json()


# ---------------------------------------------------------------------------
# Справочник ПО
# ---------------------------------------------------------------------------
def test_software_crud_and_permissions(client, auth):
    sw = _make_software(
        client, auth, "MS Office",
        vendor="Microsoft", sw_type="application", version="2021",
    )
    assert sw["name"] == "MS Office"

    page = client.get("/api/assets/software", params={"q": "office"}, headers=auth()).json()
    assert page["total"] == 1

    updated = client.patch(
        f"/api/assets/software/{sw['id']}",
        json={"version": "2024"},
        headers=auth("engineer"),
    )
    assert updated.status_code == 200
    assert updated.json()["version"] == "2024"

    assert client.delete(
        f"/api/assets/software/{sw['id']}", headers=auth("engineer")
    ).status_code == 403
    assert client.delete(
        f"/api/assets/software/{sw['id']}", headers=auth("admin")
    ).status_code == 204


# ---------------------------------------------------------------------------
# Лицензии и утилизация
# ---------------------------------------------------------------------------
def test_license_utilization_and_assignment(client, auth, create_ci):
    sw = _make_software(client, auth, "AppX")
    licence = client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "purchase_qty": 2, "license_type": "pool"},
        headers=auth("engineer"),
    ).json()
    assert licence["purchase_qty"] == 2
    assert licence["assigned"] == 0
    assert licence["available"] == 2

    ci = create_ci("lic-ci", "server")
    assigned = client.post(
        f"/api/assets/ci/{ci['id']}/software",
        json={"software_id": sw["id"], "license_id": licence["id"]},
        headers=auth("engineer"),
    )
    assert assigned.status_code == 201
    assert assigned.json()["license_id"] == licence["id"]

    duplicate = client.post(
        f"/api/assets/ci/{ci['id']}/software",
        json={"software_id": sw["id"]},
        headers=auth("engineer"),
    )
    assert duplicate.status_code == 409

    page = client.get("/api/assets/licenses", headers=auth()).json()
    assert page["items"][0]["assigned"] == 1
    assert page["items"][0]["available"] == 1

    assert client.delete(
        f"/api/assets/ci/{ci['id']}/software/{sw['id']}", headers=auth("engineer")
    ).status_code == 204
    assert client.delete(
        f"/api/assets/ci/{ci['id']}/software/{sw['id']}", headers=auth("engineer")
    ).status_code == 404


def test_assign_software_wrong_license(client, auth, create_ci):
    sw1 = _make_software(client, auth, "Sw1")
    sw2 = _make_software(client, auth, "Sw2")
    licence = client.post(
        "/api/assets/licenses",
        json={"software_id": sw1["id"], "purchase_qty": 1},
        headers=auth("engineer"),
    ).json()
    ci = create_ci("wrong-lic-ci", "server")
    response = client.post(
        f"/api/assets/ci/{ci['id']}/software",
        json={"software_id": sw2["id"], "license_id": licence["id"]},
        headers=auth("engineer"),
    )
    assert response.status_code == 422


def test_card_lists_installed_software(client, auth, create_ci):
    sw = _make_software(client, auth, "CardApp", version="1.0")
    licence = client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "purchase_qty": 1, "expires_at": _iso(20)},
        headers=auth("engineer"),
    ).json()
    ci = create_ci("card-soft-ci", "server")
    client.post(
        f"/api/assets/ci/{ci['id']}/software",
        json={"software_id": sw["id"], "license_id": licence["id"]},
        headers=auth("engineer"),
    )
    card = client.get(f"/api/ci/{ci['id']}", headers=auth()).json()
    assert len(card["software"]) == 1
    assert card["software"][0]["name"] == "CardApp"
    assert card["software"][0]["license_id"] == licence["id"]
    assert card["software"][0]["license_expires_at"] is not None


# ---------------------------------------------------------------------------
# Проблемные лицензии (ТЗ 4.5 / 6.1)
# ---------------------------------------------------------------------------
def test_license_alerts_deficit_and_expiring(client, auth, create_ci):
    sw = _make_software(client, auth, "AlertApp")
    client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "purchase_qty": 1, "expires_at": _iso(10)},
        headers=auth("engineer"),
    )
    for name in ("alert-ci-1", "alert-ci-2"):
        ci = create_ci(name, "server")
        client.post(
            f"/api/assets/ci/{ci['id']}/software",
            json={"software_id": sw["id"]},
            headers=auth("engineer"),
        )

    alerts = client.get("/api/assets/licenses/alerts", headers=auth()).json()
    assert alerts["warning_days"] == 30
    assert any(d["software"] == "AlertApp" and d["shortage"] == 1 for d in alerts["deficit"])
    assert any(e["software"] == "AlertApp" for e in alerts["expiring"])


def test_licenses_expiring_filter(client, auth):
    sw1 = _make_software(client, auth, "NearlyExpired")
    sw2 = _make_software(client, auth, "LongTerm")
    client.post(
        "/api/assets/licenses",
        json={"software_id": sw1["id"], "purchase_qty": 1, "expires_at": _iso(10)},
        headers=auth("engineer"),
    )
    client.post(
        "/api/assets/licenses",
        json={"software_id": sw2["id"], "purchase_qty": 1, "expires_at": _iso(100)},
        headers=auth("engineer"),
    )
    page = client.get(
        "/api/assets/licenses", params={"expiring_days": 30}, headers=auth()
    ).json()
    assert page["total"] == 1
    assert page["items"][0]["software_id"] == sw1["id"]


def test_delete_license_admin_only(client, auth):
    sw = _make_software(client, auth, "LicDel")
    licence = client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "purchase_qty": 1},
        headers=auth("engineer"),
    ).json()
    assert client.delete(
        f"/api/assets/licenses/{licence['id']}", headers=auth("engineer")
    ).status_code == 403
    assert client.delete(
        f"/api/assets/licenses/{licence['id']}", headers=auth("admin")
    ).status_code == 204
