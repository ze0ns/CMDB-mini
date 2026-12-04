"""Pydantic schemas for the CMDB API."""
from __future__ import annotations

from datetime import date, datetime
from typing import Generic, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field

from app.models import (
    CartridgeColor,
    AlarmSeverity,
    AlarmState,
    AuditAction,
    CIStatus,
    ItAssetStatus,
    LicenseType,
    SoftwareType,
)

T = TypeVar("T")


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Pagination
# ---------------------------------------------------------------------------
class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


# ---------------------------------------------------------------------------
# CI types & attribute definitions
# ---------------------------------------------------------------------------
class CITypeOut(ORMModel):
    id: int
    code: str
    name: str


class CITypeCreate(BaseModel):
    code: str = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]*$")
    name: str = Field(min_length=1, max_length=128)


class CITypeUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)


class AttributeDefOut(ORMModel):
    id: int
    ci_type_id: int
    key: str
    label: str
    field_type: str
    required: bool
    options: dict | None
    sort_order: int


class AttributeDefCreate(BaseModel):
    key: str = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]*$")
    label: str = Field(min_length=1, max_length=128)
    field_type: str = Field(default="string")  # string|integer|boolean|date|select|json
    required: bool = False
    options: dict | None = None
    sort_order: int = 0


class AttributeDefUpdate(BaseModel):
    label: str | None = None
    field_type: str | None = None
    required: bool | None = None
    options: dict | None = None
    sort_order: int | None = None


class CITypeDetail(CITypeOut):
    attribute_defs: list[AttributeDefOut] = []


# ---------------------------------------------------------------------------
# Сотрудники (справочник; AD + ручное ведение)
# ---------------------------------------------------------------------------
class EmployeeRef(ORMModel):
    """Краткое представление сотрудника (в карточке КЕ)."""

    id: int
    full_name: str


class EmployeeOut(ORMModel):
    id: int
    username: str | None
    full_name: str
    email: str | None
    department: str | None
    position: str | None
    phone: str | None
    manager: str | None
    ad_dn: str | None
    is_active: bool
    source: str
    created_at: datetime
    updated_at: datetime
    cis_count: int | None = None


# ---------------------------------------------------------------------------
# Ведомость закреплённых КЕ (печатная форма, справочник «Сотрудники»)
# ---------------------------------------------------------------------------
class EmployeeReportItem(BaseModel):
    name: str
    type_name: str | None = None
    status: CIStatus
    inventory_number: str | None = None
    serial_number: str | None = None
    description: str | None = None


class EmployeeReportOut(BaseModel):
    full_name: str
    position: str | None = None
    department: str | None = None
    organization: str | None = None  # реквизиты организации (настройка org)
    city: str | None = None
    generated_at: datetime
    items: list[EmployeeReportItem]


class EmployeeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str | None = Field(default=None, max_length=128)
    full_name: str = Field(min_length=1, max_length=256)
    email: str | None = Field(default=None, max_length=256)
    department: str | None = Field(default=None, max_length=256)
    position: str | None = Field(default=None, max_length=256)
    phone: str | None = Field(default=None, max_length=64)
    manager: str | None = Field(default=None, max_length=256)
    is_active: bool = True


class EmployeeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str | None = Field(default=None, max_length=128)
    full_name: str | None = Field(default=None, min_length=1, max_length=256)
    email: str | None = Field(default=None, max_length=256)
    department: str | None = Field(default=None, max_length=256)
    position: str | None = Field(default=None, max_length=256)
    phone: str | None = Field(default=None, max_length=64)
    manager: str | None = Field(default=None, max_length=256)
    is_active: bool | None = None


class CIMoveIn(BaseModel):
    """Перемещение КЕ на другого сотрудника."""

    model_config = ConfigDict(extra="forbid")

    to_employee_id: int
    comment: str | None = Field(default=None, max_length=1000)
    # Реквизиты акта приёма-передачи (необязательные)
    act_number: str | None = Field(default=None, max_length=64)
    act_date: date | None = None
    reason: str | None = Field(default=None, max_length=2000)
    condition: str | None = Field(default=None, max_length=512)


class CIMoveBulkIn(CIMoveIn):
    """Групповое перемещение: те же реквизиты, но на набор КЕ.

    Реквизиты акта общие для группы (у каждой КЕ — своё перемещение и свой
    печатный акт); невалидные КЕ не блокируют остальные, а возвращаются в
    ``failed``.
    """

    ci_ids: list[int] = Field(min_length=1, max_length=200)


