"""B4: счётчик страниц печати МФУ из Zabbix (sync_pages, настройки, дашборд)."""
from __future__ import annotations

from sqlalchemy import select

from app.integrations import cartpages as cp
from app.models import (
    Alarm,
    AlarmSeverity,
    AlarmState,
    CartCompat,
    CartModel,
    Cartridge,
    CartridgeColor,
    CartridgeStatus,
    CI,
    CIStatus,
    CIType,
    IntegrationSetting,
    MfpModel,
    PurchaseRequest,
    PurchaseRequestItem,
    PurchaseRequestStatus,
    SyncRun,
)
from .fakes import FakeZabbix, fake_items


def _zabbix_on(db):
    value = {
        "url": "https://zbx.test", "api_token": "tok", "enabled": True,
        "sync_interval_hours": 3, "alarm_poll_seconds": 60,
        "default_type_code": "server",
    }
    row = db.get(IntegrationSetting, "zabbix")
    if row is None:
        db.add(IntegrationSetting(key="zabbix", value=value))
    else:
        row.value = value
    db.commit()


def _cart(db, enabled=True, pattern="Page count total"):
    cp.save_settings(db, {"enabled": enabled, "item_name_pattern": pattern,
                          "interval_hours": 3})
    db.commit()


def _mfu(db, name, model_raw="TASKalfa X1", host=None, pages=None):
    t = db.scalar(select(CIType).where(CIType.code == "mfu"))
    if t is None:
        t = CIType(code="mfu", name="МФУ")
        db.add(t)
        db.flush()
    attrs = {"model": model_raw}
    if pages is not None:
        attrs["pages_total"] = pages
    ci = CI(name=name, ci_type_id=t.id, status=CIStatus.IN_SERVICE,
            attributes=attrs, zabbix_host_id=host)
    db.add(ci)
    db.commit()
    return ci


# ---------------------------------------------------------------------------
def test_sync_pages_skips_when_disabled_or_unconfigured(client, auth, db):
    _cart(db, enabled=False)
    assert cp.sync_pages(db, client=FakeZabbix([], [], items=fake_items()))[
        "status"] == "skipped"
    _cart(db, enabled=True)
    assert cp.sync_pages(db, client=FakeZabbix([], [], items=fake_items()))[
        "status"] == "skipped"          # zabbix url/token не заданы
    # skipped-прогоны не плодят SyncRun
    runs = db.scalars(select(SyncRun).where(SyncRun.kind == "cart_pages")).all()
    assert runs == []


def test_sync_pages_updates_mfu_attributes(client, auth, db):
    _zabbix_on(db)
    _cart(db)
    c1 = _mfu(db, "MFU-EXACT", host="10001")   # exact «Page count total»
    c2 = _mfu(db, "MFU-SUBSTR", host="10002")  # substring-фолбэк
    c3 = _mfu(db, "MFU-BADVAL", host="10004")  # lastvalue «n/a» -> пропуск
    c4 = _mfu(db, "MFU-NOITEM", host="10009")  # нет item у хоста

    res = cp.sync_pages(db, client=FakeZabbix([], [], items=fake_items()))
    assert res["status"] == "success" and res["updated"] == 2
    db.expire_all()
    assert db.get(CI, c1.id).attributes["pages_total"] == 12345
    assert db.get(CI, c2.id).attributes["pages_total"] == 777
    assert "pages_total" not in (db.get(CI, c3.id).attributes or {})
    assert "pages_total" not in (db.get(CI, c4.id).attributes or {})
    run = db.scalar(select(SyncRun).where(SyncRun.kind == "cart_pages"))
    assert run.status == "success" and run.updated == 2


