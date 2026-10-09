"""Регрессионные тесты Блока 3 аудита (устойчивость и производительность).

Покрывают:
- 3.1 типизированный ``assign_software`` (невалидный software_id -> 422, не 500);
- 3.2 глобальные обработчики IntegrityError -> 409 и DataError -> 422;
- 3.3 устранение N+1 в list_licenses и license_alerts (константное число SQL);
- 3.4 индексы под реальные запросы (создаются миграцией блока 3);
- 3.5 пул соединений (pool_pre_ping/pool_recycle/размеры);
- 3.7 уважение default_type_code в синхронизации Zabbix.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import event, select, text

from app.integrations import zabbix as zabbix_sync
from app.models import CI, CIType, IntegrationSetting, License, Software, SoftwareType

from .fakes import FakeZabbix, fake_hosts


def _configure(db, key: str, value: dict) -> None:
    db.merge(IntegrationSetting(key=key, value=value))
    db.commit()


def _query_count(engine, fn) -> int:
    """Число SQL-запросов (cursor execute) во время ``fn()``."""
    counter = [0]

    def _inc(*_args, **_kwargs):
        counter[0] += 1

    event.listen(engine, "after_cursor_execute", _inc)
    try:
        fn()
    finally:
        event.remove(engine, "after_cursor_execute", _inc)
    return counter[0]


def _seed_licenses(db, n: int = 6) -> None:
    """n ПО и по одной лицензии на каждое (для проверки N+1)."""
    now = datetime.now(timezone.utc)
    for i in range(n):
        sw = Software(name=f"SW-B3-{i}", sw_type=SoftwareType.APPLICATION)
        db.add(sw)
        db.flush()
        db.add(
            License(
                software_id=sw.id,
                license_key=f"KEY-B3-{i}",
                purchase_qty=i + 1,
                expires_at=now + timedelta(days=10),
            )
        )
    db.commit()


# ---------------------------------------------------------------------------
# 3.1 / 3.2 Валидация входных данных
# ---------------------------------------------------------------------------
def test_assign_software_invalid_software_id_returns_422(client, auth, create_ci):
    ci = create_ci("Srv-B3-1", "server")
    r = client.post(
        f"/api/assets/ci/{ci['id']}/software",
        json={"software_id": "abc"},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text


def test_assign_software_unknown_software_returns_404(client, auth, create_ci):
    ci = create_ci("Srv-B3-2", "server")
    r = client.post(
        f"/api/assets/ci/{ci['id']}/software",
        json={"software_id": 9_999_999},
        headers=auth("engineer"),
    )
    assert r.status_code == 404, r.text


def test_duplicate_attribute_def_returns_409(client, auth, ci_type_id):
    tid = ci_type_id("server")
    payload = {"key": "extra_b3", "label": "Extra", "field_type": "string"}
    first = client.post(
        f"/api/ci/types/{tid}/attributes", json=payload, headers=auth("admin")
    )
    assert first.status_code == 201, first.text
    second = client.post(
        f"/api/ci/types/{tid}/attributes", json=payload, headers=auth("admin")
    )
    assert second.status_code == 409, second.text


def test_too_long_ci_name_returns_422(client, auth, ci_type_id):
    r = client.post(
        "/api/ci",
        json={"name": "x" * 300, "ci_type_id": ci_type_id("server")},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text


def test_integer_overflow_returns_422_not_500(client, auth):
    """Сырой DataError из Postgres (numeric out of range) -> 422, не 500."""
    sw = client.post(
        "/api/assets/software",
        json={"name": "SW-B3-Overflow"},
        headers=auth("engineer"),
    ).json()
    r = client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "purchase_qty": 10**30},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text


# ---------------------------------------------------------------------------
# 3.3 N+1: константное число запросов
# ---------------------------------------------------------------------------
def test_list_licenses_query_count_is_constant(client, auth, db, db_reset):
    from app.db import engine

    _seed_licenses(db, n=6)

    count = _query_count(engine, lambda: client.get(
        "/api/assets/licenses", headers=auth("admin")
    ))
    # до фикса: 2 (пагинация) + 2*N (утилизация по лицензиям) = 14+;
    # после: константа ~4-5, независимо от N.
    assert count <= 8, f"list_licenses выполнено SQL-запросов: {count}"


def test_license_alerts_query_count_is_constant(client, auth, db, db_reset):
    from app.db import engine

    _seed_licenses(db, n=6)

    count = _query_count(engine, lambda: client.get(
        "/api/assets/licenses/alerts", headers=auth("admin")
    ))
    # до фикса: 1 + 3*N = 19; после: константа ~4.
    assert count <= 8, f"license_alerts выполнено SQL-запросов: {count}"


# ---------------------------------------------------------------------------
# 3.4 Индексы (миграция блока 3)
# ---------------------------------------------------------------------------
def test_block3_indexes_exist(db):
    rows = db.execute(
        text("SELECT indexname FROM pg_indexes WHERE schemaname='public'")
    ).scalars().all()
    names = set(rows)
    for ix in [
        "ix_audit_log_action",
        "ix_audit_log_username",
        "ix_alarm_state_severity_started",
        "ix_relationship_rel_type",
        "ix_ci_name_trgm",
        "ix_ci_attrs_gin",
    ]:
        assert ix in names, f"индекс {ix} отсутствует"


# ---------------------------------------------------------------------------
# 3.5 Пул соединений
# ---------------------------------------------------------------------------
def test_engine_pool_configured():
    from app.db import engine

    pool = engine.pool
    assert pool._pre_ping is True, "pool_pre_ping должен быть включён"
    assert pool._recycle == 1800, "pool_recycle должен быть 1800с"
    assert pool.size() >= 5, "pool_size минимум 5"
    assert pool._max_overflow >= 10, "max_overflow минимум 10"


# ---------------------------------------------------------------------------
# 3.7 default_type_code уважается
# ---------------------------------------------------------------------------
def test_zabbix_default_type_code_respected(db):
    _configure(db, "zabbix", {
        "url": "http://fake", "api_token": "t",
        "default_type_code": "network_device",
    })
    res = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    assert res["status"] == "success"
    assert res["created"] == 2

    ci = db.scalar(select(CI).where(CI.zabbix_host_id == "10001"))
    assert ci is not None
    assert db.get(CIType, ci.ci_type_id).code == "network_device"


def test_zabbix_default_type_code_missing_reports_configured_code(db):
    _configure(db, "zabbix", {
        "url": "http://fake", "api_token": "t",
        "default_type_code": "unreal_type",
    })
    res = zabbix_sync.sync_hosts(db, client=FakeZabbix(fake_hosts(), []))
    assert res["status"] == "error"
    assert "unreal_type" in res["message"]