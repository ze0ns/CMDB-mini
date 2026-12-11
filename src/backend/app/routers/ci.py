"""Реестр КЕ: список с фильтрацией, карточка, CRUD, граф топологии."""
from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import false, func, or_, select
from sqlalchemy.orm import selectinload

from app import export as csvx
from app import lifecycle
from app.audit import log_action, log_model_changes
from app.db import SessionLocal
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app.models import (
    Alarm,
    AttributeDef,
    AuditAction,
    AuditLog,
    Cartridge,
    CartridgeStatus,
    CI,
    CIMovement,
    CIStatus,
    CIType,
    CISoftware,
    Employee,
    License,
    Relationship,
    Role,
    Software,
)
from app.schemas import (
    AlarmOut,
    RepairReportRow,
    RepairReturnIn,
    AttributeDefCreate,
    AttributeDefOut,
    AttributeDefUpdate,
    ActCIItem,
    ActParticipant,
    AuditOut,
    CICreate,
    CIDetail,
    CIGroup,
    CIGroupedOut,
    CIMoveIn,
    CIOut,
    CIRef,
    CITypeCreate,
    CITypeDetail,
    CITypeOut,
    CITypeUpdate,
    CIUpdate,
    CISoftwareItem,
    EdgeTypeMeta,
    FieldTypeMeta,
    GraphEdge,
    GraphNode,
    GraphOut,
    GraphTypeMeta,
    CIBulkClearFailed,
    CIBulkClearIn,
    CIBulkClearOut,
    CIMoveBulkIn,
    CIMoveBulkOut,
    MoveFailedItem,
    MovementActOut,
    MovementOut,
    Page,
    RelationshipCreate,
    RelationshipOut,
    UIMetaOut,
)

router = APIRouter(prefix="/api/ci", tags=["ci"])

# Типы КЕ, участвующие в графе топологии (ТЗ 4.6):
# Бизнес-сервис -> ПО -> Сервер -> Сетевое устройство
GRAPH_TYPE_CODES = ("business_service", "software", "server", "network_device")

# R4-8: единый источник UI-справочников (легенда/фильтр топологии, типы полей).
# Фронт читает GET /api/ci/meta; локальные словари в status.js — только
# фолбак до первого ответа. Метки типов берутся из CIType.name (БД), цвета —
# отсюда.
GRAPH_TYPE_COLORS = {
    "business_service": "#722ed1",
    "software": "#1677ff",
    "server": "#13c2c2",
    "network_device": "#52c41a",
}

EDGE_TYPE_META = {
    "runs_on": {"label": "работает на", "color": "#1677ff"},
    "uses": {"label": "использует", "color": "#722ed1"},
    "connected_to": {"label": "соединён с", "color": "#13c2c2"},
    "depends_on": {"label": "зависит от", "color": "#faad14"},
    "includes": {"label": "включает", "color": "#52c41a"},
    "hosts": {"label": "размещён на", "color": "#eb2f96"},
    "part_of": {"label": "часть", "color": "#8c8c8c"},
}

# Порядок = порядок в форме конструктора атрибутов.
FIELD_TYPE_LABELS: dict[str, str] = {
    "string": "Строка",
    "integer": "Число",
    "boolean": "Да/нет",
    "date": "Дата",
    "select": "Выбор из списка",
    "json": "JSON",
}

# ---------------------------------------------------------------------------
# Общие фильтры/сортировка (Р2-4/R2-5): список, экспорт, группировка
# ---------------------------------------------------------------------------

def _ci_attr_like(key: str, value: str):
    return CI.attributes[key].astext.ilike(f"%{value}%")


def _ci_conditions(
    q, status, os_=None, ip=None, location=None, field=None, value=None
) -> list:
    conditions = []
    if q:
        pattern = f"%{q}%"
        conditions.append(
            or_(
                CI.name.ilike(pattern),
                CI.description.ilike(pattern),
                _ci_attr_like("ip", q),
                _ci_attr_like("os", q),
                # P1: поиск по колонкам, добавленным в реестр (инв. №, локация)
                _ci_attr_like("inv", q),
                _ci_attr_like("inventory_no", q),
                _ci_attr_like("inv_no", q),
                _ci_attr_like("locations", q),
                CI.managed_by.ilike(pattern),
            )
        )
    if status:
        conditions.append(CI.status == status)
    if ip:
        conditions.append(_ci_attr_like("ip", ip))
    if os_:
        conditions.append(_ci_attr_like("os", os_))
    if location:
        # глобальный фильтр «Локация»: точное значение рабочего ключа locations
        # (исторический location — fallback)
        conditions.append(
            or_(
                CI.attributes["locations"].astext == location,
                CI.attributes["location"].astext == location,
            )
        )
    if field and value:
        # Конкретное поле КЕ (страница «Этикетки КЕ»): подстрока без учёта
        # регистра. Системные колонки — по колонкам; всё остальное — ключ
        # конструктора атрибутов (JSONB, bound-параметр — инъекция невозможна;
        # несуществующий ключ даёт пустую выборку). inv — исторические ключи.
        val = value.strip()
        if val:
            if field == "name":
                conditions.append(CI.name.ilike(f"%{val}%"))
            elif field == "description":
                conditions.append(CI.description.ilike(f"%{val}%"))
            elif field == "managed_by":
                conditions.append(CI.managed_by.ilike(f"%{val}%"))
            elif field == "inv":
                conditions.append(
                    or_(
                        _ci_attr_like("inv", val),
                        _ci_attr_like("inv_no", val),
                        _ci_attr_like("inventory_no", val),
                    )
                )
            elif field == "status":
                # Статус КЕ — enum: значение = ключ (in_service) или его
                # подстрока (регистронезависимо). Русскую подпись страницы
                # translating в ключ (см. STATUS_META на фронте). Несовпадение
                # → пустая выборка (не 500).
                hits = [st for st in CIStatus if val.lower() in st.value.lower()]
                conditions.append(CI.status.in_(hits) if hits else false())
            else:
                conditions.append(_ci_attr_like(field, val))
    return conditions


# Белый список колонок: никакой пользовательский ввод в order_by не попадает.
CI_SORT_FIELDS = {
    "name": CI.name,
    "status": CI.status,
    "ci_type_id": CI.ci_type_id,
    "managed_by": CI.managed_by,
    "created_at": CI.created_at,
    "updated_at": CI.updated_at,
}


def _ci_order(sort, order) -> tuple:
    col = CI_SORT_FIELDS.get(sort or "")
    if col is None:
        return (CI.id,)
    # Стабильная страницация: вторичный ключ — id.
    return ((col.asc() if order == "asc" else col.desc()), CI.id)


