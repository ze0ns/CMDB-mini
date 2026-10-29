"""Картриджи (B2): автомат статусов, жёсткая совместимость, слоты, счётчики.

Тестовый контур: тип mfu (создаётся при отсутствии), канон taskalfa-x1,
модель TK-S1K (K) с.compat, МФУ-КЕ с атрибутами model/pages_total.
"""
from __future__ import annotations

import pytest

CARTS = "/api/cartridges"


@pytest.fixture()
def ctx(client, auth):
    """Один прогон: mfu-тип, канон, модель, совместимость, МФУ."""
    types = client.get("/api/ci/types", headers=auth("admin")).json()
    mfu = next((t for t in types if t["code"] == "mfu"), None)
    if mfu is None:
        mfu = client.post("/api/ci/types", json={"code": "mfu", "name": "МФУ"},
                          headers=auth("admin")).json()
    mm = client.post("/api/mfp-models", json={"display": "TASKalfa X1"},
                     headers=auth("admin")).json()
    cm = client.post("/api/cart-models", json={"model": "TK-S1K", "color": "k",
                                               "resource_pages": 1000},
                     headers=auth("engineer")).json()
    assert client.put(f"/api/cart-models/{cm['id']}/compat",
                      json={"mfp_model_ids": [mm["id"]]},
                      headers=auth("engineer")).status_code == 200

    def make_mfu(name: str, model_raw: str = "Taskalfa X1", pages=None) -> int:
        attrs = {"model": model_raw}
        if pages is not None:
            attrs["pages_total"] = pages
        r = client.post("/api/ci", json={"name": name, "ci_type_id": mfu["id"],
                                         "status": "in_service", "attributes": attrs},
                        headers=auth("engineer"))
        assert r.status_code == 201, r.text
        return r.json()["id"]

    def make_unit(inv: str | None = None) -> dict:
        body = {"cart_model_id": cm["id"]}
        if inv:
            body["inv_no"] = inv
        r = client.post(CARTS, json=body, headers=auth("engineer"))
        assert r.status_code == 201, r.text
        return r.json()

    return {"mfu_type": mfu, "mm": mm, "cm": cm, "make_mfu": make_mfu,
            "make_unit": make_unit, "client": client, "auth": auth}


def _tr(client, auth, cid, **body):
    return client.post(f"{CARTS}/{cid}/transition", json=body, headers=auth("engineer"))


# ---------------------------------------------------------------------------
def test_create_auto_name_and_inv_unique(ctx):
    client, auth = ctx["client"], ctx["auth"]
    u1 = ctx["make_unit"]()
    u2 = ctx["make_unit"](inv="ИВ-001")
    assert u1["name"] == "TK-S1K №1" and u2["name"] == "TK-S1K №2"
    assert u1["status"] == "in_stock" and u1["color"] == "k"
    dup = client.post(CARTS, json={"cart_model_id": ctx["cm"]["id"], "inv_no": "ИВ-001"},
                      headers=auth("engineer"))
    assert dup.status_code == 409


def test_transition_matrix_full_cycle(ctx):
    client, auth = ctx["client"], ctx["auth"]
    mfp = ctx["make_mfu"]("MFU-CYCLE")
    c = ctx["make_unit"]()
    assert _tr(client, auth, c["id"], to_status="service").status_code == 422  # in_stock→service запрещён

    r = _tr(client, auth, c["id"], to_status="in_use", mfp_id=mfp)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "in_use" and r.json()["mfp_id"] == mfp

    # в работе нельзя списать — только снять
    assert _tr(client, auth, c["id"], to_status="discarded").status_code == 422

    assert _tr(client, auth, c["id"], to_status="service").status_code == 200
    c = client.get(f"{CARTS}/{c['id']}", headers=auth("engineer")).json()
    assert c["refill_count"] == 0
    assert _tr(client, auth, c["id"], to_status="in_stock").status_code == 200  # возврат с заправки
    c = client.get(f"{CARTS}/{c['id']}", headers=auth("engineer")).json()
    assert c["refill_count"] == 1
    assert _tr(client, auth, c["id"], to_status="discarded").status_code == 200
    assert _tr(client, auth, c["id"], to_status="in_stock").status_code == 422  # терминальный

    detail = client.get(f"{CARTS}/{c['id']}", headers=auth("viewer")).json()
    actions = [e["action"] for e in detail["events"]]  # свежайшие сверху
    assert actions[0] == "disposed"
    assert set(actions) == {"created", "installed", "removed", "refilled", "disposed"}


