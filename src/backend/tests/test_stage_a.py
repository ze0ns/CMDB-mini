"""Этап A устранения аудита (2026-10-28): регресс-тесты на пять критичных
находок картриджного домена.

K-1 — удаление КЕ с установленным картриджем: 409-гейт (ранее молчаливое
      рассоединение через FK SET NULL).
K-2 — параллельное создание заявок: разные номера без 500 (advisory-lock).
K-3 — параллельная приёмка: переприёмка сверх заказа невозможна (FOR UPDATE).
K-4 — установка без счётчика страниц: used_pages=None, а не пожизненный
      пробег устройства.
K-5 — списание: снапшот установки сохраняется, история расхода восстановима.
"""
from __future__ import annotations

import threading

import pytest

CARTS = "/api/cartridges"
REQS = "/api/requests"


@pytest.fixture()
def env(client, auth, db):
    """mfu-тип, канон, модель с compat, МФУ-КЕ, единица на складе."""
    types = client.get("/api/ci/types", headers=auth("admin")).json()
    mfu = next((t for t in types if t["code"] == "mfu"), None)
    if mfu is None:
        mfu = client.post("/api/ci/types", json={"code": "mfu", "name": "МФУ"},
                          headers=auth("admin")).json()
    mm = client.post("/api/mfp-models", json={"display": "TASKalfa ST-A"},
                     headers=auth("admin")).json()
    cm = client.post("/api/cart-models", json={"model": "TK-ST-A", "color": "k",
                                               "resource_pages": 10000},
                     headers=auth("engineer")).json()
    assert client.put(f"/api/cart-models/{cm['id']}/compat",
                      json={"mfp_model_ids": [mm["id"]]},
                      headers=auth("engineer")).status_code == 200
    r = client.post("/api/ci", json={"name": "MFU-ST-A", "ci_type_id": mfu["id"],
                                     "status": "in_service",
                                     "attributes": {"model": "TASKalfa ST-A"}},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    ci_id = r.json()["id"]
    unit = client.post(CARTS, json={"cart_model_id": cm["id"]},
                       headers=auth("engineer")).json()
    return {"cm": cm, "unit": unit, "ci_id": ci_id, "db": db}


def _install(client, auth, env):
    r = client.post(f"{CARTS}/{env['unit']['id']}/transition",
                    json={"to_status": "in_use", "mfp_id": env["ci_id"]},
                    headers=auth("engineer"))
    assert r.status_code == 200, r.text
    return r.json()


def _set_pages(db, ci_id, value):
    from app.models import CI

    ci = db.get(CI, ci_id)
    ci.attributes = {**(ci.attributes or {}), "pages_total": value}
    db.commit()


# ---------------------------------------------------------------------------
def test_k1_ci_delete_guarded_by_installed_cartridge(client, auth, env):
    _install(client, auth, env)
    r = client.delete(f"/api/ci/{env['ci_id']}", headers=auth("admin"))
    assert r.status_code == 409
    assert "картридж" in r.json()["detail"].lower()

    # после съёма со слота — удаление честно проходит
    t = client.post(f"{CARTS}/{env['unit']['id']}/transition",
                    json={"to_status": "service"}, headers=auth("engineer"))
    assert t.status_code == 200
    assert client.delete(f"/api/ci/{env['ci_id']}",
                         headers=auth("admin")).status_code == 204


def test_k1_delete_allowed_when_cart_not_in_use(client, auth, env):
    # установленный и списанный (mfp_id уже снят) — не блокирует
    r = client.delete(f"/api/ci/{env['ci_id']}", headers=auth("admin"))
    assert r.status_code == 204


def test_k2_concurrent_request_creation_unique_numbers(client, auth, env):
    body = {"items": [{"cart_model_id": env["cm"]["id"], "qty": 1}]}
    n_threads = 6
    barrier = threading.Barrier(n_threads)
    results: list[tuple[int, object]] = []
    lock = threading.Lock()

    def worker():
        barrier.wait()
        r = client.post(REQS, json=body, headers=auth("engineer"))
        payload = r.json() if r.status_code < 500 else r.text
        with lock:
            results.append((r.status_code, payload))

    threads = [threading.Thread(target=worker) for _ in range(n_threads)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert len(results) == n_threads
    codes = [c for c, _ in results]
    assert codes == [201] * n_threads, results  # без 500 от IntegrityError
    numbers = [p["number"] for _, p in results]
    assert len(set(numbers)) == n_threads, numbers  # все номера различны


def test_k3_concurrent_receive_cannot_overreceive(client, auth, env):
    r = client.post(REQS, json={"items": [{"cart_model_id": env["cm"]["id"],
                                           "qty": 2}]},
                    headers=auth("engineer"))
    assert r.status_code == 201
    rid = r.json()["id"]
    item_id = r.json()["items"][0]["id"]
    assert client.post(f"{REQS}/{rid}/transition", json={"to": "ordered"},
                       headers=auth("engineer")).status_code == 200

    barrier = threading.Barrier(2)
    out: list[int] = []
    lock = threading.Lock()

    def worker():
        barrier.wait()
        resp = client.post(f"{REQS}/{rid}/receive",
                           json={"lines": [{"item_id": item_id, "qty": 2}]},
                           headers=auth("engineer"))
        with lock:
            out.append(resp.status_code)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    # ровно одна приёмка проходит: вторая либо 422 (заявка закрыта/перелимит),
    # но суммарно на склад встанет ровно 2 единицы (к ним + 1 из env-фикстуры)
    assert sorted(out) == [200, 422], out
    units = client.get(CARTS, params={"q": "TK-ST-A"},
                       headers=auth("viewer")).json()["total"]
    assert units == 3


def test_k4_used_pages_unknown_without_snapshot(client, auth, env, db):
    installed = _install(client, auth, env)
    assert installed["installed_counter"] is None  # счётчика ещё нет
    _set_pages(db, env["ci_id"], 50000)  # джоб B4 догнал счётчик ПОЗЖЕ
    got = client.get(f"{CARTS}/{env['unit']['id']}",
                     headers=auth("viewer")).json()
    # НЕ 50000 (пожизненный пробег устройства) — расход невёдом до перенстановки
    assert got["used_pages"] is None
    dash = client.get("/api/dashboard", headers=auth("viewer")).json()
    bad = [x for x in dash["cartridges"]["recommended"] if x["model"] == "TK-ST-A"]
    assert bad == []  # ложных рекомендаций из этого не рождается


def test_k5_discard_preserves_consumption_history(client, auth, env, db):
    _set_pages(db, env["ci_id"], 100)  # счётчик ЕЩЁ ДО установки
    installed = _install(client, auth, env)
    assert installed["installed_counter"] == 100
    _set_pages(db, env["ci_id"], 2500)
    assert client.post(f"{CARTS}/{env['unit']['id']}/transition",
                       json={"to_status": "service"},
                       headers=auth("engineer")).status_code == 200
    assert client.post(f"{CARTS}/{env['unit']['id']}/transition",
                       json={"to_status": "in_stock"},
                       headers=auth("engineer")).status_code == 200
    r = client.post(f"{CARTS}/{env['unit']['id']}/transition",
                    json={"to_status": "discarded"}, headers=auth("engineer"))
    assert r.status_code == 200
    d = r.json()
    assert d["installed_counter"] == 100  # снапшот НЕ обнулён
    assert d["last_removed_counter"] == 2500
    assert d["used_pages"] == 2400  # история расхода жива и после списания
