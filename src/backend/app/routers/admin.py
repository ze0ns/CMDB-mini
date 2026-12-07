"""Панель администрирования: интеграции, журналы синхронизации, уведомления."""
from __future__ import annotations

import csv
import io
import json
import re
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import or_, select

from app.audit import log_action
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app import cartlifecycle
from app import integration_tokens
from app import inventory
from app import lifecycle
from app import qr as qr_sync
from app import labels as labels_sync
from app.integrations import ad as ad_sync
from app.integrations import org as org_sync
from app.integrations import cartpages as cartpages_sync
from app.integrations import zabbix as zabbix_sync
from app.models import (
    AttributeDef,
    AuditAction,
    CI,
    CIType,
    IntegrationSetting,
    ItAsset,
    Notification,
    Role,
    SyncRun,
    User,
    ZabbixAssetMapping,
)
from app.schemas import (
    IntegrationCITokenCreate,
    IntegrationCITokenIssued,
    IntegrationCITokenList,
    Page,
)
from pydantic import BaseModel, ConfigDict, Field

router = APIRouter(prefix="/api/admin", tags=["admin-integrations"])


class ZabbixSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = ""
    api_token: str = ""
    enabled: bool = False
    sync_interval_hours: int = 3
    alarm_poll_seconds: int = 60
    default_type_code: str = "server"


class ZabbixMappingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pattern: str = Field(min_length=1, max_length=256)
    asset_id: int
    comment: str | None = Field(default=None, max_length=256)


class ZabbixMappingOut(BaseModel):
    id: int
    pattern: str
    asset_id: int
    asset_name: str | None = None
    comment: str | None = None
    created_at: object | None = None


class ADSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    server: str = ""
    use_ssl: bool = True
    base_dn: str = ""
    bind_dn: str = ""
    bind_password: str = ""
    tls_verify: bool = True
    ca_cert: str = ""
    sync_hour: int = 3
    stale_days: int = 90
    page_size: int = 500
    users_base_dn: str = ""
    users_filter: str = ""


class OrgSettings(BaseModel):
    """Реквизиты организации для печатных документов (акт приёма-передачи)."""

    model_config = ConfigDict(extra="forbid")

    organization: str = ""
    city: str = ""
    basis: str = ""


class AuthSettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    auth_mode: str = "local"          # local | ldap
    ldap_server: str = ""
    ldap_port: int = 636
    ldap_use_ssl: bool = True
    ldap_base_dn: str = ""
    ldap_user_filter: str = ""
    ldap_bind_dn: str = ""
    ldap_bind_password: str = ""
    ldap_tls_verify: bool = True
    ldap_ca_cert: str = ""
    default_role: str = "viewer"
    allow_dev_header: bool = False


class UserCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_.@-]+$")
    full_name: str | None = Field(default=None, max_length=256)
    email: str | None = Field(default=None, max_length=256)
    role: Role = Role.VIEWER
    password: str = Field(min_length=8, max_length=256)


class UserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str | None = Field(default=None, max_length=256)
    email: str | None = Field(default=None, max_length=256)
    role: Role | None = None
    is_active: bool | None = None
    password: str | None = Field(default=None, min_length=8, max_length=256)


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
    # HTTPS по ТЗ: http:// ведёт к редиректу 301, POST->GET и ошибке 412
    value["url"] = zabbix_sync.normalize_url(value.get("url", ""))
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


def _zabbix_asset_names(db) -> dict[int, str]:
    return {a.id: a.name for a in db.scalars(select(ItAsset)).all()}


@router.get(
    "/integrations/zabbix/mappings",
    response_model=list[ZabbixMappingOut],
    summary="Правила сопоставления «узел сети → ИТ-Актив»",
)
def list_zabbix_mappings(db: DbSession):
    rows = db.scalars(
        select(ZabbixAssetMapping).order_by(ZabbixAssetMapping.id)
    ).all()
    names = _zabbix_asset_names(db) if rows else {}
    return [
        ZabbixMappingOut(
            id=r.id, pattern=r.pattern, asset_id=r.asset_id,
            asset_name=names.get(r.asset_id), comment=r.comment,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post(
    "/integrations/zabbix/mappings",
    response_model=ZabbixMappingOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN)],
    summary="Добавить правило сопоставления",
)
def create_zabbix_mapping(
    payload: ZabbixMappingCreate, db: DbSession, user: CurrentUser
):
    asset = db.get(ItAsset, payload.asset_id)
    if asset is None:
        raise HTTPException(404, "ИТ-актив не найден")
    if db.scalar(
        select(ZabbixAssetMapping.id).where(
            ZabbixAssetMapping.pattern == payload.pattern,
            ZabbixAssetMapping.asset_id == payload.asset_id,
        )
    ):
        raise HTTPException(409, "Такое правило сопоставления уже существует")
    row = ZabbixAssetMapping(
        pattern=payload.pattern, asset_id=payload.asset_id, comment=payload.comment
    )
    db.add(row)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="zabbix_mapping",
        entity_id=row.id, username=user.username,
        new_value=f"{payload.pattern} -> актив #{payload.asset_id}",
    )
    db.commit()
    db.refresh(row)
    return ZabbixMappingOut(
        id=row.id, pattern=row.pattern, asset_id=row.asset_id,
        asset_name=asset.name, comment=row.comment, created_at=row.created_at,
    )


@router.delete(
    "/integrations/zabbix/mappings/{mapping_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить правило сопоставления",
)
def delete_zabbix_mapping(mapping_id: int, db: DbSession, user: CurrentUser):
    row = db.get(ZabbixAssetMapping, mapping_id)
    if row is None:
        raise HTTPException(404, "Правило не найдено")
    old = f"{row.pattern} -> актив #{row.asset_id}"
    db.delete(row)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="zabbix_mapping",
        entity_id=mapping_id, username=user.username, old_value=old,
    )
    db.commit()
    return None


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
    dependencies=[require_role(Role.ADMIN)],
    summary="Запустить импорт Zabbix hosts сейчас",
)
def trigger_zabbix_sync(db: DbSession, user: CurrentUser):
    return zabbix_sync.sync_hosts(db)


