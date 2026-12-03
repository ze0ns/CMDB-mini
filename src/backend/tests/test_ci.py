"""Реестр КЕ: CRUD, фильтры, карточка, типы/атрибуты, связи, граф (ТЗ 4.1/4.2/4.6)."""
from __future__ import annotations

from sqlalchemy import select

from app.models import AuditAction, AuditLog


# ---------------------------------------------------------------------------
# CRUD + валидация атрибутов
# ---------------------------------------------------------------------------
def test_create_and_get_ci(client, auth, ci_type_id):
    response = client.post(
        "/api/ci",
        json={
            "name": "srv-test-01",
            "ci_type_id": ci_type_id("server"),
            "status": "in_service",
            "attributes": {"ip": "10.1.1.1", "os": "Linux", "cpu": 8, "virtual": True},
        },
        headers=auth("engineer"),
    )
    assert response.status_code == 201
    ci = response.json()
    assert ci["name"] == "srv-test-01"
    assert ci["attributes"]["ip"] == "10.1.1.1"

    detail = client.get(f"/api/ci/{ci['id']}", headers=auth("viewer"))
    assert detail.status_code == 200
    body = detail.json()
    assert body["ci_type"]["code"] == "server"
    assert body["relationships"] == []
    assert body["software"] == []


def test_create_ci_unknown_type(client, auth):
    response = client.post(
        "/api/ci",
        json={"name": "x", "ci_type_id": 999999},
        headers=auth("engineer"),
    )
    assert response.status_code == 422


def test_create_ci_unknown_attribute(client, auth, ci_type_id):
    response = client.post(
        "/api/ci",
        json={
            "name": "bad-attr",
            "ci_type_id": ci_type_id("server"),
            "attributes": {"nonsense": "value"},
        },
        headers=auth("engineer"),
    )
    assert response.status_code == 422


def test_create_ci_wrong_attribute_types(client, auth, ci_type_id):
    base = {"name": "bad-types", "ci_type_id": ci_type_id("server")}
    assert client.post(
        "/api/ci",
        json={**base, "attributes": {"cpu": "eight"}},
        headers=auth("engineer"),
    ).status_code == 422
    assert client.post(
        "/api/ci",
        json={**base, "attributes": {"virtual": "yes"}},
        headers=auth("engineer"),
    ).status_code == 422


# ---------------------------------------------------------------------------
# Список: поиск, фильтры, пагинация
# ---------------------------------------------------------------------------
def test_list_filters(client, auth, create_ci):
    create_ci("alpha-web", "server", attributes={"ip": "10.0.0.1", "os": "Ubuntu"})
    create_ci("beta-db", "server", attributes={"ip": "10.0.0.2", "os": "RedHat"})

    assert client.get("/api/ci", params={"q": "alpha"}, headers=auth()).json()["total"] == 1
    assert client.get("/api/ci", params={"type": "server"}, headers=auth()).json()["total"] == 2
    assert client.get("/api/ci", params={"ip": "10.0.0.2"}, headers=auth()).json()["total"] == 1
    assert client.get("/api/ci", params={"os": "Ubuntu"}, headers=auth()).json()["total"] == 1
    assert client.get("/api/ci", params={"status": "in_service"}, headers=auth()).json()["total"] == 2
    assert client.get("/api/ci", params={"status": "archive"}, headers=auth()).json()["total"] == 0


