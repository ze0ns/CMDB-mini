"""Дашборд ИТ-отдела (ТЗ 6.1): сводки, лицензии, критичные алармы."""
from __future__ import annotations

from app.models import Alarm, AlarmSeverity, AlarmState


def test_dashboard_aggregates(client, auth, create_ci, db):
    server = create_ci("dash-srv", "server")
    create_ci("dash-svc", "business_service")

    db.add(Alarm(
        zabbix_trigger_id="t-high", ci_id=server["id"],
        severity=AlarmSeverity.HIGH, state=AlarmState.PROBLEM, title="CPU high",
    ))
    db.add(Alarm(
        zabbix_trigger_id="t-info", ci_id=server["id"],
        severity=AlarmSeverity.INFO, state=AlarmState.PROBLEM, title="info only",
    ))
    db.commit()

    # ИТ-активы для сводки дашборда
    for payload in (
        {"name": "Dash asset A", "category": "service"},
        {"name": "Dash asset B", "category": "equipment", "status": "retired"},
    ):
        assert client.post(
            "/api/it-assets", json=payload, headers=auth("engineer")
        ).status_code == 201

    body = client.get("/api/dashboard", headers=auth()).json()

    # сводка по ИТ-активам (основной блок)
    assert body["asset_total"] == 2
    assert body["asset_by_status"]["in_use"] == 1
    assert body["asset_by_status"]["retired"] == 1
    assert body["asset_by_status"]["planned"] == 0
    by_category = {c["category"]: c["count"] for c in body["asset_by_category"]}
    assert by_category.get("service") == 1
    assert by_category.get("equipment") == 1

    assert body["ci_total"] == 2
    assert body["ci_by_status"]["in_service"] == 2
    by_type = {t["code"]: t["count"] for t in body["ci_by_type"]}
    assert by_type.get("server") == 1
    assert by_type.get("business_service") == 1

    # в блоке критичных алармов только High/Disaster
    assert {a["severity"] for a in body["critical_alarms"]} == {"high"}
    assert body["critical_alarms"][0]["ci_name"] == "dash-srv"

    assert "license_alerts" in body
    assert body["license_alerts"]["warning_days"] == 30
