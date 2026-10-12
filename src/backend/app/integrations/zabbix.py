"""Синхронизация с Zabbix API (ТЗ 4.3).

- Первичный импорт: узлы сети (hosts) и группы.
- Регулярный опрос: каждые 2–4 ч (настраивается).
- Маппинг: Host Name -> имя КЕ; Interfaces -> IP/DNS; Inventory -> серийник/ОС.
- Обогащение статусов: активные триггеры High/Disaster -> авария на карточке.
"""
from __future__ import annotations

from datetime import datetime, timezone
from fnmatch import fnmatchcase

from sqlalchemy import select, text

from app.models import (
    Alarm,
    AlarmSeverity,
    AlarmState,
    CI,
    CIStatus,
    CIType,
    IntegrationSetting,
    ItAssetCI,
    SyncRun,
    ZabbixAssetMapping,
)

# Zabbix priority -> severity. Zabbix: 0 not_classified,1 info,2 warning,
# 3 average, 4 high, 5 disaster
_SEVERITY_MAP = {
    0: AlarmSeverity.INFO,
    1: AlarmSeverity.INFO,
    2: AlarmSeverity.WARNING,
    3: AlarmSeverity.AVERAGE,
    4: AlarmSeverity.HIGH,
    5: AlarmSeverity.DISASTER,
}
# Порог по ТЗ: подсвечиваем только High/Disaster
ALARM_MIN_PRIORITY = 4

DEFAULT_ZABBIX_SETTINGS = {
    "url": "",
    "api_token": "",
    "enabled": False,
    "sync_interval_hours": 3,      # ТЗ: каждые 2–4 часа
    "alarm_poll_seconds": 60,      # ТЗ: задержка до 1 мин
    "default_type_code": "server",
}


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "zabbix")
    merged = dict(DEFAULT_ZABBIX_SETTINGS)
    if row and row.value:
        merged.update(row.value)
    return merged


def normalize_url(url: str) -> str:
    """Привести URL Zabbix API к корректному виду.

    По ТЗ подключение к Zabbix идёт по HTTPS. Если указан ``http://``,
    сервер Zabbix отвечает редиректом 301 на https, а ``requests`` на 301
    меняет метод POST на GET — API на GET отдаёт
    ``412 Precondition Failed``. Поэтому схему принудительно меняем на
    https и убираем концевой ``/`` (путь ``/api_jsonrpc.php`` pyzabbix
    добавляет сам).
    """
    url = (url or "").strip()
    if not url:
        return ""
    if url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    elif not url.startswith("https://"):
        url = "https://" + url
    return url.rstrip("/")


def _client_factory(settings: dict):
    """Создание клиента ZabbixAPI (выделено для подмены в тестах)."""
    from pyzabbix import ZabbixAPI

    client = ZabbixAPI(normalize_url(settings["url"]), timeout=30)
    client.login(user="", password="", api_token=settings["api_token"])
    return client


def _default_ci_type_id(db, settings: dict) -> int | None:
    """Тип КЕ по умолчанию для импорта узлов.

    Блок 3 аудита: уважаем настраиваемый ``default_type_code`` (раньше
    жёстко брался код из DEFAULT_ZABBIX_SETTINGS).
    """
    code = settings.get("default_type_code") or DEFAULT_ZABBIX_SETTINGS["default_type_code"]
    return db.scalar(select(CIType.id).where(CIType.code == code))


def _run_start(db, kind: str) -> SyncRun:
    run = SyncRun(kind=kind, status="started")
    db.add(run)
    db.commit()
    return run


def _acquire_lock(db, key: int) -> None:
    """Попеременная блокировка синхронизаций (Блок 3: без двойных импортов)."""
    db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": key})


def _run_finish(db, run: SyncRun, *, status: str, message: str | None = None,
                processed: int = 0, created: int = 0, updated: int = 0) -> None:
    run.status = status
    run.finished_at = datetime.now(timezone.utc)
    run.message = message
    run.processed = processed
    run.created = created
    run.updated = updated
    db.commit()


# ---------------------------------------------------------------------------
# Импорт узлов
# ---------------------------------------------------------------------------
def host_matches(pattern: str, host_name: str) -> bool:
    """Совпадение имени узла сети с правилом сопоставления.

    Если в маске есть '*' или '?', правило работает как glob-маска по
    полному имени; иначе — как подстрока (без учёта регистра).
    """
    if not pattern:
        return False
    if "*" in pattern or "?" in pattern:
        return fnmatchcase(host_name.lower(), pattern.lower())
    return pattern.lower() in host_name.lower()


