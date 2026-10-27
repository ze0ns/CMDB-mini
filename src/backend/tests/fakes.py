"""Фейковые клиенты Zabbix и LDAP для тестов интеграций (Этап 7).

Повторяют форму данных реальных API, чтобы проверять маппинг без сети.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone


# ---------------------------------------------------------------------------
# Zabbix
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

    class _Items:
        def __init__(self, data):
            self._data = data

        def get(self, **kwargs):
            return self._data

    def __init__(self, hosts, triggers, items=None):
        self.host = self._Hosts(hosts)
        self.trigger = self._Triggers(triggers)
        self.item = self._Items(items or [])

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
# LDAP / Active Directory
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
    """Мини-заглушка ldap3.Connection для sync_workstations."""

    def __init__(self, entries):
        self._entries = entries
        self.entries = []

    @property
    def extend(self):
        class _Ext:
            class standard:
                pass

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


def fake_employee_entries():
    """Пользователи (objectClass=user): активный + отключённый (UAC 0x2)."""
    return [
        {"dn": "CN=Ivanov Ivan,OU=Users,DC=corp",
         "attributes": {
             "sAMAccountName": "iivanov",
             "displayName": "Иванов Иван Иванович",
             "cn": "Ivanov Ivan",
             "mail": "iivanov@corp.local",
             "department": "ИТ",
             "title": "Инженер",
             "telephoneNumber": "1001",
             "manager": "CN=Petrov,OU=Users,DC=corp",
             "distinguishedName": "CN=Ivanov Ivan,OU=Users,DC=corp",
             "userAccountControl": "512",
         }},
        {"dn": "CN=Petrova Anna,OU=Users,DC=corp",
         "attributes": {
             "sAMAccountName": "apetrova",
             "displayName": "Петрова Анна Сергеевна",
             "mail": "apetrova@corp.local",
             "department": "Бухгалтерия",
             "title": "Бухгалтер",
             # 514 = 512 (NORMAL_ACCOUNT) + 2 (ACCOUNTDISABLE)
             "userAccountControl": "514",
             "distinguishedName": "CN=Petrova Anna,OU=Users,DC=corp",
         }},
    ]


def fake_items():
    return [
        {
            "itemid": "20001", "hostid": "10001",
            "name": "Page count total", "lastvalue": "12345",
        },
        {
            # подстрока вместо exact — фолбэк матчинга
            "itemid": "20002", "hostid": "10002",
            "name": "Device Page count total (color)", "lastvalue": "777",
        },
        {
            # мусор в значении — хост пропускается без падения
            "itemid": "20003", "hostid": "10004",
            "name": "Page count total", "lastvalue": "n/a",
        },
    ]