def test_list_field_filter(client, auth, create_ci):
    """Фильтр по конкретному полю (страница «Этикетки КЕ»): field+value."""
    # дефы номера для server (seed их не содержит)
    sid = next(
        t["id"]
        for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "server"
    )
    types = client.get("/api/ci/types", headers=auth("admin")).json()
    have = {d["key"] for t in types if t["code"] == "server" for d in t["attribute_defs"]}
    for key, label in (("inv", "Инвентарный номер"), ("inv_no", "Инв. № (legacy)")):
        if key not in have:
            r = client.post(
                f"/api/ci/types/{sid}/attributes",
                json={"key": key, "label": label, "field_type": "string"},
                headers=auth("admin"),
            )
            assert r.status_code == 201, r.text

    create_ci("ff-a", "server", attributes={"ip": "10.9.0.1"}, description="биллинг")
    create_ci("ff-b", "server", attributes={"ip": "10.9.0.2", "inv": "ОС-777"})
    create_ci("ff-c", "server", attributes={"inv_no": "ОС-778"})

    def total(**params):
        return client.get("/api/ci", params={"q": "ff-", **params}, headers=auth()).json()["total"]

    # системные колонки: подстрока без учёта регистра
    assert total(field="name", value="FF-B") == 1
    assert total(field="description", value="биллинг") == 1
    # inv — исторические ключи (inv_no тоже)
    assert total(field="inv", value="ОС-777") == 1
    assert total(field="inv", value="ОС-778") == 1
    assert total(field="inv", value="777") == 1
    # ключ атрибута конструктора (ip)
    assert total(field="ip", value="10.9.0.2") == 1
    # частичное совпадение — обе КЕ
    assert total(field="ip", value="10.9.0") == 2
    # пустое значение / без field — фильтр не применяется
    assert total(field="ip", value="   ") == 3
    assert total(value="10.9.0") == 3
    # Несуществующий ключ атрибута — пустая выборка, без 500
    assert total(field="no_such_attr", value="x") == 0


def test_list_field_filter_status(client, auth, create_ci):
    """field=status: ключ enum, подстрока ключа, неизвестное значение → пусто."""
    create_ci("st-live", "server", status="in_service")
    create_ci("st-repair", "server", status="repair")
    create_ci("st-arch", "server", status="archive")

    def total(**params):
        return client.get("/api/ci", params={"q": "st-", **params}, headers=auth())

    r = total(field="status", value="in_service")
    assert r.json()["total"] == 1
    # подстрока ключа (регистронезависимо)
    assert total(field="status", value="REPA").json()["total"] == 1
    # не ключ статуса → пусто (не 500)
    assert total(field="status", value="в ремонте").json()["total"] == 0
    # вместе с остальными фильтрами
    both = client.get(
        "/api/ci",
        params={"q": "st-", "type": "server", "field": "status", "value": "archive"},
        headers=auth(),
    ).json()
    assert [i["name"] for i in both["items"]] == ["st-arch"]


def test_list_sort(client, auth, create_ci):
    """Серверная сортировка (P1-4): sort/order, стабильный порядок, unknown — без 500."""
    create_ci("zzsort-b")
    create_ci("zzsort-a")
    create_ci("zzsort-c")
    params = {"q": "zzsort-", "page_size": 10}

    asc = client.get("/api/ci", params={**params, "sort": "name", "order": "asc"}, headers=auth()).json()
    desc = client.get("/api/ci", params={**params, "sort": "name", "order": "desc"}, headers=auth()).json()
    assert [i["name"] for i in asc["items"]] == ["zzsort-a", "zzsort-b", "zzsort-c"]
    assert [i["name"] for i in desc["items"]] == ["zzsort-c", "zzsort-b", "zzsort-a"]

    by_status = client.get("/api/ci", params={**params, "sort": "status", "order": "asc"}, headers=auth())
    assert by_status.status_code == 200

    # неизвестное поле сортировки не должно ронять запрос
    unknown = client.get("/api/ci", params={**params, "sort": "unknown"}, headers=auth())
    assert unknown.status_code == 200
    assert unknown.json()["total"] == 3


def test_list_pagination(client, auth, create_ci):
    for i in range(5):
        create_ci(f"pg-{i}", "server")
    body = client.get(
        "/api/ci", params={"page": 2, "page_size": 2}, headers=auth()
    ).json()
    assert body["total"] == 5
    assert body["page"] == 2
    assert body["page_size"] == 2
    assert len(body["items"]) == 2


# ---------------------------------------------------------------------------
# Обновление и удаление + аудит
# ---------------------------------------------------------------------------
def test_update_ci_records_audit(client, auth, create_ci, db):
    ci = create_ci("upd-1", "server", attributes={"ip": "1.1.1.1"})
    response = client.patch(
        f"/api/ci/{ci['id']}",
        json={"status": "repair", "description": "в ремонте"},
        headers=auth("engineer"),
    )
    assert response.status_code == 200
    assert response.json()["status"] == "repair"

    logs = db.scalars(
        select(AuditLog).where(
            AuditLog.entity_type == "ci",
            AuditLog.entity_id == ci["id"],
            AuditLog.action == AuditAction.UPDATE,
        )
    ).all()
    assert "status" in {log.field_name for log in logs}
    assert all(log.username == "engineer" for log in logs)


