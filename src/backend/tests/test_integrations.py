"""Интеграции Zabbix/AD фейковыми клиентами (ТЗ 4.3/4.4) без обращения к сети."""
from __future__ import annotations

from sqlalchemy import select

from app.integrations import ad as ad_sync
from app.integrations import zabbix as zabbix_sync
from app.models import (
    Alarm,
    AlarmSeverity,
    AlarmState,
    CI,
    CIStatus,
    IntegrationSetting,
    ItAsset,
    ItAssetCI,
    Notification,
    SyncRun,
    ZabbixAssetMapping,
)

from .fakes import FakeConn, FakeZabbix, fake_ad_entries, fake_hosts, fake_triggers


def _configure(db, key: str, value: dict) -> None:
    db.merge(IntegrationSetting(key=key, value=value))
    db.commit()


# ---------------------------------------------------------------------------
# Zabbix: узлы
# ---------------------------------------------------------------------------
def test_zabbix_hosts_sync_create_update_and_archive(db):
    _configure(db, "zabbix", {"url": "http://fake", "api_token": "t"})

    first = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    assert first["status"] == "success"
    assert first["processed"] == 3
    assert first["created"] == 2  # отключённый узел не импортируется

    ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10001"))
    assert ci is not None
    assert ci.attributes["ip"] == "10.0.10.1"
    assert ci.attributes["serial"] == "SN-001"
    assert ci.attributes["os"] == "Ubuntu 22.04"
    assert db.scalar(select(CI).where(CI.zabbix_host_id == "10003")) is None

    # повторный запуск не плодит дубли
    second = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    assert second["created"] == 0
    assert len(db.scalars(select(CI).where(CI.zabbix_host_id.is_not(None))).all()) == 2

    # узел, отключённый в Zabbix, уходит в Архив
    hosts = fake_hosts()
    for host in hosts:
        if host["hostid"] == "10001":
            host["status"] = "1"
    zabbix_sync.sync_hosts(db, client=FakeZabbix(hosts, []))
    db.expire_all()
    archived = db.scalar(select(CI).where(CI.zabbix_host_id == "10001"))
    assert archived.status == CIStatus.ARCHIVE


def test_zabbix_skipped_when_unconfigured(db):
    assert zabbix_sync.sync_hosts(db)["status"] == "skipped"
    assert zabbix_sync.sync_alarms(db)["status"] == "skipped"


def test_zabbix_normalize_url_forces_https():
    # http -> https: иначе Zabbix отвечает 301, requests меняет POST на GET,
    # и API отдаёт 412 Precondition Failed.
    cases = {
        "http://zabbix.local/zabbix": "https://zabbix.local/zabbix",
        "http://zabbix.local/zabbix/": "https://zabbix.local/zabbix",
        "https://zabbix.local/zabbix/api_jsonrpc.php":
            "https://zabbix.local/zabbix/api_jsonrpc.php",
        "zabbix.local/zabbix": "https://zabbix.local/zabbix",
        "  https://zabbix.local/zabbix/  ": "https://zabbix.local/zabbix",
        "": "",
    }
    for raw, expected in cases.items():
        assert zabbix_sync.normalize_url(raw) == expected


# ---------------------------------------------------------------------------
# Zabbix: сопоставление «узел сети -> ИТ-Актив»
# ---------------------------------------------------------------------------
def test_zabbix_asset_mapping_auto_attach(db):
    _configure(db, "zabbix", {"url": "http://fake", "api_token": "t"})
    asset = ItAsset(name="Сервис приложений")
    db.add(asset)
    db.commit()
    db.add(ZabbixAssetMapping(pattern="srv-*", asset_id=asset.id))
    db.commit()

    result = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    assert result["status"] == "success"
    assert result["mapped"] == 1  # srv-app-01 совпал, sw-core-01 — нет

    app_ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10001"))
    assert app_ci is not None
    link = db.scalar(
        select(ItAssetCI).where(
            ItAssetCI.it_asset_id == asset.id, ItAssetCI.ci_id == app_ci.id
        )
    )
    assert link is not None

    sw_ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10002"))
    assert db.scalar(
        select(ItAssetCI).where(ItAssetCI.ci_id == sw_ci.id)
    ) is None

    # повторный запуск не создаёт дублей привязок
    second = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    assert second["mapped"] == 0
    assert len(
        db.scalars(select(ItAssetCI).where(ItAssetCI.it_asset_id == asset.id)).all()
    ) == 1


