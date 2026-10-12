"""ИТ-Активы: CRUD, состав (КЕ/ПО через m2m), роли, аудит (ITAM)."""
from __future__ import annotations


def _create_asset(client, auth, **overrides):
    payload = {
        "name": "Актив-001",
        "asset_code": "INV-001",
        "category": "service",
        "description": "Тестовый актив",
        "owner": "ИТ-отдел",
        "status": "in_use",
        "cost": 123.45,
    }
    payload.update(overrides)
    response = client.post("/api/it-assets", json=payload, headers=auth("engineer"))
    assert response.status_code == 201, response.text
    return response.json()


def _create_software(client, auth, name="Windows 11", vendor="Microsoft") -> int:
    response = client.post(
        "/api/assets/software",
        json={"name": name, "vendor": vendor},
        headers=auth("engineer"),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


# ---------------------------------------------------------------------------
# CRUD + валидация
# ---------------------------------------------------------------------------
def test_create_and_get_asset(client, auth):
    asset = _create_asset(client, auth)
    detail = client.get(f"/api/it-assets/{asset['id']}", headers=auth("viewer"))
    assert detail.status_code == 200
    body = detail.json()
    assert body["name"] == "Актив-001"
    assert body["asset_code"] == "INV-001"
    assert body["category"] == "service"
    assert body["cost"] == 123.45
    assert body["cis"] == []
    assert body["software"] == []


def test_create_asset_duplicate_code(client, auth):
    _create_asset(client, auth)  # INV-001
    response = client.post(
        "/api/it-assets",
        json={"name": "Другой", "asset_code": "INV-001"},
        headers=auth("engineer"),
    )
    assert response.status_code == 409


def test_create_asset_invalid_payload(client, auth):
    # недопустимая категория (не совпадает с паттерном)
    assert (
        client.post(
            "/api/it-assets",
            json={"name": "x", "category": "Bad Category!"},
            headers=auth("engineer"),
        ).status_code
        == 422
    )
    # отрицательная стоимость
    assert (
        client.post(
            "/api/it-assets",
            json={"name": "x", "cost": -5},
            headers=auth("engineer"),
        ).status_code
        == 422
    )


def test_update_asset(client, auth):
    asset = _create_asset(client, auth)
    response = client.patch(
        f"/api/it-assets/{asset['id']}",
        json={"name": "Переименован", "status": "retired"},
        headers=auth("engineer"),
    )
    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "Переименован"
    assert body["status"] == "retired"


def test_update_asset_duplicate_code_conflict(client, auth):
    a1 = _create_asset(client, auth)  # INV-001
    a2 = _create_asset(client, auth, name="Актив-002", asset_code="INV-002")
    response = client.patch(
        f"/api/it-assets/{a2['id']}",
        json={"asset_code": "INV-001"},
        headers=auth("engineer"),
    )
    assert response.status_code == 409
    # после конфликта актив не изменился
    body = client.get(f"/api/it-assets/{a2['id']}", headers=auth()).json()
    assert body["asset_code"] == "INV-002"


def test_delete_asset_admin_only(client, auth):
    asset = _create_asset(client, auth)
    assert (
        client.delete(
            f"/api/it-assets/{asset['id']}", headers=auth("engineer")
        ).status_code
        == 403
    )
    assert (
        client.delete(
            f"/api/it-assets/{asset['id']}", headers=auth("admin")
        ).status_code
        == 204
    )
    assert (
        client.get(f"/api/it-assets/{asset['id']}", headers=auth("viewer")).status_code
        == 404
    )


def test_viewer_cannot_modify(client, auth):
    response = client.post("/api/it-assets", json={"name": "x"}, headers=auth("viewer"))
    assert response.status_code == 403


# ---------------------------------------------------------------------------
# Состав актива: КЕ и ПО
# ---------------------------------------------------------------------------
def test_attach_and_detach_ci_and_software(client, auth, create_ci):
    asset = _create_asset(client, auth)
    ci = create_ci("srv-asset-01")
    sw_id = _create_software(client, auth)

    # включить КЕ
    r = client.post(
        f"/api/it-assets/{asset['id']}/cis",
        json={"ci_id": ci["id"]},
        headers=auth("engineer"),
    )
    assert r.status_code == 201
    assert r.json()["id"] == ci["id"]

    # дубликат — 409
    assert (
        client.post(
            f"/api/it-assets/{asset['id']}/cis",
            json={"ci_id": ci["id"]},
            headers=auth("engineer"),
        ).status_code
        == 409
    )

    # включить ПО
    r = client.post(
        f"/api/it-assets/{asset['id']}/software",
        json={"software_id": sw_id},
        headers=auth("engineer"),
    )
    assert r.status_code == 201
    assert r.json()["id"] == sw_id
    assert (
        client.post(
            f"/api/it-assets/{asset['id']}/software",
            json={"software_id": sw_id},
            headers=auth("engineer"),
        ).status_code
        == 409
    )

    # карточка показывает состав
    body = client.get(f"/api/it-assets/{asset['id']}", headers=auth("viewer")).json()
    assert [c["id"] for c in body["cis"]] == [ci["id"]]
    assert [s["id"] for s in body["software"]] == [sw_id]

    # отвязать
    assert (
        client.delete(
            f"/api/it-assets/{asset['id']}/cis/{ci['id']}", headers=auth("engineer")
        ).status_code
        == 204
    )
    assert (
        client.delete(
            f"/api/it-assets/{asset['id']}/software/{sw_id}",
            headers=auth("engineer"),
        ).status_code
        == 204
    )
    body = client.get(f"/api/it-assets/{asset['id']}", headers=auth("viewer")).json()
    assert body["cis"] == [] and body["software"] == []

    # повторное отвязывание — 404
    assert (
        client.delete(
            f"/api/it-assets/{asset['id']}/cis/{ci['id']}", headers=auth("engineer")
        ).status_code
        == 404
    )


def test_attach_missing_ci_and_software(client, auth):
    asset = _create_asset(client, auth)
    assert (
        client.post(
            f"/api/it-assets/{asset['id']}/cis",
            json={"ci_id": 999999},
            headers=auth("engineer"),
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/it-assets/{asset['id']}/software",
            json={"software_id": 999999},
            headers=auth("engineer"),
        ).status_code
        == 404
    )


def test_attach_requires_exact_payload(client, auth, create_ci):
    asset = _create_asset(client, auth)
    ci = create_ci("srv-asset-02")
    # лишнее поле — extra=forbid → 422
    assert (
        client.post(
            f"/api/it-assets/{asset['id']}/cis",
            json={"ci_id": ci["id"], "extra": 1},
            headers=auth("engineer"),
        ).status_code
        == 422
    )


def test_asset_deleted_with_ci_cascade(client, auth, create_ci, db):
    """Удаление актива не удаляет КЕ и ПО, а только связь."""
    from sqlalchemy import select

    from app.models import ItAssetCI, ItAssetSoftware

    asset = _create_asset(client, auth)
    ci = create_ci("srv-asset-03")
    sw_id = _create_software(client, auth)
    client.post(
        f"/api/it-assets/{asset['id']}/cis",
        json={"ci_id": ci["id"]},
        headers=auth("engineer"),
    )
    client.post(
        f"/api/it-assets/{asset['id']}/software",
        json={"software_id": sw_id},
        headers=auth("engineer"),
    )
    assert client.delete(
        f"/api/it-assets/{asset['id']}", headers=auth("admin")
    ).status_code == 204
    # связи удалены, объекты на месте
    assert db.scalar(select(ItAssetCI).where(ItAssetCI.ci_id == ci["id"])) is None
    assert (
        db.scalar(select(ItAssetSoftware).where(ItAssetSoftware.software_id == sw_id))
        is None
    )
    assert client.get(f"/api/ci/{ci['id']}", headers=auth()).status_code == 200


# ---------------------------------------------------------------------------
# Список: поиск и фильтры
# ---------------------------------------------------------------------------
def test_list_filters_and_pagination(client, auth):
    _create_asset(client, auth, name="Сервис заказов", asset_code="INV-A1")
    _create_asset(client, auth, name="Серверный шкаф", asset_code="INV-A2")
    _create_asset(client, auth, name="Актив в архиве", asset_code="INV-A3", status="retired")

    assert client.get("/api/it-assets", params={"q": "заказов"}, headers=auth()).json()["total"] == 1
    assert client.get("/api/it-assets", params={"q": "INV-A2"}, headers=auth()).json()["total"] == 1
    assert client.get("/api/it-assets", params={"category": "service"}, headers=auth()).json()["total"] == 3
    assert client.get("/api/it-assets", params={"status": "retired"}, headers=auth()).json()["total"] == 1
    assert client.get("/api/it-assets", params={"page_size": 2}, headers=auth()).json()["total"] == 3

    # пагинация: страница 2 (по 2 на страницу) — 1 элемент
    page2 = client.get(
        "/api/it-assets", params={"page": 2, "page_size": 2}, headers=auth()
    ).json()
    assert len(page2["items"]) == 1


def test_list_sort(client, auth):
    """Серверная сортировка (P1-4): sort/order по name и cost."""
    _create_asset(client, auth, name="Актив-Б", asset_code="INV-B2")
    _create_asset(client, auth, name="Актив-А", asset_code="INV-A1")

    asc = client.get(
        "/api/it-assets", params={"sort": "name", "order": "asc", "page_size": 10}, headers=auth()
    ).json()["items"]
    desc = client.get(
        "/api/it-assets", params={"sort": "name", "order": "desc", "page_size": 10}, headers=auth()
    ).json()["items"]
    assert [i["name"] for i in asc][:2] == ["Актив-А", "Актив-Б"]
    assert [i["name"] for i in desc][:2] == ["Актив-Б", "Актив-А"]

    # числовая сортировка по стоимости
    by_cost = client.get(
        "/api/it-assets", params={"sort": "cost", "order": "desc", "page_size": 10}, headers=auth()
    ).json()["items"]
    costs = [i["cost"] for i in by_cost if i["cost"] is not None]
    assert costs == sorted(costs, reverse=True)


# ---------------------------------------------------------------------------
# Аудит
# ---------------------------------------------------------------------------
def test_audit_log_entries(client, auth):
    asset = _create_asset(client, auth)
    client.patch(
        f"/api/it-assets/{asset['id']}", json={"name": "Изменено"},
        headers=auth("engineer"),
    )
    logs = client.get(
        "/api/audit", params={"entity_type": "it_asset"}, headers=auth("admin")
    ).json()
    actions = [item["action"] for item in logs["items"]]
    assert "create" in actions and "update" in actions
    assert all(item["entity_id"] == asset["id"] for item in logs["items"])


def test_audit_mapping_entries(client, auth, create_ci):
    asset = _create_asset(client, auth)
    ci = create_ci("srv-asset-04")
    client.post(
        f"/api/it-assets/{asset['id']}/cis",
        json={"ci_id": ci["id"]},
        headers=auth("engineer"),
    )
    logs = client.get(
        "/api/audit", params={"entity_type": "it_asset"}, headers=auth("admin")
    ).json()
    actions = [item["action"] for item in logs["items"]]
    assert "mapping" in actions


# ---------------------------------------------------------------------------
# Сопоставление «узел сети Zabbix -> ИТ-Актив»
# ---------------------------------------------------------------------------
def test_zabbix_mapping_rules_crud(client, auth):
    asset = _create_asset(client, auth)

    # инженер не может управлять правилами
    assert (
        client.post(
            "/api/admin/integrations/zabbix/mappings",
            json={"pattern": "srv-*", "asset_id": asset["id"]},
            headers=auth("engineer"),
        ).status_code
        == 403
    )

    created = client.post(
        "/api/admin/integrations/zabbix/mappings",
        json={"pattern": "srv-*", "asset_id": asset["id"], "comment": "продуктовые серверы"},
        headers=auth("admin"),
    )
    assert created.status_code == 201, created.text
    mid = created.json()["id"]

    # дубликат правила — 409
    assert (
        client.post(
            "/api/admin/integrations/zabbix/mappings",
            json={"pattern": "srv-*", "asset_id": asset["id"]},
            headers=auth("admin"),
        ).status_code
        == 409
    )
    # несуществующий актив — 404
    assert (
        client.post(
            "/api/admin/integrations/zabbix/mappings",
            json={"pattern": "db-*", "asset_id": 999999},
            headers=auth("admin"),
        ).status_code
        == 404
    )

    listed = client.get(
        "/api/admin/integrations/zabbix/mappings", headers=auth("viewer")
    ).json()
    assert any(
        m["id"] == mid and m["asset_name"] == asset["name"] for m in listed
    )

    assert (
        client.delete(
            f"/api/admin/integrations/zabbix/mappings/{mid}", headers=auth("admin")
        ).status_code
        == 204
    )
    assert (
        client.delete(
            f"/api/admin/integrations/zabbix/mappings/{mid}", headers=auth("admin")
        ).status_code
        == 404
    )


def test_asset_detail_shows_zabbix_data(client, auth, db):
    """Карточка актива показывает данные узла сети и аварии High/Disaster."""
    from sqlalchemy import select

    from app.integrations import zabbix as zabbix_sync
    from app.models import (
        Alarm,
        AlarmSeverity,
        AlarmState,
        CI,
        IntegrationSetting,
    )
    from .fakes import FakeZabbix, fake_hosts

    db.merge(
        IntegrationSetting(
            key="zabbix", value={"url": "http://fake", "api_token": "t"}
        )
    )
    db.commit()
    zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))

    ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10001"))
    assert ci is not None
    asset = _create_asset(client, auth)
    assert (
        client.post(
            f"/api/it-assets/{asset['id']}/cis",
            json={"ci_id": ci.id},
            headers=auth("engineer"),
        ).status_code
        == 201
    )

    db.add(
        Alarm(
            zabbix_trigger_id="911", ci_id=ci.id,
            severity=AlarmSeverity.HIGH, state=AlarmState.PROBLEM,
            title="High CPU",
        )
    )
    db.commit()

    body = client.get(
        f"/api/it-assets/{asset['id']}", headers=auth("viewer")
    ).json()
    entry = next(c for c in body["cis"] if c["id"] == ci.id)
    z = entry["zabbix"]
    assert z is not None
    assert z["host_id"] == "10001"
    assert z["status"] == "in_service"
    assert "Linux servers" in z["groups"]
    assert z["problems"] == 1
    assert z["highest_severity"] == "high"


def test_asset_detail_zabbix_absent_for_plain_ci(client, auth, create_ci):
    """КЕ без zabbix_host_id не получает блок данных узла."""
    asset = _create_asset(client, auth)
    ci = create_ci("local-custom-host")
    client.post(
        f"/api/it-assets/{asset['id']}/cis",
        json={"ci_id": ci["id"]},
        headers=auth("engineer"),
    )
    body = client.get(
        f"/api/it-assets/{asset['id']}", headers=auth("viewer")
    ).json()
    entry = next(c for c in body["cis"] if c["id"] == ci["id"])
    assert entry["zabbix"] is None