def test_location_filter_and_meta(ctx):
    """Локация единицы: своя колонка/фильтр реестра + options в meta."""
    client, auth, cm = ctx["client"], ctx["auth"], ctx["cm"]
    r1 = client.post(CARTS, json={"cart_model_id": cm["id"],
                                  "location": "Изобильный, склад"},
                     headers=auth("engineer"))
    assert r1.status_code == 201, r1.text
    r2 = client.post(CARTS, json={"cart_model_id": cm["id"], "location": "Астрахань"},
                     headers=auth("engineer"))
    assert r2.status_code == 201, r2.text
    meta = client.get(f"{CARTS}/meta", headers=auth("viewer")).json()
    assert "Изобильный, склад" in meta["locations"]
    assert "Астрахань" in meta["locations"]
    got = client.get(CARTS, params={"location": "Астрахань"},
                     headers=auth("viewer")).json()
    assert {x["id"] for x in got["items"]} == {r2.json()["id"]}
    # ilike-семантика фильтра: подстрока тоже находит (free-text локация)
    got2 = client.get(CARTS, params={"location": "Изобильный"},
                      headers=auth("viewer")).json()
    assert got2["total"] == 1
    # экспорт наследует фильтр локации
    csv_txt = client.get(f"{CARTS}/export", params={"location": "Астрахань"},
                         headers=auth("viewer")).text
    body_lines = [ln for ln in csv_txt.splitlines()[1:] if ln.strip()]
    assert len(body_lines) == 1 and "Астрахань" in body_lines[0]


def test_meta_exposes_allowed(ctx):
    client, auth = ctx["client"], ctx["auth"]
    meta = client.get(f"{CARTS}/meta", headers=auth("viewer")).json()
    assert meta["allowed_transitions"]["in_stock"] == ["discarded", "in_use"]
    assert meta["allowed_transitions"]["discarded"] == []
    keys = [s["key"] for s in meta["statuses"]]
    assert keys == ["in_stock", "in_use", "service", "discarded"]


def test_install_hard_checks(ctx):
    client, auth = ctx["client"], ctx["auth"]

    # неизвестная модель МФУ (нет канона/алиаса)
    mfp_unknown = ctx["make_mfu"]("MFU-UNKNOWN", model_raw="Weirdo 9000")
    c1 = ctx["make_unit"]()
    r = _tr(client, auth, c1["id"], to_status="in_use", mfp_id=mfp_unknown)
    assert r.status_code == 422 and "справочник" in r.json()["detail"]

    # КЕ не типа mfu
    srv_types = client.get("/api/ci/types", headers=auth("viewer")).json()
    ws = next(t for t in srv_types if t["code"] == "workstation")
    r = client.post("/api/ci", json={"name": "WS-1", "ci_type_id": ws["id"],
                                     "status": "in_service", "attributes": {}},
                    headers=auth("engineer"))
    ws_id = r.json()["id"]
    c2 = ctx["make_unit"]()
    r = _tr(client, auth, c2["id"], to_status="in_use", mfp_id=ws_id)
    assert r.status_code == 422 and "МФУ" in r.json()["detail"]

    # несовместимая модель картриджа
    cm2 = client.post("/api/cart-models", json={"model": "TK-NOFIT", "color": "k"},
                      headers=auth("engineer")).json()
    c3 = client.post(CARTS, json={"cart_model_id": cm2["id"]}, headers=auth("engineer")).json()
    mfp_ok = ctx["make_mfu"]("MFU-FIT")
    r = _tr(client, auth, c3["id"], to_status="in_use", mfp_id=mfp_ok)
    assert r.status_code == 422 and "несовместима" in r.json()["detail"]

    # слот занят (тот же (mfp,color)), другой слот — ок
    mfp = ctx["make_mfu"]("MFU-SLOT")
    u1 = ctx["make_unit"]()
    assert _tr(client, auth, u1["id"], to_status="in_use", mfp_id=mfp).status_code == 200
    u2 = ctx["make_unit"]()
    r = _tr(client, auth, u2["id"], to_status="in_use", mfp_id=mfp)
    assert r.status_code == 409 and "Слот" in r.json()["detail"]
    cm_m = client.post("/api/cart-models", json={"model": "TK-S1M", "color": "m"},
                       headers=auth("engineer")).json()
    assert client.put(f"/api/cart-models/{cm_m['id']}/compat",
                      json={"mfp_model_ids": [ctx["mm"]["id"]]},
                      headers=auth("engineer")).status_code == 200
    u3 = client.post(CARTS, json={"cart_model_id": cm_m["id"]}, headers=auth("engineer")).json()
    assert _tr(client, auth, u3["id"], to_status="in_use", mfp_id=mfp).status_code == 200


