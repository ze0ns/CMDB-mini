"""SQLAlchemy models for CMDB Portal."""
from __future__ import annotations

import enum
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.crypto import EncryptedText
from app.db import Base


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------
class CIStatus(str, enum.Enum):
    """Жизненный цикл КЕ."""

    PURCHASED = "purchased"        # Закуплено
    DEPLOYMENT = "deployment"      # Внедрение
    IN_SERVICE = "in_service"      # В эксплуатации
    REPAIR = "repair"              # В ремонте
    ARCHIVE = "archive"            # Архив


class Role(str, enum.Enum):
    ADMIN = "admin"        # Администратор
    ENGINEER = "engineer"  # Инженер ИТ (редактор)
    VIEWER = "viewer"      # Дежурный инженер / хелпдеск (читатель)


class LicenseType(str, enum.Enum):
    PERSONAL = "personal"  # персональная
    POOL = "pool"          # пул
    SUBSCRIPTION = "subscription"  # подписка


class SoftwareType(str, enum.Enum):
    SYSTEM = "system"      # системное
    APPLICATION = "application"  # прикладное


class AlarmSeverity(str, enum.Enum):
    DISASTER = "disaster"
    HIGH = "high"
    AVERAGE = "average"
    WARNING = "warning"
    INFO = "info"


class AlarmState(str, enum.Enum):
    PROBLEM = "problem"
    OK = "ok"


class AuditAction(str, enum.Enum):
    CREATE = "create"
    UPDATE = "update"
    DELETE = "delete"
    MAPPING = "mapping"
    LOGIN = "login"              # успешная аутентификация
    LOGIN_FAILED = "login_failed"  # неудачная попытка входа


class ItAssetStatus(str, enum.Enum):
    """Жизненный цикл ИТ-актива."""

    PLANNED = "planned"  # Планируется
    IN_USE = "in_use"    # В эксплуатации
    RETIRED = "retired"  # Выведен из эксплуатации / списан


class CartridgeColor(str, enum.Enum):
    """Слот/цвет картриджа. WASTE — блок отработанного тонера
    (ведётся как отдельный «цвет» в том же контуре учёта)."""

    K = "k"
    C = "c"
    M = "m"
    Y = "y"
    MONO = "mono"
    WASTE = "waste"


# PG-тип enum создаётся один раз (первой таблицей), вторая использует его же.
CARTRIDGE_COLOR_ENUM = Enum(
    CartridgeColor, name="cartridge_color", native_enum=True
)


class CartridgeStatus(str, enum.Enum):
    """Складской контур картриджей. Закупочные статусы живут на заявке
    (PurchaseRequestStatus), не на единице."""

    IN_STOCK = "in_stock"    # На складе
    IN_USE = "in_use"        # В работе (установлен в МФУ)
    SERVICE = "service"      # На заправку
    DISCARDED = "discarded"  # Списан (терминальный)


class CartridgeAction(str, enum.Enum):
    """Тип события журнала картриджа."""

    CREATED = "created"
    INSTALLED = "installed"
    REMOVED = "removed"
    REFILLED = "refilled"
    DISPOSED = "disposed"
    EDITED = "edited"
    STATUS_CHANGED = "status_changed"


class PurchaseRequestStatus(str, enum.Enum):
    """Заявка на закупку: В закупку → В закупке → Принято (или Отменена)."""

    DRAFT = "draft"          # В закупку (сформирована)
    ORDERED = "ordered"      # В закупке
    RECEIVED = "received"    # Принято (полная приёмка)
    CANCELLED = "cancelled"  # Отменена


# ---------------------------------------------------------------------------
# Справочники и модель данных
# ---------------------------------------------------------------------------
class CIType(Base):
    __tablename__ = "ci_type"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)

    attribute_defs: Mapped[list[AttributeDef]] = relationship(
        back_populates="ci_type", cascade="all, delete-orphan"
    )
    cis: Mapped[list[CI]] = relationship(back_populates="ci_type")


