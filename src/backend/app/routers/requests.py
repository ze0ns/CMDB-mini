"""Заявки на закупку картриджей (B3): жизненный цикл и приёмка.

Статусы заявки: DRAFT («В закупку») -> ORDERED («В закупке») -> RECEIVED
(полная приёмка) или CANCELLED (admin, пока не было приёмки). Приёмка
частичная: received_qty растёт, остаток остаётся в ORDERED; при каждом
приёме на склад автоматически встают единицы Carttridge in_stock с трассировкой
purchase_request_id — счётчик единиц в позиции никогда не превышает qty.

Номер «ЗК-ГГГГ-NNNN» выдаёт сквозной счётчик в integration_setting
(ключ purchase_counter, паттерн inventory): год сменился — счётчик заново.

Права: чтение — все; создание/правка(draft)/переводы/приёмка — engineer+admin;
отмена и удаление — admin.
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import IntegrityError

from app.audit import log_action
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app.models import (
    AuditAction,
    CartModel,
    Cartridge,
    CartridgeAction,
    CartridgeEvent,
    CartridgeStatus,
    IntegrationSetting,
    PurchaseRequest,
    PurchaseRequestItem,
    PurchaseRequestStatus,
    Role,
)
from app.schemas import (
    Page,
    PurchaseRequestIn,
    PurchaseRequestOut,
    PurchaseRequestPatch,
    ReceiveIn,
    RequestTransitionIn,
)

router = APIRouter(prefix="/api/requests", tags=["purchase-requests"])

WRITE = [Role.ADMIN, Role.ENGINEER]

STATUS_LABELS = {
    PurchaseRequestStatus.DRAFT: "В закупку",
    PurchaseRequestStatus.ORDERED: "В закупке",
    PurchaseRequestStatus.RECEIVED: "Принято",
    PurchaseRequestStatus.CANCELLED: "Отменена",
}


# K-2 (аудит 2026-10-28): сквозной счётчик номеров читается-изменяется в
# JSONB без блокировки — параллельные заявки давали одинаковый номер и
# второй коммит падал IntegrityError на unique number (500). Паттерн
# pg_advisory_xact_lock — как в integrations/zabbix.py; лок держится до
# commit транзакции заявки, поэтому второй поток ждёт и читает свежее last.
_COUNTER_LOCK = 7374303


def _next_number(db) -> str:
    db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": _COUNTER_LOCK})
    year = datetime.now(timezone.utc).year
    row = db.get(IntegrationSetting, "purchase_counter")
    value = dict(row.value or {}) if row else {}
    if value.get("year") != year:
        value = {"year": year, "last": 0}
    value["last"] = int(value.get("last", 0)) + 1
    number = f"ЗК-{year}-{value['last']:04d}"
    if row is None:
        db.add(IntegrationSetting(key="purchase_counter", value=value))
    else:
        row.value = value
    return number


def _out(db, r: PurchaseRequest, units_hint: int | None = None) -> PurchaseRequestOut:
    items = []
    for it in r.items:
        cm = it.cart_model
        items.append({
            "id": it.id,
            "cart_model_id": it.cart_model_id,
            "model": cm.model if cm else "?",
            "color": it.cart_model.color if it.cart_model else None,
            "qty": it.qty,
            "received_qty": it.received_qty,
        })
    if units_hint is None:  # M-6: список отдаёт готовый map, синглтон — считает сам
        units_hint = db.scalar(
            select(func.count(Cartridge.id)).where(
                Cartridge.purchase_request_id == r.id
            )
        ) or 0
    return PurchaseRequestOut(
        id=r.id,
        number=r.number,
        status=r.status.value,
        comment=r.comment,
        created_by=r.created_by,
        created_at=r.created_at,
        updated_at=r.updated_at,
        items=items,
        units_created=units_hint,
    )


def _lock_request(db, rid: int) -> None:
    """K-3 (аудит 2026-10-28): приёмка/переход сериализуются блокировкой
    родительской строки. Без неё два параллельных POST /receive видели
    received_qty=0, оба проходили лимит и создавали qty x 2 единиц на склад
    (переприёмка с необратимыми единицами + lost update счётчика).
    Позиции — дочерние строки той же транзакции: лок родителя их покрывает."""
    db.execute(
        select(PurchaseRequest.id)
        .where(PurchaseRequest.id == rid)
        .with_for_update()
    )


def _get(db, rid: int) -> PurchaseRequest:
    r = db.get(PurchaseRequest, rid)
    if r is None:
        raise HTTPException(404, "Заявка не найдена")
    return r


def _validate_items(db, items) -> None:
    if not items:
        return
    ids = {i.cart_model_id for i in items}
    found = set(db.scalars(select(CartModel.id).where(CartModel.id.in_(ids))).all())
    missing = ids - found
    if missing:
        raise HTTPException(422, f"Нет таких моделей картриджей: {sorted(missing)}")
    if len(ids) != len(items):
        raise HTTPException(422, "Одна модель не может быть двумя позициями — объедините количество")


def _replace_items(db, r: PurchaseRequest, items) -> None:
    r.items.clear()
    for line in items:
        r.items.append(
            PurchaseRequestItem(cart_model_id=line.cart_model_id, qty=line.qty)
        )


# ---------------------------------------------------------------------------
@router.get("", response_model=Page[PurchaseRequestOut], summary="Заявки на закупку")
def list_requests(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    status: str | None = None,
    q: str | None = Query(default=None, max_length=64),
):
    stmt = select(PurchaseRequest)
    if status:
        try:
            stmt = stmt.where(PurchaseRequest.status == PurchaseRequestStatus(status))
        except ValueError:
            raise HTTPException(422, f"Неизвестный статус «{status}»") from None
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            or_(
                PurchaseRequest.number.ilike(like),
                PurchaseRequest.comment.ilike(like),
                PurchaseRequest.items.any(
                    PurchaseRequestItem.cart_model_id.in_(
                        select(CartModel.id).where(CartModel.model.ilike(like))
                    )
                ),
            )
        )
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(
        stmt.order_by(PurchaseRequest.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    # M-6: количество трассированных единиц — один GROUP BY вместо запроса на строку
    counts = dict(db.execute(
        select(Cartridge.purchase_request_id, func.count(Cartridge.id))
        .where(Cartridge.purchase_request_id.in_([r.id for r in rows]))
        .group_by(Cartridge.purchase_request_id)
    ).all()) if rows else {}
    return Page[PurchaseRequestOut](
        items=[_out(db, r, units_hint=counts.get(r.id, 0)) for r in rows],
        total=total, page=page, page_size=page_size,
    )


@router.get("/statuses", summary="Статусы заявок (подписи для UI)", response_model=list[dict])
def request_statuses():
    return [
        {"key": s.value, "label": lbl}
        for s, lbl in STATUS_LABELS.items()
    ]


@router.get("/{request_id}", response_model=PurchaseRequestOut, summary="Заявка: позиции и приёмка")
def get_request(request_id: int, db: DbSession):
    return _out(db, _get(db, request_id))


@router.post(
    "",
    response_model=PurchaseRequestOut,
    status_code=201,
    dependencies=[require_role(*WRITE)],
    summary="Создать заявку (draft = «В закупку»)",
)
def create_request(payload: PurchaseRequestIn, db: DbSession, user: CurrentUser):
    _validate_items(db, payload.items)
    r = PurchaseRequest(
        number=_next_number(db),
        status=PurchaseRequestStatus.DRAFT,
        comment=(payload.comment or "").strip() or None,
        created_by=user.username if user else None,
    )
    _replace_items(db, r, payload.items)
    db.add(r)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="purchase_request",
        entity_id=r.id, username=user.username if user else None, new_value=r.number,
    )
    try:
        db.commit()
    except IntegrityError:  # defense-in-depth: гонка номера/удаленная модель
        db.rollback()
        raise HTTPException(409, "Заявка не создана — повторите отправку") from None
    db.refresh(r)
    return _out(db, r)


@router.patch(
    "/{request_id}",
    response_model=PurchaseRequestOut,
    dependencies=[require_role(*WRITE)],
    summary="Правка заявки (только draft)",
)
def patch_request(request_id: int, payload: PurchaseRequestPatch, db: DbSession, user: CurrentUser):
    r = _get(db, request_id)
    if r.status != PurchaseRequestStatus.DRAFT:
        raise HTTPException(409, "Менять можно только заявку «в закупку» (draft)")
    if payload.comment is not None:
        r.comment = payload.comment.strip() or None
    if payload.items is not None:
        _validate_items(db, payload.items)
        _replace_items(db, r, payload.items)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="purchase_request", entity_id=r.id,
        username=user.username if user else None, field_name="edit",
    )
    db.commit()
    db.refresh(r)
    return _out(db, r)


@router.post(
    "/{request_id}/transition",
    response_model=PurchaseRequestOut,
    dependencies=[require_role(*WRITE)],
    summary="Перевод: ordered (в закупку отправлена) / cancelled (admin)",
)
def transition_request(request_id: int, payload: RequestTransitionIn, db: DbSession, user: CurrentUser):
    _lock_request(db, request_id)
    r = _get(db, request_id)
    to = payload.to
    if to == "ordered":
        if r.status != PurchaseRequestStatus.DRAFT:
            raise HTTPException(422, "В «закупку» отправляют только из «в закупку» (draft)")
        if not r.items:
            raise HTTPException(422, "Заявка без позиций не отправляется")
        r.status = PurchaseRequestStatus.ORDERED
    elif to == "cancelled":
        if user is None or user.role != Role.ADMIN:
            raise HTTPException(403, "Отменять заявку может только администратор")
        if r.status not in (PurchaseRequestStatus.DRAFT, PurchaseRequestStatus.ORDERED):
            raise HTTPException(422, f"Из статуса «{STATUS_LABELS[r.status]}» отменить нельзя")
        received = db.scalar(
            select(func.coalesce(func.sum(PurchaseRequestItem.received_qty), 0))
            .where(PurchaseRequestItem.request_id == r.id)
        ) or 0
        if received:
            raise HTTPException(409, "По заявке уже была приёмка — отмена невозможна")
        r.status = PurchaseRequestStatus.CANCELLED
    else:
        raise HTTPException(422, "to должен быть ordered или cancelled")
    log_action(
        db, action=AuditAction.UPDATE, entity_type="purchase_request", entity_id=r.id,
        username=user.username if user else None, field_name="status",
        new_value=to,
    )
    db.commit()
    db.refresh(r)
    return _out(db, r)


@router.post(
    "/{request_id}/receive",
    response_model=PurchaseRequestOut,
    dependencies=[require_role(*WRITE)],
    summary="Приёмка (частичная): новые позиции -> единицы на склад",
)
def receive_request(request_id: int, payload: ReceiveIn, db: DbSession, user: CurrentUser):
    """Приёмка создаёт по qty единиц модели в in_stock с именами «<модель> №N»
    (N — сквозной счётчик по модели) и трассировкой purchase_request_id.
    Полное покрытие всех позиций автоматически закрывает заявку (received)."""
    _lock_request(db, request_id)
    r = _get(db, request_id)
    if r.status != PurchaseRequestStatus.ORDERED:
        raise HTTPException(422, "Принимать можно только заявку «в закупке»")
    by_id = {it.id: it for it in r.items}
    seen: set[int] = set()
    planned: list[tuple[PurchaseRequestItem, int]] = []
    for line in payload.lines:
        it = by_id.get(line.item_id)
        if it is None:
            raise HTTPException(422, f"Позиция {line.item_id} не из этой заявки")
        if line.item_id in seen:
            raise HTTPException(422, f"Позиция {line.item_id} упомянут дважды")
        seen.add(line.item_id)
        if it.received_qty + line.qty > it.qty:
            raise HTTPException(
                422,
                f"Нельзя принять {it.received_qty + line.qty} из {it.qty} (модель "
                f"{it.cart_model.model if it.cart_model else '?'})",
            )
        planned.append((it, line.qty))

    comment = (payload.comment or "").strip() or f"приёмка {r.number}"
    created = 0
    for it, qty in planned:
        base = db.scalar(
            select(func.count(Cartridge.id)).where(Cartridge.cart_model_id == it.cart_model_id)
        ) or 0
        for i in range(qty):
            c = Cartridge(
                cart_model_id=it.cart_model_id,
                color=it.cart_model.color,
                name=f"{it.cart_model.model} №{base + i + 1}",
                status=CartridgeStatus.IN_STOCK,
                purchase_request_id=r.id,
            )
            db.add(c)
            db.flush()
            db.add(CartridgeEvent(
                cartridge_id=c.id, action=CartridgeAction.CREATED,
                to_status=CartridgeStatus.IN_STOCK.value,
                username=user.username if user else None, comment=comment,
            ))
            created += 1
        it.received_qty += qty

    fully = all(item.received_qty >= item.qty for item in r.items)
    if fully:
        r.status = PurchaseRequestStatus.RECEIVED
    log_action(
        db, action=AuditAction.UPDATE, entity_type="purchase_request", entity_id=r.id,
        username=user.username if user else None, field_name="receive",
        new_value=f"+{created} шт{', закрыта' if fully else ''}",
    )
    db.commit()
    db.refresh(r)
    return _out(db, r)


@router.delete(
    "/{request_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удаление: draft/cancelled или без оставшихся единиц",
)
def delete_request(request_id: int, db: DbSession, user: CurrentUser):
    r = _get(db, request_id)
    units = db.scalar(
        select(func.count(Cartridge.id)).where(Cartridge.purchase_request_id == r.id)
    ) or 0
    if units:
        raise HTTPException(
            409, f"К заявке привязано {units} ед. картриджей — сначала удалите/спишите их"
        )
    # позиции снимает cascade отношения; leftover-защитой выше была проверка единиц
    db.delete(r)
    log_action(
        db, action=AuditAction.DELETE, entity_type="purchase_request", entity_id=r.id,
        username=user.username if user else None, old_value=r.number,
    )
    db.commit()
