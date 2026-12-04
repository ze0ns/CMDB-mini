"""Массовая очистка поля в реестре КЕ: POST /api/ci/bulk-clear."""
from __future__ import annotations


def _ws_type(client, auth):
    return next(
        t
        for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "workstation"
    )


def _ensure_def(client, auth, type_id: int, key: str, *, required: bool = False) -> None:
    """Добавить атрибут в тип, если его ещё нет (валидатор КЕ не любит чужие ключи)."""
    t = next(
        x
        for x in client.get("/api/ci/types", headers=auth("admin")).json()
        if x["id"] == type_id
    )
    if any(d["key"] == key for d in t["attribute_defs"]):
        return
    r = client.post(
        f"/api/ci/types/{type_id}/attributes",
        json={
            "key": key,
            "label": key.replace("_", " ").title(),
            "field_type": "string",
            "required": required,
        },
        headers=auth("admin"),
    )
    assert r.status_code == 201, r.text


def test_bulk_clear_managed_by_and_description(client, auth, create_ci):
    a = create_ci("CLEAR-A", "workstation")
    b = create_ci("CLEAR-B", "workstation")
    r = client.patch(
        f"/api/ci/{a['id']}",
        json={"managed_by": "Иванов И. И.", "description": "старое описание"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200, r.text

    # одно и то же значение дважды в списке — дубликат игнорируется
    r = client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [a["id"], b["id"], a["id"]], "field": "managed_by"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["updated"] == 1
    assert body["skipped"] == 1  # у B уже пусто
    assert body["failed"] == []

    detail = client.get(f"/api/ci/{a['id']}", headers=auth("engineer")).json()
    assert detail["managed_by"] is None
    assert any(
        h["field_name"] == "managed_by" and h["username"] == "engineer"
        for h in detail["history"]
    )

    r = client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [a["id"]], "field": "description"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200
    assert r.json()["updated"] == 1
    assert client.get(f"/api/ci/{a['id']}", headers=auth("engineer")).json()["description"] is None


def test_bulk_clear_inv_removes_all_keys(client, auth, create_ci):
    ws = _ws_type(client, auth)
    _ensure_def(client, auth, ws["id"], "inv")
    _ensure_def(client, auth, ws["id"], "inv_no")
    ci = create_ci(
        "CLEAR-INV", "workstation", attributes={"inv": "INV-1", "inv_no": "OLD-1"}
    )

    r = client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [ci["id"]], "field": "inv"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200, r.text
    assert r.json()["updated"] == 1

    attrs = client.get(f"/api/ci/{ci['id']}", headers=auth("engineer")).json()["attributes"]
    assert "inv" not in attrs and "inv_no" not in attrs


def test_bulk_clear_location_removes_both_keys(client, auth, create_ci):
    ws = _ws_type(client, auth)
    _ensure_def(client, auth, ws["id"], "location")
    _ensure_def(client, auth, ws["id"], "locations")
    ci = create_ci(
        "CLEAR-LOC", "workstation", attributes={"location": "к. 1", "locations": "к. 1"}
    )

    r = client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [ci["id"]], "field": "location"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200, r.text
    assert r.json()["updated"] == 1

    attrs = client.get(f"/api/ci/{ci['id']}", headers=auth("engineer")).json()["attributes"]
    assert "location" not in attrs and "locations" not in attrs


def test_bulk_clear_required_attribute_fails_not_blocks(client, auth, create_ci):
    ws = _ws_type(client, auth)
    _ensure_def(client, auth, ws["id"], "mandatory", required=True)
    _ensure_def(client, auth, ws["id"], "optional")
    a = create_ci(
        "CLEAR-REQ-A", "workstation", attributes={"mandatory": "m", "optional": "o"}
    )
    b = create_ci("CLEAR-REQ-B", "workstation", attributes={"optional": "o"})

    r = client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [a["id"], b["id"]], "field": "attr:mandatory"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["updated"] == 0
    assert body["skipped"] == 1  # у B атрибута нет
    assert len(body["failed"]) == 1
    assert body["failed"][0]["ci_id"] == a["id"]
    assert "обязателен" in body["failed"][0]["error"]

    # объект не изменён
    assert (
        client.get(f"/api/ci/{a['id']}", headers=auth("engineer")).json()["attributes"][
            "mandatory"
        ]
        == "m"
    )

    # необязательный атрибут чистится тем же способом
    r = client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [a["id"]], "field": "attr:optional"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200
    assert r.json()["updated"] == 1
    assert "optional" not in client.get(
        f"/api/ci/{a['id']}", headers=auth("engineer")
    ).json()["attributes"]


def test_bulk_clear_validation_and_roles(client, auth, create_ci):
    ci = create_ci("CLEAR-VAL", "workstation")

    # пустой набор — 422 (Pydantic)
    assert client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [], "field": "managed_by"},
        headers=auth("engineer"),
    ).status_code == 422
    # неизвестное поле (status/name очищать нельзя) — 422
    assert client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [ci["id"]], "field": "status"},
        headers=auth("engineer"),
    ).status_code == 422
    # несуществующая КЕ — не ошибка запроса, а failed
    body = client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [999999], "field": "managed_by"},
        headers=auth("engineer"),
    ).json()
    assert body["failed"][0]["error"] == "КЕ не найдена"

    # зритель не может менять
    assert client.post(
        "/api/ci/bulk-clear",
        json={"ci_ids": [ci["id"]], "field": "managed_by"},
        headers=auth("viewer"),
    ).status_code == 403