class MoveFailedItem(BaseModel):
    ci_id: int
    ci_name: str | None = None
    error: str


class CIMoveBulkOut(BaseModel):
    moved: list["MovementOut"]
    failed: list[MoveFailedItem]


class CIBulkClearIn(BaseModel):
    """Массовая очистка одного поля у выбранных КЕ.

    ``field``:
    - ``managed_by`` / ``description`` — стандартные nullable-колонки;
    - ``inv`` — все ключи инвентарного номера (``inv``/``inv_no``/
      ``inventory_no``);
    - ``location`` — оба ключа локации (``location``/``locations``);
    - ``attr:<key>`` — конкретный атрибут из конструктора типа.
    Обязательные атрибуты и поля, без которых КЕ теряет смысл, не
    очищаются (попадают в ``failed``).
    """

    model_config = ConfigDict(extra="forbid")

    ci_ids: list[int] = Field(min_length=1, max_length=2000)
    field: str = Field(
        pattern=r"^(managed_by|description|inv|location|attr:[a-z][a-z0-9_]{0,63})$"
    )


class CIBulkClearFailed(BaseModel):
    ci_id: int
    ci_name: str | None = None
    error: str


class CIBulkClearOut(BaseModel):
    updated: int
    skipped: int
    failed: list[CIBulkClearFailed]


class MovementOut(ORMModel):
    id: int
    from_employee_id: int | None
    to_employee_id: int | None
    from_name: str | None
    to_name: str | None
    from_position: str | None = None
    to_position: str | None = None
    moved_by: str | None
    comment: str | None
    act_number: str | None = None
    act_date: date | None = None
    reason: str | None = None
    condition: str | None = None
    created_at: datetime


class ActParticipant(BaseModel):
    """Сторона акта приёма-передачи (сдал/принял)."""

    full_name: str
    position: str | None = None
    department: str | None = None


class ActCIItem(BaseModel):
    """Строка таблицы оборудования в акте."""

    name: str
    type_name: str | None = None
    inventory_number: str | None = None
    serial_number: str | None = None
    description: str | None = None
    quantity: int = 1


class MovementActOut(BaseModel):
    """Данные печатной формы акта приёма-передачи оборудования."""

    act_number: str | None = None
    act_date: date | None = None
    reason: str | None = None
    condition: str | None = None
    organization: str | None = None
    city: str | None = None
    from_person: ActParticipant | None = None
    to_person: ActParticipant | None = None
    moved_by: str | None = None
    created_at: datetime
    ci: ActCIItem


class MovementListItem(BaseModel):
    """Строка журнала приёма-передачи (реестр актов)."""

    id: int
    ci_id: int
    ci_name: str
    act_number: str | None = None
    act_date: date | None = None
    from_name: str | None = None
    to_name: str | None = None
    moved_by: str | None = None
    condition: str | None = None
    comment: str | None = None
    created_at: datetime


# ---------------------------------------------------------------------------
# CI
# ---------------------------------------------------------------------------
class CIRef(BaseModel):
    """Краткое представление КЕ (для связей и графа)."""

    id: int
    name: str
    type_code: str
    status: CIStatus


class ZabbixNodeOut(BaseModel):
    """Данные узла сети из Zabbix в карточке ИТ-Актива."""

    host_id: str
    status: CIStatus | None = None  # in_service — узел активен, archive — отключён
    groups: list[str] = []
    problems: int = 0  # активные аварии High/Disaster
    highest_severity: AlarmSeverity | None = None


class AssetCIRef(CIRef):
    """КЕ в составе ИТ-Актива + данные узла Zabbix (если КЕ импортировано)."""

    zabbix: ZabbixNodeOut | None = None


class CIOut(ORMModel):
    id: int
    name: str
    ci_type_id: int
    status: CIStatus
    description: str | None
    attributes: dict
    zabbix_host_id: str | None
    managed_by: str | None
    employee_id: int | None = None
    employee: EmployeeRef | None = None
    created_at: datetime
    updated_at: datetime


class CIGroup(BaseModel):
    type_id: int
    type_code: str
    type_name: str
    total: int  # всего записей в группе под фильтром
    items: list[CIOut]  # не больше per_group (R2-5)


