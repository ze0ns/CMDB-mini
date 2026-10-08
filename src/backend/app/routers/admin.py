"""Панель администрирования: интеграции, журналы синхронизации, уведомления."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app.audit import log_action
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app.integrations import ad as ad_sync
from app.integrations import zabbix as zabbix_sync
from app.models import (
    AuditAction,
    IntegrationSetting,
    Notification,
    Role,
    SyncRun,
)
from app.schemas import Page
from pydantic import BaseModel, ConfigDict

router = APIRouter(prefix="/api/admin", tags=["admin-integrations"])


class ZabbixSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = ""
    api_token: str = ""
    enabled: bool = False
    sync_interval_hours: int = 3
    alarm_poll_seconds: int = 60
    default_type_code: str = "server"


class ADSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    server: str = ""
    use_ssl: bool = True
    base_dn: str = ""
    bind_dn: str = ""
    bind_password: str = ""
    sync_hour: int = 3
    stale_days: int = 90
    page_size: int = 500


class SyncRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: str
    status: str
    started_at: object
    finished_at: object | None
    processed: int
    created: int
    updated: int
    message: str | None


class NotificationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: str
    title: str
    body: str | None
    is_read: bool
    created_at: object


# ---------------------------------------------------------------------------
# Настройки интеграций
# ---------------------------------------------------------------------------
@router.get("/integrations/zabbix", summary="Настройки Zabbix")
def get_zabbix_settings(db: DbSession):
    settings = zabbix_sync.get_settings(db)
    if settings.get("api_token"):
        settings["api_token"] = "***"
    return settings


@router.put(
    "/integrations/zabbix",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить настройки Zabbix",
)
def put_zabbix_settings(payload: ZabbixSettings, db: DbSession, user: CurrentUser):
    from app.integrations.scheduler import reload_scheduler

    row = db.get(IntegrationSetting, "zabbix")
    value = payload.model_dump()
    # не затираем токен звёздочками, если он не менялся
    if value.get("api_token") == "***":
        value["api_token"] = (row.value or {}).get("api_token", "") if row else ""
    if row is None:
        row = IntegrationSetting(key="zabbix", value=value)
        db.add(row)
    else:
        row.value = value
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username if user else None,
        field_name="zabbix",
        new_value={k: ("***" if k == "api_token" else v) for k, v in value.items()},
    )
    db.commit()
    reload_scheduler()
    settings = zabbix_sync.get_settings(db)
    if settings.get("api_token"):
        settings["api_token"] = "***"
    return settings


@router.get("/integrations/ad", summary="Настройки AD")
def get_ad_settings(db: DbSession):
    settings = ad_sync.get_settings(db)
    if settings.get("bind_password"):
        settings["bind_password"] = "***"
    return settings


@router.put(
    "/integrations/ad",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить настройки AD",
)
def put_ad_settings(payload: ADSettings, db: DbSession, user: CurrentUser):
    from app.integrations.scheduler import reload_scheduler

    row = db.get(IntegrationSetting, "ad")
    value = payload.model_dump()
    # не затираем пароль звёздочками, если он не менялся
    if value.get("bind_password") == "***":
        value["bind_password"] = (row.value or {}).get("bind_password", "") if row else ""
    if row is None:
        row = IntegrationSetting(key="ad", value=value)
        db.add(row)
    else:
        row.value = value
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username if user else None,
        field_name="ad",
        new_value={k: ("***" if k in ("bind_password",) else v)
                   for k, v in value.items()},
    )
    db.commit()
    reload_scheduler()
    settings = ad_sync.get_settings(db)
    if settings.get("bind_password"):
        settings["bind_password"] = "***"
    return settings


# ---------------------------------------------------------------------------
# Ручной запуск синхронизаций
# ---------------------------------------------------------------------------
@router.post(
    "/integrations/zabbix/sync",
    summary="Запустить импорт Zabbix hosts сейчас",
)
def trigger_zabbix_sync(db: DbSession, user: CurrentUser):
    return zabbix_sync.sync_hosts(db)


@router.post(
    "/integrations/zabbix/alarms",
    summary="Опросить аварии Zabbix сейчас",
)
def trigger_zabbix_alarms(db: DbSession, user: CurrentUser):
    return zabbix_sync.sync_alarms(db)


@router.post(
    "/integrations/ad/sync",
    summary="Запустить импорт из AD сейчас",
)
def trigger_ad_sync(db: DbSession, user: CurrentUser):
    return ad_sync.sync_workstations(db)


# ---------------------------------------------------------------------------
# Журналы и уведомления
# ---------------------------------------------------------------------------
@router.get("/sync-runs", response_model=Page[SyncRunOut], summary="Журнал синхронизаций")
def list_sync_runs(db: DbSession, page: PageParam = 1, page_size: PageSizeParam = 50,
                   kind: str | None = None):
    from sqlalchemy import func

    stmt = select(SyncRun)
    count_stmt = select(func.count(SyncRun.id))
    if kind:
        stmt = stmt.where(SyncRun.kind == kind)
        count_stmt = count_stmt.where(SyncRun.kind == kind)
    total = db.scalar(count_stmt) or 0
    rows = db.scalars(
        stmt.order_by(SyncRun.started_at.desc())
        .offset((page - 1) * page_size).limit(page_size)
    ).all()
    return Page[SyncRunOut](
        items=[SyncRunOut.model_validate(r) for r in rows],
        total=total, page=page, page_size=page_size,
    )


@router.get("/notifications", summary="Уведомления")
def list_notifications(db: DbSession, unread_only: bool = False):
    stmt = select(Notification).order_by(Notification.created_at.desc()).limit(200)
    if unread_only:
        stmt = stmt.where(Notification.is_read.is_(False))
    rows = db.scalars(stmt).all()
    return [NotificationOut.model_validate(n) for n in rows]


@router.post(
    "/notifications/{nid}/read",
    dependencies=[require_role(Role.ADMIN)],
    summary="Пометить уведомление прочитанным",
)
def mark_notification_read(nid: int, db: DbSession, user: CurrentUser):
    n = db.get(Notification, nid)
    if n is None:
        raise HTTPException(404, "Уведомление не найдено")
    n.is_read = True
    db.commit()
    return {"id": nid, "is_read": True}