@router.post(
    "/integrations/zabbix/alarms",
    dependencies=[require_role(Role.ADMIN)],
    summary="Опросить аварии Zabbix сейчас",
)
def trigger_zabbix_alarms(db: DbSession, user: CurrentUser):
    return zabbix_sync.sync_alarms(db)


# ---------------------------------------------------------------------------
# B4: счётчик страниц печати МФУ (Zabbix item «Page count total»)
# ---------------------------------------------------------------------------
class CartPagesSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    item_name_pattern: str = Field(default="Page count total", min_length=1, max_length=128)
    interval_hours: int = Field(default=3, ge=1, le=168)


@router.get(
    "/integrations/cart-pages",
    response_model=CartPagesSettings,
    summary="Настройки счётчика страниц МФУ",
)
def get_cart_pages_settings(db: DbSession):
    v = cartpages_sync.get_settings(db)
    return CartPagesSettings(
        enabled=bool(v.get("enabled")),
        item_name_pattern=v.get("item_name_pattern") or "Page count total",
        interval_hours=int(v.get("interval_hours") or 3),
    )


@router.put(
    "/integrations/cart-pages",
    dependencies=[require_role(Role.ADMIN)],
    response_model=CartPagesSettings,
    summary="Сохранить настройки счётчика страниц",
)
def put_cart_pages_settings(payload: CartPagesSettings, db: DbSession, user: CurrentUser):
    from app.integrations.scheduler import reload_scheduler

    value = {
        "enabled": payload.enabled,
        "item_name_pattern": payload.item_name_pattern.strip(),
        "interval_hours": payload.interval_hours,
    }
    cartpages_sync.save_settings(db, value)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username if user else None,
        field_name="cart_pages", new_value=value,
    )
    db.commit()
    reload_scheduler()
    return CartPagesSettings(**value)


@router.post(
    "/integrations/cart-pages/sync",
    dependencies=[require_role(Role.ADMIN)],
    summary="Собрать счётчик страниц с Zabbix сейчас",
)
def trigger_cart_pages_sync(db: DbSession, user: CurrentUser):
    return cartpages_sync.sync_pages(db)


@router.post(
    "/integrations/ad/sync",
    dependencies=[require_role(Role.ADMIN)],
    summary="Запустить импорт из AD сейчас",
)
def trigger_ad_sync(db: DbSession, user: CurrentUser):
    return ad_sync.sync_workstations(db)


@router.post(
    "/integrations/ad/sync-employees",
    dependencies=[require_role(Role.ADMIN)],
    summary="Запустить импорт сотрудников из AD сейчас",
)
def trigger_ad_employee_sync(db: DbSession, user: CurrentUser):
    return ad_sync.sync_employees(db)


@router.get("/integrations/org", summary="Реквизиты организации (для печатных актов)")
def get_org_settings(db: DbSession):
    return org_sync.get_settings(db)


@router.put(
    "/integrations/org",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить реквизиты организации",
)
def put_org_settings(payload: OrgSettings, db: DbSession, user: CurrentUser):
    value = org_sync.save_settings(db, payload.model_dump())
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username,
        field_name="organization", new_value=value.get("organization"),
    )
    db.commit()
    return value


# ---------------------------------------------------------------------------
# Инвентарные номера (шаблон + генерация)
# ---------------------------------------------------------------------------
class InventorySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template: str = ""


class InventoryGenerateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    count: int = Field(default=50, ge=1, le=2000)
    type_code: str | None = Field(default=None, max_length=64)
    name_contains: str | None = Field(default=None, max_length=128)
    location: str | None = Field(
        default=None,
        max_length=128,
        description="Фильтр по локации (точное значение атрибута locations/location)",
    )
    dry_run: bool = False


class InventoryAssignOut(BaseModel):
    ci_id: int
    ci_name: str
    inventory_no: str


class InventoryIssuedOut(BaseModel):
    """Строка таблицы контроля выданных инвентарных номеров."""

    ci_id: int
    ci_name: str
    type_name: str | None = None
    status: str
    location: str | None = None
    inv: str
    inv_key: str
    duplicate: bool = False


class InventoryGenerateOut(BaseModel):
    assigned: list[InventoryAssignOut]
    last_seq: int
    dry_run: bool


class InventorySetFieldIn(BaseModel):
    """Массовое заполнение атрибута у КЕ под фильтрами генерации.

    ``value`` — строка, приводимая к типу атрибута по конструктору
    (integer/boolean/select/date/json/string). Инвентарные номера сюда
    не входят: для них есть отдельная выдача со сквозным счётчиком и
    проверкой уникальности.
    """

    model_config = ConfigDict(extra="forbid")

    field: str = Field(
        pattern=r"^[a-z][a-z0-9_]{0,63}$",
        description="Ключ атрибута из конструктора типа",
    )
    value: str = Field(min_length=1, max_length=4000)
    type_code: str | None = Field(default=None, max_length=64)
    name_contains: str | None = Field(default=None, max_length=128)
    location: str | None = Field(default=None, max_length=128)
    dry_run: bool = False


class InventorySetFieldItem(BaseModel):
    ci_id: int
    ci_name: str


class InventorySetFieldFailed(BaseModel):
    ci_id: int
    ci_name: str | None = None
    error: str


class InventorySetFieldOut(BaseModel):
    matched: int
    updated: int
    skipped: int
    failed: list[InventorySetFieldFailed]
    sample: list[InventorySetFieldItem]
    dry_run: bool


def _inv_of(attrs: dict | None) -> str | None:
    """Текущий инвентарный номер КЕ. Основное поле — inv; исторические ключи
    (inv_no, ex-inventory_no) — fallback."""
    attrs = attrs or {}
    value = attrs.get("inv") or attrs.get("inv_no") or attrs.get("inventory_no")
    return str(value) if value not in (None, "") else None


