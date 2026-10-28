"""UX Этап-2: отчёты «Остатки по моделям» и «Движение за период»."""
import datetime

import pytest

CARTS = "/api/cartridges"


@pytest.fixture
def ctx(client, auth):
    """Минимальный прогон: MFP канон, модель (ресурс 1000) + совместимость."""
    types = client.get("/api/ci/types", headers=auth("admin")).json()
    mfu = next((t for t in types if t["code"] == "mfu"), None)
    if mfu is None:
        mfu = client.post("/api/ci/types", json={"code": "mfu", "name": "МФУ"},
                          headers=auth("admin")).json()
    mm = client.post("/api/mfp-models", json={"display": "TASKalfa X1"},
                     headers=auth("admin")).json()
    cm = client.post("/api/cart-models", json={"model": "TK-RPT1", "color": "k",
                                               "resource_pages": 1000},
                     headers=auth("engineer")).json()
    r = client.put(f"/api/cart-models/{cm['id']}/compat",
                   json={"mfp_model_ids": [mm["id"]]}, headers=auth("engineer"))
    assert r.status_code == 200

    def make_mfu(name: str, pages=None) -> int:
        attrs = {"model": "Taskalfa X1"}
        if pages is not None:
            attrs["pages_total"] = pages
        r = client.post("/api/ci", json={"name": name, "ci_type_id": mfu["id"],
                                         "status": "in_service", "attributes": attrs},
                        headers=auth("engineer"))
        assert r.status_code == 201, r.text
        return r.json()["id"]

    def make_unit() -> dict:
        r = client.post(CARTS, json={"cart_model_id": cm["id"]}, headers=auth("engineer"))
        assert r.status_code == 201, r.text
        return r.json()

    return {"mm": mm, "cm": cm, "make_mfu": make_mfu, "make_unit": make_unit,
            "client": client, "auth": auth}


def _tr(client, auth, cid, **body):
    return client.post(f"{CARTS}/{cid}/transition", json=body, headers=auth("engineer"))


def _patch_pages(client, auth, ci_id, pages):
    r = client.patch(f"/api/ci/{ci_id}", json={"attributes": {"model": "Taskalfa X1",
                                                              "pages_total": pages}},
                     headers=auth("engineer"))
    assert r.status_code == 200, r.text


def _scenario(ctx):
    """5 единиц: 2 на складе, 1 в работе (расход 10%), 1 на заправке
    (расход 20% снятия), 1 списана."""
    client, auth = ctx["client"], ctx["auth"]
    mfp_a = ctx["make_mfu"]("MFU-A", pages=2000)
    mfp_b = ctx["make_mfu"]("MFU-B", pages=3000)
    u1 = ctx["make_unit"]()
    u2 = ctx["make_unit"]()
    u3 = ctx["make_unit"]()
    u4 = ctx["make_unit"]()
    u5 = ctx["make_unit"]()

    r = _tr(client, auth, u3["id"], to_status="in_use", mfp_id=mfp_a)
    assert r.status_code == 200, r.text
    _patch_pages(client, auth, mfp_a, 2100)  # расход 100/1000 = 10%

    assert _tr(client, auth, u4["id"], to_status="in_use", mfp_id=mfp_b).status_code == 200
    _patch_pages(client, auth, mfp_b, 3200)  # счётчик подняли
    r = _tr(client, auth, u4["id"], to_status="service")
    assert r.status_code == 200, r.text      # расход снятия 200/1000 = 20%

    assert _tr(client, auth, u5["id"], to_status="discarded").status_code == 200
    return u1, u2, u3, u4, u5


def test_stock_report_counts(ctx):
    client, auth, cm = ctx["client"], ctx["auth"], ctx["cm"]
    _scenario(ctx)
    r = client.get(f"{CARTS}/report/stock", headers=auth("viewer"))
    assert r.status_code == 200, r.text
    row = next((x for x in r.json() if x["model"] == cm["model"]), None)
    assert row is not None
    assert row["color"] == "k" and row["resource_pages"] == 1000
    assert row["in_stock"] == 2
    assert row["in_use"] == 1
    assert row["service"] == 1
    assert row["discarded"] == 1
    assert row["stock_pages"] == 2000          # 2 единицы × ресурс 1000
    assert row["avg_used_pct"] == 15.0         # (10 + 20) / 2


def test_stock_report_empty_and_csv(ctx):
    client, auth = ctx["client"], ctx["auth"]
    r = client.get(f"{CARTS}/report/stock", headers=auth("viewer"))
    assert r.status_code == 200 and r.json() == []
    _scenario(ctx)
    csv = client.get(f"{CARTS}/report/stock", params={"format": "csv"},
                     headers=auth("viewer"))
    assert csv.status_code == 200 and "text/csv" in csv.headers["content-type"]
    lines = [ln for ln in csv.text.splitlines() if ln.strip()]
    assert lines[0].lstrip("\ufeff").startswith("Модель;Цвет")
    assert len(lines) == 2  # шапка + одна модель
    assert csv.text.rstrip().endswith("15")  # avg_used_pct в последней колонке


def test_movements_grouping_and_period(ctx):
    client, auth, cm = ctx["client"], ctx["auth"], ctx["cm"]
    _scenario(ctx)
    today = datetime.date.today()
    r = client.get(f"{CARTS}/report/movements",
                   params={"from": (today - datetime.timedelta(days=1)).isoformat(),
                           "to": (today + datetime.timedelta(days=1)).isoformat()},
                   headers=auth("viewer"))
    assert r.status_code == 200, r.text
    rows = {x["action"]: x["count"] for x in r.json() if x["model"] == cm["model"]}
    assert rows["created"] == 5
    assert rows["installed"] == 2
    assert rows["removed"] == 1
    assert rows["disposed"] == 1

    # пустой период — решений событий нет
    r2 = client.get(f"{CARTS}/report/movements",
                    params={"from": (today + datetime.timedelta(days=5)).isoformat(),
                            "to": (today + datetime.timedelta(days=6)).isoformat()},
                    headers=auth("viewer"))
    assert r2.status_code == 200 and r2.json() == []

    # from > to — 422
    r3 = client.get(f"{CARTS}/report/movements",
                    params={"from": "2026-01-10", "to": "2026-01-01"},
                    headers=auth("viewer"))
    assert r3.status_code == 422


def test_movements_csv_and_rbac(ctx):
    client, auth = ctx["client"], ctx["auth"]
    _scenario(ctx)
    csv = client.get(f"{CARTS}/report/movements", params={"format": "csv"},
                     headers=auth("viewer"))
    assert csv.status_code == 200 and "text/csv" in csv.headers["content-type"]
    assert "Событие;Модель;Количество" in csv.text
    # viewer читает отчёты, но после только на запись прав?
    r = client.get(f"{CARTS}/report/stock", params={"format": "json"},
                   headers=auth("engineer"))
    assert r.status_code == 200