def _apply_asset_mappings(db, hosts, ci_by_host: dict[str, CI]) -> int:
    """Привязка узлов сети к ИТ-Активам по правилам (m2m it_asset_ci).

    Возвращает число новых привязок. Работает без N+1: правила и текущие
    связи загружаются одним запросом.
    """
    mappings = db.scalars(select(ZabbixAssetMapping)).all()
    if not mappings:
        return 0

    ci_ids = [ci.id for ci in ci_by_host.values() if ci.id is not None]
    linked: set[tuple[int, int]] = set()
    if ci_ids:
        for link in db.scalars(
            select(ItAssetCI).where(ItAssetCI.ci_id.in_(ci_ids))
        ):
            linked.add((link.it_asset_id, link.ci_id))

    mapped = 0
    for h in hosts:
        ci = ci_by_host.get(str(h.get("hostid")))
        if ci is None or ci.id is None:
            continue  # отключённые узлы не импортируются
        host_name = h.get("name") or h.get("host") or ""
        for m in mappings:
            if (m.asset_id, ci.id) in linked:
                continue
            if host_matches(m.pattern, host_name):
                db.add(ItAssetCI(it_asset_id=m.asset_id, ci_id=ci.id))
                linked.add((m.asset_id, ci.id))
                mapped += 1
    return mapped


def sync_hosts(db, client=None) -> dict:
    """Импорт/обновление КЕ из Zabbix hosts. Возвращает сводку."""
    settings = get_settings(db)
    if not settings["url"] or not settings["api_token"]:
        return {"status": "skipped", "message": "Zabbix не настроен"}

    run = _run_start(db, "zabbix_hosts")
    created = updated = processed = 0
    try:
        _acquire_lock(db, 7374101)
        client = client or _client_factory(settings)
        hosts = client.host.get(
            output=["hostid", "host", "name", "status"],
            selectInterfaces=["ip", "dns", "main", "type"],
            selectInventory=["serialnumber", "os", "name"],
            selectGroups=["name"],
            selectParentTemplates=["name"],
        )
        type_id = _default_ci_type_id(db, settings)
        if type_id is None:
            raise RuntimeError(
                f"Тип КЕ '{settings.get('default_type_code') or DEFAULT_ZABBIX_SETTINGS['default_type_code']}' "
                "не найден — выполните seed"
            )

        # Блок 3 (N+1): все существующие КЕ этой синхронизации одним запросом
        host_ids = [str(h["hostid"]) for h in hosts]
        existing_by_host: dict[str, CI] = {
            ci.zabbix_host_id: ci
            for ci in db.scalars(
                select(CI).where(CI.zabbix_host_id.in_(host_ids))
            )
        }
        created_ci_by_host: dict[str, CI] = {}

        for h in hosts:
            processed += 1
            host_id = str(h["hostid"])
            name = h.get("name") or h.get("host") or f"host-{host_id}"

            # Interfaces -> сетевые атрибуты
            attrs: dict = {}
            for iface in h.get("interfaces") or []:
                if iface.get("main") in (1, "1"):
                    if iface.get("ip"):
                        attrs["ip"] = iface["ip"]
                    if iface.get("dns"):
                        attrs["dns"] = iface["dns"]
                    break
            if not attrs:
                for iface in h.get("interfaces") or []:
                    if iface.get("ip"):
                        attrs["ip"] = iface["ip"]
                        break

            # Inventory -> серийный номер, ОС
            inv = h.get("inventory") or {}
            if isinstance(inv, dict):
                if inv.get("serialnumber"):
                    attrs["serial"] = inv["serialnumber"]
                if inv.get("os"):
                    attrs["os"] = inv["os"]

            groups = [g.get("name", "") for g in (h.get("groups") or [])]

            ci = existing_by_host.get(host_id)
            if ci is None:
                # не импортируем узлы, отключённые в Zabbix (status=1)
                if str(h.get("status", "0")) == "1":
                    continue
                ci = CI(
                    name=name,
                    ci_type_id=type_id,
                    status=CIStatus.IN_SERVICE,
                    attributes=attrs,
                    zabbix_host_id=host_id,
                )
                if groups:
                    ci.attributes = {**attrs, "zabbix_groups": groups}
                db.add(ci)
                created_ci_by_host[host_id] = ci
                created += 1
            else:
                changed = False
                if ci.name != name:
                    ci.name = name
                    changed = True
                # обновляем атрибуты, сохраняя zabbix_groups
                merged = dict(ci.attributes or {})
                for k, v in attrs.items():
                    if merged.get(k) != v:
                        merged[k] = v
                        changed = True
                if groups and merged.get("zabbix_groups") != groups:
                    merged["zabbix_groups"] = groups
                    changed = True
                # узел, отключённый в Zabbix, уходит в архив
                new_status = (
                    CIStatus.ARCHIVE
                    if str(h.get("status", "0")) == "1"
                    else ci.status
                )
                if new_status is not ci.status and ci.status in (
                    CIStatus.IN_SERVICE, CIStatus.ARCHIVE,
                ):
                    ci.status = new_status
                    changed = True
                if changed:
                    ci.attributes = merged
                    updated += 1

        # Сопоставление «узел сети -> ИТ-Актив»: flush, чтобы новые КЕ
        # получили id, затем применяем правила по маске имени.
        db.flush()
        ci_by_host = {**existing_by_host, **created_ci_by_host}
        mapped = _apply_asset_mappings(db, hosts, ci_by_host)

        db.commit()
        _run_finish(db, run, status="success", processed=processed,
                    created=created, updated=updated,
                    message=f"сопоставлено узлов: {mapped}" if mapped else None)
    except Exception as exc:
        db.rollback()
        _run_finish(db, run, status="error", message=str(exc)[:2000],
                    processed=processed, created=created, updated=updated)
        return {"status": "error", "message": str(exc)}
    return {"status": "success", "processed": processed,
            "created": created, "updated": updated, "mapped": mapped}