@router.get(
    "/inventory/issued",
    response_model=Page[InventoryIssuedOut],
    summary="Таблица контроля выданных инвентарных номеров",
)
def list_issued_inventory(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    q: str | None = Query(
        default=None, max_length=128, description="Поиск по номеру или имени КЕ"
    ),
    only_duplicates: bool = Query(default=False, description="Только дубликаты"),
):
    """Все КЕ с инвентарным номером (inv + исторические inv_no/inventory_no).

    duplicate=true — значение номера встречается у нескольких КЕ (номер
    мог быть записан под разными ключами или внесён до включения контроля
    уникальности). Новые дубликаты через API невозможны: create/update КЕ
    проверяют уникальность (422), генератор пропускает занятые значения.
    """
    # КЕ с любым из ключей номера: ->> не '' (NULL не проходит сравнение —
    # отсутствующий ключ отфильтровывается автоматически).
    present = or_(
        *(
            CI.attributes[key].astext != ""
            for key in ("inv", "inv_no", "inventory_no")
        )
    )
    stmt = select(CI, CIType.name).join(CIType, CI.ci_type_id == CIType.id).where(present)
    if q:
        pattern = f"%{q}%"
        stmt = stmt.where(
            or_(
                CI.name.ilike(pattern),
                *(
                    CI.attributes[key].astext.ilike(pattern)
                    for key in ("inv", "inv_no", "inventory_no")
                ),
            )
        )
    # Масштаб ТЗ ~5000 КЕ: дубликаты считаем по всем строкам, потом режем страницу
    rows = db.execute(stmt.order_by(CI.name.asc(), CI.id.asc())).all()

    counters: dict[str, int] = {}
    prepared: list[InventoryIssuedOut] = []
    for ci, type_name in rows:
        attrs = ci.attributes or {}
        inv_key = next(
            (k for k in ("inv", "inv_no", "inventory_no") if attrs.get(k) not in (None, "")),
            None,
        )
        if inv_key is None:
            continue
        value = str(attrs[inv_key])
        counters[value] = counters.get(value, 0) + 1
        prepared.append(
            InventoryIssuedOut(
                ci_id=ci.id,
                ci_name=ci.name,
                type_name=type_name,
                status=str(ci.status.value) if hasattr(ci.status, "value") else str(ci.status),
                location=attrs.get("locations") or attrs.get("location"),
                inv=value,
                inv_key=inv_key,
            )
        )
    prepared.sort(key=lambda item: (item.inv.lower(), item.ci_id))
    items_all = []
    for item in prepared:
        item.duplicate = counters[item.inv] > 1
        if only_duplicates and not item.duplicate:
            continue
        items_all.append(item)

    total = len(items_all)
    start = (page - 1) * page_size
    return Page[InventoryIssuedOut](
        items=items_all[start : start + page_size],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get(
    "/integrations/inventory",
    summary="Инвентарные номера: шаблон и счётчик",
)
def get_inventory_settings(db: DbSession):
    return inventory.get_settings(db)


class InventoryPreviewOut(BaseModel):
    ok: bool
    example: str | None = None
    error: str | None = None


@router.get(
    "/integrations/inventory/preview",
    response_model=InventoryPreviewOut,
    summary="Пример номера по шаблону (P2: live-preview без сохранения)",
)
def preview_inventory(
    db: DbSession,
    template: str = Query(..., min_length=1, max_length=128),
):
    """Рендерит пример по тому же коду, что и выдача номеров: плейсхолдеры,
    счётчик (last_seq+1) и тип-пример «server»."""
    t = template.strip()
    if not inventory.is_valid_template(t):
        return InventoryPreviewOut(
            ok=False, error="Шаблон обязан содержать плейсхолдер {seq}"
        )
    settings = inventory.get_settings(db)
    example = inventory.render_number(
        t, int(settings["last_seq"]) + 1, "server", datetime.now(timezone.utc)
    )
    return InventoryPreviewOut(ok=True, example=example)


@router.put(
    "/integrations/inventory",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить шаблон инвентарных номеров",
)
def put_inventory_settings(payload: InventorySettings, db: DbSession, user: CurrentUser):
    template = payload.template.strip()
    if not inventory.is_valid_template(template):
        raise HTTPException(
            422,
            "Шаблон обязан содержать плейсхолдер {seq} (например: ИВ-{yyyy}-{seq:5})",
        )
    value = inventory.save_template(db, template)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username,
        field_name="inventory_template", new_value=template,
    )
    db.commit()
    return value


