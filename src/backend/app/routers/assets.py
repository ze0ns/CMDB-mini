"""Учет ПО и лицензий (ТЗ 4.5): справочники, утилизация, экспирация."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, select

from app.audit import log_action, log_model_changes
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app.models import (
    AuditAction,
    CISoftware,
    License,
    LicenseType,
    Role,
    Software,
    SoftwareType,
    User,
)
from app.schemas import (
    AssignSoftwareIn,
    CISoftwareItem,
    LicenseCreate,
    LicenseOut,
    LicenseUpdate,
    LicenseWithUtil,
    Page,
    SoftwareCreate,
    SoftwareOut,
    SoftwareUpdate,
)

router = APIRouter(prefix="/api/assets", tags=["software-license"])


# ---------------------------------------------------------------------------
# Справочник ПО
# ---------------------------------------------------------------------------
@router.get("/software", response_model=Page[SoftwareOut], summary="Список ПО")
def list_software(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    q: str | None = Query(default=None, description="поиск по имени/вендору"),
    sw_type: SoftwareType | None = None,
):
    stmt = select(Software)
    count_stmt = select(func.count(Software.id))
    if q:
        pattern = f"%{q}%"
        cond = Software.name.ilike(pattern) | Software.vendor.ilike(pattern)
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)
    if sw_type:
        stmt = stmt.where(Software.sw_type == sw_type)
        count_stmt = count_stmt.where(Software.sw_type == sw_type)

    total = db.scalar(count_stmt) or 0
    rows = db.scalars(
        stmt.order_by(Software.name)
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return Page[SoftwareOut](
        items=[SoftwareOut.model_validate(r) for r in rows],
        total=total, page=page, page_size=page_size,
    )


@router.post(
    "/software",
    response_model=SoftwareOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Добавить ПО",
)
def create_software(payload: SoftwareCreate, db: DbSession, user: CurrentUser):
    sw = Software(**payload.model_dump())
    db.add(sw)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="software", entity_id=sw.id,
        username=user.username if user else None, new_value=sw.name,
    )
    db.commit()
    db.refresh(sw)
    return sw


@router.patch(
    "/software/{sw_id}",
    response_model=SoftwareOut,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Изменить ПО",
)
def update_software(sw_id: int, payload: SoftwareUpdate, db: DbSession, user: CurrentUser):
    sw = db.get(Software, sw_id)
    if sw is None:
        raise HTTPException(404, "ПО не найдено")
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(sw, key, value)
    log_model_changes(db, sw, action=AuditAction.UPDATE,
                      username=user.username if user else None)
    db.flush()
    db.commit()
    db.refresh(sw)
    return sw


@router.delete(
    "/software/{sw_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить ПО",
)
def delete_software(sw_id: int, db: DbSession, user: CurrentUser):
    sw = db.get(Software, sw_id)
    if sw is None:
        raise HTTPException(404, "ПО не найдено")
    db.delete(sw)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="software", entity_id=sw_id,
        username=user.username if user else None, old_value=sw.name,
    )
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Лицензии + расчет утилизации (ТЗ 4.5)
# ---------------------------------------------------------------------------
def _utilization(db: DbSession, software_id: int) -> tuple[int, int]:
    """(куплено мест, назначено) по всем лицензиям данного ПО."""
    purchased = db.scalar(
        select(func.coalesce(func.sum(License.purchase_qty), 0)).where(
            License.software_id == software_id
        )
    ) or 0
    assigned = db.scalar(
        select(func.count(CISoftware.id)).where(
            CISoftware.software_id == software_id
        )
    ) or 0
    return int(purchased), int(assigned)


def _utilization_map(db: DbSession, software_ids) -> dict[int, tuple[int, int]]:
    """Пакетный расчёт утилизации: 2 запроса на все ПО (Блок 3, N+1).

    Заменяет вызов ``_utilization`` в цикле, который давал 2 запроса на
    каждую лицензию.
    """
    ids = list(dict.fromkeys(s for s in software_ids if s is not None))
    if not ids:
        return {}
    purchased: dict[int, int] = dict(
        db.execute(
            select(License.software_id, func.sum(License.purchase_qty))
            .where(License.software_id.in_(ids))
            .group_by(License.software_id)
        ).all()
    )
    assigned: dict[int, int] = dict(
        db.execute(
            select(CISoftware.software_id, func.count(CISoftware.id))
            .where(CISoftware.software_id.in_(ids))
            .group_by(CISoftware.software_id)
        ).all()
    )
    return {
        sid: (int(purchased.get(sid, 0) or 0), int(assigned.get(sid, 0) or 0))
        for sid in ids
    }


def _license_out(lic: License, *, include_key: bool) -> LicenseOut:
    """Сериализовать лицензию; ключ показываем только администратору (Блок 2)."""
    data = LicenseOut.model_validate(lic)
    if not include_key and data.license_key:
        data = data.model_copy(update={"license_key": "***"})
    return data


def _is_admin(user: User | None) -> bool:
    return user is not None and user.role == Role.ADMIN


@router.get(
    "/licenses",
    response_model=Page[LicenseWithUtil],
    summary="Список лицензий с утилизацией",
)
def list_licenses(
    db: DbSession,
    user: CurrentUser,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    software_id: int | None = None,
    expiring_days: int | None = Query(
        default=None, ge=0, description="истекающие в течение N дней"
    ),
):
    stmt = select(License)
    count_stmt = select(func.count(License.id))
    if software_id:
        stmt = stmt.where(License.software_id == software_id)
        count_stmt = count_stmt.where(License.software_id == software_id)
    if expiring_days is not None:
        limit = datetime.now(timezone.utc) + timedelta(days=expiring_days)
        cond = License.expires_at.between(datetime.now(timezone.utc), limit)
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = db.scalar(count_stmt) or 0
    rows = db.scalars(
        stmt.order_by(License.expires_at.asc().nulls_last())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    items = []
    include_key = _is_admin(user)
    util = _utilization_map(db, [l.software_id for l in rows])
    for lic in rows:
        purchased, assigned = util.get(lic.software_id, (0, 0))
        items.append(
            LicenseWithUtil(
                **_license_out(lic, include_key=include_key).model_dump(),
                assigned=assigned,
                available=max(purchased - assigned, 0),
            )
        )
    return Page[LicenseWithUtil](
        items=items, total=total, page=page, page_size=page_size
    )


@router.post(
    "/licenses",
    response_model=LicenseWithUtil,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Добавить лицензию",
)
def create_license(payload: LicenseCreate, db: DbSession, user: CurrentUser):
    if db.get(Software, payload.software_id) is None:
        raise HTTPException(422, "ПО не существует")
    lic = License(**payload.model_dump())
    db.add(lic)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="license", entity_id=lic.id,
        username=user.username if user else None,
        new_value=f"{lic.contract_number or lic.id} x{lic.purchase_qty}",
    )
    db.commit()
    db.refresh(lic)
    purchased, assigned = _utilization(db, lic.software_id)
    return LicenseWithUtil(
        **_license_out(lic, include_key=_is_admin(user)).model_dump(),
        assigned=assigned, available=max(purchased - assigned, 0),
    )


@router.patch(
    "/licenses/{lic_id}",
    response_model=LicenseWithUtil,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Изменить лицензию",
)
def update_license(
    lic_id: int, payload: LicenseUpdate, db: DbSession, user: CurrentUser
):
    lic = db.get(License, lic_id)
    if lic is None:
        raise HTTPException(404, "Лицензия не найдена")
    data = payload.model_dump(exclude_unset=True)
    # D1 (UI-план, R0-1): не-администратор получает ключ замаскированным ("***"),
    # и отправление маски обратно не должно затирать реальное значение
    # (паттерн admin.py: api_token "***" = «не изменять»)
    if data.get("license_key") == "***":
        data.pop("license_key")
    for key, value in data.items():
        setattr(lic, key, value)
    log_model_changes(db, lic, action=AuditAction.UPDATE,
                      username=user.username if user else None)
    db.flush()
    db.commit()
    db.refresh(lic)
    purchased, assigned = _utilization(db, lic.software_id)
    return LicenseWithUtil(
        **_license_out(lic, include_key=_is_admin(user)).model_dump(),
        assigned=assigned, available=max(purchased - assigned, 0),
    )


@router.delete(
    "/licenses/{lic_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить лицензию",
)
def delete_license(lic_id: int, db: DbSession, user: CurrentUser):
    lic = db.get(License, lic_id)
    if lic is None:
        raise HTTPException(404, "Лицензия не найдена")
    db.delete(lic)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="license", entity_id=lic_id,
        username=user.username if user else None, old_value=lic.contract_number,
    )
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Назначение ПО на КЕ (для утилизации)
# ---------------------------------------------------------------------------
@router.post(
    "/ci/{ci_id}/software",
    response_model=CISoftwareItem,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Назначить ПО на КЕ",
)
def assign_software(
    ci_id: int, payload: AssignSoftwareIn, db: DbSession, user: CurrentUser
):
    sw = db.get(Software, payload.software_id)
    if sw is None:
        raise HTTPException(404, "ПО не найдено")
    from app.models import CI

    if db.get(CI, ci_id) is None:
        raise HTTPException(404, "КЕ не найдена")
    if payload.license_id:
        lic = db.get(License, payload.license_id)
        if lic is None or lic.software_id != payload.software_id:
            raise HTTPException(422, "Лицензия не принадлежит этому ПО")

    exists = db.scalar(
        select(CISoftware).where(
            CISoftware.ci_id == ci_id, CISoftware.software_id == payload.software_id
        )
    )
    if exists:
        raise HTTPException(409, "ПО уже назначено на эту КЕ")

    link = CISoftware(ci_id=ci_id, software_id=payload.software_id,
                      license_id=payload.license_id)
    db.add(link)
    db.flush()
    log_action(
        db, action=AuditAction.MAPPING, entity_type="ci_software", entity_id=link.id,
        username=user.username if user else None,
        new_value=f"ci:{ci_id} <- software:{payload.software_id}",
    )
    db.commit()
    db.refresh(link)
    return CISoftwareItem(
        software_id=sw.id, name=sw.name, vendor=sw.vendor, version=sw.version,
        license_id=link.license_id, license_expires_at=None,
    )


@router.delete(
    "/ci/{ci_id}/software/{sw_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Снять ПО с КЕ",
)
def unassign_software(ci_id: int, sw_id: int, db: DbSession, user: CurrentUser):
    link = db.scalar(
        select(CISoftware).where(
            CISoftware.ci_id == ci_id, CISoftware.software_id == sw_id
        )
    )
    if link is None:
        raise HTTPException(404, "Назначение не найдено")
    db.delete(link)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="ci_software", entity_id=link.id,
        username=user.username if user else None,
        old_value=f"ci:{ci_id} <- software:{sw_id}",
    )
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Дашборд: проблемные лицензии (ТЗ 4.5 / 6.1)
# ---------------------------------------------------------------------------
@router.get(
    "/licenses/alerts",
    response_model=dict,
    summary="Дефицит и истекающие лицензии",
)
def license_alerts(db: DbSession, warning_days: int = Query(default=30, ge=0)):
    now = datetime.now(timezone.utc)
    horizon = now + timedelta(days=warning_days)

    licenses = db.scalars(select(License)).all()
    expiring, deficit = [], []
    util = _utilization_map(db, [l.software_id for l in licenses])
    sw_names: dict[int, str] = dict(
        db.execute(
            select(Software.id, Software.name).where(
                Software.id.in_(list(dict.fromkeys(l.software_id for l in licenses)))
            )
        ).all()
    ) if licenses else {}
    for lic in licenses:
        purchased, assigned = util.get(lic.software_id, (0, 0))
        sw_name = sw_names.get(lic.software_id)
        available = purchased - assigned
        if available < 0:
            deficit.append({
                "license_id": lic.id,
                "software": sw_name,
                "purchased": purchased,
                "assigned": assigned,
                "shortage": -available,
            })
        if lic.expires_at and now <= lic.expires_at <= horizon:
            expiring.append({
                "license_id": lic.id,
                "software": sw_name,
                "expires_at": lic.expires_at.isoformat(),
                "days_left": (lic.expires_at - now).days,
            })
    return {"deficit": deficit, "expiring": expiring, "warning_days": warning_days}