# ---------------------------------------------------------------------------
# Вспомогательные функции
# ---------------------------------------------------------------------------
def _get_ci(db: DbSession, ci_id: int) -> CI:
    ci = db.get(CI, ci_id)
    if ci is None:
        raise HTTPException(status_code=404, detail="КЕ не найдена")
    return ci


def _ci_ref(ci: CI) -> CIRef:
    return CIRef(id=ci.id, name=ci.name, type_code=ci.ci_type.code, status=ci.status)


_INV_KEYS = ("inv", "inv_no", "inventory_no")


def _inv_effective(attrs: dict | None) -> str | None:
    """Действующий инвентарный номер (inv; исторические ключи — fallback)."""
    attrs = attrs or {}
    for key in _INV_KEYS:
        value = attrs.get(key)
        if value not in (None, ""):
            return str(value)
    return None


def _check_inv_unique(
    db: DbSession, attributes: dict | None, exclude_ci_id: int | None = None
) -> None:
    """Инвентарный номер КЕ уникален в системе: inv + исторические ключи.

    Один и тот же номер не может числиться за двумя КЕ независимо от
    того, под каким ключом он записан. Контроль-таблица выданных номеров
    — GET /api/admin/inventory/issued (duplicate-флаг по тем же ключам).
    """
    value = _inv_effective(attributes)
    if value is None:
        return
    stmt = select(CI.id).where(
        or_(*(CI.attributes[k].astext == value for k in _INV_KEYS))
    )
    if exclude_ci_id:
        stmt = stmt.where(CI.id != exclude_ci_id)
    dup_id = db.scalar(stmt)
    if dup_id is not None:
        raise HTTPException(
            422, f"Инвентарный номер «{value}» уже выдан (КЕ #{dup_id})"
        )


def _validate_attributes(db: DbSession, ci_type_id: int, attributes: dict) -> None:
    """Проверка атрибутов против AttributeDef (конструктор атрибутов, ТЗ 4.2)."""
    from app.models import AttributeDef

    defs = db.scalars(
        select(AttributeDef).where(AttributeDef.ci_type_id == ci_type_id)
    ).all()
    if not defs:
        return
    known = {d.key: d for d in defs}
    for key, value in attributes.items():
        d = known.get(key)
        if d is None:
            raise HTTPException(
                422, f"Неизвестный атрибут '{key}' для этого типа КЕ"
            )
        if value is None:
            continue
        if d.field_type == "integer" and (
            not isinstance(value, int) or isinstance(value, bool)
        ):
            raise HTTPException(422, f"Атрибут '{key}' должен быть целым числом")
        if d.field_type == "boolean" and not isinstance(value, bool):
            raise HTTPException(422, f"Атрибут '{key}' должен быть булевым")
        if d.field_type == "select":
            allowed = (d.options or {}).get("values", [])
            if allowed and value not in allowed:
                raise HTTPException(422, f"Атрибут '{key}': допустимы {allowed}")
        # R4-4: date/json рисуют на фронте DatePicker/JSON-редактор — бэк
        # требует валидный ISO-день и разобранный JSON соответственно.
        if d.field_type == "date" and not (
            isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value)
        ):
            raise HTTPException(
                422, f"Атрибут '{key}': дата в формате YYYY-MM-DD"
            )
        if d.field_type == "json" and not isinstance(value, (dict, list)):
            raise HTTPException(
                422, f"Атрибут '{key}': ожидается JSON-объект или массив"
            )


# ---------------------------------------------------------------------------
# Типы КЕ и конструктор атрибутов (ТЗ 4.2)
# ---------------------------------------------------------------------------
@router.get("/types", response_model=list[CITypeDetail], summary="Типы КЕ с атрибутами")
def list_ci_types(db: DbSession):
    from app.models import AttributeDef

    types = db.scalars(select(CIType).order_by(CIType.id)).all()
    defs = db.scalars(select(AttributeDef).order_by(AttributeDef.sort_order)).all()
    by_type: dict[int, list] = {}
    for d in defs:
        by_type.setdefault(d.ci_type_id, []).append(d)
    return [
        CITypeDetail(
            id=t.id,
            code=t.code,
            name=t.name,
            attribute_defs=[
                AttributeDefOut.model_validate(x) for x in by_type.get(t.id, [])
            ],
        )
        for t in types
    ]


@router.post(
    "/types",
    response_model=CITypeOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN)],
    summary="Создать тип КЕ (только админ)",
)
def create_ci_type(payload: CITypeCreate, db: DbSession, user: CurrentUser):
    if db.scalar(select(CIType).where(CIType.code == payload.code)):
        raise HTTPException(409, "Тип с таким code уже существует")
    t = CIType(**payload.model_dump())
    db.add(t)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="ci_type", entity_id=t.id,
        username=user.username if user else None, new_value=t.code,
    )
    db.commit()
    db.refresh(t)
    return t


@router.patch(
    "/types/{type_id}",
    response_model=CITypeOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Изменить тип КЕ",
)
def update_ci_type(type_id: int, payload: CITypeUpdate, db: DbSession, user: CurrentUser):
    t = db.get(CIType, type_id)
    if t is None:
        raise HTTPException(404, "Тип не найден")
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(t, key, value)
    log_model_changes(db, t, action=AuditAction.UPDATE,
                      username=user.username if user else None)
    db.flush()
    db.commit()
    db.refresh(t)
    return t


@router.post(
    "/types/{type_id}/attributes",
    response_model=AttributeDefOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN)],
    summary="Добавить атрибут в тип КЕ (конструктор)",
)
def create_attribute_def(
    type_id: int, payload: AttributeDefCreate, db: DbSession, user: CurrentUser
):
    if db.get(CIType, type_id) is None:
        raise HTTPException(404, "Тип не найден")
    if payload.field_type not in FIELD_TYPE_LABELS:
        raise HTTPException(422, "Недопустимый field_type")
    from app.models import AttributeDef

    d = AttributeDef(ci_type_id=type_id, **payload.model_dump())
    db.add(d)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="attribute_def", entity_id=d.id,
        username=user.username if user else None, new_value=d.key,
    )
    db.commit()
    db.refresh(d)
    return d


@router.patch(
    "/attributes/{attr_id}",
    response_model=AttributeDefOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Изменить атрибут",
)
def update_attribute_def(
    attr_id: int, payload: AttributeDefUpdate, db: DbSession, user: CurrentUser
):
    from app.models import AttributeDef

    d = db.get(AttributeDef, attr_id)
    if d is None:
        raise HTTPException(404, "Атрибут не найден")
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(d, key, value)
    log_model_changes(db, d, action=AuditAction.UPDATE,
                      username=user.username if user else None)
    db.flush()
    db.commit()
    db.refresh(d)
    return d


