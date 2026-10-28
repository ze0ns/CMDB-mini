"""Дашборд ИТ-отдела (ТЗ 6.1): сводные графики, лицензии, критичные алармы."""
from __future__ import annotations

from fastapi import APIRouter
from sqlalchemy import func, or_, select

from app.deps import DbSession
from app import cartmodels
from app.integrations import cartpages
from app.models import (
    Alarm,
    AlarmSeverity,
    AlarmState,
    CartCompat,
    CartModel,
    Cartridge,
    CartridgeStatus,
    CI,
    CIStatus,
    CIType,
    ItAsset,
    ItAssetStatus,
    MfpModel,
    PurchaseRequest,
    PurchaseRequestStatus,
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

    # --- B4: учёт картриджей ---
    cart_by_status = {s.value: 0 for s in CartridgeStatus}
    for st, cnt in db.execute(select(Cartridge.status, func.count()).group_by(Cartridge.status)):
        cart_by_status[st.value] = cnt
    requests_open = {s.value: 0 for s in (PurchaseRequestStatus.DRAFT, PurchaseRequestStatus.ORDERED)}
    for st, cnt in db.execute(
        select(PurchaseRequest.status, func.count())
        .where(PurchaseRequest.status.in_(list(requests_open)))
        .group_by(PurchaseRequest.status)
    ):
        requests_open[st.value] = cnt

    recommended: list[dict] = []
    seen: set[tuple] = set()

    def _add_rec(model, mfp_id, mfp_name, reason):
        key = (model, mfp_id)
        if model and key not in seen and len(recommended) < 12:
            seen.add(key)
            recommended.append(
                {"model": model, "mfp_id": mfp_id, "mfp_name": mfp_name, "reason": reason}
            )

    # 1) in_use с ресурсом >=90% (расход = pages_total МФУ минус снапшот установки)
    in_use = db.execute(
        select(Cartridge, CI, CartModel)
        .join(CI, CI.id == Cartridge.mfp_id)
        .join(CartModel, CartModel.id == Cartridge.cart_model_id)
        .where(Cartridge.status == CartridgeStatus.IN_USE)
    ).all()
    for cart, mfp, cm in in_use:
        try:
            pages = int(str((mfp.attributes or {}).get("pages_total")))
        except (TypeError, ValueError):
            continue
        if cart.installed_counter is None:
            continue  # K-4: без снапшота установки расход недостоверен
        used = pages - cart.installed_counter
        if cm.resource_pages and used >= 0.9 * cm.resource_pages:
            pct = round(used / cm.resource_pages * 100)
            _add_rec(cm.model, mfp.id, mfp.name, f"ресурс исчерпан: ~{pct}%")

    # 2) тонер-аварии на МФУ (заголовок по тонеру/картриджу/расходнику)
    toner = db.execute(
        select(Alarm, CI)
        .join(CI, CI.id == Alarm.ci_id)
        .join(CIType, CIType.id == CI.ci_type_id)
        .where(
            Alarm.state == AlarmState.PROBLEM,
            CIType.code == "mfu",
            or_(
                Alarm.title.ilike("%тонер%"),
                Alarm.title.ilike("%toner%"),
                Alarm.title.ilike("%картридж%"),
                Alarm.title.ilike("%расход%"),
            ),
        )
        .order_by(Alarm.started_at.desc())
    ).all()
    for alarm, mfp in toner:
        busy = db.scalars(
            select(Cartridge).where(
                Cartridge.mfp_id == mfp.id, Cartridge.status == CartridgeStatus.IN_USE
            )
        ).all()
        if busy:
            for b in busy:
                bm = db.get(CartModel, b.cart_model_id)
                _add_rec(bm.model if bm else None, mfp.id, mfp.name,
                         f"авария: {alarm.title[:80]}")
            continue
        raw = (mfp.attributes or {}).get("model")
        mm = None
        if raw:
            mm = db.scalar(select(MfpModel).where(MfpModel.canonical == cartmodels.normalize_model(str(raw))))
            if mm is None:
                mm = db.scalar(select(MfpModel).where(MfpModel.aliases.has_key(str(raw).strip())))
        if mm is not None:
            fit = db.scalars(
                select(CartModel)
                .join(CartCompat, CartCompat.cart_model_id == CartModel.id)
                .where(CartCompat.mfp_model_id == mm.id, CartModel.active.is_(True))
                .order_by(CartModel.model)
            ).all()
            for f in fit[:3]:
                _add_rec(f.model, mfp.id, mfp.name, f"авария тонера ({alarm.title[:60]})")
        else:
            _add_rec(None, mfp.id, mfp.name, "авария тонера — модель не в реестре")

    mfu_total = db.scalar(
        select(func.count(CI.id))
        .join(CIType, CIType.id == CI.ci_type_id).where(CIType.code == "mfu")
    ) or 0
    mfu_with_pages = db.scalar(
        select(func.count(CI.id))
        .join(CIType, CIType.id == CI.ci_type_id)
        .where(CIType.code == "mfu", CI.attributes.has_key("pages_total"))
    ) or 0

    return {
        "cartridges": {
            "by_status": cart_by_status,
            "requests": requests_open,
            "recommended": recommended,
            "pages": {
                "mfu_total": mfu_total,
                "with_pages": mfu_with_pages,
                "sync_enabled": bool(cartpages.get_settings(db).get("enabled")),
            },
        },
    } | {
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
