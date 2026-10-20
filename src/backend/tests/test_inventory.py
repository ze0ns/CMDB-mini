"""Инвентарные номера: шаблон в настройках, генерация, сквозной счётчик."""
from __future__ import annotations

SETTINGS = "/api/admin/integrations/inventory"
GENERATE = "/api/admin/inventory/generate"
PREVIEW = "/api/admin/integrations/inventory/preview"


def test_inventory_settings_roles_and_validation(client, auth):
    default = client.get(SETTINGS, headers=auth("engineer")).json()
    assert "{seq" in default["template"]  # дефолт: ИВ-{yyyy}-{seq:5}
    assert default["last_seq"] == 0

    # инженер не админ — сохранение запрещено (карточка живёт в /admin)
    assert (
        client.put(SETTINGS, json={"template": "X-{seq}"}, headers=auth("engineer")).status_code
        == 403
    )
    # шаблон без {seq} — все номера совпали бы
    assert (
        client.put(SETTINGS, json={"template": "без счётчика"}, headers=auth("admin")).status_code
        == 422
    )
    assert client.put(SETTINGS, json={"template": "ИВ-{yy}-{seq:3}"}, headers=auth("admin")).status_code == 200
    assert client.get(SETTINGS, headers=auth("admin")).json()["template"] == "ИВ-{yy}-{seq:3}"


def test_inventory_generate_sequence(client, auth, create_ci):
    assert client.put(SETTINGS, json={"template": "ИНВ-{seq:4}"}, headers=auth("admin")).status_code == 200
    cis = [create_ci(f"GEN-{i}", type_code="workstation") for i in (1, 2, 3)]

    r = client.post(GENERATE, json={"count": 2, "name_contains": "GEN-"}, headers=auth("admin"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert [a["ci_name"] for a in body["assigned"]] == ["GEN-1", "GEN-2"]
    assert [a["inventory_no"] for a in body["assigned"]] == ["ИНВ-0001", "ИНВ-0002"]
    assert body["last_seq"] == 2

    # значение легло в КЕ, атрибут появился в конструкторе типа
    detail = client.get(f"/api/ci/{cis[0]['id']}", headers=auth("viewer")).json()
    assert detail["attributes"]["inventory_no"] == "ИНВ-0001"
    ws = next(t for t in client.get("/api/ci/types", headers=auth("viewer")).json() if t["code"] == "workstation")
    assert any(d["key"] == "inventory_no" for d in ws["attribute_defs"])

    # продолжение счётчика: третий — 0003, дублей нет
    r2 = client.post(GENERATE, json={"count": 5, "name_contains": "GEN-"}, headers=auth("admin")).json()
    assert [a["inventory_no"] for a in r2["assigned"]] == ["ИНВ-0003"]
    assert client.get(SETTINGS, headers=auth("admin")).json()["last_seq"] == 3

    # dry_run показывает номер, но ничего не пишет и не двигает счётчик
    create_ci("GEN-4", type_code="workstation")
    dry = client.post(GENERATE, json={"count": 3, "dry_run": True}, headers=auth("admin"))
    assert dry.status_code == 200
    dry_body = dry.json()
    assert dry_body["assigned"][0]["ci_name"] == "GEN-4"
    assert dry_body["assigned"][0]["inventory_no"] == "ИНВ-0004"
    assert dry_body["last_seq"] == 4  # предпросмотр счётчика...
    assert client.get(SETTINGS, headers=auth("admin")).json()["last_seq"] == 3
    untouched = client.get(f"/api/ci/{dry_body['assigned'][0]['ci_id']}", headers=auth("viewer")).json()
    assert "inventory_no" not in (untouched["attributes"] or {})

    # аудит на каждую выдачу
    audit = client.get(
        "/api/audit", params={"entity_type": "ci", "entity_id": cis[1]["id"]}, headers=auth("admin")
    ).json()
    assert any(a["field_name"] == "inventory_no" for a in audit["items"])

    # инженер генерировать не может
    assert client.post(GENERATE, json={"count": 1}, headers=auth("engineer")).status_code == 403

def test_inventory_preview(client, auth):
    """P2: live-preview примера номера — тот же рендер, что и у выдачи."""
    assert client.put(SETTINGS, json={"template": "ПР-{seq:2}-{type}"}, headers=auth("admin")).status_code == 200
    ok = client.get(PREVIEW, params={"template": "ПР-{seq:2}-{type}"}, headers=auth("viewer")).json()
    assert ok["ok"] is True
    assert ok["example"] == "ПР-01-server"  # last_seq=0 → следующий 1; тип-пример
    bad = client.get(PREVIEW, params={"template": "без счётчика"}, headers=auth("admin")).json()
    assert bad["ok"] is False and "{seq}" in bad["error"]
    # preview — read-only: счётчик не двигается
    assert client.get(SETTINGS, headers=auth("admin")).json()["last_seq"] == 0
    # пустой/слишком длинный шаблон — 422 от валидации Query
    assert client.get(PREVIEW, params={"template": "x" * 200}, headers=auth("admin")).status_code == 422