# ---------------------------------------------------------------------------
# Граф топологии (ТЗ 4.6) — объявляется ДО /{ci_id}, чтобы "graph"
# не матчился как числовой идентификатор
# ---------------------------------------------------------------------------
@router.get("/graph", response_model=GraphOut, summary="Граф зависимостей")
def get_graph(
    db: DbSession,
    types: str | None = Query(
        default=None,
        description="CSV кодов типов КЕ (по умолчанию критическая цепочка)",
    ),
    status: str | None = Query(
        default=None,
        description="CSV кодов статусов КЕ (P2-5): purchased, deployment, "
        "in_service, repair, archive",
    ),
    root: int | None = Query(
        default=None,
        description="R2-1: центр подграфа — BFS от КЕ id (соседи по связям)",
    ),
    depth: int = Query(
        default=3, ge=1, le=6, description="R2-1: глубина BFS от root"
    ),
    limit: int = Query(
        default=500,
        ge=20,
        le=2000,
        description="R2-1: максимум узлов в ответе (защита клиента от 5000 КЕ)",
    ),
):
    started = time.perf_counter()
    codes = (
        tuple(t.strip() for t in types.split(",") if t.strip())
        if types
        else GRAPH_TYPE_CODES
    )
    status_codes: tuple[CIStatus, ...] = ()
    if status:
        try:
            status_codes = tuple(CIStatus(s.strip()) for s in status.split(",") if s.strip())
        except ValueError:
            raise HTTPException(422, "Недопустимый код статуса в параметре status")

    base = (
        select(CI.id, CI.name, CIType.code, CI.status)
        .join(CIType, CI.ci_type_id == CIType.id)
        .where(CIType.code.in_(codes))
    )
    if status_codes:
        base = base.where(CI.status.in_(status_codes))

    # всего узлов под фильтром (для баннера «показаны не все»)
    total_nodes = db.scalar(select(func.count()).select_from(base.subquery())) or 0

    truncated = total_nodes > limit
    if root is not None:
        # R2-1: BFS от корня по связям (соседи могут выходить за типы — их
        # отсекает фильтр base), cap — limit.
        visited = {root}
        frontier = {root}
        hit_cap = False
        for _ in range(depth):
            if not frontier or len(visited) >= limit:
                hit_cap = hit_cap or bool(frontier)
                break
            edges = db.execute(
                select(Relationship.src_ci_id, Relationship.dst_ci_id).where(
                    or_(
                        Relationship.src_ci_id.in_(frontier),
                        Relationship.dst_ci_id.in_(frontier),
                    )
                )
            ).all()
            nxt: set[int] = set()
            for s, d in edges:
                for x in (s, d):
                    if x not in visited:
                        visited.add(x)
                        nxt.add(x)
            frontier = nxt
            if len(visited) >= limit:
                hit_cap = True
                break
        keep = sorted(visited)[:limit]
        # баннер «показаны не все» — только про cap; обрезка по depth осознанна
        truncated = hit_cap
        node_rows = db.execute(base.where(CI.id.in_(keep)) if keep else base.where(False)).all()
    else:
        node_rows = db.execute(base.order_by(CI.id).limit(limit)).all()

    node_ids = {r.id for r in node_rows}
    # только связи внутри выбранных типов
    rel_stmt = (
        select(Relationship)
        .where(Relationship.src_ci_id.in_(node_ids))
        .where(Relationship.dst_ci_id.in_(node_ids))
        .order_by(Relationship.id)
    ) if node_ids else select(Relationship).where(False)
    rels = db.scalars(rel_stmt).all()

    elapsed_ms = (time.perf_counter() - started) * 1000
    return GraphOut(
        nodes=[
            GraphNode(id=r.id, label=r.name, type_code=r.code, status=r.status)
            for r in node_rows
        ],
        edges=[
            GraphEdge(
                id=r.id, source=r.src_ci_id, target=r.dst_ci_id, rel_type=r.rel_type
            )
            for r in rels
        ],
        build_ms=round(elapsed_ms, 2),
        truncated=truncated,
        total=total_nodes,
    )


