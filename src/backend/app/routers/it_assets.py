"""ИТ-Активы: контейнеры, объединяющие КЕ и ПО (m2m, ITAM).

Жизненный цикл: CRUD самого актива (admin/engineer) + привязка/отвязка
конфигурационных единиц и позиций ПО (admin/engineer). Просмотр — любой
аутентифицированный пользователь; удаление актива — только admin.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, or_, select

from app.audit import log_action, log_model_changes
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app.models import (
    AuditAction,
    CI,
    ItAsset,
    ItAssetCI,
    ItAssetSoftware,
    ItAssetStatus,
    Role,
    Software,
)
from app.schemas import (
    CIRef,
    ItAssetCIAttach,
    ItAssetCreate,
    ItAssetDetail,
    ItAssetOut,
    ItAssetSoftwareAttach,
    ItAssetUpdate,
    Page,
    SoftwareOut,
)

router = APIRouter(prefix="/api/it-assets", tags=["it-assets"])


def _get_asset(db: DbSession, asset_id: int) -> ItAsset:
    asset = db.get(ItAsset, asset_id)
    if asset is None:
        raise HTTPException(404, "ИТ-актив не найден")
    return asset


def _ci_ref(ci: CI) -> CIRef:
    return CIRef(id=ci.id, name=ci.name, type_code=ci.ci_type.code, status=ci.status)


# ---------------------------------------------------------------------------
# Список и CRUD
# ---------------------------------------------------------------------------
@router.get("", response_model=Page[ItAssetOut], summary="Реестр ИТ-активов")
def list_assets(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    q: str | None = Query(default=None, description="Поиск по названию/инв. номеру"),
    status: ItAssetStatus | None = None,
    category: str | None = Query(
        default=None, description="Категория (equipment | service | purchase | other)"
    ),
):
    conditions = []
    if q:
        pattern = f"%{q}%"
        conditions.append(
            or_(ItAsset.name.ilike(pattern), ItAsset.asset_code.ilike(pattern))
        )
    if status:
        conditions.append(ItAsset.status == status)
    if category:
        conditions.append(ItAsset.category == category)

    count_stmt = select(func.count(ItAsset.id))
    stmt = select(ItAsset)
    for cond in conditions:
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = db.scalar(count_stmt) or 0
    rows = db.scalars(
        stmt.order_by(ItAsset.id).offset((page - 1) * page_size).limit(page_size)
    ).all()
    return Page[ItAssetOut](
        items=[ItAssetOut.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post(
    "",
    response_model=ItAssetOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Создать ИТ-актив",
)
def create_asset(payload: ItAssetCreate, db: DbSession, user: CurrentUser):
    if payload.asset_code and db.scalar(
        select(ItAsset).where(ItAsset.asset_code == payload.asset_code)
    ):
        raise HTTPException(409, "Актив с таким инвентарным номером уже существует")
    asset = ItAsset(**payload.model_dump())
    db.add(asset)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="it_asset", entity_id=asset.id,
        username=user.username, new_value=asset.name,
    )
    db.commit()
    db.refresh(asset)
    return asset


@router.get("/{asset_id}", response_model=ItAssetDetail, summary="Карточка ИТ-актива")
def get_asset(asset_id: int, db: DbSession):
    asset = _get_asset(db, asset_id)
    return ItAssetDetail(
        **ItAssetOut.model_validate(asset).model_dump(),
        cis=[_ci_ref(c) for c in asset.cis],
        software=[SoftwareOut.model_validate(s) for s in asset.software],
    )


@router.patch(
    "/{asset_id}",
    response_model=ItAssetOut,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Изменить ИТ-актив",
)
def update_asset(asset_id: int, payload: ItAssetUpdate, db: DbSession, user: CurrentUser):
    asset = _get_asset(db, asset_id)
    data = payload.model_dump(exclude_unset=True)
    code = data.get("asset_code")
    if code:
        existing = db.scalar(
            select(ItAsset).where(
                ItAsset.asset_code == code, ItAsset.id != asset_id
            )
        )
        if existing:
            raise HTTPException(409, "Инвентарный номер занят другим активом")
    for key, value in data.items():
        setattr(asset, key, value)
    log_model_changes(
        db, asset, action=AuditAction.UPDATE, username=user.username
    )
    db.flush()
    db.commit()
    db.refresh(asset)
    return asset


@router.delete(
    "/{asset_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить ИТ-актив (только админ)",
)
def delete_asset(asset_id: int, db: DbSession, user: CurrentUser):
    asset = _get_asset(db, asset_id)
    name = asset.name
    db.delete(asset)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="it_asset", entity_id=asset_id,
        username=user.username, old_value=name,
    )
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Состав актива: привязка КЕ и ПО (m2m)
# ---------------------------------------------------------------------------
@router.post(
    "/{asset_id}/cis",
    response_model=CIRef,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Включить КЕ в состав актива",
)
def attach_ci(
    asset_id: int, payload: ItAssetCIAttach, db: DbSession, user: CurrentUser
):
    _get_asset(db, asset_id)
    ci = db.get(CI, payload.ci_id)
    if ci is None:
        raise HTTPException(404, "КЕ не найдена")
    if db.scalar(
        select(ItAssetCI.id).where(
            ItAssetCI.it_asset_id == asset_id, ItAssetCI.ci_id == ci.id
        )
    ):
        raise HTTPException(409, "КЕ уже включена в этот актив")
    db.add(ItAssetCI(it_asset_id=asset_id, ci_id=ci.id))
    db.flush()
    log_action(
        db, action=AuditAction.MAPPING, entity_type="it_asset", entity_id=asset_id,
        username=user.username, new_value=f"ci:{ci.id} ({ci.name})",
    )
    db.commit()
    return _ci_ref(ci)


@router.delete(
    "/{asset_id}/cis/{ci_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Исключить КЕ из состава актива",
)
def detach_ci(asset_id: int, ci_id: int, db: DbSession, user: CurrentUser):
    link = db.scalar(
        select(ItAssetCI).where(
            ItAssetCI.it_asset_id == asset_id, ItAssetCI.ci_id == ci_id
        )
    )
    if link is None:
        raise HTTPException(404, "КЕ не включена в этот актив")
    db.delete(link)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="it_asset", entity_id=asset_id,
        username=user.username, old_value=f"ci:{ci_id}",
    )
    db.commit()
    return None


@router.post(
    "/{asset_id}/software",
    response_model=SoftwareOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Включить ПО в состав актива",
)
def attach_software(
    asset_id: int, payload: ItAssetSoftwareAttach, db: DbSession, user: CurrentUser
):
    _get_asset(db, asset_id)
    sw = db.get(Software, payload.software_id)
    if sw is None:
        raise HTTPException(404, "ПО не найдено")
    if db.scalar(
        select(ItAssetSoftware.id).where(
            ItAssetSoftware.it_asset_id == asset_id,
            ItAssetSoftware.software_id == sw.id,
        )
    ):
        raise HTTPException(409, "ПО уже включено в этот актив")
    db.add(ItAssetSoftware(it_asset_id=asset_id, software_id=sw.id))
    db.flush()
    log_action(
        db, action=AuditAction.MAPPING, entity_type="it_asset", entity_id=asset_id,
        username=user.username, new_value=f"software:{sw.id} ({sw.name})",
    )
    db.commit()
    return SoftwareOut.model_validate(sw)


@router.delete(
    "/{asset_id}/software/{software_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Исключить ПО из состава актива",
)
def detach_software(
    asset_id: int, software_id: int, db: DbSession, user: CurrentUser
):
    link = db.scalar(
        select(ItAssetSoftware).where(
            ItAssetSoftware.it_asset_id == asset_id,
            ItAssetSoftware.software_id == software_id,
        )
    )
    if link is None:
        raise HTTPException(404, "ПО не включено в этот актив")
    db.delete(link)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="it_asset", entity_id=asset_id,
        username=user.username, old_value=f"software:{software_id}",
    )
    db.commit()
    return None