@router.post(
    "/inventory/generate",
    response_model=InventoryGenerateOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Сгенерировать инвентарные номера по шаблону",
)
def generate_inventory(payload: InventoryGenerateIn, db: DbSession, user: CurrentUser):
    """Выдать номера КЕ, у которых их нет.

    Кандидатов отбирают фильтры (тип, подстрока имени, локация); счётчик
    продолжается с last_seq и пропускает занятые значения — номера
    уникальны по всей базе. Для типов без атрибута inv определение
    создаётся автоматически (иначе валидатор КЕ отклонил бы атрибут).
    dry_run только показывает, что будет выдано, ничего не сохраняя.
    """
    settings = inventory.get_settings(db)
    template = settings["template"]
    if not inventory.is_valid_template(template):
        raise HTTPException(
            422, "Сначала задайте корректный шаблон (с {seq}) в настройках"
        )
    stmt = (
        select(CI, CIType.code)
        .join(CIType, CIType.id == CI.ci_type_id)
        .order_by(CI.id)
        .limit(5000)
    )
    if payload.type_code:
        stmt = stmt.where(CIType.code == payload.type_code)
    if payload.name_contains:
        stmt = stmt.where(CI.name.ilike(f"%{payload.name_contains}%"))
    if payload.location:
        # фильтр «Локация»: та же семантика, что глобальный фильтр реестра —
        # точное значение рабочего ключа locations (исторический location — fallback)
        stmt = stmt.where(
            or_(
                CI.attributes["locations"].astext == payload.location,
                CI.attributes["location"].astext == payload.location,
            )
        )
    candidates = db.execute(stmt).all()

    # занятые номера по всей базе — чтобы не выдать дубль
    used: set[str] = set()
    for (attrs,) in db.execute(select(CI.attributes)).all():
        current = _inv_of(attrs)
        if current:
            used.add(current)

    now = datetime.now(timezone.utc)
    seq = int(settings.get("last_seq") or 0)
    assigned: list[InventoryAssignOut] = []
    ensured: set[int] = set()
    for ci, type_code in candidates:
        if len(assigned) >= payload.count:
            break
        if _inv_of(ci.attributes):
            continue
        seq += 1
        number = inventory.render_number(template, seq, type_code, now)
        while number in used:
            seq += 1
            number = inventory.render_number(template, seq, type_code, now)
        used.add(number)
        assigned.append(
            InventoryAssignOut(ci_id=ci.id, ci_name=ci.name, inventory_no=number)
        )
        if payload.dry_run:
            continue
        if ci.ci_type_id not in ensured:
            ensured.add(ci.ci_type_id)
            if db.scalar(
                select(AttributeDef.id).where(
                    AttributeDef.ci_type_id == ci.ci_type_id,
                    AttributeDef.key == "inv",
                )
            ) is None:
                db.add(
                    AttributeDef(
                        ci_type_id=ci.ci_type_id,
                        key="inv",
                        label="Инвентарный номер",
                        field_type="string",
                        sort_order=90,
                    )
                )
                db.flush()
        ci.attributes = {**(ci.attributes or {}), "inv": number}
        log_action(
            db, action=AuditAction.UPDATE, entity_type="ci", entity_id=ci.id,
            username=user.username,
            field_name="inv", new_value=number,
        )

    if not payload.dry_run and assigned:
        inventory.set_last_seq(db, seq)
        db.commit()
    else:
        db.rollback()  # dry-run/пустой прогон: ничего не фиксируем
    return InventoryGenerateOut(
        assigned=assigned, last_seq=seq, dry_run=payload.dry_run
    )


# Инвентарные номера не заполняются этим эндпоинтом: уникальность и
# сквозной счётчик обеспечивает только /inventory/generate.
_INV_FIELD_KEYS = ("inv", "inv_no", "inventory_no")


def _coerce_attr_value(defn: AttributeDef, raw: str):
    """Привести строку из формы к типу атрибута (как _validate_attributes)."""
    ft = defn.field_type
    if ft == "integer":
        try:
            return int(raw)
        except (TypeError, ValueError) as exc:
            raise ValueError("ожидается целое число") from exc
    if ft == "boolean":
        v = raw.strip().lower()
        if v in ("true", "1", "да", "yes"):
            return True
        if v in ("false", "0", "нет", "no"):
            return False
        raise ValueError("ожидается да/нет (true/false)")
    if ft == "select":
        allowed = (defn.options or {}).get("values", [])
        if allowed and raw not in allowed:
            raise ValueError("допустимы: " + ", ".join(map(str, allowed)))
        return raw
    if ft == "date":
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
            raise ValueError("дата в формате YYYY-MM-DD")
        return raw
    if ft == "json":
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError("ожидается корректный JSON") from exc
        if not isinstance(parsed, (dict, list)):
            raise ValueError("ожидается JSON-объект или массив")
        return parsed
    return raw


@router.post(
    "/inventory/set-field",
    response_model=InventorySetFieldOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Массово заполнить поле у КЕ по фильтрам (локация/тип/имя)",
)
def set_inventory_field(
    payload: InventorySetFieldIn, db: DbSession, user: CurrentUser
):
    """Установить один атрибут у всех КЕ под фильтрами генерации номеров.

    Фильтры те же, что у /inventory/generate: тип КЕ, подстрока имени,
    локация. Значение приводится к типу атрибута по конструктору; КЕ, у
    типа которых атрибут не определён, пропускаются. ``dry_run``
    показывает счётчики и первые строки, ничего не записывая.
    """
    if payload.field in _INV_FIELD_KEYS:
        raise HTTPException(
            422,
            "Инвентарные номера выдаются кнопкой «Сгенерировать» "
            "(сквозной счётчик и уникальность)",
        )

    stmt = (
        select(CI, CIType.code)
        .join(CIType, CIType.id == CI.ci_type_id)
        .order_by(CI.id)
        .limit(5000)
    )
    if payload.type_code:
        stmt = stmt.where(CIType.code == payload.type_code)
    if payload.name_contains:
        stmt = stmt.where(CI.name.ilike(f"%{payload.name_contains}%"))
    if payload.location:
        stmt = stmt.where(
            or_(
                CI.attributes["locations"].astext == payload.location,
                CI.attributes["location"].astext == payload.location,
            )
        )
    rows = db.execute(stmt).all()

    defs = {
        (d.ci_type_id, d.key): d for d in db.scalars(select(AttributeDef)).all()
    }
    updated = 0
    skipped = 0
    failed: list[InventorySetFieldFailed] = []
    sample: list[InventorySetFieldItem] = []
    for ci, _type_code in rows:
        d = defs.get((ci.ci_type_id, payload.field))
        if d is None:
            skipped += 1  # у этого типа атрибута нет — не ошибка фильтра
            continue
        try:
            value = _coerce_attr_value(d, payload.value)
        except ValueError as exc:
            failed.append(
                InventorySetFieldFailed(
                    ci_id=ci.id,
                    ci_name=ci.name,
                    error=f"«{payload.field}»: {exc}",
                )
            )
            continue
        attrs = dict(ci.attributes or {})
        old = attrs.get(payload.field)
        if old == value:
            skipped += 1
            continue
        attrs[payload.field] = value
        ci.attributes = attrs
        updated += 1
        if len(sample) < 10:
            sample.append(InventorySetFieldItem(ci_id=ci.id, ci_name=ci.name))
        if not payload.dry_run:
            log_action(
                db,
                action=AuditAction.UPDATE,
                entity_type="ci",
                entity_id=ci.id,
                username=user.username if user else None,
                field_name=payload.field,
                old_value=old,
                new_value=value,
            )

    if payload.dry_run or updated == 0:
        db.rollback()  # предпросмотр/пустой прогон — ничего не фиксируем
    else:
        db.commit()
    return InventorySetFieldOut(
        matched=len(rows),
        updated=updated,
        skipped=skipped,
        failed=failed,
        sample=sample,
        dry_run=payload.dry_run,
    )