# ---------------------------------------------------------------------------
# R2-4: серверный CSV-экспорт (все отфильтрованные строки, видимый порядок)
# ---------------------------------------------------------------------------
@router.get("/export", summary="Экспорт реестра КЕ в CSV (серверный)")
def export_cis(
    q: str | None = None,
    type: str | None = Query(default=None, description="code типа КЕ"),
    status: CIStatus | None = None,
    os: str | None = None,
    ip: str | None = None,
    location: str | None = Query(default=None, max_length=128),
    sort: str | None = None,
    order: Literal["asc", "desc"] = "asc",
    cols: str | None = Query(
        default=None,
        max_length=256,
        description=(
            "Колонки CSV через запятую (ключи из CSV_COL_HEADERS); "
            "«attrs» — все атрибуты КЕ из отфильтрованного набора; "
            "пусто — набор по умолчанию"
        ),
    ),
):
    conds = _ci_conditions(q, status, os, ip, location)
    order_clauses = _ci_order(sort, order)

    # Выбор колонок (P2): ключ -> шапка. Значение строки — _csv_col_value.
    # inv/location — атрибуты (тот же fallback, что колонки реестра).
    csv_headers = {
        "id": "ID",
        "name": "Имя",
        "type": "Тип",
        "inv": "Инвентарный №",
        "location": "Локация",
        "bu_cod": "Код по БУ",
        "status": "Статус",
        "ip": "IP",
        "os": "ОС",
        "managed_by": "Ответственный",
        "description": "Описание",
        "created_at": "Создано",
        "type_code": "Код типа",
        "updated_at": "Обновлено",
        "zabbix_host_id": "Zabbix hostid",
    }
    csv_default = ("id", "name", "type", "status", "ip", "os", "managed_by", "description", "created_at")
    keys: list[str] = []
    if cols:
        for raw in cols.split(","):
            k = raw.strip()
            if not k:
                continue
            if k != "attrs" and k not in csv_headers:
                raise HTTPException(422, f"Неизвестная колонка CSV: «{k}»")
            if k not in keys:
                keys.append(k)
    if not keys:
        keys = list(csv_default)

    # «attrs» — динамическое разворачивание: все ключи атрибутов, присутствующие
    # в отфильтрованном наборе (jsonb_object_keys, один SQL-запрос до стриминга).
    # Шапка — label из конструктора атрибутов (AttributeDef), фолбэк — сам ключ.
    # Ключи, уже выбранные фиксированными колонками (inv/location/bu_cod/ip/os),
    # не дублируются.
    attr_headers: dict[str, str] = {}
    columns: list[tuple[str, str]] = []  # ("fixed" | "attr", ключ)
    if "attrs" in keys:
        attr_stmt = select(func.jsonb_object_keys(CI.attributes).label("k"))
        for cond in conds:
            attr_stmt = attr_stmt.where(cond)
        if type:
            attr_stmt = attr_stmt.join(
                CIType, CI.ci_type_id == CIType.id
            ).where(CIType.code == type)
        with SessionLocal() as s:
            attr_keys = sorted({row[0] for row in s.execute(attr_stmt).all()})
            label_map: dict[str, str] = {}
            defs = s.execute(
                select(AttributeDef.key, AttributeDef.label).order_by(AttributeDef.id)
            ).all()
            for k, lab in defs:
                label_map.setdefault(k, lab)
            attr_headers = {k: label_map.get(k, k) for k in attr_keys}
        for k in keys:
            if k == "attrs":
                for ak in attr_keys:
                    if ak not in keys:
                        columns.append(("attr", ak))
            else:
                columns.append(("fixed", k))
    else:
        columns = [("fixed", k) for k in keys]

    def csv_value(kind: str, key: str, r, status_labels: dict) -> object:
        if kind == "attr":
            v = (r.attributes or {}).get(key)
            if v is None:
                return ""
            if isinstance(v, bool):
                return "Да" if v else "Нет"
            if isinstance(v, (dict, list)):
                return json.dumps(v, ensure_ascii=False)
            return v
        if key == "id":
            return r.id
        if key == "name":
            return r.name
        if key == "type":
            return r.type_name
        if key == "inv":
            attrs = r.attributes or {}
            return (
                attrs.get("inv") or attrs.get("inv_no") or attrs.get("inventory_no") or ""
            )
        if key == "location":
            attrs = r.attributes or {}
            return attrs.get("locations") or attrs.get("location") or ""
        if key == "bu_cod":
            return (r.attributes or {}).get("bu_cod") or ""
        if key == "status":
            return status_labels.get(
                r.status.value if hasattr(r.status, "value") else str(r.status),
                str(r.status),
            )
        if key == "ip":
            return (r.attributes or {}).get("ip") or ""
        if key == "os":
            return (r.attributes or {}).get("os") or ""
        if key == "managed_by":
            return r.managed_by or ""
        if key == "description":
            return r.description or ""
        if key == "created_at":
            return csvx.fmt_dt(r.created_at)
        if key == "type_code":
            return r.type_code or ""
        if key == "updated_at":
            return csvx.fmt_dt(r.updated_at)
        if key == "zabbix_host_id":
            return r.zabbix_host_id or ""
        raise KeyError(key)  # непройденный whitelist — защита от рассинхрона

    def make_rows(page: int, page_size: int):
        with SessionLocal() as s:
            stmt = (
                select(
                    CI.id,
                    CI.name,
                    CIType.name.label("type_name"),
                    CIType.code.label("type_code"),
                    CI.status,
                    CI.attributes,
                    CI.description,
                    CI.managed_by,
                    CI.created_at,
                    CI.updated_at,
                    CI.zabbix_host_id,
                )
                .join(CIType, CI.ci_type_id == CIType.id)
            )
            for cond in conds:
                stmt = stmt.where(cond)
            if type:
                stmt = stmt.where(CIType.code == type)
            stmt = stmt.order_by(*order_clauses).offset((page - 1) * page_size).limit(page_size)
            # подписи этапов — из настройки `lifecycle` (дефолт = export.py)
            status_labels = lifecycle.labels(s, "ci")
            return [
                [csv_value(kind, k, r, status_labels) for kind, k in columns]
                for r in s.execute(stmt).all()
            ]

    return csvx.csv_stream_response(
        [
            csv_headers[k] if kind == "fixed" else attr_headers[k]
            for kind, k in columns
        ],
        make_rows,
        "cmdb_ci",
    )


# ---------------------------------------------------------------------------
# R2-5: серверная группировка — cap на группу, DOM bounded
# ---------------------------------------------------------------------------
@router.get("/grouped", response_model=CIGroupedOut, summary="Реестр КЕ по типам (серверно)")
def list_cis_grouped(
    db: DbSession,
    q: str | None = None,
    type: str | None = Query(default=None, description="code типа КЕ"),
    status: CIStatus | None = None,
    location: str | None = Query(default=None, max_length=128),
    per_group: int = Query(default=50, ge=1, le=200, description="Строк на группу"),
):
    conds = _ci_conditions(q, status, location=location)
    rn = func.row_number().over(partition_by=CI.ci_type_id, order_by=CI.id).label("rn")
    subq = select(CI.id.label("id"), CI.ci_type_id.label("ci_type_id"), rn)
    if type:
        subq = subq.join(CIType, CI.ci_type_id == CIType.id).where(CIType.code == type)
    for cond in conds:
        subq = subq.where(cond)
    subq = subq.subquery()
    picked = db.execute(
        select(subq.c.id, subq.c.ci_type_id).where(subq.c.rn <= per_group)
    ).all()

    count_stmt = select(CI.ci_type_id, func.count(CI.id))
    if type:
        count_stmt = count_stmt.join(CIType, CI.ci_type_id == CIType.id).where(
            CIType.code == type
        )
    for cond in conds:
        count_stmt = count_stmt.where(cond)
    counts = dict(db.execute(count_stmt.group_by(CI.ci_type_id)).all())

    ids_by_type: dict[int, list[int]] = {}
    for cid, tid in picked:
        ids_by_type.setdefault(tid, []).append(cid)

    ci_rows = {}
    if ids_by_type:
        all_ids = [cid for lst in ids_by_type.values() for cid in lst]
        for c in db.scalars(
            select(CI).where(CI.id.in_(all_ids)).options(selectinload(CI.employee))
        ).all():
            ci_rows[c.id] = c

    groups = []
    if ids_by_type:
        types_present = db.scalars(
            select(CIType).where(CIType.id.in_(ids_by_type.keys())).order_by(CIType.id)
        ).all()
        for t in types_present:
            items = [CIOut.model_validate(ci_rows[cid]) for cid in sorted(ids_by_type[t.id])]
            groups.append(
                CIGroup(
                    type_id=t.id,
                    type_code=t.code,
                    type_name=t.name,
                    total=counts.get(t.id, len(items)),
                    items=items,
                )
            )
    return CIGroupedOut(
        per_group=per_group,
        total=sum(counts.values()),
        groups=groups,
    )