def test_sync_pages_idempotent_no_touch(client, auth, db):
    _zabbix_on(db)
    _cart(db)
    c1 = _mfu(db, "MFU-IDEMP", host="10001")
    fake = FakeZabbix([], [], items=fake_items())
    cp.sync_pages(db, client=fake)
    db.expire_all()
    first = dict(db.get(CI, c1.id).attributes)
    cp.sync_pages(db, client=fake)  # то же значение — не переписываем JSONB
    db.expire_all()
    assert db.get(CI, c1.id).attributes == first


def test_cart_pages_settings_rbac(client, auth):
    got = client.get("/api/admin/integrations/cart-pages", headers=auth("viewer"))
    assert got.status_code == 200
    body = got.json()
    assert body["item_name_pattern"] == "Page count total" and body["enabled"] is False
    assert client.put("/api/admin/integrations/cart-pages",
                      json={"enabled": True, "item_name_pattern": "Page count",
                            "interval_hours": 4},
                      headers=auth("engineer")).status_code == 403
    r = client.put("/api/admin/integrations/cart-pages",
                   json={"enabled": True, "item_name_pattern": "Page count",
                         "interval_hours": 4},
                   headers=auth("admin"))
    assert r.status_code == 200
    assert client.get("/api/admin/integrations/cart-pages",
                      headers=auth("viewer")).json()["item_name_pattern"] == "Page count"
    assert client.put("/api/admin/integrations/cart-pages",
                      json={"enabled": True, "item_name_pattern": "x",
                            "interval_hours": 0},
                      headers=auth("admin")).status_code == 422


def test_sync_trigger_admin_only(client, auth):
    assert client.post("/api/admin/integrations/cart-pages/sync",
                       headers=auth("engineer")).status_code == 403
    # admin: без настроенного cart_pages -> skipped без обращения к сети
    r = client.post("/api/admin/integrations/cart-pages/sync", headers=auth("admin"))
    assert r.status_code == 200 and r.json()["status"] == "skipped"


def test_dashboard_cartridge_block(client, auth, db):
    _mfu(db, "MFU-DASH", model_raw="TASKalfa X1", host=None, pages=950)
    mm = MfpModel(canonical="taskalfa-x1", display="TASKalfa X1", aliases={})
    db.add(mm)
    db.flush()
    model = CartModel(model="TK-D1", color=CartridgeColor.K, resource_pages=1000,
                      active=True, mfp_models=[mm])
    db.add(model)
    db.flush()
    mfu = db.scalar(select(CI).where(CI.name == "MFU-DASH"))
    in_stock = Cartridge(cart_model_id=model.id, color=CartridgeColor.K,
                         name="TK-D1 №1", status=CartridgeStatus.IN_STOCK)
    used = Cartridge(cart_model_id=model.id, color=CartridgeColor.K,
                     name="TK-D1 №2", status=CartridgeStatus.IN_USE,
                     mfp_id=mfu.id, installed_counter=50)
    db.add_all([in_stock, used])
    req = PurchaseRequest(number="ЗК-2026-0501", status=PurchaseRequestStatus.DRAFT)
    req.items.append(PurchaseRequestItem(cart_model_id=model.id, qty=5))
    db.add(req)
    # тонер-авария на мфу без картриджа в слоте — второй источник рекомендации
    mfu2 = _mfu(db, "MFU-DASH2", model_raw=" TASKalfa X1")
    db.add(Alarm(zabbix_trigger_id="t1", ci_id=mfu2.id, severity=AlarmSeverity.HIGH,
                 state=AlarmState.PROBLEM, title="Low toner on device"))
    db.commit()

    dash = client.get("/api/dashboard", headers=auth("viewer")).json()
    carts = dash["cartridges"]
    assert carts["by_status"]["in_stock"] == 1 and carts["by_status"]["in_use"] == 1
    assert carts["requests"]["draft"] == 1
    models = {r["model"] for r in carts["recommended"]}
    assert "TK-D1" in models
    reasons = [r["reason"] for r in carts["recommended"] if r["model"] == "TK-D1"]
    assert any("90%" in x for x in reasons), reasons
    assert any("toner" in x.lower() for x in reasons), reasons