class AttributeDef(Base):
    """Конструктор атрибутов: атрибутивный состав типов КЕ."""

    __tablename__ = "attribute_def"
    __table_args__ = (UniqueConstraint("ci_type_id", "key", name="uq_attr_type_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    ci_type_id: Mapped[int] = mapped_column(
        ForeignKey("ci_type.id", ondelete="CASCADE"), nullable=False
    )
    key: Mapped[str] = mapped_column(String(64), nullable=False)
    label: Mapped[str] = mapped_column(String(128), nullable=False)
    field_type: Mapped[str] = mapped_column(
        String(32), nullable=False, default="string"
    )  # string | integer | boolean | date | select | json
    required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    options: Mapped[dict | None] = mapped_column(JSONB, nullable=True)  # для select
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    ci_type: Mapped[CIType] = relationship(back_populates="attribute_defs")


class CI(Base):
    """Конфигурационная единица."""

    __tablename__ = "ci"

    # Инвентарный номер уникален в системе (третий уровень защиты после
    # used-сета генератора и guard create/patch): выражение по трём ключам
    # атрибутов — рабочий `inv` + исторические `inv_no`/`inventory_no`.
    # Пустые значения → NULL (NULLIF), а NULL в уникальном индексе PG не
    # конфликтует — КЕ без номера сколько угодно.
    __table_args__ = (
        Index(
            "uq_ci_inventory_no",
            text(
                "COALESCE(NULLIF(attributes->>'inv', ''), "
                "NULLIF(attributes->>'inv_no', ''), "
                "NULLIF(attributes->>'inventory_no', ''))"
            ),
            unique=True,
        ),
        # Интеграции (шаг 5): поиск ответственного по нормализованному ФИО
        # (lower + схлопнутые пробелы). Паритет с alembic d8f3a1c62b47.
        Index(
            "ix_ci_managed_by_lower",
            text("lower(btrim(regexp_replace(managed_by, '\\s+', ' ', 'g')))"),
            postgresql_where=text("managed_by IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(256), nullable=False, index=True)
    ci_type_id: Mapped[int] = mapped_column(
        ForeignKey("ci_type.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    status: Mapped[CIStatus] = mapped_column(
        Enum(CIStatus, name="ci_status", native_enum=True),
        nullable=False,
        default=CIStatus.PURCHASED,
        index=True,
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Гибкие атрибуты (IP, серийный номер, ОС, …) — значения из AttributeDef
    attributes: Mapped[dict] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )
    # Внешние идентификаторы для интеграций
    zabbix_host_id: Mapped[str | None] = mapped_column(
        String(64), unique=True, nullable=True, index=True
    )
    # Для рабочих станций: привязка к сотруднику (managedBy из AD)
    managed_by: Mapped[str | None] = mapped_column(String(256), nullable=True)
    # Связь со справочником «Сотрудники» (ответственный/владелец КЕ).
    # managed_by остаётся денормализованным отображаемым именем (для списков
    # и обратной совместимости), синхронизируется из employee при перемещении.
    employee_id: Mapped[int | None] = mapped_column(
        ForeignKey("employee.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Отчёт «Техника в ремонте»: дата фактического получения из ремонта.
    # Отдельный столбец (не атрибут), чтобы не конфликтовать с валидацией
    # attributes по конструктору типов и редактором карточки КЕ.
    repair_returned_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    ci_type: Mapped[CIType] = relationship(back_populates="cis")
    relationships_out: Mapped[list[Relationship]] = relationship(
        foreign_keys="Relationship.src_ci_id",
        back_populates="src_ci",
        cascade="all, delete-orphan",
    )
    relationships_in: Mapped[list[Relationship]] = relationship(
        foreign_keys="Relationship.dst_ci_id",
        back_populates="dst_ci",
        cascade="all, delete-orphan",
    )
    software_links: Mapped[list[CISoftware]] = relationship(
        back_populates="ci", cascade="all, delete-orphan"
    )
    alarms: Mapped[list[Alarm]] = relationship(back_populates="ci")
    assets: Mapped[list[ItAsset]] = relationship(
        secondary="it_asset_ci", back_populates="cis"
    )
    employee: Mapped[Employee | None] = relationship(back_populates="cis")


class Relationship(Base):
    """Связь между КЕ (многие-ко-многим)."""

    __tablename__ = "relationship"
    __table_args__ = (
        UniqueConstraint(
            "src_ci_id", "dst_ci_id", "rel_type", name="uq_relationship"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    src_ci_id: Mapped[int] = mapped_column(
        ForeignKey("ci.id", ondelete="CASCADE"), nullable=False, index=True
    )
    dst_ci_id: Mapped[int] = mapped_column(
        ForeignKey("ci.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # например: runs_on, depends_on, hosts, connects_to, provides
    rel_type: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    src_ci: Mapped[CI] = relationship(
        foreign_keys=[src_ci_id], back_populates="relationships_out"
    )
    dst_ci: Mapped[CI] = relationship(
        foreign_keys=[dst_ci_id], back_populates="relationships_in"
    )


# ---------------------------------------------------------------------------
# ПО и лицензии
# ---------------------------------------------------------------------------
class Software(Base):
    __tablename__ = "software"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(256), nullable=False, index=True)
    vendor: Mapped[str | None] = mapped_column(String(128), nullable=True)
    sw_type: Mapped[SoftwareType] = mapped_column(
        Enum(SoftwareType, name="software_type", native_enum=True),
        nullable=False,
        default=SoftwareType.APPLICATION,
    )
    version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    licenses: Mapped[list[License]] = relationship(
        back_populates="software", cascade="all, delete-orphan"
    )
    assets: Mapped[list[ItAsset]] = relationship(
        secondary="it_asset_software", back_populates="software"
    )


class License(Base):
    __tablename__ = "license"

    id: Mapped[int] = mapped_column(primary_key=True)
    software_id: Mapped[int] = mapped_column(
        ForeignKey("software.id", ondelete="CASCADE"), nullable=False, index=True
    )
    contract_number: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # шифруется pgcrypto при DATA_ENCRYPTION_KEY (Блок 2 аудита)
    license_key: Mapped[str | None] = mapped_column(EncryptedText, nullable=True)
    license_type: Mapped[LicenseType] = mapped_column(
        Enum(LicenseType, name="license_type", native_enum=True),
        nullable=False,
        default=LicenseType.PERSONAL,
    )
    purchase_qty: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    purchased_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    software: Mapped[Software] = relationship(back_populates="licenses")


class CISoftware(Base):
    """Назначение ПО на КЕ (для расчёта утилизации лицензий)."""

    __tablename__ = "ci_software"
    __table_args__ = (UniqueConstraint("ci_id", "software_id", name="uq_ci_software"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    ci_id: Mapped[int] = mapped_column(
        ForeignKey("ci.id", ondelete="CASCADE"), nullable=False, index=True
    )
    software_id: Mapped[int] = mapped_column(
        ForeignKey("software.id", ondelete="CASCADE"), nullable=False, index=True
    )
    license_id: Mapped[int | None] = mapped_column(
        ForeignKey("license.id", ondelete="SET NULL"), nullable=True
    )
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    ci: Mapped[CI] = relationship(back_populates="software_links")
    software: Mapped[Software] = relationship()
    license: Mapped[License | None] = relationship()


# ---------------------------------------------------------------------------
# ИТ-Активы (контейнер, объединяющий КЕ и ПО через m2m)
# ---------------------------------------------------------------------------
class ItAssetCI(Base):
    """Привязка КЕ к ИТ-активу (многие-ко-многим)."""

    __tablename__ = "it_asset_ci"
    __table_args__ = (UniqueConstraint("it_asset_id", "ci_id", name="uq_asset_ci"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    it_asset_id: Mapped[int] = mapped_column(
        ForeignKey("it_asset.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ci_id: Mapped[int] = mapped_column(
        ForeignKey("ci.id", ondelete="CASCADE"), nullable=False, index=True
    )
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ItAssetSoftware(Base):
    """Привязка ПО к ИТ-активу (многие-ко-многим)."""

    __tablename__ = "it_asset_software"
    __table_args__ = (
        UniqueConstraint("it_asset_id", "software_id", name="uq_asset_software"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    it_asset_id: Mapped[int] = mapped_column(
        ForeignKey("it_asset.id", ondelete="CASCADE"), nullable=False, index=True
    )
    software_id: Mapped[int] = mapped_column(
        ForeignKey("software.id", ondelete="CASCADE"), nullable=False, index=True
    )
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ZabbixAssetMapping(Base):
    """Правило сопоставления «узел сети Zabbix -> ИТ-Актив».

    Маска (или подстрока) имени узла сети автоматически привязывает
    соответствующие КЕ к активу при каждой синхронизации Zabbix.
    """

    __tablename__ = "zabbix_asset_mapping"
    __table_args__ = (
        UniqueConstraint("pattern", "asset_id", name="uq_zabbix_mapping_pattern_asset"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    pattern: Mapped[str] = mapped_column(String(256), nullable=False)
    asset_id: Mapped[int] = mapped_column(
        ForeignKey("it_asset.id", ondelete="CASCADE"), nullable=False, index=True
    )
    comment: Mapped[str | None] = mapped_column(String(256), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    asset: Mapped[ItAsset] = relationship(back_populates="zabbix_mappings")


class ItAsset(Base):
    """ИТ-актив: самостоятельный объект (закупка/сервис), в состав которого
    входят несколько конфигурационных единиц и позиций программного
    обеспечения (ITAM, см. ТЗ — единый учёт ИТ-активов, ПО и лицензий)."""

    __tablename__ = "it_asset"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(256), nullable=False, index=True)
    asset_code: Mapped[str | None] = mapped_column(
        String(64), unique=True, nullable=True
    )  # инвентарный номер
    category: Mapped[str] = mapped_column(
        String(64), nullable=False, default="other", server_default="other"
    )  # equipment | service | purchase | other
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    owner: Mapped[str | None] = mapped_column(String(256), nullable=True)
    status: Mapped[ItAssetStatus] = mapped_column(
        Enum(ItAssetStatus, name="it_asset_status", native_enum=True),
        nullable=False,
        default=ItAssetStatus.IN_USE,
        index=True,
    )
    purchase_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    cis: Mapped[list[CI]] = relationship(
        secondary="it_asset_ci", back_populates="assets"
    )
    software: Mapped[list[Software]] = relationship(
        secondary="it_asset_software", back_populates="assets"
    )
    zabbix_mappings: Mapped[list[ZabbixAssetMapping]] = relationship(
        back_populates="asset", cascade="all, delete-orphan"
    )


# ---------------------------------------------------------------------------
# Сотрудники (справочник; загружаются из AD, дополняются вручную)
# ---------------------------------------------------------------------------
class Employee(Base):
    """Сотрудник — ответственный (владелец) конфигурационных единиц.

    Наполняется синхронизацией с Active Directory (objectClass=user) и/или
    вручную администратором. КЕ ссылается на сотрудника через ``CI.employee_id``.
    """

    __tablename__ = "employee"

    id: Mapped[int] = mapped_column(primary_key=True)
    # sAMAccountName (учётная запись AD); у ручных записей может отсутствовать
    username: Mapped[str | None] = mapped_column(
        String(128), unique=True, nullable=True, index=True
    )
    full_name: Mapped[str] = mapped_column(String(256), nullable=False, index=True)
    email: Mapped[str | None] = mapped_column(String(256), nullable=True)
    department: Mapped[str | None] = mapped_column(String(256), nullable=True)
    position: Mapped[str | None] = mapped_column(String(256), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # ФИО/имя руководителя (из AD manager, разрешённое в displayName)
    manager: Mapped[str | None] = mapped_column(String(256), nullable=True)
    # distinguishedName — стабильный ключ сопоставления при синхронизации
    ad_dn: Mapped[str | None] = mapped_column(
        String(512), unique=True, nullable=True, index=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # источник записи: ad | manual
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="manual")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    cis: Mapped[list[CI]] = relationship(back_populates="employee")


class CIMovement(Base):
    """История перемещений КЕ между сотрудниками (ТЗ: перемещение с историей)."""

    __tablename__ = "ci_movement"

    id: Mapped[int] = mapped_column(primary_key=True)
    ci_id: Mapped[int] = mapped_column(
        ForeignKey("ci.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # От кого / кому; имена дублируются снимком (объект могут переименовать/удалить)
    from_employee_id: Mapped[int | None] = mapped_column(
        ForeignKey("employee.id", ondelete="SET NULL"), nullable=True
    )
    to_employee_id: Mapped[int | None] = mapped_column(
        ForeignKey("employee.id", ondelete="SET NULL"), nullable=True
    )
    from_name: Mapped[str | None] = mapped_column(String(256), nullable=True)
    to_name: Mapped[str | None] = mapped_column(String(256), nullable=True)
    # Снимок должностей сторон на момент перемещения (для печати акта)
    from_position: Mapped[str | None] = mapped_column(String(256), nullable=True)
    to_position: Mapped[str | None] = mapped_column(String(256), nullable=True)
    moved_by: Mapped[str | None] = mapped_column(String(128), nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Реквизиты акта приёма-передачи (необязательные; заполняются при перемещении)
    act_number: Mapped[str | None] = mapped_column(String(64), nullable=True)
    act_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    condition: Mapped[str | None] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )

    ci: Mapped[CI] = relationship()
    from_employee: Mapped[Employee | None] = relationship(
        foreign_keys=[from_employee_id]
    )
    to_employee: Mapped[Employee | None] = relationship(
        foreign_keys=[to_employee_id]
    )


# ---------------------------------------------------------------------------
# Аварии (кэш триггеров Zabbix) и пользователи, аудит
# ---------------------------------------------------------------------------
class Alarm(Base):
    __tablename__ = "alarm"
    __table_args__ = (UniqueConstraint("zabbix_trigger_id", name="uq_alarm_trigger"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    zabbix_trigger_id: Mapped[str] = mapped_column(String(64), nullable=False)
    ci_id: Mapped[int | None] = mapped_column(
        ForeignKey("ci.id", ondelete="CASCADE"), nullable=True, index=True
    )
    severity: Mapped[AlarmSeverity] = mapped_column(
        Enum(AlarmSeverity, name="alarm_severity", native_enum=True), nullable=False
    )
    state: Mapped[AlarmState] = mapped_column(
        Enum(AlarmState, name="alarm_state", native_enum=True),
        nullable=False,
        default=AlarmState.PROBLEM,
    )
    title: Mapped[str] = mapped_column(String(512), nullable=False)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    resolved_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    ci: Mapped[CI | None] = relationship(back_populates="alarms")


class User(Base):
    __tablename__ = "user"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    full_name: Mapped[str | None] = mapped_column(String(256), nullable=True)
    email: Mapped[str | None] = mapped_column(String(256), nullable=True)
    role: Mapped[Role] = mapped_column(
        Enum(Role, name="user_role", native_enum=True),
        nullable=False,
        default=Role.VIEWER,
    )
    # локальный пароль (pbkdf2); None -> вход только через AD/LDAP
    password_hash: Mapped[str | None] = mapped_column(String(512), nullable=True)
    # откуда учётка: local | ldap
    auth_source: Mapped[str] = mapped_column(
        String(16), nullable=False, default="local"
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_login_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class AuditLog(Base):
    """Журнал изменений (Audit Trail). Физическое удаление запрещено."""

    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True, index=True
    )
    username: Mapped[str | None] = mapped_column(String(128), nullable=True)
    action: Mapped[AuditAction] = mapped_column(
        Enum(AuditAction, name="audit_action", native_enum=True), nullable=False
    )
    entity_type: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    entity_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    field_name: Mapped[str | None] = mapped_column(String(128), nullable=True)
    old_value: Mapped[str | None] = mapped_column(Text, nullable=True)
    new_value: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


# ---------------------------------------------------------------------------
# Интеграции (Этап 3): настройки, журнал синхронизаций, уведомления
# ---------------------------------------------------------------------------
class IntegrationSetting(Base):
    """Настройки интеграций (Zabbix/AD), редактируются админом в панели.

    Ключ вида 'zabbix' / 'ad', значения — JSON.
    """

    __tablename__ = "integration_setting"

    key: Mapped[str] = mapped_column(String(32), primary_key=True)
    value: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class SyncRun(Base):
    """Журнал запусков синхронизации (для отладки и статуса в админке)."""

    __tablename__ = "sync_run"

    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    # started | success | error
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="started")
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    processed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    message: Mapped[str | None] = mapped_column(Text, nullable=True)


class Notification(Base):
    """Уведомления администратору (например, ПК устарел в AD)."""

    __tablename__ = "notification"

    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(256), nullable=False)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_read: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )

# ---------------------------------------------------------------------------
# Картриджи: справочники моделей, совместимость, units, журнал, заявки (B1)
# ---------------------------------------------------------------------------
class MfpModel(Base):
    """Каноническая модель МФУ. Живые значения атрибутов модельного поля
    разноформатны (пробелы, кириллические буквы) — сырые строки заносятся
    в aliases, а вся бизнес-логика (совместимость) оперирует canonical."""

    __tablename__ = "mfp_model"

    id: Mapped[int] = mapped_column(primary_key=True)
    canonical: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    display: Mapped[str] = mapped_column(String(128), nullable=False)
    aliases: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class CartModel(Base):
    """Модель картриджа (TK-…): цвет/слот, паспортный ресурс, активность."""

    __tablename__ = "cart_model"

    id: Mapped[int] = mapped_column(primary_key=True)
    model: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    manufacturer: Mapped[str | None] = mapped_column(String(64), nullable=True)
    color: Mapped[CartridgeColor] = mapped_column(
        CARTRIDGE_COLOR_ENUM, nullable=False
    )
    resource_pages: Mapped[int | None] = mapped_column(Integer, nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    mfp_models: Mapped[list["MfpModel"]] = relationship(
        secondary="cart_compat", lazy="selectin", backref="cart_models"
    )


class CartCompat(Base):
    """Жёсткая матрица совместимости: модель картриджа ↔ модель МФУ."""

    __tablename__ = "cart_compat"
    __table_args__ = (
        UniqueConstraint("cart_model_id", "mfp_model_id", name="uq_cart_compat_pair"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    cart_model_id: Mapped[int] = mapped_column(
        ForeignKey("cart_model.id", ondelete="CASCADE"), nullable=False, index=True
    )
    mfp_model_id: Mapped[int] = mapped_column(
        ForeignKey("mfp_model.id", ondelete="CASCADE"), nullable=False, index=True
    )


class Cartridge(Base):
    """Штучная единица картриджа. Совместимость и слоты проверяет сервис
    (B2); инвариант «не более одного in_use на (МФУ, слот)» дублируется
    частичным уникальным индексом на уровне БД."""

    __tablename__ = "cartridge"
    __table_args__ = (
        Index(
            "uq_cartridge_mfp_slot",
            "mfp_id",
            "color",
            unique=True,
            postgresql_where=text("status = 'IN_USE'"),
        ),
        Index("ix_cartridge_status", "status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    cart_model_id: Mapped[int] = mapped_column(
        ForeignKey("cart_model.id"), nullable=False, index=True
    )
    color: Mapped[CartridgeColor] = mapped_column(
        CARTRIDGE_COLOR_ENUM, nullable=False
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    inv_no: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    sn: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[CartridgeStatus] = mapped_column(
        Enum(CartridgeStatus, name="cartridge_status", native_enum=True),
        nullable=False,
        default=CartridgeStatus.IN_STOCK,
    )
    mfp_id: Mapped[int | None] = mapped_column(
        ForeignKey("ci.id", ondelete="SET NULL"), nullable=True, index=True
    )
    location: Mapped[str | None] = mapped_column(String(128), nullable=True)
    installed_counter: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_removed_counter: Mapped[int | None] = mapped_column(Integer, nullable=True)
    refill_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    purchase_request_id: Mapped[int | None] = mapped_column(
        ForeignKey("purchase_request.id", ondelete="SET NULL"), nullable=True, index=True
    )
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    cart_model: Mapped["CartModel"] = relationship(lazy="joined", foreign_keys=[cart_model_id])
    mfp: Mapped["CI | None"] = relationship(lazy="joined", foreign_keys=[mfp_id])


class CartridgeEvent(Base):
    """Журнал событий единицы. mfp_id — снапшот без FK: история живёт
    дольше МФУ."""

    __tablename__ = "cartridge_event"

    id: Mapped[int] = mapped_column(primary_key=True)
    cartridge_id: Mapped[int] = mapped_column(
        ForeignKey("cartridge.id", ondelete="CASCADE"), nullable=False, index=True
    )
    action: Mapped[CartridgeAction] = mapped_column(
        Enum(CartridgeAction, name="cartridge_action", native_enum=True), nullable=False
    )
    from_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    to_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    mfp_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    username: Mapped[str | None] = mapped_column(String(64), nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


class PurchaseRequest(Base):
    """Заявка на закупку. Номер «ЗК-ГГГГ-NNNN» выдаёт сервисный счётчик
    (настройка purchase_counter, паттерн inventory)."""

    __tablename__ = "purchase_request"

    id: Mapped[int] = mapped_column(primary_key=True)
    number: Mapped[str] = mapped_column(String(32), unique=True, nullable=False)
    status: Mapped[PurchaseRequestStatus] = mapped_column(
        Enum(PurchaseRequestStatus, name="purchase_request_status", native_enum=True),
        nullable=False,
        default=PurchaseRequestStatus.DRAFT,
        index=True,
    )
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    items: Mapped[list["PurchaseRequestItem"]] = relationship(
        back_populates="request",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="PurchaseRequestItem.id",
    )


class PurchaseRequestItem(Base):
    """Позиция заявки: модель картриджа + количество. Приёмка частичная:
    received_qty растёт, остаток остаётся в заявке (ordered)."""

    __tablename__ = "purchase_request_item"
    __table_args__ = (
        UniqueConstraint("request_id", "cart_model_id", name="uq_request_model"),
        CheckConstraint("qty > 0", name="ck_request_qty"),
        CheckConstraint("received_qty >= 0", name="ck_request_received_qty"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(
        ForeignKey("purchase_request.id", ondelete="CASCADE"), nullable=False, index=True
    )
    cart_model_id: Mapped[int] = mapped_column(
        ForeignKey("cart_model.id"), nullable=False, index=True
    )
    qty: Mapped[int] = mapped_column(Integer, nullable=False)
    received_qty: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    request: Mapped["PurchaseRequest"] = relationship(back_populates="items")
    cart_model: Mapped["CartModel"] = relationship(lazy="joined")