class CIGroupedOut(BaseModel):
    """R2-5: серверная группировка — каждая группа ограничена per_group,
    DOM страниц bounded; «Показать все» досчитывает группу отдельно."""

    per_group: int
    total: int
    groups: list[CIGroup]


class CICreate(BaseModel):
    name: str = Field(min_length=1, max_length=256)
    ci_type_id: int
    status: CIStatus = CIStatus.PURCHASED
    description: str | None = None
    attributes: dict = Field(default_factory=dict)
    managed_by: str | None = None


class CIUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=256)
    ci_type_id: int | None = None
    status: CIStatus | None = None
    description: str | None = None
    attributes: dict | None = None
    managed_by: str | None = None


class IntegrationCITokenCreate(BaseModel):
    """Выпуск сервисного JWT интеграции (список КЕ по ответственному)."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(default="Интеграция: список КЕ", min_length=1, max_length=128)
    ttl_days: int = Field(default=30, ge=1, le=365, description="Срок жизни токена, дней")
    scopes: list[str] = Field(
        default_factory=lambda: ["ci:read"],
        description="Права токена (пока поддерживается только ci:read)",
    )
    fields: list[str] | None = Field(
        default=None,
        description="Поля ответа; None — набор по умолчанию (без ip)",
    )


class IntegrationCITokenInfo(BaseModel):
    """Метаданные одного токена (полный JWT и sha256 не отдаются)."""

    jti: str
    label: str | None = None
    created_at: datetime | None = None
    expires_at: datetime | None = None
    ttl_days: int | None = None
    scopes: list[str] = Field(default_factory=list)
    fields: list[str] = Field(default_factory=list)
    last_used_at: datetime | None = None
    sha_prefix: str | None = None
    grace_until: datetime | None = None


class IntegrationCITokenList(BaseModel):
    """Активные сервисные токены (для панели «Настройки»)."""

    issued: bool
    max_tokens: int
    items: list[IntegrationCITokenInfo]


class IntegrationCITokenIssued(IntegrationCITokenInfo):
    """Ответ на выпуск: полный JWT — единожды и только в этом ответе."""

    model_config = ConfigDict(from_attributes=True)

    token: str


class IntegrationCIOut(BaseModel):
    """Строка списка КЕ для интеграций (минимально необходимый набор)."""

    id: int
    name: str
    type: str
    status: str
    managed_by: str | None = None
    inv: str | None = None
    location: str | None = None
    ip: str | None = None


class IntegrationResponsibleOut(BaseModel):
    """Ответственный (значение managed_by) со счётчиком КЕ.

    ``normalized`` — ключ сопоставления (lower + схлопнутые пробелы),
    ``employee_id`` — id из справочника, если ФИО с ним совпало.
    """

    managed_by: str
    normalized: str
    count: int
    employee_id: int | None = None


class RepairReportRow(BaseModel):
    """Отчёт «Техника в ремонте»: строка на КЕ со статусом repair.

    entered_at — дата последней смены статуса на «В ремонте» (из журнала
    аудита); comment — комментарий карточки (description); return_date —
    дата получения из ремонта (атрибут repair_return_date), пока не
    заполнена — None."""

    id: int
    name: str
    type: str
    location: str | None = None
    responsible: str | None = None
    comment: str | None = None
    entered_at: datetime | None = None
    entered_by: str | None = None
    days_in_repair: int | None = None
    return_date: str | None = None


class RepairReturnIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: date


class RelationshipOut(BaseModel):
    id: int
    rel_type: str
    direction: Literal["out", "in"]
    ci: CIRef


class CISoftwareItem(BaseModel):
    software_id: int
    name: str
    vendor: str | None
    version: str | None
    license_id: int | None
    license_expires_at: datetime | None


class AssignSoftwareIn(BaseModel):
    """Типизированная нагрузка на POST /ci/{id}/software (Блок 3 аудита)."""

    model_config = ConfigDict(extra="forbid")

    software_id: int
    license_id: int | None = None


class AlarmOut(ORMModel):
    id: int
    severity: AlarmSeverity
    state: AlarmState
    title: str
    started_at: datetime
    resolved_at: datetime | None


class AuditOut(ORMModel):
    id: int
    username: str | None
    action: AuditAction
    entity_type: str
    entity_id: int | None
    field_name: str | None
    old_value: str | None
    new_value: str | None
    created_at: datetime


class CIDetail(CIOut):
    ci_type: CITypeOut
    relationships: list[RelationshipOut]
    software: list[CISoftwareItem]
    alarms: list[AlarmOut]
    history: list[AuditOut]
    movements: list[MovementOut] = []
    # P2-3: прямая ссылка на узел в веб-интерфейсе Zabbix
    # (заполняется только когда у КЕ есть zabbix_host_id и задан URL интеграции)
    zabbix_web_url: str | None = None


# ---------------------------------------------------------------------------
# Relationships
# ---------------------------------------------------------------------------
class RelationshipCreate(BaseModel):
    src_ci_id: int | None = None  # заполняется из пути запроса
    dst_ci_id: int
    rel_type: str = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]*$")


# ---------------------------------------------------------------------------
# Software & licenses
# ---------------------------------------------------------------------------
class SoftwareOut(ORMModel):
    id: int
    name: str
    vendor: str | None
    sw_type: SoftwareType
    version: str | None
    created_at: datetime


class SoftwareCreate(BaseModel):
    name: str = Field(min_length=1, max_length=256)
    vendor: str | None = Field(default=None, max_length=128)
    sw_type: SoftwareType = SoftwareType.APPLICATION
    version: str | None = Field(default=None, max_length=64)


class SoftwareUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=256)
    vendor: str | None = None
    sw_type: SoftwareType | None = None
    version: str | None = None


class LicenseOut(ORMModel):
    id: int
    software_id: int
    contract_number: str | None
    license_key: str | None
    license_type: LicenseType
    purchase_qty: int
    purchased_at: datetime | None
    expires_at: datetime | None
    created_at: datetime


class LicenseWithUtil(LicenseOut):
    assigned: int
    available: int
    software_name: str | None = None  # R2-2: имя ПО в строке — клиентский
    # справочник-«затенитель» (page_size=500) для колонок/подписей больше не нужен


class LicenseCreate(BaseModel):
    software_id: int
    contract_number: str | None = Field(default=None, max_length=128)
    license_key: str | None = None
    license_type: LicenseType = LicenseType.PERSONAL
    purchase_qty: int = Field(ge=0, default=0)
    purchased_at: datetime | None = None
    expires_at: datetime | None = None


class LicenseUpdate(BaseModel):
    contract_number: str | None = None
    license_key: str | None = None
    license_type: LicenseType | None = None
    purchase_qty: int | None = Field(default=None, ge=0)
    purchased_at: datetime | None = None
    expires_at: datetime | None = None


# ---------------------------------------------------------------------------
# Topology graph
# ---------------------------------------------------------------------------
class GraphNode(BaseModel):
    id: int
    label: str
    type_code: str
    status: CIStatus


class GraphEdge(BaseModel):
    id: int
    source: int
    target: int
    rel_type: str


# ---------------------------------------------------------------------------
# UI-метаданные (R4-8): единый источник словарей легенды/фильтров/полей
# ---------------------------------------------------------------------------
class GraphTypeMeta(BaseModel):
    code: str
    name: str  # из CIType.name (БД) — переименование типа сразу видно фронту
    color: str


class EdgeTypeMeta(BaseModel):
    key: str
    label: str
    color: str


class FieldTypeMeta(BaseModel):
    value: str
    label: str


class UIMetaOut(BaseModel):
    graph_types: list[GraphTypeMeta]
    edge_types: list[EdgeTypeMeta]
    field_types: list[FieldTypeMeta]
    # distinct значений атрибута Локация — источник options глобального фильтра
    locations: list[str] = []


class GraphOut(BaseModel):
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    build_ms: float
    # R2-1: серверный cap графа. total — число узлов под фильтром (до cap),
    # truncated — «показаны не все» (фронт рисует баннер).
    truncated: bool = False
    total: int = 0


# ---------------------------------------------------------------------------
# ИТ-Активы (контейнер: несколько КЕ и позиций ПО)
# ---------------------------------------------------------------------------
class ItAssetOut(ORMModel):
    id: int
    name: str
    asset_code: str | None
    category: str
    description: str | None
    owner: str | None
    status: ItAssetStatus
    purchase_date: date | None
    cost: float | None
    created_at: datetime
    updated_at: datetime


class ItAssetGroup(BaseModel):
    category: str
    total: int
    items: list[ItAssetOut]


class ItAssetsGroupedOut(BaseModel):
    """R2-5: серверная группировка ИТ-Активов по категории."""

    per_group: int
    total: int
    groups: list[ItAssetGroup]


class ItAssetCreate(BaseModel):
    name: str = Field(min_length=1, max_length=256)
    asset_code: str | None = Field(default=None, max_length=64)
    category: str = Field(
        default="other", max_length=64, pattern=r"^[a-z][a-z0-9_-]*$"
    )
    description: str | None = None
    owner: str | None = Field(default=None, max_length=256)
    status: ItAssetStatus = ItAssetStatus.IN_USE
    purchase_date: date | None = None
    cost: float | None = Field(default=None, ge=0)


class ItAssetUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=256)
    asset_code: str | None = Field(default=None, max_length=64)
    category: str | None = Field(
        default=None, max_length=64, pattern=r"^[a-z][a-z0-9_-]*$"
    )
    description: str | None = None
    owner: str | None = Field(default=None, max_length=256)
    status: ItAssetStatus | None = None
    purchase_date: date | None = None
    cost: float | None = Field(default=None, ge=0)


class ItAssetDetail(ItAssetOut):
    cis: list[AssetCIRef] = []
    software: list[SoftwareOut] = []


class ItAssetCIAttach(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ci_id: int


class ItAssetFromCIs(BaseModel):
    """Создание ИТ-актива из выбранных КЕ (реестр КЕ, групповое выделение)."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=256)
    asset_code: str | None = Field(default=None, max_length=64)
    category: str = Field(
        default="equipment", max_length=64, pattern=r"^[a-z][a-z0-9_-]*$"
    )
    description: str | None = None
    owner: str | None = Field(default=None, max_length=256)
    status: ItAssetStatus = ItAssetStatus.IN_USE
    ci_ids: list[int] = Field(min_length=1, max_length=500)


