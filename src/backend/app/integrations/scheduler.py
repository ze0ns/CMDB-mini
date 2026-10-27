"""Планировщик фоновых синхронизаций (ТЗ 4.3 / 4.4).

- Zabbix hosts: каждые sync_interval_hours (по умолчанию 3 ч).
- Zabbix аварии: каждые alarm_poll_seconds (по умолчанию 60 с).
- AD: раз в сутки в sync_hour (по умолчанию 03:00).
"""
from __future__ import annotations

import logging

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from app.db import SessionLocal
from app.integrations import ad as ad_sync
from app.integrations import cartpages as cartpages_sync
from app.integrations import zabbix as zabbix_sync

log = logging.getLogger("cmdb.scheduler")
scheduler = BackgroundScheduler(timezone="UTC")


def _job_zabbix_hosts() -> None:
    db = SessionLocal()
    try:
        result = zabbix_sync.sync_hosts(db)
        if result["status"] != "skipped":
            log.info("zabbix hosts: %s", result)
    except Exception:
        log.exception("zabbix hosts sync failed")
    finally:
        db.close()


def _job_zabbix_alarms() -> None:
    db = SessionLocal()
    try:
        result = zabbix_sync.sync_alarms(db)
        if result["status"] != "skipped":
            log.info("zabbix alarms: %s", result)
    except Exception:
        log.exception("zabbix alarms sync failed")
    finally:
        db.close()


def _job_cart_pages() -> None:
    """B4: счётчик страниц печати МФУ из Zabbix (item «Page count total»)."""
    db = SessionLocal()
    try:
        result = cartpages_sync.sync_pages(db)
        if result["status"] != "skipped":
            log.info("cart pages: %s", result)
    except Exception:
        log.exception("cart pages sync failed")
    finally:
        db.close()


def _job_ad() -> None:
    db = SessionLocal()
    try:
        result = ad_sync.sync_workstations(db)
        if result["status"] != "skipped":
            log.info("ad workstations: %s", result)
        eresult = ad_sync.sync_employees(db)
        if eresult["status"] != "skipped":
            log.info("ad employees: %s", eresult)
    except Exception:
        log.exception("ad sync failed")
    finally:
        db.close()


def _schedule_from_settings() -> None:
    """(Пере)читает настройки из БД и перестраивает триггеры."""
    db = SessionLocal()
    try:
        zset = zabbix_sync.get_settings(db)
        aset = ad_sync.get_settings(db)
        cset = cartpages_sync.get_settings(db)
    finally:
        db.close()

    if zset.get("enabled") and zset.get("url") and zset.get("api_token"):
        scheduler.add_job(
            _job_zabbix_hosts,
            IntervalTrigger(hours=int(zset["sync_interval_hours"])),
            id="zabbix_hosts",
            replace_existing=True,
        )
        scheduler.add_job(
            _job_zabbix_alarms,
            IntervalTrigger(seconds=max(int(zset["alarm_poll_seconds"]), 15)),
            id="zabbix_alarms",
            replace_existing=True,
        )
    else:
        for job_id in ("zabbix_hosts", "zabbix_alarms"):
            if scheduler.get_job(job_id):
                scheduler.remove_job(job_id)

    # cart_pages — отдельный переключатель (B4), но требует url/token Zabbix
    if cset.get("enabled") and zset.get("url") and zset.get("api_token"):
        scheduler.add_job(
            _job_cart_pages,
            IntervalTrigger(hours=max(int(cset.get("interval_hours") or 3), 1)),
            id="cart_pages",
            replace_existing=True,
        )
    elif scheduler.get_job("cart_pages"):
        scheduler.remove_job("cart_pages")

    if (
        aset.get("enabled")
        and aset.get("server")
        and (aset.get("base_dn") or aset.get("users_base_dn"))
    ):
        scheduler.add_job(
            _job_ad,
            CronTrigger(hour=int(aset["sync_hour"]), minute=0),
            id="ad_sync",
            replace_existing=True,
        )
    elif scheduler.get_job("ad_sync"):
        scheduler.remove_job("ad_sync")


def start_scheduler() -> None:
    if scheduler.running:
        return
    _schedule_from_settings()
    scheduler.start()
    log.info("scheduler started: %s", [j.id for j in scheduler.get_jobs()])


def reload_scheduler() -> None:
    """Вызывается после сохранения настроек интеграций админом."""
    if scheduler.running:
        _schedule_from_settings()