@router.get("/meta", response_model=UIMetaOut, summary="UI-справочники (R4-8)")
def get_ui_meta(db: DbSession):
    """Легенда/фильтр топологии и типы полей: фронт берёт отсюда, а не дублирует.

    Имена типов — из CIType.name: переименование/добавление типа на бэкенде
    сразу попадает в легенду без правки фронтенда.
    """
    types = db.scalars(
        select(CIType).where(CIType.code.in_(GRAPH_TYPE_CODES))
    ).all()
    by_code = {t.code: t for t in types}
    graph_types = [
        GraphTypeMeta(
            code=code,
            name=by_code[code].name if code in by_code else code,
            color=GRAPH_TYPE_COLORS.get(code, "#8c8c8c"),
        )
        for code in GRAPH_TYPE_CODES
    ]
    # глобальный фильтр «Локация» в реестре: distinct фактических значений
    # рабочего ключа locations + исторического location
    locs = set(db.scalars(select(CI.attributes["locations"].astext).distinct()).all())
    locs |= set(db.scalars(select(CI.attributes["location"].astext).distinct()).all())
    return UIMetaOut(
        graph_types=graph_types,
        edge_types=[EdgeTypeMeta(key=k, **v) for k, v in EDGE_TYPE_META.items()],
        field_types=[
            FieldTypeMeta(value=v, label=l) for v, l in FIELD_TYPE_LABELS.items()
        ],
        locations=sorted(v for v in locs if v),
    )


# ---------------------------------------------------------------------------
# Список КЕ: фильтрация + пагинация (<0.5с по ТЗ 7.1)
# ---------------------------------------------------------------------------
@router.get("", response_model=Page[CIOut], summary="Реестр КЕ")
def list_cis(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    q: str | None = Query(default=None, description="Поиск по имени/описанию/IP/OS"),
    type: str | None = Query(default=None, description="code типа КЕ"),
    status: CIStatus | None = None,
    os: str | None = Query(default=None, description="фильтр по атрибуту OS"),
    ip: str | None = Query(default=None, description="фильтр по атрибуту IP"),
    location: str | None = Query(
        default=None, max_length=128, description="фильтр по атрибуту Локация"
    ),
    field: str | None = Query(
        default=None,
        max_length=64,
        description="Фильтр по конкретному полю: name, description, managed_by, "
        "status (ключ enum или подстрока), inv (исторические ключи) "
        "или ключ атрибута типа КЕ",
    ),
    value: str | None = Query(
        default=None, max_length=128, description="Значение поля (подстрока)"
    ),
    sort: str | None = Query(
        default=None,
        description="Серверная сортировка (P1-4): name, status, ci_type_id, managed_by, created_at, updated_at",
    ),
    order: Literal["asc", "desc"] = Query(default="asc", description="Направление сортировки"),
):
    # R2: единый набор фильтров/сортировки со списком и экспортом
    conditions = _ci_conditions(q, status, os, ip, location, field=field, value=value)

    count_stmt = select(func.count(CI.id))
    stmt = select(CI)
    if type:
        count_stmt = count_stmt.join(CIType).where(CIType.code == type)
        stmt = stmt.join(CIType).where(CIType.code == type)
    for cond in conditions:
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = db.scalar(count_stmt) or 0
    stmt = stmt.order_by(*_ci_order(sort, order))
    rows = db.scalars(
        stmt.offset((page - 1) * page_size).limit(page_size)
    ).all()
    return Page[CIOut](
        items=[CIOut.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


# ---------------------------------------------------------------------------
# Карточка КЕ (ТЗ 6.3)
# ---------------------------------------------------------------------------
@router.get("/{ci_id}", response_model=CIDetail, summary="Карточка КЕ")
def get_ci(ci_id: int, db: DbSession):
    ci = _get_ci(db, ci_id)

    rels: list[RelationshipOut] = []
    for r in ci.relationships_out:
        rels.append(
            RelationshipOut(
                id=r.id, rel_type=r.rel_type, direction="out", ci=_ci_ref(r.dst_ci)
            )
        )
    for r in ci.relationships_in:
        rels.append(
            RelationshipOut(
                id=r.id, rel_type=r.rel_type, direction="in", ci=_ci_ref(r.src_ci)
            )
        )

    # установленное ПО + привязанная лицензия
    sw_rows = db.execute(
        select(CISoftware, Software, License)
        .join(Software, CISoftware.software_id == Software.id)
        .outerjoin(License, CISoftware.license_id == License.id)
        .where(CISoftware.ci_id == ci_id)
    ).all()
    software_items = [
        CISoftwareItem(
            software_id=s.id,
            name=s.name,
            vendor=s.vendor,
            version=s.version,
            license_id=lic.id if lic else None,
            license_expires_at=lic.expires_at if lic else None,
        )
        for _, s, lic in sw_rows
    ]

    # R2-6: cap на аварии — карточка не тянет неограниченный список
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.ci_id == ci_id)
        .order_by(Alarm.started_at.desc())
        .limit(200)
    ).all()

    history = db.scalars(
        select(AuditLog)
        .where(AuditLog.entity_type == "ci", AuditLog.entity_id == ci_id)
        .order_by(AuditLog.created_at.desc())
        .limit(100)
    ).all()

    movements = db.scalars(
        select(CIMovement)
        .where(CIMovement.ci_id == ci_id)
        .order_by(CIMovement.created_at.desc())
        .limit(200)
    ).all()

    # P2-3: прямая ссылка на узел в веб-интерфейсе Zabbix (витрина в карточке).
    # URL интеграции хранится в integration_setting['zabbix']['url'] и уже
    # нормализован до https:// (см. integrations/zabbix.py), без концевой «/».
    from app.integrations.zabbix import get_settings as zabbix_settings

    zabbix_base = (zabbix_settings(db).get("url") or "").rstrip("/")
    zabbix_web_url = None
    if ci.zabbix_host_id and zabbix_base:
        zabbix_web_url = (
            f"{zabbix_base}/zabbix.php?action=host.view"
            f"&hostids[]={ci.zabbix_host_id}"
        )

    return CIDetail(
        **CIOut.model_validate(ci).model_dump(),
        ci_type=CITypeOut.model_validate(ci.ci_type),
        relationships=rels,
        software=software_items,
        alarms=[AlarmOut.model_validate(a) for a in alarms],
        history=[AuditOut.model_validate(h) for h in history],
        movements=[MovementOut.model_validate(m) for m in movements],
        zabbix_web_url=zabbix_web_url,
    )


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------
def _sync_employee_link(db, ci: CI) -> None:
    """Согласовать ``CI.employee_id`` с текстом ``managed_by`` (по ФИО).

    Используется при ручном создании/правке КЕ: если ``managed_by`` совпадает
    с ФИО сотрудника справочника — связь ставится, при расхождении — снимается.
    """
    name = (ci.managed_by or "").strip()
    if ci.employee_id is not None:
        emp = db.get(Employee, ci.employee_id)
        if emp is not None and name and emp.full_name.strip().lower() == name.lower():
            return  # связь актуальна
        ci.employee_id = None
    if name:
        emp = db.scalar(
            select(Employee).where(func.lower(Employee.full_name) == name.lower())
        )
        if emp is not None:
            ci.employee_id = emp.id


