"""Журнал аудита (ТЗ 4.7): только чтение, удаление запрещено."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, select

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
):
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

    total = db.scalar(count_stmt) or 0
    rows = db.scalars(
        stmt.order_by(AuditLog.created_at.desc())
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
