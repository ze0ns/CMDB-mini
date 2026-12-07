"""Массовое заполнение поля КЕ из настроек инвентарных номеров."""
from __future__ import annotations

SET_FIELD = "/api/admin/inventory/set-field"


def _ws(client, auth):
    return next(
        t
        for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "workstation"
    )


def _srv(client, auth):
    return next(
        t
        for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "server"
    )


def _ensure_def(client, auth, type_id: int, key: str, field_type: str = "string", **extra):
    t = next(
        x
        for x in client.get("/api/ci/types", headers=auth("admin")).json()
        if x["id"] == type_id
    )
    if any(d["key"] == key for d in t["attribute_defs"]):
        return
    r = client.post(
        f"/api/ci/types/{type_id}/attributes",
        json={"key": key, "label": key, "field_type": field_type, **extra},
        headers=auth("admin"),
    )
    assert r.status_code == 201, r.text


def test_set_field_filters_and_audit(client, auth, create_ci):
    ws = _ws(client, auth)
    _ensure_def(client, auth, ws["id"], "bu_cod")
    _ensure_def(client, auth, ws["id"], "locations")
    a = create_ci("SET-A", "workstation", attributes={"locations": "к. 101"})
    b = create_ci("SET-B", "workstation", attributes={"locations": "к. 101"})
    c = create_ci("SET-C", "workstation", attributes={"locations": "к. 202"})

    r = client.post(
        SET_FIELD,
        json={
            "field": "bu_cod",
            "value": "БУ-7",
            "type_code": "workstation",
            "location": "к. 101",
        },
        headers=auth("admin"),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["matched"] == 2
    assert body["updated"] == 2
    assert body["skipped"] == 0
    assert body["failed"] == []
    assert [s["ci_id"] for s in body["sample"]] == [a["id"], b["id"]]
    assert body["dry_run"] is False

    for ci in (a, b):
        attrs = client.get(f"/api/ci/{ci['id']}", headers=auth("admin")).json()["attributes"]
        assert attrs["bu_cod"] == "БУ-7"
    attrs_c = client.get(f"/api/ci/{c['id']}", headers=auth("admin")).json()["attributes"]
    assert "bu_cod" not in attrs_c

    audit = client.get(
        "/api/audit",
        params={"entity_type": "ci", "entity_id": a["id"]},
        headers=auth("admin"),
    ).json()
    entry = next(x for x in audit["items"] if x["field_name"] == "bu_cod")
    assert entry["new_value"] == "БУ-7"
    assert entry["username"] == "admin"


def test_set_field_coercion_skips_and_dry_run(client, auth, create_ci):
    srv = _srv(client, auth)
    _ensure_def(client, auth, srv["id"], "warranty", "date")
    create_ci("COERCE-1", "server")
    create_ci("COERCE-2", "server")

    # integer + boolean приводятся к типам
    r = client.post(
        SET_FIELD,
        json={"field": "cpu", "value": "16", "name_contains": "COERCE-", "type_code": "server"},
        headers=auth("admin"),
    ).json()
    assert r["updated"] == 2
    r = client.post(
        SET_FIELD,
        json={"field": "virtual", "value": "да", "name_contains": "COERCE-", "type_code": "server"},
        headers=auth("admin"),
    ).json()
    assert r["updated"] == 2

    d = client.get("/api/ci", params={"q": "COERCE-1"}, headers=auth("admin")).json()["items"][0]
    assert d["attributes"]["cpu"] == 16
    assert d["attributes"]["virtual"] is True

    # неверное значение — failed с понятной причиной, остальные не блокируются
    bad = client.post(
        SET_FIELD,
        json={"field": "cpu", "value": "много", "name_contains": "COERCE-", "type_code": "server"},
        headers=auth("admin"),
    ).json()
    assert bad["updated"] == 0
    assert len(bad["failed"]) == 2
    assert "целое" in bad["failed"][0]["error"]

    # необязательный select: допустимое значение; недопустимое → failed
    ok = client.post(
        SET_FIELD,
        json={
            "field": "form_factor",
            "value": "laptop",
            "name_contains": "COERCE-",
            "type_code": "workstation",
        },
        headers=auth("admin"),
    ).json()
    assert ok["matched"] == 0  # это server'ы, у workstation нет совпадений по имени
    _ensure_def(client, auth, _srv(client, auth)["id"], "form_factor", "select",
                options={"values": ["tower", "laptop"]})
    sel = client.post(
        SET_FIELD,
        json={"field": "form_factor", "value": "tower", "name_contains": "COERCE-", "type_code": "server"},
        headers=auth("admin"),
    ).json()
    assert sel["updated"] == 2
    sel_bad = client.post(
        SET_FIELD,
        json={"field": "form_factor", "value": "rack", "name_contains": "COERCE-", "type_code": "server"},
        headers=auth("admin"),
    ).json()
    assert len(sel_bad["failed"]) == 2

    # дата: валидная проходит, невалидная — failed
    dt = client.post(
        SET_FIELD,
        json={"field": "warranty", "value": "2026-12-31", "name_contains": "COERCE-", "type_code": "server"},
        headers=auth("admin"),
    ).json()
    assert dt["updated"] == 2
    dt_bad = client.post(
        SET_FIELD,
        json={"field": "warranty", "value": "31.12.2026", "name_contains": "COERCE-", "type_code": "server"},
        headers=auth("admin"),
    ).json()
    assert len(dt_bad["failed"]) == 2

    # атрибут не определён у типа — skipped, без ошибки
    create_ci("COERCE-WS", "workstation")
    skipped = client.post(
        SET_FIELD,
        json={"field": "warranty", "value": "2026-01-01", "name_contains": "COERCE-WS"},
        headers=auth("admin"),
    ).json()
    assert skipped["matched"] == 1
    assert skipped["skipped"] == 1
    assert skipped["failed"] == []

    # dry_run: counts есть, записи нет
    dry = client.post(
        SET_FIELD,
        json={
            "field": "cpu",
            "value": "32",
            "name_contains": "COERCE-",
            "type_code": "server",
            "dry_run": True,
        },
        headers=auth("admin"),
    ).json()
    assert dry["dry_run"] is True
    assert dry["updated"] == 2
    still = client.get("/api/ci", params={"q": "COERCE-1"}, headers=auth("admin")).json()["items"][0]
    assert still["attributes"]["cpu"] == 16


def test_set_field_guards(client, auth, create_ci):
    ci = create_ci("SET-GUARD", "workstation")
    # инвентарные номера — только через генератор
    r = client.post(
        SET_FIELD,
        json={"field": "inv", "value": "X-1", "name_contains": "SET-GUARD"},
        headers=auth("admin"),
    )
    assert r.status_code == 422, r.text
    # пустое значение — 422 (pydantic)
    assert client.post(
        SET_FIELD,
        json={"field": "bu_cod", "value": "", "name_contains": "SET-GUARD"},
        headers=auth("admin"),
    ).status_code == 422
    # инженер не админ
    assert client.post(
        SET_FIELD,
        json={"field": "bu_cod", "value": "X", "name_contains": "SET-GUARD"},
        headers=auth("engineer"),
    ).status_code == 403
    # КЕ не тронута
    assert "bu_cod" not in (
        client.get(f"/api/ci/{ci['id']}", headers=auth("admin")).json()["attributes"] or {}
    )