@router.post(
    "",
    response_model=CIOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Создать КЕ",
)
def create_ci(payload: CICreate, db: DbSession, user: CurrentUser):
    ct = db.get(CIType, payload.ci_type_id)
    if ct is None:
        raise HTTPException(422, "Тип КЕ не существует")
    _validate_attributes(db, payload.ci_type_id, payload.attributes)
    _check_inv_unique(db, payload.attributes)

    ci = CI(**payload.model_dump())
    _sync_employee_link(db, ci)
    db.add(ci)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="ci", entity_id=ci.id,
        username=user.username if user else None, new_value=ci.name,
    )
    db.commit()
    db.refresh(ci)
    return ci


@router.patch(
    "/{ci_id}",
    response_model=CIOut,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Изменить КЕ",
)
def update_ci(ci_id: int, payload: CIUpdate, db: DbSession, user: CurrentUser):
    ci = _get_ci(db, ci_id)
    data = payload.model_dump(exclude_unset=True)

    if "ci_type_id" in data and db.get(CIType, data["ci_type_id"]) is None:
        raise HTTPException(422, "Тип КЕ не существует")

    attrs = data.get("attributes")
    type_id = data.get("ci_type_id", ci.ci_type_id)
    if attrs is not None:
        _validate_attributes(db, type_id, attrs)
        # уникальность инвентарного номера: без своей КЕ в проверке
        _check_inv_unique(db, attrs, exclude_ci_id=ci.id)

    for key, value in data.items():
        setattr(ci, key, value)
    # Согласовать связь со справочником сотрудников при ручной правке поля
    # «Ответственный»: совпадение по ФИО — связать, расхождение — отвязать.
    if "managed_by" in data:
        _sync_employee_link(db, ci)
    # история изменений доступна только ДО flush
    log_model_changes(
        db, ci, action=AuditAction.UPDATE, username=user.username if user else None
    )
    db.flush()
    db.commit()
    db.refresh(ci)
    return ci


@router.get(
    "/report/repairs",
    response_model=list[RepairReportRow],
    summary="Отчёт «Техника в ремонте» (в Repair, дата входа, комментарий, дата возврата)",
)
def report_repairs(
    db: DbSession,
    format: str | None = Query(default=None, pattern="^(csv|json)$"),
):
    """КЕ со статусом «В ремонте». Дата входа и автор — из журнала аудита
    (последняя смена status→repair); комментарий — description карточки;
    дата получения из ремонта — атрибут repair_return_date."""
    rows = db.execute(
        select(CI, CIType.name)
        .join(CIType, CI.ci_type_id == CIType.id)
        .where(CI.status == CIStatus.REPAIR)
        .order_by(CI.name, CI.id)
    ).all()
    ids = [ci.id for ci, _ in rows]
    entered: dict[int, tuple] = {}
    if ids:
        arows = db.execute(
            select(AuditLog.entity_id, AuditLog.created_at, AuditLog.username)
            .where(
                AuditLog.entity_type == "ci",
                AuditLog.field_name == "status",
                AuditLog.new_value == "repair",
                AuditLog.entity_id.in_(ids),
            )
            .order_by(AuditLog.created_at, AuditLog.id)
        ).all()
        for eid, ts, uname in arows:  # последняя запись вытесняет предыдущие
            entered[eid] = (ts, uname)

    now = datetime.now(timezone.utc)
    build: list[RepairReportRow] = []
    for ci, tname in rows:
        attrs = ci.attributes or {}
        ts_un = entered.get(ci.id)
        entered_at = ts_un[0] if ts_un else ci.updated_at
        build.append(
            RepairReportRow(
                id=ci.id,
                name=ci.name,
                type=tname,
                location=attrs.get("locations") or attrs.get("location"),
                responsible=ci.managed_by,
                comment=ci.description,
                entered_at=entered_at,
                entered_by=ts_un[1] if ts_un else None,
                days_in_repair=(now - entered_at).days if entered_at is not None else None,
                return_date=(
                    ci.repair_returned_at.isoformat() if ci.repair_returned_at else None
                ),
            )
        )

    if format == 'csv':

        def make_rows(page: int, page_size: int):
            if page != 1:
                return []
            out = []
            for r in build:
                out.append(
                    [
                        r.name,
                        r.type,
                        r.location or '',
                        r.responsible or '',
                        r.entered_at.strftime('%Y-%m-%d %H:%M') if r.entered_at else '',
                        '' if r.days_in_repair is None else r.days_in_repair,
                        r.comment or '',
                        r.entered_by or '',
                        r.return_date or '',
                    ]
                )
            return out

        return csvx.csv_stream_response(
            ['Техника', 'Тип', 'Локация', 'Ответственный', 'В ремонте с',
             'Дней в ремонте', 'Комментарий', 'Кто перевёл', 'Дата из ремонта'],
            make_rows,
            'cmdb_repairs',
        )
    return build


@router.post(
    "/{ci_id}/repair-return",
    response_model=CIOut,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Отметить дату получения из ремонта",
)
def set_repair_return(ci_id: int, payload: RepairReturnIn, db: DbSession, user: CurrentUser):
    ci = _get_ci(db, ci_id)
    if ci.status != CIStatus.REPAIR:
        raise HTTPException(422, "КЕ не в статусе «В ремонте»")
    ci.repair_returned_at = payload.date
    log_action(
        db, action=AuditAction.UPDATE, entity_type="ci", entity_id=ci.id,
        username=user.username if user else None, field_name="repair_returned_at",
        new_value=payload.date.isoformat(),
    )
    db.flush()
    db.commit()
    db.refresh(ci)
    return ci


_ATTR_KEY_RE = re.compile(r"^[A-Za-z0-9_]{1,64}$")


@router.delete(
    "/{ci_id}/attributes/{key}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Удалить атрибут из КЕ",
)
def delete_ci_attribute(ci_id: int, key: str, db: DbSession, user: CurrentUser):
    """Убирает отдельный ключ из attributes карточки. Лишние ключи (остались
    после правки конструктора, не видны в форме) — единственный способ удаления;
    обязательные для типа атрибуты защищены."""
    from app.models import AttributeDef

    if not _ATTR_KEY_RE.fullmatch(key):
        raise HTTPException(422, "Недопустимое имя атрибута")
    ci = _get_ci(db, ci_id)
    attrs = ci.attributes or {}
    if key not in attrs:
        raise HTTPException(404, f"Атрибут «{key}» отсутствует в КЕ")
    d = db.scalar(
        select(AttributeDef).where(
            AttributeDef.ci_type_id == ci.ci_type_id, AttributeDef.key == key
        )
    )
    if d is not None and d.required:
        raise HTTPException(
            422,
            f"Атрибут «{key}» обязателен для типа — снимите обязательность "
            "в конструкторе типов",
        )
    ci.attributes = {k: v for k, v in attrs.items() if k != key}
    log_model_changes(db, ci, action=AuditAction.UPDATE, username=user.username)
    db.flush()
    db.commit()


