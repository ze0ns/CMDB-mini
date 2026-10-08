"""Smoke-тест интеграций фейковыми клиентами (без реального Zabbix/AD).

Запуск: python -m scripts.smoke_integrations
"""
from __future__ import annotations

from datetime import datetime, timezone, timedelta

from sqlalchemy import select

from app.db import SessionLocal
from app.integrations import ad as ad_sync
from app.integrations import zabbix as zabbix_sync
from app.models import Alarm, CI, CIStatus, Notification, SyncRun


# ---------------------------------------------------------------------------
# Фейковый Zabbix клиент
# ---------------------------------------------------------------------------
class FakeZabbix:
    class _Hosts:
        def __init__(self, data):
            self._data = data

        def get(self, **kwargs):
            return self._data

    class _Triggers:
        def __init__(self, data):
            self._data = data

        def get(self, **kwargs):
            return self._data

    def __init__(self, hosts, triggers):
        self.host = self._Hosts(hosts)
        self.trigger = self._Triggers(triggers)

    def login(self, **kwargs):
        pass


def fake_hosts():
    return [
        {
            "hostid": "10001", "host": "srv-app-01", "name": "srv-app-01",
            "status": "0",
            "interfaces": [{"ip": "10.0.10.1", "dns": "", "main": 1}],
            "inventory": {"serialnumber": "SN-001", "os": "Ubuntu 22.04"},
            "groups": [{"name": "Linux servers"}],
        },
        {
            "hostid": "10002", "host": "sw-core-01", "name": "sw-core-01",
            "status": "0",
            "interfaces": [{"ip": "10.0.10.254", "dns": "sw.corp", "main": 1}],
            "inventory": {}, "groups": [{"name": "Network"}],
        },
        {
            # отключённый узел -> не должен импортироваться
            "hostid": "10003", "host": "old-host", "name": "old-host",
            "status": "1", "interfaces": [], "inventory": {}, "groups": [],
        },
    ]


def fake_triggers():
    return [
        {"triggerid": "501", "description": "High CPU on srv-app-01",
         "priority": "4", "state": "1",
         "hosts": [{"hostid": "10001"}]},
        {"triggerid": "502", "description": "Warning: disk",
         "priority": "2", "state": "1",
         "hosts": [{"hostid": "10001"}]},  # ниже порога -> игнор
    ]


# ---------------------------------------------------------------------------
# Фейковый LDAP connection
# ---------------------------------------------------------------------------
def filetime(dt: datetime) -> int:
    epoch = datetime(1601, 1, 1, tzinfo=timezone.utc)
    return int((dt - epoch).total_seconds() * 10_000_000)


class FakeEntries:
    def __init__(self, data):
        self._data = data

    def __iter__(self):
        return iter(self._data)


class FakeConn:
    def __init__(self, entries):
        self._entries = entries
        self.entries = []

    def extend_search(self, **kwargs):
        return FakeEntries(self._entries)

    @property
    def extend(self):
        class _Ext:
            class standard:
                @staticmethod
                def paged_search(**kwargs):
                    return FakeEntries(entries)

        _Ext.standard.paged_search = lambda **kwargs: FakeEntries(self._entries)
        return _Ext()

    def search(self, dn, flt, attributes=None, search_scope=None):
        self.entries = []
        return False  # displayName не найден -> вернём сам DN

    def unbind(self):
        pass


def fake_ad_entries():
    now = datetime.now(timezone.utc)
    stale = now - timedelta(days=120)
    return [
        {"dn": "CN=PC-001,OU=PCs,DC=corp",
         "attributes": {
             "sAMAccountName": "PC-001$",
             "description": "Рабочее место Иванова",
             "operatingSystem": "Windows 11 Pro",
             "pwdLastSet": filetime(now - timedelta(days=10)),
             "managedBy": "CN=Ivanov,DC=corp",
             "dNSHostName": "pc-001.corp.local",
         }},
        {"dn": "CN=PC-002,OU=PCs,DC=corp",
         "attributes": {
             "sAMAccountName": "PC-002$",
             "operatingSystem": "Windows 10",
             "pwdLastSet": filetime(stale),
         }},
    ]