# ---------------------------------------------------------------------------
# B5: инвентарные номера картриджей (настройка `cart_inventory`) — отдельная
# лента-счётчик, чтобы шаблоны КЕ и картриджей не пересекались значениями.
# ---------------------------------------------------------------------------
class CartInventorySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template: str = ""


class CartInventoryGenerateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    count: int = Field(default=50, ge=1, le=2000)
    model_contains: str | None = Field(default=None, max_length=128)
    dry_run: bool = False


class CartInventoryAssignOut(BaseModel):
    cartridge_id: int
    name: str
    inv_no: str


class CartInventoryGenerateOut(BaseModel):
    assigned: list[CartInventoryAssignOut]
    last_seq: int
    dry_run: bool


@router.get(
    "/integrations/cart-inventory",
    summary="Инвентарные номера картриджей: шаблон и счётчик",
)
def get_cart_inventory_settings(db: DbSession):
    return inventory.get_cart_settings(db)


@router.get(
    "/integrations/cart-inventory/preview",
    response_model=InventoryPreviewOut,
    summary="Пример номера по шаблону картриджа (без сохранения)",
)
def preview_cart_inventory(
    db: DbSession,
    template: str = Query(..., min_length=1, max_length=128),
):
    t = template.strip()
    if not inventory.is_valid_template(t):
        return InventoryPreviewOut(
            ok=False, error="Шаблон обязан содержать плейсхолдер {seq}"
        )
    settings = inventory.get_cart_settings(db)
    example = inventory.render_number(
        t, int(settings["last_seq"]) + 1, None, datetime.now(timezone.utc)
    )
    return InventoryPreviewOut(ok=True, example=example)


@router.put(
    "/integrations/cart-inventory",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить шаблон инвентарных номеров картриджей",
)
def put_cart_inventory_settings(
    payload: CartInventorySettings, db: DbSession, user: CurrentUser
):
    template = payload.template.strip()
    if not inventory.is_valid_template(template):
        raise HTTPException(
            422,
            "Шаблон обязан содержать плейсхолдер {seq} (например: КАРТ-{yyyy}-{seq:4})",
        )
    value = inventory.save_cart_template(db, template)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username,
        field_name="cart_inventory_template", new_value=template,
    )
    db.commit()
    return value


@router.post(
    "/cart-inventory/generate",
    response_model=CartInventoryGenerateOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Выдать инвентарные номера картриджам без них",
)
def generate_cart_inventory(
    payload: CartInventoryGenerateIn, db: DbSession, user: CurrentUser
):
    """Выдаёт inv_no картриджам, у которых его нет (dry_run — только показать).

    Кандидатов фильтрует подстрока модели; счётчик продолжается с last_seq и
    пропускает занятые значения — номера уникальны по всей ленте картриджей.
    """
    from app.models import CartModel, Cartridge

    settings = inventory.get_cart_settings(db)
    template = settings["template"]
    if not inventory.is_valid_template(template):
        raise HTTPException(
            422, "Сначала задайте корректный шаблон (с {seq}) в настройках"
        )
    stmt = (
        select(Cartridge.id, Cartridge.name)
        .join(CartModel, CartModel.id == Cartridge.cart_model_id)
        .where(Cartridge.inv_no.is_(None))
        .order_by(Cartridge.id)
        .limit(5000)
    )
    if payload.model_contains:
        stmt = stmt.where(CartModel.model.ilike(f"%{payload.model_contains}%"))
    candidates = db.execute(stmt).all()

    used: set[str] = {
        no
        for (no,) in db.execute(
            select(Cartridge.inv_no).where(Cartridge.inv_no.isnot(None))
        ).all()
    }
    now = datetime.now(timezone.utc)
    seq = int(settings.get("last_seq") or 0)
    assigned: list[CartInventoryAssignOut] = []
    for cid, name in candidates:
        if len(assigned) >= payload.count:
            break
        seq += 1
        number = inventory.render_number(template, seq, None, now)
        while number in used:
            seq += 1
            number = inventory.render_number(template, seq, None, now)
        used.add(number)
        assigned.append(
            CartInventoryAssignOut(cartridge_id=cid, name=name, inv_no=number)
        )

    if not payload.dry_run and assigned:
        by_id = {
            c.id: c
            for c in db.scalars(
                select(Cartridge).where(
                    Cartridge.id.in_([a.cartridge_id for a in assigned])
                )
            ).all()
        }
        for a in assigned:
            cart = by_id[a.cartridge_id]
            cart.inv_no = a.inv_no
            log_action(
                db, action=AuditAction.UPDATE, entity_type="cartridge",
                entity_id=cart.id, username=user.username,
                field_name="inv_no", new_value=a.inv_no,
            )
        inventory.set_cart_last_seq(db, seq)
        db.commit()
    else:
        db.rollback()  # dry-run/пустой прогон: ничего не фиксируем
    return CartInventoryGenerateOut(
        assigned=assigned, last_seq=seq, dry_run=payload.dry_run
    )


# ---------------------------------------------------------------------------
# Интеграции: сервисные токены «список КЕ по ответственному» (`ci_list`)
# ---------------------------------------------------------------------------
# Полный JWT отдаётся ТОЛЬКО в ответе на выпуск/ротацию; в БД и аудите —
# лишь метаданные (jti/label/exp) и sha256-префикс. Отзыв удаляет запись —
# следующий запрос с токеном получает 401.
@router.get(
    "/integration-token",
    response_model=IntegrationCITokenList,
    dependencies=[require_role(Role.ADMIN)],
    summary="Активные сервисные токены интеграции (без самих токенов)",
)
def get_integration_tokens(db: DbSession):
    return integration_tokens.list_payload(db)