@router.delete(
    "/{ci_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить КЕ (только админ)",
)
def delete_ci(ci_id: int, db: DbSession, user: CurrentUser):
    ci = _get_ci(db, ci_id)
    # K-1 (аудит 2026-10-28): FK cartridge.mfp_id — ON DELETE SET NULL. Без
    # гейта удалённый МФУ молча оставлял картриджи «в работе» без устройства
    # (слот не виден частичному индексу, REMOVED-событие не пишется, финальный
    # счётчик теряется). Инвентарь важнее удобства: сначала снятие.
    installed = db.scalar(
        select(func.count(Cartridge.id)).where(
            Cartridge.mfp_id == ci_id,
            Cartridge.status == CartridgeStatus.IN_USE,
        )
    ) or 0
    if installed:
        raise HTTPException(
            409,
            f"На КЕ установлены картриджи ({installed}) — сначала снимите их "
            "(реестр «Картриджи» → перевести со слота), затем удаляйте",
        )
    name = ci.name
    db.delete(ci)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="ci", entity_id=ci_id,
        username=user.username if user else None, old_value=name,
    )
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Перемещение КЕ между сотрудниками + история (ТЗ: «Перемещение»)
# ---------------------------------------------------------------------------
def _apply_move(db, ci, to_emp, payload, username: str | None) -> CIMovement:
    """Переместить одну КЕ и создать запись-акт (без commit).

    Общий код одиночного и группового перемещений: снимок сторон,
    переназначение ответственного, аудит.
    """
    from_emp = ci.employee
    from_id = ci.employee_id
    from_name = from_emp.full_name if from_emp else ci.managed_by
    from_position = from_emp.position if from_emp else None

    ci.employee_id = to_emp.id
    ci.managed_by = to_emp.full_name
    movement = CIMovement(
        ci_id=ci.id,
        from_employee_id=from_id,
        to_employee_id=to_emp.id,
        from_name=from_name,
        to_name=to_emp.full_name,
        from_position=from_position,
        to_position=to_emp.position,
        moved_by=username,
        comment=payload.comment,
        act_number=payload.act_number,
        act_date=payload.act_date,
        reason=payload.reason,
        condition=payload.condition,
    )
    db.add(movement)
    db.flush()
    log_action(
        db, action=AuditAction.MAPPING, entity_type="ci", entity_id=ci.id,
        username=username,
        field_name="employee_id",
        old_value=from_name, new_value=to_emp.full_name,
    )
    return movement


@router.post(
    "/{ci_id}/move",
    response_model=MovementOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Переместить КЕ на другого сотрудника",
)
def move_ci(ci_id: int, payload: CIMoveIn, db: DbSession, user: CurrentUser):
    ci = _get_ci(db, ci_id)
    to_emp = db.get(Employee, payload.to_employee_id)
    if to_emp is None:
        raise HTTPException(422, "Сотрудник не найден")
    if ci.employee_id == to_emp.id:
        raise HTTPException(422, "КЕ уже закреплена за этим сотрудником")

    movement = _apply_move(db, ci, to_emp, payload, user.username if user else None)
    db.commit()
    db.refresh(movement)
    return MovementOut.model_validate(movement)


@router.post(
    "/move/bulk",
    response_model=CIMoveBulkOut,
    summary="Групповое перемещение КЕ на сотрудника",
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
)
def move_ci_bulk(payload: CIMoveBulkIn, db: DbSession, user: CurrentUser):
    """Переместить все выбранные КЕ на одного сотрудника одним действием.

    Реквизиты акта общие для группы; на каждую КЕ создаётся своё
    перемещение (печать акта — по каждой из журнала или карточки).
    Пропущенные (нет такой КЕ / уже закреплена за этим же сотрудником)
    не блокируют остальные — возвращаются в ``failed``.
    """
    to_emp = db.get(Employee, payload.to_employee_id)
    if to_emp is None:
        raise HTTPException(422, "Сотрудник не найден")

    moved: list[MovementOut] = []
    failed: list[MoveFailedItem] = []
    seen: set[int] = set()
    username = user.username if user else None
    for ci_id in payload.ci_ids:
        if ci_id in seen:
            continue  # дубликаты в выборе игнорируем
        seen.add(ci_id)
        ci = db.get(CI, ci_id)
        if ci is None:
            failed.append(MoveFailedItem(ci_id=ci_id, error="КЕ не найдена"))
            continue
        if ci.employee_id == to_emp.id:
            failed.append(
                MoveFailedItem(ci_id=ci_id, ci_name=ci.name, error="Уже за этим сотрудником")
            )
            continue
        movement = _apply_move(db, ci, to_emp, payload, username)
        moved.append(MovementOut.model_validate(movement))
    db.commit()
    return CIMoveBulkOut(moved=moved, failed=failed)


# Поля, которые можно массово очистить: nullable-колонки + спец-ключи.
# name/status/ci_type_id не очищаются — без них КЕ теряет смысл.
_CLEAR_COLUMNS = ("managed_by", "description")
_LOCATION_KEYS = ("location", "locations")


def _clear_ci_field(
    db, ci: CI, field: str, attr_key: str | None, username: str | None
) -> str | None:
    """Очистить одно поле у КЕ. Возвращает текст ошибки или None.

    Вызывается из bulk-эндпоинта; мутирует объект, но НЕ коммитит. Аудит
    пишется здесь же — до flush, пока доступна история изменений.
    """
    if field in _CLEAR_COLUMNS:
        current = getattr(ci, field)
        if current is None or (isinstance(current, str) and not current.strip()):
            return ""  # уже пусто — пропуск без ошибки
        setattr(ci, field, None)
        if field == "managed_by":
            _sync_employee_link(db, ci)
    elif field == "inv":
        attrs = ci.attributes or {}
        if not any(k in attrs for k in _INV_KEYS):
            return ""
        ci.attributes = {k: v for k, v in attrs.items() if k not in _INV_KEYS}
    elif field == "location":
        attrs = ci.attributes or {}
        if not any(k in attrs for k in _LOCATION_KEYS):
            return ""
        ci.attributes = {k: v for k, v in attrs.items() if k not in _LOCATION_KEYS}
    else:  # attr:<key>
        assert attr_key is not None
        attrs = ci.attributes or {}
        if attr_key not in attrs:
            return ""
        d = db.scalar(
            select(AttributeDef).where(
                AttributeDef.ci_type_id == ci.ci_type_id,
                AttributeDef.key == attr_key,
            )
        )
        if d is not None and d.required:
            return f"Атрибут «{attr_key}» обязателен для типа"
        ci.attributes = {k: v for k, v in attrs.items() if k != attr_key}
    log_model_changes(db, ci, action=AuditAction.UPDATE, username=username)
    return None


