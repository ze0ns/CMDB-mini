"""Счётчик напечатанных страниц МФУ из Zabbix (B4).

Настройка ``cart_pages`` (integration_setting): имя Zabbix-item'а счётчика
(дефолт «Page count total») и период. Раз в цикл по каждому МФУ с
``zabbix_host_id`` забираем lastvalue item'а и пишем в атрибуты КЕ:
``pages_total`` / ``pages_synced_at`` — на них строится расход картриджей
(B2: installed_counter) и рекомендации закупок (dashboard).

Ошибка одного хоста не валит джоб: изоляция по хосту, итог в SyncRun.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from sqlalchemy import select, text

from app.integrations.zabbix import (
    _acquire_lock,
    _client_factory,
    _run_finish,
    _run_start,
    get_settings as get_zabbix_settings,
)
from app.models import CI, CIType, IntegrationSetting

log = logging.getLogger("cmdb.cartpages")

DEFAULT_CART_PAGES = {
    "enabled": False,
    "item_name_pattern": "Page count total",
    "interval_hours": 3,
}

# отдельный advisory-лок, не пересекаемся с hosts(7374200)/alarms(7374201)
_LOCK_KEY = 7374202


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "cart_pages")
    merged = dict(DEFAULT_CART_PAGES)
    if row and row.value:
        merged.update(row.value)
    return merged


def save_settings(db, value: dict) -> dict:
    row = db.get(IntegrationSetting, "cart_pages")
    if row is None:
        row = IntegrationSetting(key="cart_pages", value=value)
        db.add(row)
    else:
        row.value = value
    return value


def _parse_int(raw) -> int | None:
    try:
        return int(str(raw).strip().replace(" ", ""))
    except (TypeError, ValueError):
        return None


def _pick_item(items: list[dict], pattern: str) -> dict | None:
    """Exact (без учёта регистра) совпадение имени, иначе первая подстрока."""
    pat = pattern.strip().casefold()
    for it in items:
        if (it.get("name") or "").strip().casefold() == pat:
            return it
    for it in items:
        if pat in (it.get("name") or "").casefold():
            return it
    return None


def sync_pages(db, client=None) -> dict:
    """lastvalue счётчика страниц -> CI.attributes.pages_total по каждому mfu."""
    cart = get_settings(db)
    zset = get_zabbix_settings(db)
    if not cart.get("enabled"):
        return {"status": "skipped", "message": "Синхронизация страниц отключена"}
    if not zset.get("url") or not zset.get("api_token"):
        return {"status": "skipped", "message": "Zabbix не настроен"}

    run = _run_start(db, "cart_pages")
    try:
        _acquire_lock(db, _LOCK_KEY)
        client = client or _client_factory(zset)
        mfus = db.scalars(
            select(CI)
            .join(CIType, CI.ci_type_id == CIType.id)
            .where(CIType.code == "mfu", CI.zabbix_host_id.isnot(None))
        ).all()
        if not mfus:
            _run_finish(db, run, status="success", message="Нет МФУ с zabbix_host_id")
            return {"status": "success", "updated": 0, "hosts": 0,
                    "message": "Нет МФУ с zabbix_host_id"}

        host_ids = [ci.zabbix_host_id for ci in mfus]
        items = client.item.get(
            hostids=host_ids,
            search={"name": cart["item_name_pattern"]},
            output=["itemid", "hostid", "name", "lastvalue"],
            monitored=True,
        ) or []
        by_host: dict[str, list[dict]] = {}
        for it in items:
            by_host.setdefault(str(it.get("hostid")), []).append(it)

        now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
        updated = missing = 0
        for ci in mfus:
            try:
                chosen = _pick_item(by_host.get(str(ci.zabbix_host_id), []),
                                    cart["item_name_pattern"])
                if chosen is None:
                    missing += 1
                    continue
                value = _parse_int(chosen.get("lastvalue"))
                if value is None:
                    missing += 1
                    continue
                old = _parse_int((ci.attributes or {}).get("pages_total"))
                if old == value and (ci.attributes or {}).get("pages_synced_at"):
                    continue  # не шумим в JSONB без изменения значения
                # M-1 (аудит): запись через jsonb_set по СВЕЖЕЙ строке, а не
                # переприсвоением dict, загруженным до сетевых item.get. Иначе
                # параллельная правка КЕ (другие атрибуты) терялась: stale-copy
                # коммитился целиком поверх новых значений (lost update).
                db.execute(
                    text(
                        "UPDATE ci SET attributes = jsonb_set("
                        "jsonb_set(coalesce(attributes, '{}'::jsonb), "
                        "'{pages_total}', to_jsonb(CAST(:v AS integer)), true), "
                        "'{pages_synced_at}', to_jsonb(CAST(:ts AS text)), true), "
                        "updated_at = now() WHERE id = :id"
                    ),
                    {"v": value, "ts": now_iso, "id": ci.id},
                )
                updated += 1
            except Exception:  # изоляция по хосту
                log.exception("cart pages: host %s (ci %s)", ci.zabbix_host_id, ci.id)
                missing += 1
        db.commit()
        message = f"обновлено {updated}, без счётчика {missing}"
        _run_finish(db, run, status="success", message=message,
                    processed=len(mfus), updated=updated)
        return {"status": "success", "updated": updated, "missing": missing,
                "hosts": len(mfus)}
    except Exception as exc:
        db.rollback()
        _run_finish(db, run, status="error", message=str(exc)[:2000])
        return {"status": "error", "message": str(exc)}