def test_delete_ci_permissions(client, auth, create_ci):
    ci = create_ci("del-1", "server")
    assert client.delete(f"/api/ci/{ci['id']}", headers=auth("engineer")).status_code == 403
    assert client.delete(f"/api/ci/{ci['id']}", headers=auth("admin")).status_code == 204
    assert client.get(f"/api/ci/{ci['id']}", headers=auth()).status_code == 404


def test_get_missing_ci(client, auth):
    assert client.get("/api/ci/999999", headers=auth()).status_code == 404


# ---------------------------------------------------------------------------
# Типы КЕ и конструктор атрибутов (ТЗ 4.2)
# ---------------------------------------------------------------------------
def test_ci_types_list_contains_seed(client, auth):
    codes = {t["code"] for t in client.get("/api/ci/types", headers=auth()).json()}
    assert {
        "server", "network_device", "workstation",
        "software", "license", "business_service",
    } <= codes


def test_create_ci_type_admin_only(client, auth):
    payload = {"code": "printer", "name": "Принтер"}
    assert client.post("/api/ci/types", json=payload, headers=auth("engineer")).status_code == 403

    created = client.post("/api/ci/types", json=payload, headers=auth("admin"))
    assert created.status_code == 201
    assert client.post(
        "/api/ci/types", json={"code": "printer", "name": "Другой"}, headers=auth("admin")
    ).status_code == 409
    assert client.post(
        "/api/ci/types", json={"code": "Bad Code", "name": "X"}, headers=auth("admin")
    ).status_code == 422


def test_attribute_constructor(client, auth):
    ci_type = client.post(
        "/api/ci/types", json={"code": "printer", "name": "Принтер"}, headers=auth("admin")
    ).json()

    created = client.post(
        f"/api/ci/types/{ci_type['id']}/attributes",
        json={"key": "model", "label": "Модель", "field_type": "string"},
        headers=auth("admin"),
    )
    assert created.status_code == 201
    attr = created.json()

    assert client.post(
        f"/api/ci/types/{ci_type['id']}/attributes",
        json={"key": "x", "label": "X", "field_type": "weird"},
        headers=auth("admin"),
    ).status_code == 422
    assert client.post(
        "/api/ci/types/999999/attributes",
        json={"key": "y", "label": "Y"},
        headers=auth("admin"),
    ).status_code == 404

    updated = client.patch(
        f"/api/ci/attributes/{attr['id']}",
        json={"label": "Модель устройства"},
        headers=auth("admin"),
    )
    assert updated.status_code == 200
    assert updated.json()["label"] == "Модель устройства"

    types = client.get("/api/ci/types", headers=auth()).json()
    printer = next(t for t in types if t["code"] == "printer")
    assert any(a["key"] == "model" for a in printer["attribute_defs"])


# ---------------------------------------------------------------------------
# Связи
# ---------------------------------------------------------------------------
def test_relationship_lifecycle(client, auth, create_ci):
    svc = create_ci("svc-a", "business_service")
    sw = create_ci("sw-a", "software")

    created = client.post(
        f"/api/ci/{svc['id']}/relationships",
        json={"dst_ci_id": sw["id"], "rel_type": "uses"},
        headers=auth("engineer"),
    )
    assert created.status_code == 201
    rel = created.json()
    assert rel["direction"] == "out"
    assert rel["ci"]["id"] == sw["id"]

    duplicate = client.post(
        f"/api/ci/{svc['id']}/relationships",
        json={"dst_ci_id": sw["id"], "rel_type": "uses"},
        headers=auth("engineer"),
    )
    assert duplicate.status_code == 409

    self_link = client.post(
        f"/api/ci/{svc['id']}/relationships",
        json={"dst_ci_id": svc["id"], "rel_type": "uses"},
        headers=auth("engineer"),
    )
    assert self_link.status_code == 422

    bad_type = client.post(
        f"/api/ci/{svc['id']}/relationships",
        json={"dst_ci_id": sw["id"], "rel_type": "Bad Type"},
        headers=auth("engineer"),
    )
    assert bad_type.status_code == 422

    card = client.get(f"/api/ci/{svc['id']}", headers=auth()).json()
    assert any(r["rel_type"] == "uses" for r in card["relationships"])

    assert client.delete(
        f"/api/ci/relationships/{rel['id']}", headers=auth("engineer")
    ).status_code == 204
    assert client.delete(
        f"/api/ci/relationships/{rel['id']}", headers=auth("engineer")
    ).status_code == 404


