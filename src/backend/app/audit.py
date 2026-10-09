"""Audit trail service: запись изменений в audit_log.

Правила ТЗ:
- фиксируется любое действие (create/update/delete/mapping) с автором, временем
  и старым/новым значением поля;
- физическое удаление логов запрещено (триггер на уровне БД + отсутствие
  эндпоинтов удаления).
"""
from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.models import AuditAction, AuditLog

_MAX_VALUE_LEN = 1000  # защита от раздувания больших JSON в логе

# Блок 2 аудита: секреты не попадают в журнал аудита (ни в старые, ни в новые
# значения, ни в снимки объекта).
_SENSITIVE_FIELDS = frozenset({"password_hash", "license_key"})


def _is_sensitive(name: str) -> bool:
    """Поле считается секретным и исключается из аудита."""
    n = name.lower()
    return (
        n in _SENSITIVE_FIELDS
        or n.endswith("_password")
        or n.endswith("_token")
        or "secret" in n
    )


def _fmt(value: Any) -> str | None:
    if value is None:
        return None
    import enum

    if isinstance(value, enum.Enum):
        value = value.value
    if isinstance(value, (dict, list)):
        import json

        text = json.dumps(value, ensure_ascii=False, default=str)
    else:
        text = str(value)
    return text[:_MAX_VALUE_LEN]


def log_action(
    db: Session,
    *,
    action: AuditAction,
    entity_type: str,
    entity_id: int | None = None,
    username: str | None = None,
    field_name: str | None = None,
    old_value: Any = None,
    new_value: Any = None,
    commit: bool = False,
) -> AuditLog:
    """Добавить запись аудита (не удалять!)."""
    entry = AuditLog(
        username=username,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        field_name=field_name,
        old_value=_fmt(old_value),
        new_value=_fmt(new_value),
    )
    db.add(entry)
    if commit:
        db.commit()
    return entry


def log_model_changes(
    db: Session,
    obj: Any,
    *,
    action: AuditAction,
    username: str | None = None,
    exclude: tuple[str, ...] = ("created_at", "updated_at"),
) -> None:
    """Записать изменения всех изменённых полей ORM-объекта (flush уже сделан)."""
    from sqlalchemy import inspect as sa_inspect

    state = sa_inspect(obj)
    entity_type = type(obj).__tablename__
    entity_id = getattr(obj, "id", None)

    if action is AuditAction.UPDATE:
        for attr in state.attrs:
            if attr.key in exclude or _is_sensitive(attr.key):
                continue
            hist = attr.load_history()
            if not hist.has_changes():
                continue
            old = hist.deleted[0] if hist.deleted else None
            new = hist.added[0] if hist.added else None
            if old == new:
                continue
            log_action(
                db,
                action=action,
                entity_type=entity_type,
                entity_id=entity_id,
                username=username,
                field_name=attr.key,
                old_value=old,
                new_value=new,
            )
    else:  # CREATE / DELETE — фиксируем снимок объекта
        snapshot = {
            attr.key: getattr(obj, attr.key, None)
            for attr in state.attrs
            if attr.key not in exclude and not _is_sensitive(attr.key)
        }
        log_action(
            db,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            username=username,
            old_value=snapshot if action is AuditAction.DELETE else None,
            new_value=snapshot if action is AuditAction.CREATE else None,
        )