def test_counters_and_usage(ctx):
    client, auth = ctx["client"], ctx["auth"]
    mfp = ctx["make_mfu"]("MFU-CNT", pages=10000)
    c = ctx["make_unit"]()
    c = _tr(client, auth, c["id"], to_status="in_use", mfp_id=mfp).json()
    assert c["installed_counter"] == 10000 and c["used_pages"] == 0
    assert c["mfp_pages_total"] == 10000

    # подкрутили счётчик МФУ — расход считается относительно снапшота
    client.patch(f"/api/ci/{mfp}", json={"attributes": {"model": "Taskalfa X1",
                                                        "pages_total": 12400}},
                 headers=auth("engineer"))
    c = client.get(f"{CARTS}/{c['id']}", headers=auth("viewer")).json()
    assert c["used_pages"] == 2400

    # съём на заправку фиксирует счётчик снятия
    c = _tr(client, auth, c["id"], to_status="service",
            comment="мало краски").json()
    assert c["last_removed_counter"] == 12400

    # МФУ без счётчика — installed_counter None
    mfp2 = ctx["make_mfu"]("MFU-NOCNT")
    m2 = ctx["make_unit"]()
    r = _tr(client, auth, m2["id"], to_status="in_use", mfp_id=mfp2)
    assert r.status_code == 200 and r.json()["installed_counter"] is None


