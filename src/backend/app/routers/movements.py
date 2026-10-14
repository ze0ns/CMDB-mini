"""Журнал приёма-передачи: реестр всех актов перемещений КЕ.

Каждая запись перемещения КЕ (``ci_movement``) является актом приёма-передачи
(при необходимости — без номера). Журнал отдаёт срез по всем перемещениям с
фильтрами и печатной формой по каждому (см. ``/ci/:id/act/:movementId``).
"""
from __future__ import annotations

from datetime import date
from typing import Literal

from fastapi import APIRouter, Query
from sqlalchemy import func, or_, select

from app.deps import DbSession, PageParam, PageSizeParam
from app.models import CI, CIMovement
from app.schemas import MovementListItem, Page

router = APIRouter(prefix="/api/movements", tags=["movements"])


@router.get(
    "",
    response_model=Page[MovementListItem],
    summary="Журнал приёма-передачи (реестр актов)",
)
def list_movements(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    q: str | None = Query(default=None, description="Поиск: № акта, КЕ, ФИО"),
    date_from: date | None = Query(default=None, description="Перемещения с даты"),
    date_to: date | None = Query(default=None, description="Перемещения по дату"),
    ci_id: int | None = Query(default=None, description="Фильтр по КЕ"),
    with_act_only: bool = Query(default=False, description="Только с номером акта"),
    sort: str | None = Query(
        default=None,
        description="R2-6 сортировка: created_at, act_date, act_number, ci_name, from_name, to_name, moved_by",
    ),
    order: Literal["asc", "desc"] | None = Query(
        default=None, description="Направление; по умолчанию created_at/act_date — desc"
    ),
):
    sort_map = {
        "created_at": CIMovement.created_at,
        "act_date": CIMovement.act_date,
        "act_number": CIMovement.act_number,
        "ci_name": CI.name,
        "from_name": CIMovement.from_name,
        "to_name": CIMovement.to_name,
        "moved_by": CIMovement.moved_by,
    }
    conditions = []
    if q:
        pattern = f"%{q}%"
        conditions.append(
            or_(
                CIMovement.act_number.ilike(pattern),
                CIMovement.from_name.ilike(pattern),
                CIMovement.to_name.ilike(pattern),
                CI.name.ilike(pattern),
            )
        )
    if date_from:
        conditions.append(func.date(CIMovement.created_at) >= date_from)
    if date_to:
        conditions.append(func.date(CIMovement.created_at) <= date_to)
    if ci_id:
        conditions.append(CIMovement.ci_id == ci_id)
    if with_act_only:
        conditions.append(CIMovement.act_number.isnot(None))

    total = db.scalar(
        select(func.count(CIMovement.id))
        .join(CI, CI.id == CIMovement.ci_id)
        .where(*conditions)
    ) or 0

    sort_key = sort or "created_at"
    sort_col = sort_map.get(sort_key) or CIMovement.created_at
    if order is not None:
        descending = order == "desc"
    else:
        # историческое поведение журнала: новые сверху; явно названным полям
        # по умолчанию asc (строка в if-else ниже использует descending)
        descending = sort_key in ("created_at", "act_date")
    rows = db.execute(
        select(CIMovement, CI.name)
        .join(CI, CI.id == CIMovement.ci_id)
        .where(*conditions)
        .order_by(
            sort_col.desc() if descending else sort_col.asc(),
            CIMovement.id.desc(),
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    items = [
        MovementListItem(
            id=m.id,
            ci_id=m.ci_id,
            ci_name=ci_name,
            act_number=m.act_number,
            act_date=m.act_date,
            from_name=m.from_name,
            to_name=m.to_name,
            moved_by=m.moved_by,
            condition=m.condition,
            comment=m.comment,
            created_at=m.created_at,
        )
        for m, ci_name in rows
    ]
    return Page[MovementListItem](
        items=items, total=total, page=page, page_size=page_size
    )
