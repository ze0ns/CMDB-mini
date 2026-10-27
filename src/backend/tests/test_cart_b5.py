"""B5: витрина статусов картриджей (cart_lifecycle) + инвентарные номера
картриджей (cart_inventory) + серверный CSV-экспорт реестра.

Контур: настройка cart_lifecycle меняет подписи в meta и в CSV; отдельная
лента cart_inventory выдаёт inv_no картриджам без них (dry_run, продолжение
счётчика, фильтр модели).
"""
from __future__ import annotations

import pytest

CARTS = "/api/cartridges"
LIFECYCLE = "/api/admin/integrations/cart-lifecycle"
CART_INV = "/api/admin/integrations/cart-inventory"


@pytest.fixture()
def ctx(client, auth):
    """Канон не обязателен: модели+юниты через API (как в B2)."""
    types = client.get("/api/ci/types", headers=auth("admin")).json()
    mfu = next((t for t in types if t["code"] == "mfu"), None)
    if mfu is None:
        mfu = client.post("/api/ci/types", json={"code": "mfu", "name": "МФУ"},
                          headers=auth("admin")).json()

    def make_model(model: str, color: str = "k", resource: int = 1000) -> int:
        cm = client.post("/api/cart-models", json={
            "model": model, "color": color, "resource_pages": resource,
        }, headers=auth("engineer")).json()
        return cm["id"]

    def make_unit(cm_id: int, **kw) -> dict:
        body = {"cart_model_id": cm_id, **kw}
        r = client.post(CARTS, json=body, headers=auth("engineer"))
        assert r.status_code == 201, r.text
        return r.json()

    return {"client": client, "auth": auth,
            "make_model": make_model, "make_unit": make_unit}


def _stages(client, auth, key="in_stock", label=None, color=None, enabled=True):
    """Собрать полный набор из 4 статусов с одной поправкой."""
    cur = client.get(LIFECYCLE, headers=auth("admin")).json()["cart"]
    out = []
    for st in cur:
        item = dict(st)
        if label is not None and st["key"] == key:
            item["label"] = label
        if color is not None and st["key"] == key:
            item["color"] = color
        if st["key"] == key and enabled is False:
            item["enabled"] = False
        out.append({"key": item["key"], "label": item["label"],
                    "color": item["color"], "hex": "",
                    "enabled": item["enabled"]})
    return out


# ---------------------------------------------------------------------------
def test_cart_lifecycle_defaults_and_rbac(ctx):
    client, auth = ctx["client"], ctx["auth"]
    got = client.get(LIFECYCLE, headers=auth("viewer"))
    assert got.status_code == 200
    body = got.json()
    assert body["saved"] is False
    keys = [s["key"] for s in body["cart"]]
    assert keys == ["in_stock", "in_use", "service", "discarded"]
    assert body["cart"][0]["label"] == "На складе"
    assert body["cart"][0]["color"] == "geekblue"

    assert client.put(LIFECYCLE, json={"cart": _stages(client, auth, label="X")},
                      headers=auth("viewer")).status_code == 403
    assert client.put(LIFECYCLE, json={"cart": _stages(client, auth, label="X")},
                      headers=auth("engineer")).status_code == 403
    r = client.put(LIFECYCLE,
                   json={"cart": _stages(client, auth, key="in_stock",
                                         label="Склад ТКО", color="blue")},
                   headers=auth("admin"))
    assert r.status_code == 200, r.text
    assert r.json()["saved"] is True
    again = client.get(LIFECYCLE, headers=auth("viewer")).json()["cart"]
    assert again[0]["label"] == "Склад ТКО" and again[0]["color"] == "blue"


def test_cart_lifecycle_validates(ctx):
    client, auth = ctx["client"], ctx["auth"]
    # неизвестный ключ
    bad = [{"key": "ghost", "label": "Призрак", "color": "", "enabled": True}]
    assert client.put(LIFECYCLE, json={"cart": bad},
                      headers=auth("admin")).status_code == 422
    # пустая подпись
    assert client.put(LIFECYCLE,
                      json={"cart": _stages(client, auth, label="  ")},
                      headers=auth("admin")).status_code == 422
    # неполный набор
    full = _stages(client, auth)
    assert client.put(LIFECYCLE, json={"cart": full[:3]},
                      headers=auth("admin")).status_code == 422
    # пустой список
    assert client.put(LIFECYCLE, json={"cart": []},
                      headers=auth("admin")).status_code == 422