# ---------------------------------------------------------------------------
# Граф топологии (ТЗ 4.6)
# ---------------------------------------------------------------------------
def test_graph_default_chain_excludes_workstations(client, auth, create_ci):
    svc = create_ci("g-svc", "business_service")
    sw = create_ci("g-sw", "software")
    srv = create_ci("g-srv", "server")
    pc = create_ci("g-pc", "workstation")  # вне критической цепочки

    client.post(
        f"/api/ci/{svc['id']}/relationships",
        json={"dst_ci_id": sw["id"], "rel_type": "uses"},
        headers=auth("engineer"),
    )
    client.post(
        f"/api/ci/{sw['id']}/relationships",
        json={"dst_ci_id": srv["id"], "rel_type": "runs_on"},
        headers=auth("engineer"),
    )

    graph = client.get("/api/ci/graph", headers=auth()).json()
    ids = {n["id"] for n in graph["nodes"]}
    assert {svc["id"], sw["id"], srv["id"]} <= ids
    assert pc["id"] not in ids
    assert any(e["rel_type"] == "runs_on" for e in graph["edges"])
    assert graph["build_ms"] >= 0


def test_graph_custom_types(client, auth, create_ci):
    pc = create_ci("g-pc2", "workstation")
    graph = client.get(
        "/api/ci/graph", params={"types": "workstation"}, headers=auth()
    ).json()
    assert pc["id"] in {n["id"] for n in graph["nodes"]}


def test_graph_status_filter(client, auth, create_ci):
    """P2-5: фильтр графа по статусам (CSV) — архивные узлы отсекаются."""
    alive = create_ci("gf-alive", "server", status="in_service")
    archived = create_ci("gf-arch", "server", status="archive")

    graph = client.get(
        "/api/ci/graph",
        params={"types": "server", "status": "in_service"},
        headers=auth(),
    ).json()
    ids = {n["id"] for n in graph["nodes"]}
    assert alive["id"] in ids
    assert archived["id"] not in ids

    # недопустимый код статуса — 422
    assert client.get(
        "/api/ci/graph", params={"status": "bogus"}, headers=auth()
    ).status_code == 422


def test_card_zabbix_web_url(client, auth, create_ci, db):
    """P2-3: карточка КЕ с zabbix_host_id отдаёт ссылку на узел в Zabbix UI."""
    from app.models import CI, IntegrationSetting

    db.add(
        IntegrationSetting(
            key="zabbix",
            value={"url": "https://zb.example.ru/zabbix", "enabled": False},
        )
    )
    db.commit()

    ci = create_ci("zb-link", "server")
    # без zabbix_host_id ссылки нет
    body = client.get(f"/api/ci/{ci['id']}", headers=auth()).json()
    assert body["zabbix_web_url"] is None

    # привязываем узел Zabbix (как это делает sync_hosts) напрямую в БД
    row = db.get(CI, ci["id"])
    row.zabbix_host_id = "10102"
    db.commit()

    body = client.get(f"/api/ci/{ci['id']}", headers=auth()).json()
    assert body["zabbix_web_url"] == (
        "https://zb.example.ru/zabbix/zabbix.php?action=host.view&hostids[]=10102"
    )

    # без настройки интеграции (url пуст) ссылки нет даже при host_id
    db.get(IntegrationSetting, "zabbix").value = {"url": "", "enabled": False}
    db.commit()
    body = client.get(f"/api/ci/{ci['id']}", headers=auth()).json()
    assert body["zabbix_web_url"] is None


# ---------------------------------------------------------------------------
# Удаление атрибута из КЕ (кнопка в карточке)
# ---------------------------------------------------------------------------

