"""Картриджи (B2): реестр единиц, конечный автомат статусов, установка в МФУ.

Инварианты сервиса (спецификация v3):
- переходы только по ALLOWED; терминальный DISCARDED;
- IN_USE возможен только с mfp_id КЕ типа mfu, модель МФУ обязана быть
  в каноническом реестре (raw или alias) И в матрице совместимости модели
  картриджа — жёсткая проверка, без лазеек;
- слот: не более одного IN_USE на (МФУ, цвет) — страховка partial-unique БД;
- SERVICE->IN_STOCK = возврат с заправки (refill_count+1);
- каждое изменение — событие в cartridge_event (mfp_id снапшотом).

Права: чтение — любой аутентифицированный; создание/правка/переходы —
engineer+admin; удаление — admin (в том числе hard-delete списанных, чтобы
закрывать цикл tmp-данных).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
import datetime
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError

from app import cartlifecycle, cartmodels
from app.audit import log_action
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app import export as csvx
from app.db import SessionLocal
from app.models import (
    AuditAction,
    CartCompat,
    CartModel,
    Cartridge,
    CartridgeAction,
    CartridgeColor,
    CartridgeEvent,
    CartridgeStatus,
    CI,
    CIType,
    MfpModel,
    Role,
)
from app.schemas import (
    CartridgeCreate,
    CartridgeDetailOut,
    CartridgeEventOut,
    CartridgeMetaOut,
    MovementRow,
    StockReportRow,
    CartridgeOut,
    CartridgePatch,
    CartridgeTransitionIn,
    MfpCartridgesOut,
    MfpModelOut,
    Page,
)

router = APIRouter(tags=["cartridges"])

WRITE = [Role.ADMIN, Role.ENGINEER]

ALLOWED: dict[CartridgeStatus, set[CartridgeStatus]] = {
    CartridgeStatus.IN_STOCK: {CartridgeStatus.IN_USE, CartridgeStatus.DISCARDED},
    CartridgeStatus.IN_USE: {CartridgeStatus.IN_STOCK, CartridgeStatus.SERVICE},
    CartridgeStatus.SERVICE: {CartridgeStatus.IN_STOCK, CartridgeStatus.DISCARDED},
    CartridgeStatus.DISCARDED: set(),
}

# Подписи цветов — зеркало frontend cartStatuses.js (для серверного CSV).
CART_COLOR_LABELS = {
    "k": "Чёрный (K)",
    "c": "Голубой (C)",
    "m": "Пурпурный (M)",
    "y": "Жёлтый (Y)",
    "mono": "Моно",
    "waste": "Отработка",
}


def _status(key: str) -> CartridgeStatus:
    try:
        return CartridgeStatus(key)
    except ValueError:
        raise HTTPException(422, f"Неизвестный статус «{key}»") from None


def _resolve_mfp_model(db, ci: CI) -> MfpModel | None:
    """Канон модели МФУ по атрибуту model: прямое совпадение канона или alias."""
    raw = (ci.attributes or {}).get("model")
    if not raw or not str(raw).strip():
        return None
    raw = str(raw).strip()
    canon = cartmodels.normalize_model(raw)
    m = db.scalar(select(MfpModel).where(MfpModel.canonical == canon))
    if m is not None:
        return m
    return db.scalar(
        select(MfpModel).where(MfpModel.aliases.has_key(raw))  # noqa: E711 — JSONB ключ
    )


def _mfp_canon_map(db, mfp_ids: set[int]) -> dict[int, str | None]:
    """M-6 (аудит): пакетный резолв канона для страницы списка.
    _resolve_mfp_model на строку = до 2 запросов на единицу (N+1); здесь —
    один select КЕ + один реестра, нормализация на Python. Семантика
    идентична _resolve_mfp_model (canonical → иначе alias по raw)."""
    if not mfp_ids:
        return {}
    models = db.scalars(select(MfpModel)).all()
    canon_keys = {m.canonical for m in models}
    alias_map: dict[str, str] = {}
    for m in models:
        for key in (m.aliases or {}):
            alias_map.setdefault(key, m.canonical)
    out: dict[int, str | None] = {}
    for cid, attrs in db.execute(
        select(CI.id, CI.attributes).where(CI.id.in_(mfp_ids))
    ).all():
        raw = (attrs or {}).get("model")
        if not raw or not str(raw).strip():
            out[cid] = None
            continue
        raw = str(raw).strip()
        norm = cartmodels.normalize_model(raw)
        out[cid] = norm if norm in canon_keys else alias_map.get(raw)
    return out


def _pages_total(ci: CI) -> int | None:
    try:
        v = (ci.attributes or {}).get("pages_total")
        return int(v) if v is not None and str(v).strip() != "" else None
    except (TypeError, ValueError):
        return None


def _out(db, c: Cartridge, canon_map: dict[int, str | None] | None = None) -> CartridgeOut:
    o = CartridgeOut(
        id=c.id,
        name=c.name,
        cart_model_id=c.cart_model_id,
        model=c.cart_model.model if c.cart_model else "?",
        manufacturer=c.cart_model.manufacturer if c.cart_model else None,
        color=c.color,
        inv_no=c.inv_no,
        sn=c.sn,
        status=c.status.value,
        location=c.location,
        mfp_id=c.mfp_id,
        mfp_name=c.mfp.name if c.mfp else None,
        mfp_pages_total=_pages_total(c.mfp) if c.mfp else None,
        installed_counter=c.installed_counter,
        last_removed_counter=c.last_removed_counter,
        refill_count=c.refill_count,
        resource_pages=c.cart_model.resource_pages if c.cart_model else None,
        compatible_mfp_model_ids=[m.id for m in (c.cart_model.mfp_models if c.cart_model else [])],
        comment=c.comment,
        created_at=c.created_at,
        updated_at=c.updated_at,
    )
    # K-4 (аудит 2026-10-28): снапшота установки нет (картридж поставили до
    # появления счётчика) -> расход НЕВЕДОМ, а не «от нуля»: иначе на единицу
    # вешаются пожизненные страницы устройства и дашборд ложно рекомендует закупку.
    if (
        c.status == CartridgeStatus.IN_USE
        and c.mfp
        and o.mfp_pages_total is not None
        and c.installed_counter is not None
    ):
        o.used_pages = max(o.mfp_pages_total - c.installed_counter, 0)
    elif (
        c.last_removed_counter is not None
        and c.installed_counter is not None
        and c.last_removed_counter >= c.installed_counter
    ):
        o.used_pages = c.last_removed_counter - c.installed_counter
    if c.mfp_id:
        if canon_map is not None:
            o.mfp_model_canonical = canon_map.get(c.mfp_id)
        else:
            mm = _resolve_mfp_model(db, c.mfp)
            o.mfp_model_canonical = mm.canonical if mm else None
    return o


def _add_event(db, c: Cartridge, action: CartridgeAction, user, from_s=None, to_s=None,
               mfp_id=None, comment=None):
    db.add(CartridgeEvent(
        cartridge_id=c.id, action=action,
        from_status=from_s.value if from_s else None,
        to_status=to_s.value if to_s else None,
        mfp_id=mfp_id, username=user.username if user else None, comment=comment,
    ))


def _get(db, cartridge_id: int) -> Cartridge:
    c = db.get(Cartridge, cartridge_id)
    if c is None:
        raise HTTPException(404, "Картридж не найден")
    return c


# ---------------------------------------------------------------------------
@router.get("/api/cartridges", response_model=Page[CartridgeOut], summary="Реестр картриджей")
def list_cartridges(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    q: str | None = Query(default=None, max_length=64),
    status: list[str] | None = Query(default=None),
    mfp: int | None = None,
    mfp_model_id: int | None = None,
    cart_model_id: int | None = None,
    location: str | None = Query(default=None, max_length=128),
    sort: str | None = None,
    order: str = Query(default="asc", pattern="^(asc|desc)$"),
):
    stmt = select(Cartridge)
    if q:
        like = f"%{q}%"
        stmt = stmt.join(CartModel).where(
            or_(
                Cartridge.name.ilike(like),
                Cartridge.inv_no.ilike(like),
                Cartridge.sn.ilike(like),
                CartModel.model.ilike(like),
            )
        )
    if status:
        vals = []
        for key in status:
            vals.append(_status(key))
        stmt = stmt.where(Cartridge.status.in_(vals))
    if mfp:
        stmt = stmt.where(Cartridge.mfp_id == mfp)
    if mfp_model_id:
        stmt = stmt.where(
            Cartridge.cart_model_id.in_(
                select(CartCompat.cart_model_id).where(
                    CartCompat.mfp_model_id == mfp_model_id
                )
            )
        )
    if cart_model_id:
        stmt = stmt.where(Cartridge.cart_model_id == cart_model_id)
    if location:
        stmt = stmt.where(Cartridge.location.ilike(f"%{location}%"))

    sort_map = {
        "name": Cartridge.name,
        "status": Cartridge.status,
        "inv_no": Cartridge.inv_no,
        "created_at": Cartridge.created_at,
        "updated_at": Cartridge.updated_at,
    }
    col = sort_map.get(sort or "", Cartridge.id)
    stmt = stmt.order_by(col.desc() if order == "desc" else col.asc())

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(stmt.offset((page - 1) * page_size).limit(page_size)).all()
    canon_map = _mfp_canon_map(db, {c.mfp_id for c in rows if c.mfp_id})
    return Page[CartridgeOut](
        items=[_out(db, c, canon_map=canon_map) for c in rows],
        total=total, page=page, page_size=page_size,
    )


@router.get(
    "/api/cartridges/export",
    summary="Экспорт картриджей в CSV (серверный, наследует фильтры)",
)
def export_cartridges(
    db: DbSession,
    q: str | None = Query(default=None, max_length=64),
    status: list[str] | None = Query(default=None),
    mfp: int | None = None,
    mfp_model_id: int | None = None,
    cart_model_id: int | None = None,
    location: str | None = Query(default=None, max_length=128),
    sort: str | None = None,
    order: str = Query(default="asc", pattern="^(asc|desc)$"),
):
    """R2-4-паттерн: весь отфильтрованный набор, порядок = сортировке списка;
    подписи статусов — из витрины ``cart_lifecycle`` (B5)."""
    conds = []
    if q:
        like = f"%{q}%"
        conds.append(
            or_(
                Cartridge.name.ilike(like),
                Cartridge.inv_no.ilike(like),
                Cartridge.sn.ilike(like),
                CartModel.model.ilike(like),
            )
        )
    if status:
        conds.append(Cartridge.status.in_([_status(k) for k in status]))
    if mfp:
        conds.append(Cartridge.mfp_id == mfp)
    if mfp_model_id:
        conds.append(
            Cartridge.cart_model_id.in_(
                select(CartCompat.cart_model_id).where(
                    CartCompat.mfp_model_id == mfp_model_id
                )
            )
        )
    if cart_model_id:
        conds.append(Cartridge.cart_model_id == cart_model_id)
    if location:
        conds.append(Cartridge.location.ilike(f"%{location}%"))

    sort_map = {
        "name": Cartridge.name,
        "status": Cartridge.status,
        "inv_no": Cartridge.inv_no,
        "created_at": Cartridge.created_at,
        "updated_at": Cartridge.updated_at,
    }
    col = sort_map.get(sort or "", Cartridge.id)
    order_clauses = [col.desc() if order == "desc" else col.asc()]

    def make_rows(page: int, page_size: int):
        with SessionLocal() as s:
            stmt = (
                select(
                    Cartridge.inv_no,
                    Cartridge.name,
                    CartModel.model,
                    Cartridge.color,
                    Cartridge.status,
                    CI.name,
                    Cartridge.location,
                    CartModel.resource_pages,
                    Cartridge.installed_counter,
                    Cartridge.refill_count,
                    Cartridge.sn,
                    Cartridge.created_at,
                )
                .join(CartModel, CartModel.id == Cartridge.cart_model_id)
                .outerjoin(CI, CI.id == Cartridge.mfp_id)
            )
            for cond in conds:
                stmt = stmt.where(cond)
            stmt = (
                stmt.order_by(*order_clauses)
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
            status_labels = cartlifecycle.labels(s)
            rows = []
            for r in s.execute(stmt).all():
                color_val = r.color.value if hasattr(r.color, "value") else str(r.color)
                status_val = r.status.value if hasattr(r.status, "value") else str(r.status)
                rows.append(
                    [
                        r.inv_no or "",
                        r.name,
                        r.model,
                        CART_COLOR_LABELS.get(color_val, color_val),
                        status_labels.get(status_val, status_val),
                        r[5] or "",
                        r.location or "",
                        r.resource_pages or "",
                        r.installed_counter if r.installed_counter is not None else "",
                        r.refill_count or 0,
                        r.sn or "",
                        csvx.fmt_dt(r.created_at),
                    ]
                )
            return rows

    return csvx.csv_stream_response(
        [
            "Инвентарный №",
            "Наименование",
            "Модель",
            "Цвет",
            "Статус",
            "МФУ",
            "Локация",
            "Ресурс, стр.",
            "Счётчик установки",
            "Заправок",
            "Серийный №",
            "Создан",
        ],
        make_rows,
        "cmdb_cartridges",
    )


@router.get("/api/cartridges/meta", response_model=CartridgeMetaOut, summary="Автомат/справочники для UI")
def cartridges_meta(db: DbSession):
    mfus = db.scalars(
        select(MfpModel).order_by(MfpModel.display)
    ).all()
    # фильтр «Локация»: фактические значения реестра + известные площадки КЕ
    # (рабочий ключ locations + исторический location — паттерн ci.meta)
    locs = set(db.scalars(
        select(Cartridge.location).where(
            Cartridge.location.isnot(None), Cartridge.location != ""
        )
    ).all())
    locs |= set(db.scalars(select(CI.attributes["locations"].astext).distinct()).all())
    locs |= set(db.scalars(select(CI.attributes["location"].astext).distinct()).all())
    return CartridgeMetaOut(
        statuses=cartlifecycle.get_settings(db)["cart"],
        allowed_transitions={
            s.value: sorted(t.value for t in ts) for s, ts in ALLOWED.items()
        },
        mfu_models=[
            MfpModelOut(
                id=m.id, canonical=m.canonical, display=m.display,
                aliases=m.aliases or {},
            ).model_dump()
            for m in mfus
        ],
        locations=sorted(v for v in locs if v),
    )


_MOV_LABELS = {
    "created": "Оприходовано",
    "installed": "Установлено",
    "removed": "Снято",
    "refilled": "Заправлено",
    "disposed": "Списано",
    "edited": "Правка карточки",
    "status_changed": "Смена статуса",
}


def _used_pages_or_none(c: Cartridge, pages_total: int | None) -> int | None:
    """Расход единицы — та же семантика, что у ``_out`` (K-4)."""
    if c.status == CartridgeStatus.IN_USE:
        if pages_total is None or c.installed_counter is None:
            return None
        return max(pages_total - c.installed_counter, 0)
    if (
        c.last_removed_counter is not None
        and c.installed_counter is not None
        and c.last_removed_counter >= c.installed_counter
    ):
        return c.last_removed_counter - c.installed_counter
    return None


@router.get(
    "/api/cartridges/report/stock",
    response_model=list[StockReportRow],
    summary="Отчёт «Остатки по моделям» (format=csv|json, UX Этап-2)",
)
def report_stock(
    db: DbSession,
    format: str | None = Query(default=None, pattern="^(csv|json)$"),
):
    """Один ORM-запрос без N+1: счётчики статусов + запас страниц склада +
    средний израсходованный ресурс живых единиц (семантика расхода — как у
    ``_out``, K-4)."""
    rows = db.execute(
        select(Cartridge, CartModel.model, CartModel.color, CartModel.resource_pages, CI)
        .join(CartModel, Cartridge.cart_model_id == CartModel.id)
        .outerjoin(CI, Cartridge.mfp_id == CI.id)
        .order_by(CartModel.model, Cartridge.id)
    ).all()
    stats = {}
    meta = {}
    for c, model, color, resource, ci in rows:
        st = stats.setdefault(c.cart_model_id, {'cnt': {}, 'pcts': [], 'stock_pages': 0})
        st['cnt'][c.status] = st['cnt'].get(c.status, 0) + 1
        if c.status == CartridgeStatus.IN_STOCK and resource:
            st['stock_pages'] += resource
        if c.status != CartridgeStatus.DISCARDED and resource:
            used = _used_pages_or_none(
                c, _pages_total(ci) if ci is not None else None
            )
            if used is not None:
                st['pcts'].append(round(100 * used / resource, 1))
        meta[c.cart_model_id] = (model, str(color.value), resource)

    build = [
        StockReportRow(
            model=meta[mid][0],
            color=meta[mid][1],
            resource_pages=meta[mid][2],
            in_stock=st['cnt'].get(CartridgeStatus.IN_STOCK, 0),
            in_use=st['cnt'].get(CartridgeStatus.IN_USE, 0),
            service=st['cnt'].get(CartridgeStatus.SERVICE, 0),
            discarded=st['cnt'].get(CartridgeStatus.DISCARDED, 0),
            stock_pages=st['stock_pages'],
            avg_used_pct=(round(sum(st['pcts']) / len(st['pcts']), 1) if st['pcts'] else None),
        )
        for mid, st in sorted(stats.items(), key=lambda kv: meta[kv[0]][0])
    ]
    if format == 'csv':

        def make_rows(page: int, page_size: int):
            if page != 1:
                return []
            return [
                [
                    r.model, r.color,
                    r.resource_pages if r.resource_pages is not None else '',
                    r.in_stock, r.stock_pages, r.in_use, r.service, r.discarded,
                    (f'{r.avg_used_pct:g}' if r.avg_used_pct is not None else 'нет данных'),
                ]
                for r in build
            ]

        return csvx.csv_stream_response(
            ['Модель', 'Цвет', 'Ресурс, стр.', 'На складе, шт.', 'Запас, стр.',
             'В работе', 'На заправке', 'Списано', 'Расход ресурса, % (сред.)'],
            make_rows,
            'cmdb_stock_report',
        )
    return build


@router.get(
    '/api/cartridges/report/movements',
    response_model=list[MovementRow],
    summary='Отчёт «Движение за период» (from/to ISO-даты, format=csv|json)',
)
def report_movements(
    db: DbSession,
    from_: datetime.date | None = Query(default=None, alias='from'),
    to_: datetime.date | None = Query(default=None, alias='to'),
    format: str | None = Query(default=None, pattern='^(csv|json)$'),
):
    if from_ and to_ and from_ > to_:
        raise HTTPException(422, 'Начало периода позже конца')
    q = (
        select(CartridgeEvent.action, CartModel.model, func.count())
        .select_from(CartridgeEvent)
        .join(Cartridge, CartridgeEvent.cartridge_id == Cartridge.id)
        .join(CartModel, Cartridge.cart_model_id == CartModel.id)
    )
    # created_at — TIMESTAMPTZ: границы периода делаем aware-UTC
    dt_from = (
        datetime.datetime.combine(from_, datetime.time(0, 0), tzinfo=datetime.timezone.utc)
        if from_ else None
    )
    dt_to = (
        datetime.datetime.combine(
            to_ + datetime.timedelta(days=1), datetime.time(0, 0), tzinfo=datetime.timezone.utc
        )
        if to_ else None
    )
    if dt_from is not None:
        q = q.where(CartridgeEvent.created_at >= dt_from)
    if dt_to is not None:
        q = q.where(CartridgeEvent.created_at < dt_to)
    rows = db.execute(
        q.group_by(CartridgeEvent.action, CartModel.model)
        .order_by(CartridgeEvent.action, CartModel.model)
    ).all()
    build = [
        MovementRow(action=a.value, label=_MOV_LABELS.get(a.value, a.value), model=m, count=n)
        for a, m, n in rows
    ]
    if format == 'csv':

        def make_rows(page: int, page_size: int):
            if page != 1:
                return []
            return [[r.label, r.model, r.count] for r in build]

        return csvx.csv_stream_response(
            ['Событие', 'Модель', 'Количество'], make_rows, 'cmdb_movements_report'
        )
    return build


@router.get("/api/cartridges/{cartridge_id}", response_model=CartridgeDetailOut, summary="Карточка картриджа")
def get_cartridge(cartridge_id: int, db: DbSession):
    c = _get(db, cartridge_id)
    events = db.scalars(
        select(CartridgeEvent)
        .where(CartridgeEvent.cartridge_id == c.id)
        .order_by(CartridgeEvent.created_at.desc(), CartridgeEvent.id.desc())
    ).all()
    base = _out(db, c).model_dump()
    base["events"] = [CartridgeEventOut.model_validate(e) for e in events]
    return CartridgeDetailOut(**base)


@router.post(
    "/api/cartridges",
    response_model=CartridgeOut,
    status_code=201,
    dependencies=[require_role(*WRITE)],
    summary="Оприходовать картридж (всегда на складе)",
)
def create_cartridge(payload: CartridgeCreate, db: DbSession, user: CurrentUser):
    cm = db.get(CartModel, payload.cart_model_id)
    if cm is None:
        raise HTTPException(422, "Модель картриджа не найдена")
    if not cm.active:
        raise HTTPException(422, f"Модель «{cm.model}» деактивирована")
    inv = (payload.inv_no or "").strip() or None
    if inv and db.scalar(select(Cartridge.id).where(Cartridge.inv_no == inv)):
        raise HTTPException(409, f"Инвентарный номер «{inv}» уже занят")
    n = db.scalar(
        select(func.count(Cartridge.id)).where(Cartridge.cart_model_id == cm.id)
    ) or 0
    name = (payload.name or "").strip() or f"{cm.model} №{n + 1}"
    c = Cartridge(
        cart_model_id=cm.id,
        color=cm.color,
        name=name,
        inv_no=inv,
        sn=(payload.sn or "").strip() or None,
        location=(payload.location or "").strip() or None,
        status=CartridgeStatus.IN_STOCK,
        comment=(payload.comment or "").strip() or None,
    )
    db.add(c)
    # M-3 (аудит): предварительная проверка inv_no — check-then-write; при
    # гонке спасает unique-индекс, но падать 500 он не должен (паттерн K-1/K-2).
    try:
        db.flush()
        _add_event(db, c, CartridgeAction.CREATED, user, to_s=CartridgeStatus.IN_STOCK)
        log_action(
            db, action=AuditAction.CREATE, entity_type="cartridge", entity_id=c.id,
            username=user.username if user else None, new_value=name,
        )
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Инвентарный номер уже занят — повторите") from None
    db.refresh(c)
    return _out(db, c)


@router.patch(
    "/api/cartridges/{cartridge_id}",
    response_model=CartridgeOut,
    dependencies=[require_role(*WRITE)],
    summary="Правка описательных полей (статус — только через /transition)",
)
def patch_cartridge(cartridge_id: int, payload: CartridgePatch, db: DbSession, user: CurrentUser):
    c = _get(db, cartridge_id)
    data = payload.model_dump(exclude_unset=True)
    if "inv_no" in data:
        inv = (data["inv_no"] or "").strip() or None
        clash = db.scalar(
            select(Cartridge.id).where(Cartridge.inv_no == inv, Cartridge.id != c.id)
        ) if inv else None
        if clash:
            raise HTTPException(409, f"Инвентарный номер «{inv}» уже занят")
        c.inv_no = inv
    for field in ("sn", "location", "comment", "name"):
        if field in data:
            setattr(c, field, (data[field] or "").strip() or None)
    _add_event(db, c, CartridgeAction.EDITED, user, mfp_id=c.mfp_id)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="cartridge", entity_id=c.id,
        username=user.username if user else None, field_name="edit",
    )
    try:
        db.commit()
    except IntegrityError:  # M-3: гонка inv_no между проверкой и записью
        db.rollback()
        raise HTTPException(409, "Инвентарный номер уже занят — повторите") from None
    db.refresh(c)
    return _out(db, c)


@router.post(
    "/api/cartridges/{cartridge_id}/transition",
    response_model=CartridgeOut,
    dependencies=[require_role(*WRITE)],
    summary="Перевод по автомату: установка/снятие/заправка/списание",
)
def transition_cartridge(
    cartridge_id: int, payload: CartridgeTransitionIn, db: DbSession, user: CurrentUser
):
    c = _get(db, cartridge_id)
    frm = c.status
    to = _status(payload.to_status)
    if to not in ALLOWED[frm]:
        raise HTTPException(
            422, f"Переход «{frm.value} → {to.value}» запрещён"
        )

    if to == CartridgeStatus.IN_USE:
        if not payload.mfp_id:
            raise HTTPException(422, "Для «В работе» укажите МФУ")
        mfp_ci = db.get(CI, payload.mfp_id)
        if mfp_ci is None:
            raise HTTPException(404, "МФУ не найден")
        type_code = db.scalar(select(CIType.code).where(CIType.id == mfp_ci.ci_type_id))
        if type_code != "mfu":
            raise HTTPException(422, "Картридж устанавливается только в КЕ типа «МФУ»")
        mm = _resolve_mfp_model(db, mfp_ci)
        if mm is None:
            raw = (mfp_ci.attributes or {}).get("model") or "— не указана —"
            raise HTTPException(
                422,
                f"Модель МФУ «{raw}» не внесена в справочник канонов — добавьте её "
                "(админ: «Модели картриджей» → вкладка канона → найти по живым данным)",
            )
        if not any(m.id == mm.id for m in c.cart_model.mfp_models):
            raise HTTPException(
                422,
                f"Модель картриджа «{c.cart_model.model}» несовместима с МФУ "
                f"«{mm.display}» — проверьте матрицу совместимости",
            )
        busy = db.scalar(
            select(Cartridge).where(
                Cartridge.mfp_id == mfp_ci.id,
                Cartridge.color == c.color,
                Cartridge.status == CartridgeStatus.IN_USE,
                Cartridge.id != c.id,
            )
        )
        if busy:
            raise HTTPException(
                409, f"Слот «{c.color.value}» этого МФУ занят: «{busy.name}»"
            )
        c.mfp_id = mfp_ci.id
        c.installed_counter = _pages_total(mfp_ci)
        # UX Этап-1: единица «в работе» лежит там же, где её МФУ — наследуем
        # площадку КЕ (рабочий ключ locations / исторический location);
        # у МФУ без площадки пользовательскую локацию не трогаем.
        _mp = mfp_ci.attributes or {}
        _loc = _mp.get("locations") or _mp.get("location")
        if _loc:
            c.location = str(_loc)
        _add_event(db, c, CartridgeAction.INSTALLED, user, from_s=frm, to_s=to,
                   mfp_id=mfp_ci.id, comment=payload.comment)

    elif to == CartridgeStatus.IN_STOCK:
        if frm == CartridgeStatus.IN_USE:
            # съём на склад (без заправки): помечаем снятие счётчиком
            c.last_removed_counter = _pages_total(c.mfp) if c.mfp else None
            _add_event(db, c, CartridgeAction.REMOVED, user, from_s=frm, to_s=to,
                       mfp_id=c.mfp_id, comment=payload.comment)
            c.mfp_id = None
        else:  # SERVICE -> IN_STOCK: возврат с заправки
            c.refill_count += 1
            _add_event(db, c, CartridgeAction.REFILLED, user, from_s=frm, to_s=to,
                       mfp_id=c.mfp_id, comment=payload.comment)
    elif to == CartridgeStatus.SERVICE:
        c.last_removed_counter = _pages_total(c.mfp) if c.mfp else None
        _add_event(db, c, CartridgeAction.REMOVED, user, from_s=frm, to_s=to,
                   mfp_id=c.mfp_id, comment=payload.comment)
        c.mfp_id = None
    elif to == CartridgeStatus.DISCARDED:
        _add_event(db, c, CartridgeAction.DISPOSED, user, from_s=frm, to_s=to,
                   mfp_id=c.mfp_id, comment=payload.comment)
        c.mfp_id = None
        # K-5 (аудит 2026-10-28): снапшот установки НЕ обнуляем — статус
        # терминальный, обнуление необратимо убивает пару (installed, last_removed)
        # и расход картриджа после списания не восстановить никогда.
        # Слот освобождается ранее (съём on_use->service/in_stock обнуляет mfp_id).

    c.status = to
    log_action(
        db, action=AuditAction.UPDATE, entity_type="cartridge", entity_id=c.id,
        username=user.username if user else None, field_name="status",
        old_value=frm.value, new_value=to.value,
    )
    db.flush()
    # M-2 (аудит): partial-unique слота при гонке даёт UniqueViolation —
    # превращаем в честный 409. Ловим строго IntegrityError: раньше
    # except-Exception маскировал под «слот занят» любые сбои коммита
    # (пропаж соединения, битые FK) — дебаг начинал врать.
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Слот уже занят — перезагрузите список") from None
    db.refresh(c)
    return _out(db, c)


@router.delete(
    "/api/cartridges/{cartridge_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удаление: складская единица без переходов или списанная (hard)",
)
def delete_cartridge(cartridge_id: int, db: DbSession, user: CurrentUser):
    c = _get(db, cartridge_id)
    events = db.scalar(
        select(func.count(CartridgeEvent.id)).where(CartridgeEvent.cartridge_id == c.id)
    ) or 0
    deletable = c.status == CartridgeStatus.DISCARDED or (
        c.status == CartridgeStatus.IN_STOCK and events <= 1
    )
    if not deletable:
        raise HTTPException(
            409, "Удалять можно складскую единицу без переходов или списанную"
        )
    log_action(
        db, action=AuditAction.DELETE, entity_type="cartridge", entity_id=c.id,
        username=user.username if user else None, old_value=c.name,
    )
    db.delete(c)  # события — CASCADE
    db.commit()


# ---------------------------------------------------------------------------
@router.get(
    "/api/ci/{ci_id}/cartridges",
    response_model=MfpCartridgesOut,
    summary="Картриджи МФУ: текущие по слотам + последние события",
)
def mfp_cartridges(ci_id: int, db: DbSession):
    mfp_ci = db.get(CI, ci_id)
    if mfp_ci is None:
        raise HTTPException(404, "КЕ не найдена")
    type_code = db.scalar(select(CIType.code).where(CIType.id == mfp_ci.ci_type_id))
    if type_code != "mfu":
        return MfpCartridgesOut(is_mfu=False)
    current = db.scalars(
        select(Cartridge)
        .where(Cartridge.mfp_id == ci_id, Cartridge.status == CartridgeStatus.IN_USE)
        .order_by(Cartridge.color)
    ).all()
    recent = db.scalars(
        select(CartridgeEvent)
        .where(CartridgeEvent.mfp_id == ci_id)
        .order_by(CartridgeEvent.created_at.desc(), CartridgeEvent.id.desc())
        .limit(50)
    ).all()
    mm = _resolve_mfp_model(db, mfp_ci)  # один канон на всю страницу (M-6)
    return MfpCartridgesOut(
        is_mfu=True,
        current=[_out(db, c, canon_map={ci_id: mm.canonical if mm else None})
                 for c in current],
        recent=[CartridgeEventOut.model_validate(e) for e in recent],
    )
