"""Заявки на закупку картриджей (B3): номер, автомат, частичная приёмка.

Трассировка «приёмка -> единицы», роли (cancel/delete — admin), защита
переприёмки и автозакрытие.
"""
from __future__ import annotations

import re

RQ = "/api/requests"


def _model(client, auth, model="TK-R1", color="k"):
    r = client.post("/api/cart-models", json={"model": model, "color": color},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    return r.json()


def _request(client, auth, item_ids_qty, comment=None):
    body = {
        "comment": comment,
        "items": [{"cart_model_id": m, "qty": q} for m, q in item_ids_qty],
    }
    r = client.post(RQ, json=body, headers=auth("engineer"))
    assert r.status_code == 201, r.text
    return r.json()


# ---------------------------------------------------------------------------
def test_request_number_counter(client, auth):
    cm = _model(client, auth)
    r1 = _request(client, auth, [(cm["id"], 2)])
    r2 = _request(client, auth, [(cm["id"], 1)])
    assert re.fullmatch(r"ЗК-\d{4}-0001", r1["number"])
    assert re.fullmatch(r"ЗК-\d{4}-0002", r2["number"])  # сквозной счётчик
    assert r1["status"] == "draft" and r1["units_created"] == 0


def test_request_transition_flow(client, auth):
    cm = _model(client, auth, "TK-R2")
    req = _request(client, auth, [(cm["id"], 3)])
    # пустая заявка в закупку не уходит
    empty = _request(client, auth, [])
    assert client.post(f"{RQ}/{empty['id']}/transition", json={"to": "ordered"},
                       headers=auth("engineer")).status_code == 422
    # draft -> received напрямую нельзя
    assert client.post(f"{RQ}/{req['id']}/transition", json={"to": "received"},
                       headers=auth("engineer")).status_code == 422
    r = client.post(f"{RQ}/{req['id']}/transition", json={"to": "ordered"},
                    headers=auth("engineer"))
    assert r.status_code == 200 and r.json()["status"] == "ordered"
    # engineer отменить не может, admin может
    assert client.post(f"{RQ}/{req['id']}/transition", json={"to": "cancelled"},
                       headers=auth("engineer")).status_code == 403
    r = client.post(f"{RQ}/{req['id']}/transition", json={"to": "cancelled"},
                    headers=auth("admin"))
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    # из cancelled приёмка запрещена
    assert client.post(f"{RQ}/{req['id']}/receive",
                       json={"lines": [{"item_id": req["items"][0]["id"], "qty": 1}]},
                       headers=auth("engineer")).status_code == 422


def test_receive_partial_and_full(client, auth):
    cm = _model(client, auth, "TK-R3")
    req = _request(client, auth, [(cm["id"], 3)], comment="тонер на склад")
    client.post(f"{RQ}/{req['id']}/transition", json={"to": "ordered"},
                headers=auth("engineer"))
    item = req["items"][0]

    # частичная: 2 из 3 -> две единицы, заявка остаётся ordered
    r = client.post(f"{RQ}/{req['id']}/receive",
                    json={"lines": [{"item_id": item["id"], "qty": 2}]},
                    headers=auth("engineer"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "ordered"
    assert body["items"][0]["received_qty"] == 2 and body["units_created"] == 2
    names = [c["name"] for c in client.get("/api/cartridges", params={"q": "TK-R3"},
                                            headers=auth("viewer")).json()["items"]]
    assert sorted(names) == ["TK-R3 №1", "TK-R3 №2"]
    # единицы — на складе и трассируются на заявку
    for c in client.get("/api/cartridges", params={"cart_model_id": cm["id"]},
                        headers=auth("viewer")).json()["items"]:
        assert c["status"] == "in_stock"

    # переприёмка запрещена
    assert client.post(f"{RQ}/{req['id']}/receive",
                       json={"lines": [{"item_id": item["id"], "qty": 5}]},
                       headers=auth("engineer")).status_code == 422
    # позиция не из заявки
    assert client.post(f"{RQ}/{req['id']}/receive",
                       json={"lines": [{"item_id": 9999, "qty": 1}]},
                       headers=auth("engineer")).status_code == 422

    # полная: остаток 1 -> received, счётчик №3 продолжает нумерацию модели
    r = client.post(f"{RQ}/{req['id']}/receive",
                    json={"lines": [{"item_id": item["id"], "qty": 1}]},
                    headers=auth("engineer"))
    assert r.json()["status"] == "received" and r.json()["units_created"] == 3
    detail = client.get(f"{RQ}/{req['id']}", headers=auth("viewer")).json()
    assert detail["items"][0]["received_qty"] == 3
    car = client.get("/api/cartridges", params={"q": "TK-R3"}, headers=auth("viewer")).json()
    assert sorted(i["name"] for i in car["items"]) == ["TK-R3 №1", "TK-R3 №2", "TK-R3 №3"]


def test_receive_with_existing_units_naming(client, auth):
    # заявка должна продолжать нумерацию от ФАКТИЧЕСКОГО числа единиц модели
    cm = _model(client, auth, "TK-R4")
    u = client.post("/api/cartridges", json={"cart_model_id": cm["id"]},
                    headers=auth("engineer"))
    assert u.status_code == 201 and u.json()["name"] == "TK-R4 №1"
    req = _request(client, auth, [(cm["id"], 2)])
    client.post(f"{RQ}/{req['id']}/transition", json={"to": "ordered"},
                headers=auth("engineer"))
    client.post(f"{RQ}/{req['id']}/receive",
                json={"lines": [{"item_id": req["items"][0]["id"], "qty": 2}]},
                headers=auth("engineer"))
    names = sorted(c["name"] for c in client.get(
        "/api/cartridges", params={"cart_model_id": cm["id"]},
        headers=auth("viewer")).json()["items"])
    assert names == ["TK-R4 №1", "TK-R4 №2", "TK-R4 №3"]


def test_request_patch_and_rbac(client, auth):
    cm = _model(client, auth, "TK-R5")
    cm2 = _model(client, auth, "TK-R6", color="c")
    viewer = auth("viewer")
    assert client.post(RQ, json={"items": []}, headers=viewer).status_code == 403
    assert client.get(RQ, headers=viewer).status_code == 200

    req = _request(client, auth, [(cm["id"], 1)])
    # правка draft: позиции заменяются целиком, дубль модели — ошибка
    r = client.patch(f"{RQ}/{req['id']}",
                     json={"items": [{"cart_model_id": cm2["id"], "qty": 4}]},
                     headers=auth("engineer"))
    assert r.status_code == 200 and len(r.json()["items"]) == 1
    assert r.json()["items"][0]["model"] == "TK-R6" and r.json()["items"][0]["qty"] == 4
    dup = client.patch(f"{RQ}/{req['id']}",
                       json={"items": [{"cart_model_id": cm2["id"], "qty": 1},
                                       {"cart_model_id": cm2["id"], "qty": 2}]},
                       headers=auth("engineer"))
    assert dup.status_code == 422
    # после отправки в закупку правка запрещена
    client.post(f"{RQ}/{req['id']}/transition", json={"to": "ordered"},
                headers=auth("engineer"))
    assert client.patch(f"{RQ}/{req['id']}", json={"comment": "х"},
                        headers=auth("engineer")).status_code == 409


def test_request_delete_rules(client, auth):
    cm = _model(client, auth, "TK-R7")
    req = _request(client, auth, [(cm["id"], 2)])
    # engineer не удаляет
    assert client.delete(f"{RQ}/{req['id']}", headers=auth("engineer")).status_code == 403
    assert client.delete(f"{RQ}/{req['id']}", headers=auth("admin")).status_code == 204
    assert client.get(f"{RQ}/{req['id']}", headers=auth("admin")).status_code == 404

    # received с привязанными единицами — 409, пока единицы не удалены
    req2 = _request(client, auth, [(cm["id"], 1)])
    client.post(f"{RQ}/{req2['id']}/transition", json={"to": "ordered"},
                headers=auth("engineer"))
    client.post(f"{RQ}/{req2['id']}/receive",
                json={"lines": [{"item_id": req2["items"][0]["id"], "qty": 1}]},
                headers=auth("engineer"))
    assert client.delete(f"{RQ}/{req2['id']}", headers=auth("admin")).status_code == 409
    units = client.get("/api/cartridges", params={"cart_model_id": cm["id"],
                                                  "status": "in_stock"},
                       headers=auth("admin")).json()["items"]
    for u in units:
        assert client.delete(f"/api/cartridges/{u['id']}", headers=auth("admin")).status_code == 204
    assert client.delete(f"{RQ}/{req2['id']}", headers=auth("admin")).status_code == 204


def test_requests_list_filters(client, auth):
    cm = _model(client, auth, "TK-R8")
    a1 = _request(client, auth, [(cm["id"], 1)], comment="для бухгалтерии")
    _request(client, auth, [(cm["id"], 1)], comment="серверная")
    by_status = client.get(RQ, params={"status": "draft"}, headers=auth("viewer")).json()
    assert by_status["total"] == 2
    bad = client.get(RQ, params={"status": "nope"}, headers=auth("viewer"))
    assert bad.status_code == 422
    by_q = client.get(RQ, params={"q": "для бухгалтерии"}, headers=auth("viewer")).json()
    assert [r["number"] for r in by_q["items"]] == [a1["number"]]
    by_model = client.get(RQ, params={"q": "TK-R8"}, headers=auth("viewer")).json()
    assert by_model["total"] == 2  # поиск и по моделям позиций
    assert client.get(f"{RQ}/statuses", headers=auth("viewer")).json()[0]["key"] == "draft"