# ---------------------------------------------------------------------------
# Опрос аварий (триггеры)
# ---------------------------------------------------------------------------
def sync_alarms(db, client=None) -> dict:
    """Активные триггеры High/Disaster -> аварии на карточках КЕ."""
    settings = get_settings(db)
    if not settings["url"] or not settings["api_token"]:
        return {"status": "skipped", "message": "Zabbix не настроен"}

    run = _run_start(db, "zabbix_alarms")
    try:
        _acquire_lock(db, 7374201)
        client = client or _client_factory(settings)
        # value=1 -> триггер в состоянии PROBLEM
        triggers = client.trigger.get(
            output=["triggerid", "description", "priority", "state"],
            selectHosts=["hostid"],
            filter={"value": 1},
            monitored=True,
        )
        problems = [
            t for t in triggers
            if int(t.get("priority", 0)) >= ALARM_MIN_PRIORITY
        ]

        # индекс: zabbix hostid -> CI
        host_ids = {
            str(h["hostid"])
            for t in problems
            for h in (t.get("hosts") or [])
        }
        ci_by_host: dict[str, CI] = {}
        if host_ids:
            for ci in db.scalars(
                select(CI).where(CI.zabbix_host_id.in_(host_ids))
            ):
                ci_by_host[ci.zabbix_host_id] = ci

        seen_trigger_ids: set[str] = set()
        for t in problems:
            tid = str(t["triggerid"])
            seen_trigger_ids.add(tid)
            severity = _SEVERITY_MAP.get(int(t.get("priority", 0)),
                                         AlarmSeverity.INFO)
            ci = None
            for h in t.get("hosts") or []:
                ci = ci_by_host.get(str(h["hostid"]))
                if ci:
                    break

            alarm = db.scalar(
                select(Alarm).where(Alarm.zabbix_trigger_id == tid)
            )
            if alarm is None:
                db.add(Alarm(
                    zabbix_trigger_id=tid,
                    ci_id=ci.id if ci else None,
                    severity=severity,
                    state=AlarmState.PROBLEM,
                    title=t.get("description") or f"trigger {tid}",
                ))
            else:
                alarm.state = AlarmState.PROBLEM
                alarm.severity = severity
                alarm.resolved_at = None
                alarm.ci_id = ci.id if ci else alarm.ci_id
                if ci and t.get("description"):
                    alarm.title = t["description"]

        # разрешённые триггеры помечаем OK
        active = db.scalars(
            select(Alarm).where(Alarm.state == AlarmState.PROBLEM)
        ).all()
        now = datetime.now(timezone.utc)
        resolved = 0
        for alarm in active:
            if alarm.zabbix_trigger_id not in seen_trigger_ids:
                alarm.state = AlarmState.OK
                alarm.resolved_at = now
                resolved += 1

        db.commit()
        _run_finish(db, run, status="success", processed=len(problems),
                    updated=resolved)
    except Exception as exc:
        db.rollback()
        _run_finish(db, run, status="error", message=str(exc)[:2000])
        return {"status": "error", "message": str(exc)}
    return {"status": "success", "problems": len(problems), "resolved": resolved}
