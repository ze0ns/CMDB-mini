"""Этап B устранения аудита (2026-10-28): регресс-тесты M-1…M-4.

M-1 — sync_pages пишет pages_total через jsonb_set по свежей строке:
      параллельная правка других атрибутов КЕ больше не теряется (lost update).
M-2 — гонка двух установок в один слот: второй получает 409 (не 500).
M-3 — гонка одинаковых inv_no при оприходовании: 409 вместо 500.
M-4 — гонка двух «заведений» одного канона: 409 вместо 500.
"""
from __future__ import annotations

import threading

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.integrations import cartpages as cp
from app.integrations import zabbix as zabbix_sync
from app.models import CI, CIType, IntegrationSetting

CARTS = "/api/cartridges"


def _zabbix_on(db):
    value = {"url": "https://zbx.test", "api_token": "tok", "enabled": True,
             "sync_interval_hours": 3, "alarm_poll_seconds": 60,
             "default_type_code": "server"}
    row = db.get(IntegrationSetting, "zabbix")
    if row is None:
        db.add(IntegrationSetting(key="zabbix", value=value))
    else:
        row.value = value
    db.commit()


@pytest.fixture()
def env(client, auth, db):
    types = client.get("/api/ci/types", headers=auth("admin")).json()
    mfu = next((t for t in types if t["code"] == "mfu"), None)
    if mfu is None:
        mfu = client.post("/api/ci/types", json={"code": "mfu", "name": "МФУ"},
                          headers=auth("admin")).json()
    mm = client.post("/api/mfp-models", json={"display": "TASKalfa ST-B"},
                     headers=auth("admin")).json()
    cm = client.post("/api/cart-models", json={"model": "TK-ST-B", "color": "mono",
                                               "resource_pages": 1000},
                     headers=auth("engineer")).json()
    assert client.put(f"/api/cart-models/{cm['id']}/compat",
                      json={"mfp_model_ids": [mm["id"]]},
                      headers=auth("engineer")).status_code == 200
    r = client.post("/api/ci", json={"name": "MFU-ST-B", "ci_type_id": mfu["id"],
                                     "status": "in_service",
                                     "attributes": {"model": "TASKalfa ST-B"}},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    ci_id = r.json()["id"]

    def make_unit(**kw):
        resp = client.post(CARTS, json={"cart_model_id": cm["id"], **kw},
                           headers=auth("engineer"))
        assert resp.status_code == 201, resp.text
        return resp.json()

    return {"cm": cm, "ci_id": ci_id, "make_unit": make_unit, "mm": mm,
            "client": client, "auth": auth, "db": db}


def _pair(client, auth, paths):
    """Два POST одновременно (barrier); вернуть список status_code."""
    barrier = threading.Barrier(2)
    out: list[int] = []
    lock = threading.Lock()

    def worker(path, body):
        barrier.wait()
        resp = client.post(path, json=body, headers=auth("engineer"))
        with lock:
            out.append(resp.status_code)

    threads = [threading.Thread(target=worker, args=p) for p in paths]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    return sorted(out)


# ---------------------------------------------------------------------------
def test_m1_sync_pages_merges_jsonb_not_stale_copy(env):
    client, auth, db = env["client"], env["auth"], env["db"]
    ci_id = env["ci_id"]
    ci = db.get(CI, ci_id)
    ci.zabbix_host_id = "10001"
    db.commit()
    _zabbix_on(db)
    cp.save_settings(db, {"enabled": True, "item_name_pattern": "Page count total",
                          "interval_hours": 3})
    db.commit()

    # хук: между SELECT мфу и записью джоба — параллельная правка другого ключа
    def concurrent_edit():
        s2 = SessionLocal()
        try:
            row = s2.get(CI, ci_id)
            row.attributes = {**(row.attributes or {}), "note": "live-edit"}
            s2.commit()
        finally:
            s2.close()

    class _HookItems:
        def get(self, **kwargs):
            concurrent_edit()
            return [{"itemid": "1", "hostid": "10001",
                     "name": "Page count total", "lastvalue": "12345"}]

    class _Client:
        item = _HookItems()

    res = cp.sync_pages(db, client=_Client())
    assert res["status"] == "success" and res["updated"] == 1
    db.expire_all()
    attrs = db.get(CI, ci_id).attributes
    # было бы в stale-версии: note = None (перезапись dict'ом из старого чтения)
    assert attrs.get("note") == "live-edit", attrs
    assert attrs.get("pages_total") == 12345


def test_m2_concurrent_install_same_slot_second_409(env):
    u1 = env["make_unit"]()
    u2 = env["make_unit"]()
    codes = _pair(env["client"], env["auth"], [
        (f"{CARTS}/{u1['id']}/transition", {"to_status": "in_use",
                                            "mfp_id": env["ci_id"]}),
        (f"{CARTS}/{u2['id']}/transition", {"to_status": "in_use",
                                            "mfp_id": env["ci_id"]}),
    ])
    assert codes == [200, 409], codes  # не 500: IntegrityError переведён в 409
    page = env["client"].get(CARTS, headers=env["auth"]("viewer")).json()
    assert [x for x in page["items"] if x["status"] == "in_use"] and \
        len([x for x in page["items"] if x["status"] == "in_use"]) == 1


def test_m3_concurrent_same_inv_no_second_409(env):
    codes = _pair(env["client"], env["auth"], [
        (CARTS, {"cart_model_id": env["cm"]["id"], "inv_no": "КАРТ-ГОНКА"}),
        (CARTS, {"cart_model_id": env["cm"]["id"], "inv_no": "КАРТ-ГОНКА"}),
    ])
    assert codes == [201, 409], codes
    db = env["db"]
    from app.models import Cartridge

    n = db.scalar(select(Cartridge.id).where(
        Cartridge.inv_no == "КАРТ-ГОНКА").limit(1))
    assert n is not None


def test_m4_concurrent_same_canonical_second_409(client, auth):
    barrier = threading.Barrier(2)
    out: list[int] = []
    lock = threading.Lock()

    def worker():
        barrier.wait()
        r = client.post("/api/mfp-models", json={"display": "TASKalfa ST-RACE"},
                        headers=auth("admin"))
        with lock:
            out.append(r.status_code)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert sorted(out) == [201, 409], out