class ItAssetSoftwareAttach(BaseModel):
    model_config = ConfigDict(extra="forbid")

    software_id: int


# ---------------------------------------------------------------------------
# Картриджи: справочники моделей/МФУ (B1)
# ---------------------------------------------------------------------------
class MfpModelRef(BaseModel):
    id: int
    canonical: str
    display: str


class MfpModelOut(BaseModel):
    id: int
    canonical: str
    display: str
    aliases: dict = {}
    mfp_count: int = 0          # сколько КЕ типа mfu маппятся на канон
    cart_models_count: int = 0  # совместимых моделей картриджей


class MfpModelIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display: str = Field(min_length=1, max_length=128)
    canonical: str | None = Field(default=None, min_length=1, max_length=64)


class MfpModelPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display: str | None = Field(default=None, min_length=1, max_length=128)
    canonical: str | None = Field(default=None, min_length=1, max_length=64)


class MfpAliasesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    aliases: list[str] = Field(default_factory=list, max_length=64)


class MfpModelDiscoverItem(BaseModel):
    raw: str
    count: int
    canonical: str
    mapped: bool
    model_id: int | None = None


class CartModelOut(BaseModel):
    id: int
    model: str
    manufacturer: str | None = None
    color: CartridgeColor
    resource_pages: int | None = None
    active: bool
    mfp_models: list[MfpModelRef] = []
    units_total: int = 0
    units_in_stock: int = 0
    units_in_use: int = 0


class CartModelIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, max_length=64)
    color: CartridgeColor
    manufacturer: str | None = Field(default=None, max_length=64)
    resource_pages: int | None = Field(default=None, gt=0, le=10_000_000)


class CartModelPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str | None = Field(default=None, min_length=1, max_length=64)
    color: CartridgeColor | None = None
    manufacturer: str | None = Field(default=None, max_length=64)
    resource_pages: int | None = Field(default=None, gt=0, le=10_000_000)
    active: bool | None = None


class CompatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mfp_model_ids: list[int] = Field(default_factory=list, max_length=100)


class CompatSuggestion(BaseModel):
    mfp_model_id: int
    display: str
    reason: str


# ---------------------------------------------------------------------------
# Картриджи: единицы (B2)
# ---------------------------------------------------------------------------
class CartridgeOut(ORMModel):
    id: int
    name: str
    cart_model_id: int
    model: str
    manufacturer: str | None = None
    color: CartridgeColor
    inv_no: str | None = None
    sn: str | None = None
    status: str
    location: str | None = None
    mfp_id: int | None = None
    mfp_name: str | None = None
    mfp_model_canonical: str | None = None
    mfp_pages_total: int | None = None
    installed_counter: int | None = None
    last_removed_counter: int | None = None
    refill_count: int = 0
    used_pages: int | None = None
    resource_pages: int | None = None
    compatible_mfp_model_ids: list[int] = []
    comment: str | None = None
    created_at: datetime
    updated_at: datetime