def test_zabbix_asset_mapping_by_substring(db):
    _configure(db, "zabbix", {"url": "http://fake", "api_token": "t"})
    asset = ItAsset(name="Сетевое ядро")
    db.add(asset)
    db.commit()
    db.add(ZabbixAssetMapping(pattern="core", asset_id=asset.id))
    db.commit()

    result = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    assert result["mapped"] == 1

    sw_ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10002"))
    assert db.scalar(
        select(ItAssetCI).where(
            ItAssetCI.it_asset_id == asset.id, ItAssetCI.ci_id == sw_ci.id
        )
    ) is not None

    app_ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10001"))
    assert db.scalar(
        select(ItAssetCI).where(ItAssetCI.ci_id == app_ci.id)
    ) is None


# ---------------------------------------------------------------------------
# Zabbix: аварии
# ---------------------------------------------------------------------------
def test_zabbix_alarms_high_only_and_resolve(db):
    _configure(db, "zabbix", {"url": "http://fake", "api_token": "t"})
    zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))

    result = zabbix_sync.sync_alarms(db, client=FakeZabbix([], fake_triggers()))
    assert result["status"] == "success"
    assert result["problems"] == 1  # priority=2 отфильтрован

    alarms = db.scalars(select(Alarm)).all()
    assert len(alarms) == 1
    assert alarms[0].severity == AlarmSeverity.HIGH
    assert alarms[0].ci_id is not None

    resolved = zabbix_sync.sync_alarms(db, client=FakeZabbix([], []))
    assert resolved["resolved"] == 1
    db.expire_all()
    assert db.scalars(select(Alarm)).first().state == AlarmState.OK


# ---------------------------------------------------------------------------
# AD / LDAP: рабочие станции
# ---------------------------------------------------------------------------
def test_ad_workstations_sync_archive_and_notify(db):
    _configure(db, "ad", {"server": "ldap.corp", "base_dn": "OU=PCs,DC=corp"})
    entries = fake_ad_entries()

    first = ad_sync.sync_workstations(db, conn=FakeConn(entries))
    assert first["status"] == "success"
    assert first["created"] == 2

    pc1 = db.scalar(select(CI).where(CI.name == "PC-001"))
    pc2 = db.scalar(select(CI).where(CI.name == "PC-002"))
    assert pc1.status == CIStatus.IN_SERVICE
    assert pc1.attributes["os"] == "Windows 11 Pro"
    assert pc1.description == "Рабочее место Иванова"
    # pwdLastSet 120 дней назад -> Архив + уведомление админу
    assert pc2.status == CIStatus.ARCHIVE
    notes = db.scalars(select(Notification)).all()
    assert any("PC-002" in n.title for n in notes)

    # повторный запуск не дублирует уведомление
    ad_sync.sync_workstations(db, conn=FakeConn(entries))
    assert len(db.scalars(select(Notification)).all()) == len(notes)


def test_ad_skipped_when_unconfigured(db):
    assert ad_sync.sync_workstations(db)["status"] == "skipped"


def test_sync_runs_are_recorded(db):
    _configure(db, "zabbix", {"url": "http://fake", "api_token": "t"})
    zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    zabbix_sync.sync_alarms(db, client=FakeZabbix([], fake_triggers()))

    kinds = {run.kind for run in db.scalars(select(SyncRun)).all()}
    assert {"zabbix_hosts", "zabbix_alarms"} <= kinds
    assert all(run.status in ("success", "error") for run in db.scalars(select(SyncRun)))