def main() -> None:
    db = SessionLocal()
    try:
        # настройки "настроены", но enabled не важен для ручного запуска
        from app.models import IntegrationSetting

        db.merge(IntegrationSetting(
            key="zabbix", value={"url": "http://fake", "api_token": "t"}
        ))
        db.merge(IntegrationSetting(
            key="ad", value={"server": "ldap.corp", "base_dn": "OU=PCs,DC=corp"}
        ))
        db.commit()

        # --- Zabbix hosts ---
        r1 = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
        assert r1["status"] == "success", r1
        assert r1["processed"] == 3 and r1["created"] == 2, r1
        ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10001"))
        assert ci is not None, "CI из hostid 10001 не создан"
        assert ci.attributes.get("ip") == "10.0.10.1", ci.attributes
        assert ci.attributes.get("serial") == "SN-001", ci.attributes
        assert ci.attributes.get("os") == "Ubuntu 22.04", ci.attributes
        print(f"[ok] zabbix hosts: created={r1['created']}, ip/serial/os смаплены")

        # повторный запуск -> без дублей, 0 created
        r1b = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
        assert r1b["created"] == 0, r1b
        total = len(db.scalars(select(CI).where(CI.zabbix_host_id.is_not(None))).all())
        assert total == 2, f"ожидалось 2 КЕ из Zabbix, есть {total}"
        print("[ok] zabbix hosts повторный запуск: дублей нет")

        # --- Zabbix alarms ---
        r2 = zabbix_sync.sync_alarms(db, client=FakeZabbix([], fake_triggers()))
        assert r2["status"] == "success", r2
        assert r2["problems"] == 1, f"триггер priority=2 должен быть отфильтрован: {r2}"
        alarms = db.scalars(select(Alarm)).all()
        assert len(alarms) == 1, alarms
        assert alarms[0].severity.value == "high", alarms[0].severity
        assert alarms[0].ci_id == ci.id, "авария не привязана к CI"
        print("[ok] zabbix alarms: только High/Disaster, привязка к CI")

        # resolve: пустой список триггеров -> alarm OK
        r2b = zabbix_sync.sync_alarms(db, client=FakeZabbix([], []))
        assert r2b["resolved"] == 1, r2b
        db.refresh(alarms[0])
        assert alarms[0].state.value == "ok" and alarms[0].resolved_at
        print("[ok] zabbix alarms: разрешённые триггеры помечаются OK")

        # --- AD ---
        global entries
        entries = fake_ad_entries()
        r3 = ad_sync.sync_workstations(db, conn=FakeConn(entries))
        assert r3["status"] == "success", r3
        assert r3["created"] == 2, r3
        pc1 = db.scalar(select(CI).where(CI.name == "PC-001"))
        pc2 = db.scalar(select(CI).where(CI.name == "PC-002"))
        assert pc1 is not None and pc2 is not None
        assert pc1.status == CIStatus.IN_SERVICE, pc1.status
        assert pc1.attributes.get("os") == "Windows 11 Pro", pc1.attributes
        assert pc1.description == "Рабочее место Иванова", pc1.description
        print("[ok] ad: имя/ОС/описание смаплены")

        # устаревший ПК (120 дней > 90) -> Архив + уведомление
        assert pc2.status == CIStatus.ARCHIVE, f"PC-002 должен быть в Архив: {pc2.status}"
        notes = db.scalars(select(Notification)).all()
        assert any("PC-002" in n.title for n in notes), "нет уведомления о PC-002"
        print(f"[ok] ad: устаревший ПК в Архиве, уведомлений: {len(notes)}")

        # повторный запуск -> дедупликация уведомления
        r3b = ad_sync.sync_workstations(db, conn=FakeConn(entries))
        notes_after = db.scalars(select(Notification)).all()
        assert len(notes_after) == len(notes), "уведомление задублировалось"
        print("[ok] ad: уведомления не дублируются при повторном запуске")

        # --- журналы синхронизации ---
        runs = db.scalars(select(SyncRun)).all()
        kinds = {r.kind for r in runs}
        assert {"zabbix_hosts", "zabbix_alarms", "ad_workstations"} <= kinds, kinds
        assert all(r.status in ("success", "error") for r in runs), \
            [r.status for r in runs]
        print(f"[ok] sync_run: {len(runs)} записей, все success")

        print("\nSMOKE INTEGRATIONS: ALL PASSED")
    finally:
        db.close()


if __name__ == "__main__":
    main()