@router.post(
    "/bulk-clear",
    response_model=CIBulkClearOut,
    summary="Массово очистить поле у выбранных КЕ",
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
)
def bulk_clear_ci_field(
    payload: CIBulkClearIn, db: DbSession, user: CurrentUser
):
    """Очистить одно поле у набора КЕ (пустая строка/NULL/удаление ключа).

    Семантика ``field`` — см. ``CIBulkClearIn``. Уже пустые значения
    считаются ``skipped`` и не создают записей аудита; обязательные
    атрибуты и несуществующие КЕ попадают в ``failed``, не блокируя
    остальные. Дубликаты ``ci_ids`` игнорируются.
    """
    field = payload.field
    attr_key = field[len("attr:"):] if field.startswith("attr:") else None
    username = user.username if user else None

    updated = 0
    skipped = 0
    failed: list[CIBulkClearFailed] = []
    seen: set[int] = set()
    for ci_id in payload.ci_ids:
        if ci_id in seen:
            continue
        seen.add(ci_id)
        ci = db.get(CI, ci_id)
        if ci is None:
            failed.append(CIBulkClearFailed(ci_id=ci_id, error="КЕ не найдена"))
            continue
        error = _clear_ci_field(db, ci, field, attr_key, username)
        if error == "":
            skipped += 1
        elif error:
            failed.append(
                CIBulkClearFailed(ci_id=ci.id, ci_name=ci.name, error=error)
            )
        else:
            updated += 1
    db.commit()
    return CIBulkClearOut(updated=updated, skipped=skipped, failed=failed)


@router.get(
    "/{ci_id}/movements",
    response_model=list[MovementOut],
    summary="История перемещений КЕ",
)
def list_movements(ci_id: int, db: DbSession):
    _get_ci(db, ci_id)
    rows = db.scalars(
        select(CIMovement)
        .where(CIMovement.ci_id == ci_id)
        .order_by(CIMovement.created_at.desc())
        .limit(200)
    ).all()
    return [MovementOut.model_validate(m) for m in rows]


@router.get(
    "/{ci_id}/movements/{movement_id}/act",
    response_model=MovementActOut,
    summary="Данные акта приёма-передачи по перемещению",
)
def movement_act(ci_id: int, movement_id: int, db: DbSession):
    """Собрать данные печатной формы акта приёма-передачи оборудования.

    Реквизиты организации берутся из настройки ``org``; стороны — снимок
    из записи перемещения (ФИО/должность), дополненный отделом из справочника,
    если сотрудник ещё существует.
    """
    from app.integrations import org as org_sync

    ci = _get_ci(db, ci_id)
    movement = db.get(CIMovement, movement_id)
    if movement is None or movement.ci_id != ci_id:
        raise HTTPException(404, "Перемещение не найдено")

    def _participant(emp_id, fallback_name, fallback_position):
        name = fallback_name
        position = fallback_position
        department = None
        emp = db.get(Employee, emp_id) if emp_id else None
        if emp is not None:
            name = emp.full_name
            position = emp.position
            department = emp.department
        if not name:
            return None
        return ActParticipant(full_name=name, position=position, department=department)

    org = org_sync.get_settings(db)
    ct = db.get(CIType, ci.ci_type_id)
    attrs = ci.attributes or {}
    inv_no = attrs.get("inv") or attrs.get("inv_no") or attrs.get("inventory_no") or ci.id
    item = ActCIItem(
        name=ci.name,
        type_name=ct.name if ct else None,
        inventory_number=str(inv_no),
        serial_number=attrs.get("serial"),
        description=ci.description,
        quantity=1,
    )
    return MovementActOut(
        act_number=movement.act_number,
        act_date=movement.act_date,
        reason=movement.reason or org.get("basis") or None,
        condition=movement.condition,
        organization=org.get("organization") or None,
        city=org.get("city") or None,
        from_person=_participant(
            movement.from_employee_id, movement.from_name, movement.from_position
        ),
        to_person=_participant(
            movement.to_employee_id, movement.to_name, movement.to_position
        ),
        moved_by=movement.moved_by,
        created_at=movement.created_at,
        ci=item,
    )


# ---------------------------------------------------------------------------
# Связи (ручное создание, ТЗ 4.2 / 5)
# ---------------------------------------------------------------------------
@router.post(
    "/{ci_id}/relationships",
    response_model=RelationshipOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Создать связь из КЕ",
)
def create_relationship(
    ci_id: int,
    payload: RelationshipCreate,
    db: DbSession,
    user: CurrentUser,
):
    data = payload
    src = _get_ci(db, ci_id)
    dst = _get_ci(db, data.dst_ci_id)
    if src.id == dst.id:
        raise HTTPException(422, "Связь КЕ с самой собой запрещена")
    existing = db.scalar(
        select(Relationship).where(
            Relationship.src_ci_id == src.id,
            Relationship.dst_ci_id == dst.id,
            Relationship.rel_type == data.rel_type,
        )
    )
    if existing:
        raise HTTPException(409, "Такая связь уже существует")

    rel = Relationship(src_ci_id=src.id, dst_ci_id=dst.id, rel_type=data.rel_type)
    db.add(rel)
    db.flush()
    log_action(
        db, action=AuditAction.MAPPING, entity_type="relationship", entity_id=rel.id,
        username=user.username if user else None,
        new_value=f"{src.id} -[{data.rel_type}]-> {dst.id}",
    )
    db.commit()
    db.refresh(rel)
    return RelationshipOut(
        id=rel.id,
        rel_type=rel.rel_type,
        direction="out",
        ci=_ci_ref(dst),
    )


@router.delete(
    "/relationships/{rel_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN, Role.ENGINEER)],
    summary="Удалить связь",
)
def delete_relationship(rel_id: int, db: DbSession, user: CurrentUser):
    rel = db.get(Relationship, rel_id)
    if rel is None:
        raise HTTPException(404, "Связь не найдена")
    snapshot = f"{rel.src_ci_id} -[{rel.rel_type}]-> {rel.dst_ci_id}"
    db.delete(rel)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="relationship", entity_id=rel_id,
        username=user.username if user else None, old_value=snapshot,
    )
    db.commit()
    return None
