"""Журнал аудита (ТЗ 4.7): только чтение, удаление запрещено."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import Text, cast, func, or_, select

from app.deps import DbSession, PageParam, PageSizeParam
from app.models import AuditAction, AuditLog, Role
from app.schemas import AuditOut, Page

router = APIRouter(prefix="/api/audit", tags=["audit"])


@router.get("", response_model=Page[AuditOut], summary="Журнал изменений")
def list_audit(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    entity_type: str | None = None,
    entity_id: int | None = None,
    action: AuditAction | None = None,
    username: str | None = None,
    q: str | None = Query(
        default=None,
        description="R2-6 поиск: логин, тип/ид сущности, действие, значения изменений",
    ),
    sort: str | None = Query(
        default=None,
        description="R2-6 сортировка: created_at, username, action, entity_type, entity_id",
    ),
    order: Literal["asc", "desc"] | None = Query(default=None),
):
    sort_map = {
        "created_at": AuditLog.created_at,
        "username": AuditLog.username,
        "action": AuditLog.action,
        "entity_type": AuditLog.entity_type,
        "entity_id": AuditLog.entity_id,
    }
    stmt = select(AuditLog)
    count_stmt = select(func.count(AuditLog.id))
    for cond in (
        (AuditLog.entity_type == entity_type) if entity_type else None,
        (AuditLog.entity_id == entity_id) if entity_id is not None else None,
        (AuditLog.action == action) if action else None,
        (AuditLog.username == username) if username else None,
    ):
        if cond is not None:
            stmt = stmt.where(cond)
            count_stmt = count_stmt.where(cond)

    if q:
        pattern = f"%{q}%"
        cond = or_(
            AuditLog.username.ilike(pattern),
            AuditLog.entity_type.ilike(pattern),
            AuditLog.field_name.ilike(pattern),
            AuditLog.old_value.ilike(pattern),
            AuditLog.new_value.ilike(pattern),
            cast(AuditLog.entity_id, Text).ilike(pattern),
        )
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = db.scalar(count_stmt) or 0
    sort_key = sort or "created_at"
    sort_col = sort_map.get(sort_key) or AuditLog.created_at
    if order is not None:
        descending = order == "desc"
    else:
        descending = sort_key in ("created_at", "entity_id")
    rows = db.scalars(
        stmt.order_by(
            sort_col.desc() if descending else sort_col.asc(), AuditLog.id.desc()
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return Page[AuditOut](
        items=[AuditOut.model_validate(r) for r in rows],
        total=total, page=page, page_size=page_size,
    )


@router.get("/{log_id}", response_model=AuditOut, summary="Запись журнала")
def get_audit_entry(log_id: int, db: DbSession):
    entry = db.get(AuditLog, log_id)
    if entry is None:
        raise HTTPException(404, "Запись не найдена")
    return AuditOut.model_validate(entry)


# Намеренно НЕТ эндпоинтов удаления: физическое удаление логов запрещено (ТЗ 4.7).