def test_cart_lifecycle_feeds_meta_and_export(ctx):
    client, auth = ctx["client"], ctx["auth"]
    cm = ctx["make_model"]("TK-B5A")
    ctx["make_unit"](cm, sn="=HYPERLINK")  # leading-формула — должна экранироваться
    assert client.put(LIFECYCLE,
                      json={"cart": _stages(client, auth, label="Склад ТКО")},
                      headers=auth("admin")).status_code == 200
    meta = client.get(f"{CARTS}/meta", headers=auth("viewer")).json()
    assert meta["statuses"][0]["label"] == "Склад ТКО"

    r = client.get(f"{CARTS}/export", params={"q": "TK-B5A"},
                   headers=auth("viewer"))
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    text = r.text
    assert text.startswith("\ufeff")  # BOM для русского Excel
    header = text.splitlines()[0].lstrip("\ufeff")
    assert header.startswith("Инвентарный №;Наименование;Модель;Цвет;Статус")
    body = text.splitlines()[1]
    assert "'=HYPERLINK" in body          # CSV-инъекция обезврежена
    assert "Склад ТКО" in body            # подпись из витрины
    assert "Чёрный (K)" in body           # метка цвета (зеркало фронта)
    # фильтр по статусу соблюдается
    r2 = client.get(f"{CARTS}/export", params={"status": ["discarded"]},
                    headers=auth("viewer"))
    assert len(r2.text.strip().splitlines()) == 1  # только шапка


def test_cart_inventory_settings_and_preview(ctx):
    client, auth = ctx["client"], ctx["auth"]
    got = client.get(CART_INV, headers=auth("viewer")).json()
    assert got["template"] == "КАРТ-{yyyy}-{seq:4}" and got["last_seq"] == 0
    assert client.put(CART_INV, json={"template": "КАРТ-{seq:4}"},
                      headers=auth("engineer")).status_code == 403
    assert client.put(CART_INV, json={"template": "БЕЗ-СЧЁТЧИКА"},
                      headers=auth("admin")).status_code == 422
    r = client.put(CART_INV, json={"template": "КА-{yy}-{seq:3}"},
                   headers=auth("admin"))
    assert r.status_code == 200 and r.json()["template"] == "КА-{yy}-{seq:3}"
    # preview: пример следующего номера (эндпоинт доступен всем ролям)
    prev = client.get(f"{CART_INV}/preview", params={"template": "КА-{yy}-{seq:3}"},
                      headers=auth("viewer")).json()
    assert prev["ok"] is True and prev["example"].startswith("КА-")
    bad = client.get(f"{CART_INV}/preview", params={"template": "х"},
                     headers=auth("viewer")).json()
    assert bad["ok"] is False


def test_cart_inventory_generate_dry_run_and_assign(ctx):
    client, auth = ctx["client"], ctx["auth"]
    cm = ctx["make_model"]("TK-B5G")
    cm2 = ctx["make_model"]("TK-OTHER", color="c")
    for _ in range(3):
        ctx["make_unit"](cm)
    ctx["make_unit"](cm2)
    assert client.put(CART_INV, json={"template": "КАРТ-{seq:4}"},
                      headers=auth("admin")).status_code == 200

    # dry_run: показывает, не фиксирует
    dry = client.post("/api/admin/cart-inventory/generate",
                      json={"count": 10, "dry_run": True,
                            "model_contains": "TK-B5G"},
                      headers=auth("admin")).json()
    assert len(dry["assigned"]) == 3  # фильтр по модели: 3 из 4
    assert dry["dry_run"] is True
    all_units = client.get(CARTS, headers=auth("viewer")).json()["items"]
    assert all(u["inv_no"] is None for u in all_units)  # ничего не записано
    assert client.get(CART_INV, headers=auth("viewer")).json()["last_seq"] == 0

    # боевая выдача: 2 номера
    gen = client.post("/api/admin/cart-inventory/generate",
                      json={"count": 2}, headers=auth("admin")).json()
    assert len(gen["assigned"]) == 2 and gen["last_seq"] == 2
    assert client.get(CART_INV, headers=auth("viewer")).json()["last_seq"] == 2
    with_inv = [u for u in client.get(CARTS, headers=auth("viewer")).json()["items"]
                if u["inv_no"]]
    assert len(with_inv) == 2

    # добивка: остаток получает продолжение счётчика, дублей нет
    rest = client.post("/api/admin/cart-inventory/generate",
                       json={"count": 10}, headers=auth("admin")).json()
    assert len(rest["assigned"]) == 2  # осталось 2 юнита без номера
    numbers = [a["inv_no"] for a in gen["assigned"] + rest["assigned"]]
    assert len(numbers) == len(set(numbers)) == 4
    assert client.get(CART_INV, headers=auth("viewer")).json()["last_seq"] == 4
    # повторная выдача — кандидаты кончились
    empty = client.post("/api/admin/cart-inventory/generate",
                        json={"count": 10}, headers=auth("admin")).json()
    assert empty["assigned"] == []


def test_cart_inventory_generate_rbac(ctx):
    client, auth = ctx["client"], ctx["auth"]
    for role in ("viewer", "engineer"):
        assert client.post("/api/admin/cart-inventory/generate",
                           json={"count": 1}, headers=auth(role)).status_code == 403