@router.post(
    "/integration-token",
    response_model=IntegrationCITokenIssued,
    status_code=201,
    dependencies=[require_role(Role.ADMIN)],
    summary="Выпустить сервисный токен (полный JWT — единожды в ответе)",
)
def create_integration_token(
    payload: IntegrationCITokenCreate, db: DbSession, user: CurrentUser
):
    try:
        token, entry = integration_tokens.issue(
            db,
            label=payload.label,
            ttl_days=payload.ttl_days,
            scopes=payload.scopes,
            fields=payload.fields,
        )
    except ValueError as e:
        raise HTTPException(422, str(e))
    except integration_tokens.TokenLimitError as e:
        db.rollback()
        raise HTTPException(409, str(e))
    log_action(
        db,
        action=AuditAction.CREATE,
        entity_type="integration_token",
        username=user.username,
        field_name="issue",
        new_value={
            "jti": entry["jti"],
            "label": entry["label"],
            "exp": entry["exp"],
            "scopes": entry["scopes"],
            "fields": entry["fields"],
        },
    )
    db.commit()
    return {**integration_tokens.public_entry(entry), "token": token}


@router.delete(
    "/integration-token/{jti}",
    dependencies=[require_role(Role.ADMIN)],
    summary="Отозвать сервисный токен (следующий запрос → 401)",
)
def revoke_integration_token(jti: str, db: DbSession, user: CurrentUser):
    if not integration_tokens.revoke(db, jti):
        raise HTTPException(404, "Токен не найден")
    log_action(
        db,
        action=AuditAction.DELETE,
        entity_type="integration_token",
        username=user.username,
        field_name="revoke",
        old_value={"jti": jti},
    )
    db.commit()
    return {"revoked": jti}


@router.post(
    "/integration-token/{jti}/rotate",
    response_model=IntegrationCITokenIssued,
    status_code=201,
    dependencies=[require_role(Role.ADMIN)],
    summary="Ротировать токен: новый JWT, старый — grace до своего exp",
)
def rotate_integration_token(
    jti: str,
    db: DbSession,
    user: CurrentUser,
    ttl_days: int | None = Query(default=None, ge=1, le=365),
):
    try:
        result = integration_tokens.rotate(db, jti, ttl_days=ttl_days)
    except ValueError as e:
        raise HTTPException(422, str(e))
    if result is None:
        raise HTTPException(404, "Токен не найден или уже истёк")
    token, entry = result
    log_action(
        db,
        action=AuditAction.UPDATE,
        entity_type="integration_token",
        username=user.username,
        field_name="rotate",
        old_value={"jti": jti},
        new_value={"jti": entry["jti"], "exp": entry["exp"]},
    )
    db.commit()
    return {**integration_tokens.public_entry(entry), "token": token}


# ---------------------------------------------------------------------------
# QR-коды: какие поля КЕ кодируются (настройка `qr`)
# ---------------------------------------------------------------------------
class QrSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fields: list[str]


@router.get(
    "/integrations/qr",
    summary="QR-коды: поля КЕ, кодируемые в identification-qr",
)
def get_qr_settings(db: DbSession):
    return qr_sync.get_settings(db)


@router.put(
    "/integrations/qr",
    response_model=QrSettings,
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить набор полей QR-кода",
)
def put_qr_settings(payload: QrSettings, db: DbSession, user: CurrentUser):
    try:
        fields = qr_sync.clean_fields(payload.fields)
    except ValueError as e:
        raise HTTPException(422, str(e))
    value = qr_sync.save_fields(db, fields)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username,
        field_name="qr_fields", new_value=", ".join(fields),
    )
    db.commit()
    return QrSettings(fields=fields)


# ---------------------------------------------------------------------------
# Этикетки КЕ: размер (мм) для страницы печати (`labels`)
# ---------------------------------------------------------------------------
class LabelSizeSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    width_mm: int = Field(ge=labels_sync.W_RANGE[0], le=labels_sync.W_RANGE[1])
    height_mm: int = Field(ge=labels_sync.H_RANGE[0], le=labels_sync.H_RANGE[1])
    font_scale: int = Field(
        default=labels_sync.DEFAULT_SIZE["font_scale"],
        ge=labels_sync.FONT_RANGE[0],
        le=labels_sync.FONT_RANGE[1],
        description="Масштаб шрифта этикетки, % (100 = базовый)",
    )


@router.get(
    "/integrations/labels",
    summary="Этикетки КЕ: размер этикетки по умолчанию (мм)",
)
def get_labels_settings(db: DbSession):
    return labels_sync.get_settings(db)


@router.put(
    "/integrations/labels",
    response_model=LabelSizeSettings,
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить размер этикетки по умолчанию (мм)",
)
def put_labels_settings(payload: LabelSizeSettings, db: DbSession, user: CurrentUser):
    try:
        value = labels_sync.save_settings(
            db, payload.width_mm, payload.height_mm, payload.font_scale
        )
    except ValueError as e:
        raise HTTPException(422, str(e))
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username,
        field_name="labels_size",
        new_value=(
            f"{value['width_mm']}x{value['height_mm']} мм, "
            f"шрифт {value['font_scale']}%"
        ),
    )
    db.commit()
    return LabelSizeSettings(
        width_mm=value["width_mm"],
        height_mm=value["height_mm"],
        font_scale=value["font_scale"],
    )


# ---------------------------------------------------------------------------
# Жизненные циклы: редактируемые этапы КЕ и ИТ-актива (настройка `lifecycle`)
# ---------------------------------------------------------------------------
class LifecycleStage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    label: str = ""
    color: str = ""
    hex: str = ""
    enabled: bool = True


class LifecycleSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ci: list[LifecycleStage]
    it: list[LifecycleStage]


@router.get(
    "/integrations/lifecycle",
    summary="Этапы жизненного цикла: подписи, цвета, порядок, вкл/выкл",
)
def get_lifecycle_settings(db: DbSession):
    return lifecycle.get_settings(db)


@router.get(
    "/integrations/lifecycle/defaults",
    summary="Этапы по умолчанию (P2: сброс настройки без ручного ввода)",
)
def get_lifecycle_defaults():
    return {
        "ci": [{**d, "order": i, "enabled": True} for i, d in enumerate(lifecycle.DEFAULTS["ci"])],
        "it": [{**d, "order": i, "enabled": True} for i, d in enumerate(lifecycle.DEFAULTS["it"])],
    }