def test_install_autolocates_from_mfp(ctx):
    """UX Этап-1: install наследует площадку МФУ (locations/location),
    у МФУ без площадки пользовательская локация сохраняется."""
    client, auth, cm = ctx["client"], ctx["auth"], ctx["cm"]
    r = client.post("/api/ci", json={"name": "MFU-LOC", "ci_type_id": ctx["mfu_type"]["id"],
                                     "status": "in_service",
                                     "attributes": {"model": "Taskalfa X1",
                                                    "locations": "Краснодар, ЦОД"}},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    mfp = r.json()["id"]

    u = ctx["make_unit"]()
    assert u["location"] is None
    r = _tr(client, auth, u["id"], to_status="in_use", mfp_id=mfp)
    assert r.status_code == 200, r.text
    assert r.json()["location"] == "Краснодар, ЦОД"

    # исторический ключ location тоже подхватывается
    r = client.post("/api/ci", json={"name": "MFU-LOC2", "ci_type_id": ctx["mfu_type"]["id"],
                                     "status": "in_service",
                                     "attributes": {"model": "Taskalfa X1",
                                                    "location": "Астрахань"}},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    u2 = ctx["make_unit"]()
    assert _tr(client, auth, u2["id"], to_status="in_use",
               mfp_id=r.json()["id"]).json()["location"] == "Астрахань"

    # МФУ без площадки — не затираем пользовательскую
    mfp3 = ctx["make_mfu"]("MFU-NOLOC")
    u3 = client.post(CARTS, json={"cart_model_id": cm["id"], "location": "Склад А"},
                     headers=auth("engineer")).json()
    assert _tr(client, auth, u3["id"], to_status="in_use",
               mfp_id=mfp3).json()["location"] == "Склад А"


def test_patch_rules_and_rbac(ctx):
    client, auth = ctx["client"], ctx["auth"]
    c = ctx["make_unit"]()
    # статус через PATCH нельзя
    assert client.patch(f"{CARTS}/{c['id']}", json={"status": "in_use"},
                        headers=auth("engineer")).status_code == 422
    ok = client.patch(f"{CARTS}/{c['id']}", json={"location": "Краснодар", "sn": "SN-9"},
                      headers=auth("engineer"))
    assert ok.status_code == 200 and ok.json()["location"] == "Краснодар"

    # viewer пишет — запрещены все mutation-эндпоинты
    assert client.post(CARTS, json={"cart_model_id": ctx["cm"]["id"]},
                       headers=auth("viewer")).status_code == 403
    assert _tr(client, auth, c["id"], to_status="discarded").status_code == 200  # инженер может
    # удаление — только admin
    d2 = ctx["make_unit"]()
    assert client.delete(f"{CARTS}/{d2['id']}", headers=auth("engineer")).status_code == 403


def test_delete_rules(ctx):
    client, auth = ctx["client"], ctx["auth"]
    # свежая складская — можно
    a = ctx["make_unit"]()
    assert client.delete(f"{CARTS}/{a['id']}", headers=auth("admin")).status_code == 204
    # с переходами на складе — нельзя (история нужна)
    mfp = ctx["make_mfu"]("MFU-DEL")
    b = ctx["make_unit"]()
    _tr(client, auth, b["id"], to_status="in_use", mfp_id=mfp)
    _tr(client, auth, b["id"], to_status="service")
    assert _tr(client, auth, b["id"], to_status="in_stock").status_code == 200
    assert client.delete(f"{CARTS}/{b['id']}", headers=auth("admin")).status_code == 409
    # а списанную — можно (hard, вместе с событиями)
    assert _tr(client, auth, b["id"], to_status="discarded").status_code == 200
    assert client.delete(f"{CARTS}/{b['id']}", headers=auth("admin")).status_code == 204


def test_ci_block_and_filters(ctx):
    client, auth = ctx["client"], ctx["auth"]
    mfp = ctx["make_mfu"]("MFU-BLOCK")
    c = ctx["make_unit"](inv="ИВ-777")
    _tr(client, auth, c["id"], to_status="in_use", mfp_id=mfp)

    block = client.get(f"/api/ci/{mfp}/cartridges", headers=auth("viewer")).json()
    assert block["is_mfu"] is True
    assert len(block["current"]) == 1 and block["current"][0]["model"] == "TK-S1K"
    assert {e["action"] for e in block["recent"]} >= {"installed"}

    ws_types = client.get("/api/ci/types", headers=auth("viewer")).json()
    srv = next(t for t in ws_types if t["code"] == "server")
    r = client.post("/api/ci", json={"name": "SRV-B", "ci_type_id": srv["id"],
                                     "status": "in_service", "attributes": {}},
                    headers=auth("engineer"))
    assert client.get(f"/api/ci/{r.json()['id']}/cartridges",
                      headers=auth("viewer")).json()["is_mfu"] is False

    # фильтры реестра
    found = client.get(CARTS, params={"q": "TK-S1K"}, headers=auth("viewer")).json()
    assert found["total"] >= 1
    inst = client.get(CARTS, params={"status": "in_use", "mfp": mfp},
                      headers=auth("viewer")).json()
    assert [i["id"] for i in inst["items"]] == [c["id"]]
    none = client.get(CARTS, params={"location": "нет-такой"}, headers=auth("viewer")).json()
    assert none["total"] == 0
    bad = client.get(CARTS, params={"status": "nope"}, headers=auth("viewer"))
    assert bad.status_code == 422


def test_mfp_model_global_filter(ctx):
    """Глобальный фильтр «Модель МФУ»: видны единицы моделей, совместимых
    с выбранным каноном (по матрице), включая складские; export наследует."""
    client, auth = ctx["client"], ctx["auth"]
    mm, cm = ctx["mm"], ctx["cm"]

    # вторая модель БЕЗ совместимости с каноном + её единица
    cm2 = client.post("/api/cart-models", json={"model": "TK-OTHER", "color": "c",
                                                "resource_pages": 500},
                      headers=auth("engineer")).json()
    u_ok = ctx["make_unit"]()["id"]
    r = client.post(CARTS, json={"cart_model_id": cm2["id"]}, headers=auth("engineer"))
    assert r.status_code == 201
    u_other = r.json()["id"]
    name_ok = client.get(f"{CARTS}/{u_ok}", headers=auth("viewer")).json()["name"]
    name_other = client.get(f"{CARTS}/{u_other}", headers=auth("viewer")).json()["name"]

    # без фильтра — обе единицы видны
    all_rows = client.get(CARTS, params={"page_size": 200}, headers=auth("viewer")).json()
    ids = {x["id"] for x in all_rows["items"]}
    assert {u_ok, u_other} <= ids

    # фильтр по канону МФУ — только совместимая модель
    rows = client.get(CARTS, params={"mfp_model_id": mm["id"], "page_size": 200},
                      headers=auth("viewer")).json()
    got = {x["id"] for x in rows["items"]}
    assert u_ok in got and u_other not in got

    # несуществующий канон — пусто (не 500)
    rows = client.get(CARTS, params={"mfp_model_id": 999999}, headers=auth("viewer")).json()
    assert rows["total"] == 0

    # экспорт наследует фильтр
    r = client.get("/api/cartridges/export", params={"mfp_model_id": mm["id"]},
                   headers=auth("viewer"))
    assert r.status_code == 200 and "text/csv" in r.headers["content-type"]
    assert name_ok in r.text and name_other not in r.text