class CartridgeEventOut(ORMModel):
    id: int
    action: str
    from_status: str | None = None
    to_status: str | None = None
    mfp_id: int | None = None
    username: str | None = None
    comment: str | None = None
    created_at: datetime


class CartridgeDetailOut(CartridgeOut):
    events: list[CartridgeEventOut] = []


class CartridgeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cart_model_id: int
    name: str | None = Field(default=None, min_length=1, max_length=128)
    inv_no: str | None = Field(default=None, max_length=64)
    sn: str | None = Field(default=None, max_length=64)
    location: str | None = Field(default=None, max_length=128)
    comment: str | None = Field(default=None, max_length=2000)


class CartridgePatch(BaseModel):
    """Только описательные поля. Статус — исключительно /transition,
    модель/цвет/МФУ — через переходы (иначе обходятся инварианты)."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=128)
    inv_no: str | None = Field(default=None, max_length=64)
    sn: str | None = Field(default=None, max_length=64)
    location: str | None = Field(default=None, max_length=128)
    comment: str | None = Field(default=None, max_length=2000)


class CartridgeTransitionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    to_status: str = Field(min_length=1, max_length=32)
    mfp_id: int | None = None
    comment: str | None = Field(default=None, max_length=2000)


class MfpCartridgesOut(BaseModel):
    is_mfu: bool
    current: list[CartridgeOut] = []
    recent: list[CartridgeEventOut] = []


class StockReportRow(BaseModel):
    """Отчёт «Остатки по моделям» (UX Этап-2): GROUP BY модель×статус."""

    model: str
    color: str
    resource_pages: int | None = None
    in_stock: int = 0
    in_use: int = 0
    service: int = 0
    discarded: int = 0
    stock_pages: int = 0
    avg_used_pct: float | None = None


class MovementRow(BaseModel):
    """Отчёт «Движение за период»: GROUP BY (событие × модель)."""

    action: str
    label: str
    model: str
    count: int


class CartridgeMetaOut(BaseModel):
    statuses: list[dict]
    allowed_transitions: dict[str, list[str]]
    mfu_models: list[dict] = []
    locations: list[str] = []   # фильтр «Локация» реестра картриджей


# ---------------------------------------------------------------------------
# Заявки на закупку картриджей (B3)
# ---------------------------------------------------------------------------
class PurchaseRequestItemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cart_model_id: int
    qty: int = Field(gt=0, le=1000)


class PurchaseRequestItemOut(ORMModel):
    id: int
    cart_model_id: int
    model: str
    color: CartridgeColor
    qty: int
    received_qty: int


class PurchaseRequestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    comment: str | None = Field(default=None, max_length=2000)
    items: list[PurchaseRequestItemIn] = Field(default_factory=list, max_length=30)


class PurchaseRequestPatch(BaseModel):
    """Только для draft: комментарий и полная замена позиций."""

    model_config = ConfigDict(extra="forbid")

    comment: str | None = Field(default=None, max_length=2000)
    items: list[PurchaseRequestItemIn] | None = Field(default=None, max_length=30)


class PurchaseRequestOut(ORMModel):
    id: int
    number: str
    status: str
    comment: str | None = None
    created_by: str | None = None
    created_at: datetime
    updated_at: datetime
    items: list[PurchaseRequestItemOut] = []
    units_created: int = 0  # уже оприходовано единиц из этой заявки


class ReceiveLineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_id: int
    qty: int = Field(gt=0, le=1000)


class ReceiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lines: list[ReceiveLineIn] = Field(min_length=1, max_length=30)
    comment: str | None = Field(default=None, max_length=2000)


class RequestTransitionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    to: str = Field(min_length=1, max_length=16)  # ordered | cancelled