@router.put(
    "/integrations/lifecycle",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить этапы жизненного цикла",
)
def put_lifecycle_settings(payload: LifecycleSettings, db: DbSession, user: CurrentUser):
    try:
        ci = lifecycle.clean_stages([s.model_dump() for s in payload.ci], "ci")
        it = lifecycle.clean_stages([s.model_dump() for s in payload.it], "it")
    except ValueError as e:
        raise HTTPException(422, str(e))
    lifecycle.save_settings(db, ci, it)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username,
        field_name="lifecycle_stages",
        new_value=", ".join(s["label"] for s in ci),
    )
    db.commit()
    return lifecycle.get_settings(db)


# ---------------------------------------------------------------------------
# B5: статусы картриджей (настройка `cart_lifecycle`) — паттерн lifecycle,
# отдельный ключ: сохранение этапов КЕ никогда не задевает домен картриджей.
# ---------------------------------------------------------------------------
class CartLifecycleSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cart: list[LifecycleStage]


@router.get(
    "/integrations/cart-lifecycle",
    summary="Статусы картриджей: подписи, цвета, вкл/выкл",
)
def get_cart_lifecycle_settings(db: DbSession):
    return cartlifecycle.get_settings(db)


@router.put(
    "/integrations/cart-lifecycle",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить статусы картриджей",
)
def put_cart_lifecycle_settings(
    payload: CartLifecycleSettings, db: DbSession, user: CurrentUser
):
    try:
        stages = cartlifecycle.clean_stages([s.model_dump() for s in payload.cart])
    except ValueError as e:
        raise HTTPException(422, str(e))
    cartlifecycle.save_settings(db, stages)
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username,
        field_name="cart_lifecycle",
        new_value=", ".join(s["label"] for s in stages),
    )
    db.commit()
    return cartlifecycle.get_settings(db)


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


# ---------------------------------------------------------------------------
# Аутентификация (ТЗ 7.3)
# ---------------------------------------------------------------------------
@router.get("/integrations/auth", summary="Настройки аутентификации")
def get_auth_settings_endpoint(db: DbSession):
    from app.security import get_auth_settings

    settings = get_auth_settings(db)
    if settings.get("ldap_bind_password"):
        settings["ldap_bind_password"] = "***"
    return settings


@router.put(
    "/integrations/auth",
    dependencies=[require_role(Role.ADMIN)],
    summary="Сохранить настройки аутентификации",
)
def put_auth_settings(payload: AuthSettingsIn, db: DbSession, user: CurrentUser):
    from app.security import is_production

    if payload.auth_mode not in ("local", "ldap"):
        raise HTTPException(422, "auth_mode: local | ldap")
    if payload.allow_dev_header and is_production():
        raise HTTPException(422, "allow_dev_header недопустим в продакшене")
    row = db.get(IntegrationSetting, "auth")
    value = payload.model_dump()
    if value.get("ldap_bind_password") == "***":
        value["ldap_bind_password"] = (
            (row.value or {}).get("ldap_bind_password", "") if row else ""
        )
    if row is None:
        row = IntegrationSetting(key="auth", value=value)
        db.add(row)
    else:
        row.value = value
    log_action(
        db, action=AuditAction.UPDATE, entity_type="integration_setting",
        entity_id=None, username=user.username if user else None,
        field_name="auth",
        new_value={k: ("***" if k == "ldap_bind_password" else v)
                   for k, v in value.items()},
    )
    db.commit()
    from app.security import get_auth_settings

    settings = get_auth_settings(db)
    if settings.get("ldap_bind_password"):
        settings["ldap_bind_password"] = "***"
    return settings


# ---------------------------------------------------------------------------
# Управление пользователями (ТЗ п.5: Администратор)
# ---------------------------------------------------------------------------
class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    full_name: str | None
    email: str | None
    role: Role
    auth_source: str
    is_active: bool
    created_at: object
    last_login_at: object | None


@router.get(
    "/users",
    response_model=list[UserOut],
    dependencies=[require_role(Role.ADMIN)],
    summary="Список пользователей",
)
def list_users(db: DbSession):
    return db.scalars(select(User).order_by(User.username)).all()


@router.post(
    "/users",
    response_model=UserOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN)],
    summary="Создать локального пользователя",
)
def create_user(payload: UserCreate, db: DbSession, user: CurrentUser):
    from app.security import hash_password, is_known_dev_password

    if db.scalar(select(User).where(User.username == payload.username)):
        raise HTTPException(409, "Пользователь уже существует")
    if is_known_dev_password(payload.password):
        raise HTTPException(
            422,
            "Пароль публично известен из репозитория (dev-пароль) — "
            "задайте уникальный",
        )
    u = User(
        username=payload.username,
        full_name=payload.full_name,
        email=payload.email,
        role=payload.role,
        password_hash=hash_password(payload.password),
        auth_source="local",
    )
    db.add(u)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="user", entity_id=u.id,
        username=user.username if user else None,
        new_value={"username": u.username, "role": u.role.value},
    )
    db.commit()
    db.refresh(u)
    return u


@router.patch(
    "/users/{uid}",
    response_model=UserOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Изменить пользователя (роль, доступ, пароль)",
)
def update_user(uid: int, payload: UserUpdate, db: DbSession, user: CurrentUser):
    from app.security import hash_password, is_known_dev_password

    target = db.get(User, uid)
    if target is None:
        raise HTTPException(404, "Пользователь не найден")
    if payload.password is not None and is_known_dev_password(payload.password):
        raise HTTPException(
            422,
            "Пароль публично известен из репозитория (dev-пароль) — "
            "задайте уникальный",
        )
    # защита от самоблокировки: админ не может снять себя роль/доступ
    if user and target.id == user.id and (
        (payload.role is not None and payload.role != target.role)
        or payload.is_active is False
    ):
        raise HTTPException(422, "Нельзя изменить свою роль или отключить себя")

    data = payload.model_dump(exclude_unset=True)
    password = data.pop("password", None)
    for key, value in data.items():
        setattr(target, key, value)
    if password:
        target.password_hash = hash_password(password)
        if target.auth_source != "local":
            target.auth_source = "local"

    db.flush()
    log_action(
        db, action=AuditAction.UPDATE, entity_type="user", entity_id=target.id,
        username=user.username if user else None,
        field_name="profile",
        new_value={k: v for k, v in data.items()}
        | ({"password": "changed"} if password else {}),
    )
    db.commit()
    db.refresh(target)
    return target


