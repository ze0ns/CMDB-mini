"""Справочник «Сотрудники»: список, ручной CRUD, загрузка из AD.

Сотрудник — ответственный (владелец) КЕ. Наполняется синхронизацией с Active
Directory (objectClass=user) и дополняется вручную администратором.
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import and_, func, or_, select

from app.audit import log_action, log_model_changes
from app.deps import CurrentUser, DbSession, PageParam, PageSizeParam, require_role
from app.models import AuditAction, CI, CIType, Employee, Role
from app.schemas import (
    CIOut,
    EmployeeCreate,
    EmployeeOut,
    EmployeeReportItem,
    EmployeeReportOut,
    EmployeeUpdate,
    Page,
)

router = APIRouter(prefix="/api/employees", tags=["employees"])


def _to_out(emp: Employee, cis_count: int | None = None) -> EmployeeOut:
    out = EmployeeOut.model_validate(emp)
    out.cis_count = cis_count
    return out


def _responsible_filter(emp):
    """КЕ, где сотрудник — ответственный.

    Учитывает и формальную связь (``CI.employee_id``), и текстовый
    ``managed_by``: КЕ, созданные/импортированные до появления сотрудника
    в справочнике, остаются «на нём», пока ссылка не проставится при
    следующем сохранении КЕ (``_sync_employee_link``).
    """
    cond = CI.employee_id == emp.id
    if emp.full_name:
        cond = or_(
            cond,
            and_(CI.employee_id.is_(None), CI.managed_by == emp.full_name),
        )
    return cond


@router.get("", response_model=Page[EmployeeOut], summary="Список сотрудников")
def list_employees(
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
    q: str | None = Query(default=None, description="Поиск по ФИО/логину/email/отделу"),
    department: str | None = Query(default=None, description="Фильтр по отделу"),
    active_only: bool = Query(default=False, description="Только активные"),
    sort: str | None = Query(default=None, description="full_name|username|department"),
    order: str = Query(default="asc", pattern="^(asc|desc)$"),
):
    SORT_FIELDS = {
        "full_name": Employee.full_name,
        "username": Employee.username,
        "department": Employee.department,
    }
    conditions = []
    if q:
        pattern = f"%{q}%"
        conditions.append(
            or_(
                Employee.full_name.ilike(pattern),
                Employee.username.ilike(pattern),
                Employee.email.ilike(pattern),
                Employee.department.ilike(pattern),
            )
        )
    if department:
        conditions.append(Employee.department == department)
    if active_only:
        conditions.append(Employee.is_active.is_(True))

    total = db.scalar(
        select(func.count(Employee.id)).where(*conditions)
    ) or 0

    order_col = SORT_FIELDS.get(sort or "full_name", Employee.full_name)
    order_col = order_col.asc() if order == "asc" else order_col.desc()

    rows = db.execute(
        select(Employee, func.count(CI.id))
        .outerjoin(
            CI,
            or_(
                CI.employee_id == Employee.id,
                and_(
                    CI.employee_id.is_(None),
                    CI.managed_by.isnot(None),
                    CI.managed_by == Employee.full_name,
                ),
            ),
        )
        .where(*conditions)
        .group_by(Employee.id)
        .order_by(order_col, Employee.id)
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return Page[EmployeeOut](
        items=[_to_out(emp, cnt) for emp, cnt in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/{employee_id}", response_model=EmployeeOut, summary="Карточка сотрудника")
def get_employee(employee_id: int, db: DbSession):
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(404, "Сотрудник не найден")
    cnt = db.scalar(select(func.count(CI.id)).where(_responsible_filter(emp))) or 0
    return _to_out(emp, cnt)


@router.post(
    "",
    response_model=EmployeeOut,
    status_code=201,
    dependencies=[require_role(Role.ADMIN)],
    summary="Добавить сотрудника вручную (админ)",
)
def create_employee(payload: EmployeeCreate, db: DbSession, user: CurrentUser):
    if payload.username and db.scalar(
        select(Employee.id).where(Employee.username == payload.username)
    ):
        raise HTTPException(409, "Сотрудник с таким логином уже существует")
    emp = Employee(**payload.model_dump(), source="manual")
    db.add(emp)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="employee", entity_id=emp.id,
        username=user.username if user else None, new_value=emp.full_name,
    )
    db.commit()
    db.refresh(emp)
    return _to_out(emp, 0)


@router.patch(
    "/{employee_id}",
    response_model=EmployeeOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Изменить сотрудника (админ)",
)
def update_employee(
    employee_id: int, payload: EmployeeUpdate, db: DbSession, user: CurrentUser
):
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(404, "Сотрудник не найден")
    data = payload.model_dump(exclude_unset=True)
    if "username" in data and data["username"]:
        clash = db.scalar(
            select(Employee.id).where(
                Employee.username == data["username"], Employee.id != employee_id
            )
        )
        if clash:
            raise HTTPException(409, "Сотрудник с таким логином уже существует")
    for key, value in data.items():
        setattr(emp, key, value)
    log_model_changes(
        db, emp, action=AuditAction.UPDATE, username=user.username if user else None
    )
    db.flush()
    db.commit()
    db.refresh(emp)
    cnt = db.scalar(select(func.count(CI.id)).where(CI.employee_id == employee_id)) or 0
    return _to_out(emp, cnt)


@router.delete(
    "/{employee_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить сотрудника (админ)",
)
def delete_employee(employee_id: int, db: DbSession, user: CurrentUser):
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(404, "Сотрудник не найден")
    name = emp.full_name
    db.delete(emp)
    db.flush()
    log_action(
        db, action=AuditAction.DELETE, entity_type="employee", entity_id=employee_id,
        username=user.username if user else None, old_value=name,
    )
    db.commit()
    return None


@router.post(
    "/sync",
    dependencies=[require_role(Role.ADMIN)],
    summary="Загрузить сотрудников из AD сейчас",
)
def trigger_employee_sync(db: DbSession, user: CurrentUser):
    from app.integrations import ad as ad_sync

    result = ad_sync.sync_employees(db)
    log_action(
        db, action=AuditAction.MAPPING, entity_type="employee", entity_id=None,
        username=user.username if user else None,
        new_value={"sync": "ad_employees", "result": result},
    )
    db.commit()
    return result


def _cis_page(db, emp: Employee, page: int, page_size: int) -> Page[CIOut]:
    """Общая пагинация КЕ, закреплённых за сотрудником (см. _responsible_filter)."""
    cond = _responsible_filter(emp)
    total = db.scalar(select(func.count(CI.id)).where(cond)) or 0
    rows = db.scalars(
        select(CI)
        .where(cond)
        .order_by(CI.name)
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return Page[CIOut](
        items=[CIOut.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get(
    "/{employee_id}/cis",
    response_model=Page[CIOut],
    summary="КЕ, закреплённые за сотрудником",
)
def employee_cis(
    employee_id: int,
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
):
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(404, "Сотрудник не найден")
    return _cis_page(db, emp, page, page_size)


@router.get(
    "/by-email/{email}/cis",
    response_model=Page[CIOut],
    summary="КЕ сотрудника по точному email (одношагово)",
)
def employee_cis_by_email(
    email: str,
    db: DbSession,
    page: PageParam = 1,
    page_size: PageSizeParam = 50,
):
    """Список КЕ, закреплённых за сотрудником с указанным email.

    Сопоставление строгое: полное совпадение без учёта регистра
    (``lower(employee.email)``). Подстрока НЕ считается совпадением —
    в отличие от ``q`` в списке сотрудников. Если email встречается
    у нескольких сотрудников (данные AD не гарантируют уникальность), возвращается
    409 — потребитель должен уточнить сотрудника по ``id``.
    """
    key = (email or "").strip().lower()
    if not key:
        raise HTTPException(422, "email: пустое значение")
    emps = db.scalars(
        select(Employee).where(func.lower(Employee.email) == key)
    ).all()
    if not emps:
        raise HTTPException(404, "Сотрудник с таким email не найден")
    if len(emps) > 1:
        raise HTTPException(
            409,
            f"Email встречается у {len(emps)} сотрудников — "
            "уточните сотрудника по id (/api/employees?q=...)",
        )
    return _cis_page(db, emps[0], page, page_size)


@router.get(
    "/{employee_id}/report",
    response_model=EmployeeReportOut,
    summary="Ведомость закреплённых КЕ (печатная форма)",
)
def employee_report(employee_id: int, db: DbSession):
    """Полный список КЕ, где сотрудник — ответственный, для печати ведомости.

    Реквизиты организации — из настройки ``org`` (как у акта перемещения).
    """
    from app.integrations import org as org_sync

    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(404, "Сотрудник не найден")
    rows = db.execute(
        select(CI, CIType.name)
        .outerjoin(CIType, CIType.id == CI.ci_type_id)
        .where(_responsible_filter(emp))
        .order_by(CI.name)
        .limit(2000)
    ).all()
    org = org_sync.get_settings(db)
    items = []
    for ci, type_name in rows:
        attrs = ci.attributes or {}
        inv = attrs.get("inv") or attrs.get("inv_no") or attrs.get("inventory_no")
        items.append(
            EmployeeReportItem(
                name=ci.name,
                type_name=type_name,
                status=ci.status,
                inventory_number=str(inv) if inv is not None else None,
                serial_number=attrs.get("serial"),
                description=ci.description,
            )
        )
    return EmployeeReportOut(
        full_name=emp.full_name,
        position=emp.position,
        department=emp.department,
        organization=org.get("organization") or None,
        city=org.get("city") or None,
        generated_at=datetime.now(timezone.utc),
        items=items,
    )