def test_delete_ci_attribute_flow(client, auth, create_ci):
    ci = create_ci("ATTRDEL-1", type_code="workstation",
                   attributes={"os": "Debian", "ip": "10.0.0.1"})
    url = f"/api/ci/{ci['id']}/attributes/os"

    # только viewer — запрещено
    assert client.delete(url, headers=auth("viewer")).status_code == 403

    assert client.delete(url, headers=auth("engineer")).status_code == 204
    detail = client.get(f"/api/ci/{ci['id']}", headers=auth("viewer")).json()
    assert "os" not in detail["attributes"]
    assert detail["attributes"]["ip"] == "10.0.0.1"  # остальные целы

    # повторное удаление — атрибута уже нет
    assert client.delete(url, headers=auth("engineer")).status_code == 404


def test_delete_ci_attribute_validation(client, auth, create_ci):
    ci = create_ci("ATTRDEL-2", type_code="workstation", attributes={"os": "AIX"})
    # некорректное имя ключа (URL-код пробела) — 422
    bad = client.delete(f"/api/ci/{ci['id']}/attributes/bad%20key", headers=auth("admin"))
    assert bad.status_code == 422
    # несуществующая КЕ — 404
    assert client.delete("/api/ci/999999/attributes/os", headers=auth("admin")).status_code == 404

    # обязательный атрибут типа защищён от удаления из КЕ
    ws = next(t for t in client.get("/api/ci/types", headers=auth("admin")).json()
              if t["code"] == "workstation")
    d = client.post(f"/api/ci/types/{ws['id']}/attributes",
                    json={"key": "req_attr", "label": "Обязательный", "required": True},
                    headers=auth("admin"))
    assert d.status_code == 201
    ci2 = create_ci("ATTRDEL-3", type_code="workstation", attributes={"req_attr": "x"})
    assert client.delete(f"/api/ci/{ci2['id']}/attributes/req_attr",
                         headers=auth("engineer")).status_code == 422

    # сняли обязательность в конструкторе — удаление разрешено
    assert client.patch(f"/api/ci/attributes/{d.json()['id']}",
                        json={"required": False}, headers=auth("admin")).status_code == 200
    assert client.delete(f"/api/ci/{ci2['id']}/attributes/req_attr",
                         headers=auth("engineer")).status_code == 204


# ---------------------------------------------------------------------------
# Глобальный фильтр «Локация» в реестре (attr locations / legacy location)
# ---------------------------------------------------------------------------

def test_ci_location_filter(client, auth, create_ci):
    ws = next(
        t for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "workstation"
    )
    if not any(d["key"] == "locations" for d in ws["attribute_defs"]):
        r = client.post(
            f"/api/ci/types/{ws['id']}/attributes",
            json={"key": "locations", "label": "Локация", "field_type": "select",
                  "options": {"values": ["Краснодар", "Астрахань"]}},
            headers=auth("admin"),
        )
        assert r.status_code == 201, r.text

    a1 = create_ci("LOC-A", type_code="workstation", attributes={"locations": "Краснодар"})
    create_ci("LOC-B", type_code="workstation", attributes={"locations": "Астрахань"})

    items = client.get("/api/ci", params={"location": "Краснодар"}, headers=auth("viewer")).json()
    assert items["total"] == 1 and items["items"][0]["id"] == a1["id"]

    # точное значение, не подстрока
    assert client.get("/api/ci", params={"location": "Краснода"},
                      headers=auth("viewer")).json()["total"] == 0
    # неизвестная локация — пусто
    assert client.get("/api/ci", params={"location": "Сочи"},
                      headers=auth("viewer")).json()["total"] == 0

    # комбинация с типом: сначала локация, потом тип
    grp = client.get("/api/ci/grouped", params={"location": "Краснодар"},
                     headers=auth("viewer")).json()
    assert grp["total"] == 1
    assert grp["groups"][0]["type_code"] == "workstation"
    combo = client.get("/api/ci", params={"location": "Краснодар", "type": "server"},
                       headers=auth("viewer")).json()
    assert combo["total"] == 0  # серверов в Краснодаре нет

    # справочник значений для options фильтра
    meta = client.get("/api/ci/meta", headers=auth("viewer")).json()
    assert {"Краснодар", "Астрахань"} <= set(meta["locations"])
