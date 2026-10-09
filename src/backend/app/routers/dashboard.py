"""Дашборд ИТ-отдела (ТЗ 6.1): сводные графики, лицензии, критичные алармы."""
from __future__ import annotations

from fastapi import APIRouter
from sqlalchemy import func, select

from app.deps import DbSession
from app.models import (
    Alarm,
    AlarmSeverity,
    AlarmState,
    CI,
    CIStatus,
    CIType,
    ItAsset,
    ItAssetStatus,
)
from app.routers.assets import license_alerts

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("", summary="Данные дашборда")
def get_dashboard(db: DbSession) -> dict:
    # Сводка по ИТ-активам (ITAM): всего, по статусам и категориям
    asset_total = db.scalar(select(func.count(ItAsset.id))) or 0
    asset_by_status = {s.value: 0 for s in ItAssetStatus}
    for status, count in db.execute(
        select(ItAsset.status, func.count(ItAsset.id)).group_by(ItAsset.status)
    ):
        asset_by_status[status.value] = count
    asset_by_category = [
        {"category": category, "count": count}
        for category, count in db.execute(
            select(ItAsset.category, func.count(ItAsset.id))
            .group_by(ItAsset.category)
            .order_by(func.count(ItAsset.id).desc())
        )
    ]

    # всего КЕ и разбивка по статусам жизненного цикла
    ci_total = db.scalar(select(func.count(CI.id))) or 0
    by_status = {s.value: 0 for s in CIStatus}
    for status, count in db.execute(
        select(CI.status, func.count(CI.id)).group_by(CI.status)
    ):
        by_status[status.value] = count

    # разбивка по типам КЕ
    by_type = [
        {"code": code, "name": name, "count": count}
        for code, name, count in db.execute(
            select(CIType.code, CIType.name, func.count(CI.id))
            .join(CI, CI.ci_type_id == CIType.id)
            .group_by(CIType.code, CIType.name)
            .order_by(func.count(CI.id).desc())
        )
    ]

    # блоки «Проблемы с лицензиями» (дефицит / истекающие ≤30 дней)
    alerts = license_alerts(db, warning_days=30)

    # блок «Zabbix: Критичные алармы» (Disaster/High, неразрешённые)
    alarms = [
        {
            "id": a.id,
            "ci_id": a.ci_id,
            "ci_name": ci_name,
            "severity": a.severity.value,
            "title": a.title,
            "started_at": a.started_at,
        }
        for a, ci_name in db.execute(
            select(Alarm, CI.name)
            .join(CI, CI.id == Alarm.ci_id, isouter=True)
            .where(
                Alarm.state == AlarmState.PROBLEM,
                Alarm.severity.in_([AlarmSeverity.DISASTER, AlarmSeverity.HIGH]),
            )
            .order_by(Alarm.started_at.desc())
            .limit(10)
        )
    ]

    return {
        "asset_total": asset_total,
        "asset_by_status": asset_by_status,
        "asset_by_category": asset_by_category,
        "ci_total": ci_total,
        "ci_by_status": by_status,
        "ci_by_type": by_type,
        "license_alerts": {
            "deficit": alerts["deficit"],
            "expiring": alerts["expiring"],
            "warning_days": alerts["warning_days"],
        },
        "critical_alarms": alarms,
    }