# ---------------------------------------------------------------------------
# Ручной импорт данных из CSV (ТЗ 6, п.5: «ручной импорт файлов»)
# ---------------------------------------------------------------------------
class ImportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["ci", "software"]
    content: str = Field(min_length=1, max_length=5_000_000)


def _parse_int(value: str) -> int:
    return int(float(value.replace(",", ".").strip()))


def _parse_bool(value: str) -> bool:
    return value.strip().lower() in ("1", "true", "yes", "y", "да", "истина")


@router.post(
    "/import",
    dependencies=[require_role(Role.ADMIN)],
    summary="Импорт КЕ или ПО из CSV",
)
def import_csv(payload: ImportIn, db: DbSession, user: CurrentUser):
    from app.models import (
        CI,
        AttributeDef,
        CIStatus,
        CIType,
        Software,
        SoftwareType,
    )
    from app.routers.ci import _validate_attributes

    reader = csv.DictReader(io.StringIO(payload.content.lstrip("\ufeff")))
    if not reader.fieldnames:
        raise HTTPException(422, "Пустой CSV: нет строки заголовков")

    processed = created = updated = 0
    errors: list[str] = []

    if payload.kind == "ci":
        reserved = {
            "name", "type_code", "status", "description", "managed_by",
            "id", "zabbix_host_id",
        }
        for idx, row in enumerate(reader, start=2):  # строка 1 — заголовки
            processed += 1
            try:
                name = (row.get("name") or "").strip()
                if not name:
                    raise ValueError("пустое поле name")
                code = (row.get("type_code") or "").strip()
                if not code:
                    raise ValueError("пустое поле type_code")
                ci_type = db.scalar(select(CIType).where(CIType.code == code))
                if ci_type is None:
                    raise ValueError(f"неизвестный тип КЕ '{code}'")
                status_raw = (row.get("status") or "").strip()
                status = CIStatus(status_raw) if status_raw else None

                defs = {
                    d.key: d
                    for d in db.scalars(
                        select(AttributeDef).where(
                            AttributeDef.ci_type_id == ci_type.id
                        )
                    ).all()
                }
                attrs: dict = {}
                for key, raw in row.items():
                    key = (key or "").strip()
                    value = (raw or "").strip()
                    if not value or key in reserved:
                        continue
                    d = defs.get(key)
                    if d is None:
                        raise ValueError(
                            f"неизвестный атрибут '{key}' для типа '{code}'"
                        )
                    if d.field_type == "integer":
                        attrs[key] = _parse_int(value)
                    elif d.field_type == "boolean":
                        attrs[key] = _parse_bool(value)
                    else:
                        attrs[key] = value
                if attrs:
                    _validate_attributes(db, ci_type.id, attrs)

                description = (row.get("description") or "").strip() or None
                managed_by = (row.get("managed_by") or "").strip() or None
                existing = db.scalar(
                    select(CI).where(CI.name == name).limit(1)
                )
                if existing is None:
                    db.add(CI(
                        name=name,
                        ci_type_id=ci_type.id,
                        status=status or CIStatus.PURCHASED,
                        description=description,
                        managed_by=managed_by,
                        attributes=attrs,
                    ))
                    created += 1
                else:
                    existing.ci_type_id = ci_type.id
                    if status is not None:
                        existing.status = status
                    if description:
                        existing.description = description
                    if managed_by:
                        existing.managed_by = managed_by
                    if attrs:
                        existing.attributes = {
                            **(existing.attributes or {}), **attrs
                        }
                    updated += 1
            except (ValueError, HTTPException) as exc:
                detail = exc.detail if isinstance(exc, HTTPException) else str(exc)
                errors.append(f"строка {idx}: {detail}")
    else:  # software
        for idx, row in enumerate(reader, start=2):
            processed += 1
            try:
                name = (row.get("name") or "").strip()
                if not name:
                    raise ValueError("пустое поле name")
                sw_raw = (row.get("sw_type") or "").strip() or "application"
                try:
                    sw_type = SoftwareType(sw_raw)
                except ValueError:
                    raise ValueError("sw_type: допустимо system|application")
                vendor = (row.get("vendor") or "").strip() or None
                version = (row.get("version") or "").strip() or None
                existing = db.scalar(
                    select(Software).where(Software.name == name).limit(1)
                )
                if existing is None:
                    db.add(Software(
                        name=name, sw_type=sw_type,
                        vendor=vendor, version=version,
                    ))
                    created += 1
                else:
                    existing.sw_type = sw_type
                    if vendor:
                        existing.vendor = vendor
                    if version:
                        existing.version = version
                    updated += 1
            except ValueError as exc:
                errors.append(f"строка {idx}: {exc}")

    run_status = "success" if not errors or created or updated else "error"
    summary = f"создано: {created}, обновлено: {updated}, ошибок: {len(errors)}"
    if errors:
        summary += " — " + "; ".join(errors[:5])
    db.add(SyncRun(
        kind=f"import_{payload.kind}",
        status=run_status,
        processed=processed,
        created=created,
        updated=updated,
        message=summary[:2000],
        finished_at=datetime.now(timezone.utc),
    ))
    log_action(
        db, action=AuditAction.CREATE, entity_type="import", entity_id=None,
        username=user.username if user else None,
        new_value={"kind": payload.kind, "created": created,
                   "updated": updated, "errors": len(errors)},
    )
    db.commit()
    return {
        "kind": payload.kind,
        "processed": processed,
        "created": created,
        "updated": updated,
        "errors": errors[:50],
        "status": run_status,
    }
