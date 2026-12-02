"""ИТ-Активы: контейнеры, объединяющие КЕ и ПО (m2m, ITAM).

Жизненный цикл: CRUD самого актива (admin/engineer) + привязка/отвязка
конфигурационных единиц и позиций ПО (admin/engineer). Просмотр — любой
аутентифицированный пользователь; удаление актива — только admin.
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, or_, select

from app import export as csvx
from app import lifecycle
from app.audit import log_action, log_model_changes
from app.db import SessionLocal
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app.models import (
    Alarm,
    AlarmSeverity,
    AlarmState,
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
    AssetCIRef,
    CIRef,
    ItAssetGroup,
    ItAssetsGroupedOut,
    ItAssetCIAttach,
    ItAssetCreate,
    ItAssetDetail,
    ItAssetFromCIs,
    ItAssetOut,
    ItAssetSoftwareAttach,
    ItAssetUpdate,
    Page,
    SoftwareOut,
    ZabbixNodeOut,
)

router = APIRouter(prefix="/api/it-assets", tags=["it-assets"])

ASSET_SORT_FIELDS = {
    "name": ItAsset.name,
    "asset_code": ItAsset.asset_code,
    "category": ItAsset.category,
    "status": ItAsset.status,
    "cost": ItAsset.cost,
    "owner": ItAsset.owner,
    "created_at": ItAsset.created_at,
}


def _asset_conditions(q, status, category) -> list:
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
    return conditions


def _asset_order(sort, order) -> tuple:
    col = ASSET_SORT_FIELDS.get(sort or "")
    if col is None:
        return (ItAsset.id,)
    return ((col.asc() if order == "asc" else col.desc()), ItAsset.id)


def _get_asset(db: DbSession, asset_id: int) -> ItAsset:
    asset = db.get(ItAsset, asset_id)
    if asset is None:
        raise HTTPException(404, "ИТ-актив не найден")
    return asset


def _ci_ref(ci: CI) -> CIRef:
    return CIRef(id=ci.id, name=ci.name, type_code=ci.ci_type.code, status=ci.status)


_SEVERITY_RANK = {AlarmSeverity.HIGH: 1, AlarmSeverity.DISASTER: 2}


def _asset_cis_zabbix(db: DbSession, asset: ItAsset) -> list[AssetCIRef]:
    """КЕ актива, дополненные данными узла сети из Zabbix.

    Для КЕ с zabbix_host_id указываем сам узел, группы Zabbix и активные
    аварии High/Disaster (ТЗ: подсветка только таких критичных проблем).
    """
    cis = list(asset.cis)
    problems: dict[int, int] = {}
    severity: dict[int, str] = {}
    zabbix_ids = [c.id for c in cis if c.zabbix_host_id]
    if zabbix_ids:
        for a in db.scalars(
            select(Alarm).where(
                Alarm.ci_id.in_(zabbix_ids),
                Alarm.state == AlarmState.PROBLEM,
                Alarm.severity.in_([AlarmSeverity.HIGH, AlarmSeverity.DISASTER]),
            )
        ).all():
            problems[a.ci_id] = problems.get(a.ci_id, 0) + 1
            if severity.get(a.ci_id) is None or _SEVERITY_RANK.get(
                a.severity, 0
            ) > _SEVERITY_RANK.get(severity[a.ci_id], 0):
                severity[a.ci_id] = a.severity

    result: list[AssetCIRef] = []
    for c in cis:
        ref = _ci_ref(c)
        if not c.zabbix_host_id:
            result.append(AssetCIRef(**ref.model_dump(), zabbix=None))
            continue
        groups = (c.attributes or {}).get("zabbix_groups") or []
        node = ZabbixNodeOut(
            host_id=c.zabbix_host_id,
            status=c.status,
            groups=list(groups),
            problems=problems.get(c.id, 0),
            highest_severity=severity.get(c.id),
        )
        result.append(AssetCIRef(**ref.model_dump(), zabbix=node))
    return result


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
    sort: str | None = Query(
        default=None,
        description="Серверная сортировка (P1-4): name, asset_code, category, status, cost, owner, created_at",
    ),
    order: Literal["asc", "desc"] = Query(default="asc", description="Направление сортировки"),
):
    # R2: единый набор фильтров/сортировки со списком и экспортом
    conditions = _asset_conditions(q, status, category)

    count_stmt = select(func.count(ItAsset.id))
    stmt = select(ItAsset)
    for cond in conditions:
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = db.scalar(count_stmt) or 0
    stmt = stmt.order_by(*_asset_order(sort, order))
    rows = db.scalars(
        stmt.offset((page - 1) * page_size).limit(page_size)
    ).all()
    return Page[ItAssetOut](
        items=[ItAssetOut.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


# ---------------------------------------------------------------------------
# R2-4: серверный CSV-экспорт (все отфильтрованные строки, видимый порядок)
# ---------------------------------------------------------------------------
@router.get("/export", summary="Экспорт ИТ-Активов в CSV (серверный)")
def export_assets(
    q: str | None = None,
    status: ItAssetStatus | None = None,
    category: str | None = None,
    sort: str | None = None,
    order: Literal["asc", "desc"] = "asc",
):
    conds = _asset_conditions(q, status, category)
    order_clauses = _asset_order(sort, order)

    def make_rows(page: int, page_size: int):
        with SessionLocal() as s:
            stmt = select(ItAsset)
            for cond in conds:
                stmt = stmt.where(cond)
            stmt = stmt.order_by(*order_clauses).offset((page - 1) * page_size).limit(page_size)
            # подписи этапов — из настройки `lifecycle` (дефолт = export.py)
            status_labels = lifecycle.labels(s, "it")
            return [
                [
                    r.id,
                    r.name,
                    r.asset_code or "",
                    csvx.ASSET_CATEGORY_LABELS.get(r.category, r.category),
                    r.owner or "",
                    status_labels.get(
                        r.status.value if hasattr(r.status, "value") else str(r.status),
                        str(r.status),
                    ),
                    "" if r.cost is None else str(r.cost),
                    csvx.fmt_date(r.purchase_date),
                    r.description or "",
                ]
                for r in s.scalars(stmt).all()
            ]

    return csvx.csv_stream_response(
        [
            "№",
            "Название",
            "Инв. №",
            "Категория",
            "Владелец",
            "Статус",
            "Стоимость, ₽",
            "Дата покупки",
            "Описание",
        ],
        make_rows,
        "cmdb_it_assets",
    )


# ---------------------------------------------------------------------------
# R2-5: серверная группировка по категории — cap на группу, DOM bounded
# ---------------------------------------------------------------------------
@router.get("/grouped", response_model=ItAssetsGroupedOut, summary="ИТ-Активы по категориям (серверно)")
def list_assets_grouped(
    db: DbSession,
    q: str | None = None,
    status: ItAssetStatus | None = None,
    category: str | None = None,
    per_group: int = Query(default=50, ge=1, le=200, description="Строк на группу"),
):
    conds = _asset_conditions(q, status, category)
    rn = func.row_number().over(partition_by=ItAsset.category, order_by=ItAsset.id).label("rn")
    subq = select(ItAsset.id.label("id"), ItAsset.category.label("category"), rn)
    for cond in conds:
        subq = subq.where(cond)
    subq = subq.subquery()
    picked = db.execute(
        select(subq.c.id, subq.c.category).where(subq.c.rn <= per_group)
    ).all()

    count_stmt = select(ItAsset.category, func.count(ItAsset.id))
    for cond in conds:
        count_stmt = count_stmt.where(cond)
    counts = dict(db.execute(count_stmt.group_by(ItAsset.category)).all())

    ids_by_cat: dict[str, list[int]] = {}
    for aid, cat in picked:
        ids_by_cat.setdefault(cat, []).append(aid)

    assets: dict[int, ItAsset] = {}
    if ids_by_cat:
        all_ids = [aid for lst in ids_by_cat.values() for aid in lst]
        for a in db.scalars(select(ItAsset).where(ItAsset.id.in_(all_ids))).all():
            assets[a.id] = a

    order_of = {c: i for i, c in enumerate(csvx.ASSET_CATEGORY_LABELS)}
    groups = []
    for cat in sorted(ids_by_cat, key=lambda c: (order_of.get(c, 99), c or "")):
        items = [ItAssetOut.model_validate(assets[aid]) for aid in sorted(ids_by_cat[cat])]
        groups.append(
            ItAssetGroup(category=cat, total=counts.get(cat, len(items)), items=items)
        )
    return ItAssetsGroupedOut(
        per_group=per_group,
        total=sum(counts.values()),
        groups=groups,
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


@router.post(
    "/from-cis",
    response_model=ItAssetOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Создать ИТ-актив из выбранных КЕ",
)
def create_asset_from_cis(payload: ItAssetFromCIs, db: DbSession, user: CurrentUser):
    """Атомарно: актив + включение выбранных КЕ (реестр КЕ → выделение).

    Пример: фильтр по ответственному → выделение его ПК/мониторов →
    «РМ Макарчук» с этим составом. Все КЕ должны существовать (иначе
    422 — состав не «недоезжает» частично); КЕ, уже привязанные к
    другим активам, остаются привязанными (связь многие-ко-многим) и
    добавляются в новый. ci_ids дедуплицируются.
    """
    if payload.asset_code and db.scalar(
        select(ItAsset).where(ItAsset.asset_code == payload.asset_code)
    ):
        raise HTTPException(409, "Актив с таким инвентарным номером уже существует")
    wanted = list(dict.fromkeys(payload.ci_ids))
    cis = db.scalars(select(CI).where(CI.id.in_(wanted))).all()
    missing = sorted(set(wanted) - {c.id for c in cis})
    if missing:
        raise HTTPException(422, f"КЕ не найдены: {', '.join(map(str, missing))}")

    asset = ItAsset(
        name=payload.name,
        asset_code=payload.asset_code,
        category=payload.category,
        description=payload.description,
        owner=payload.owner,
        status=payload.status,
    )
    db.add(asset)
    db.flush()
    for ci in cis:
        db.add(ItAssetCI(it_asset_id=asset.id, ci_id=ci.id))
    log_action(
        db, action=AuditAction.CREATE, entity_type="it_asset", entity_id=asset.id,
        username=user.username, new_value=asset.name,
    )
    log_action(
        db, action=AuditAction.MAPPING, entity_type="it_asset", entity_id=asset.id,
        username=user.username,
        new_value=f"{len(cis)} КЕ: {', '.join(str(c.id) for c in cis[:50])}",
    )
    db.commit()
    db.refresh(asset)
    return asset


@router.get("/{asset_id}", response_model=ItAssetDetail, summary="Карточка ИТ-актива")
def get_asset(asset_id: int, db: DbSession):
    asset = _get_asset(db, asset_id)
    return ItAssetDetail(
        **ItAssetOut.model_validate(asset).model_dump(),
        cis=_asset_cis_zabbix(db, asset),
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