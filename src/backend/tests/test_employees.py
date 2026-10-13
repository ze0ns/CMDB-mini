"""Справочник «Сотрудники», загрузка из AD и перемещение КЕ (ТЗ)."""
from __future__ import annotations

from sqlalchemy import select

from app.integrations import ad as ad_sync
from app.models import CI, CIStatus, Employee, IntegrationSetting

from .fakes import FakeConn, fake_employee_entries


def _configure(db, key: str, value: dict) -> None:
    db.merge(IntegrationSetting(key=key, value=value))
    db.commit()


# ---------------------------------------------------------------------------
# Справочник: ручной CRUD
# ---------------------------------------------------------------------------
def test_employee_crud_and_permissions(client, auth):
    # создание — админ
    r = client.post(
        "/api/employees",
        json={"full_name": "Тестов Тест Тестович", "department": "ИТ"},
        headers=auth("admin"),
    )
    assert r.status_code == 201, r.text
    emp = r.json()
    assert emp["source"] == "manual"
    assert emp["is_active"] is True
    assert emp["cis_count"] == 0
    eid = emp["id"]

    # чтение доступно любой роли
    r = client.get("/api/employees", params={"q": "Тестов"}, headers=auth("viewer"))
    assert r.status_code == 200
    assert r.json()["total"] == 1

    # изменение — админ
    r = client.patch(
        f"/api/employees/{eid}",
        json={"position": "Ведущий инженер"},
        headers=auth("admin"),
    )
    assert r.status_code == 200
    assert r.json()["position"] == "Ведущий инженер"

    # запись запрещена читателю
    r = client.post(
        "/api/employees", json={"full_name": "X"}, headers=auth("viewer")
    )
    assert r.status_code == 403

    # удаление — админ
    r = client.delete(f"/api/employees/{eid}", headers=auth("admin"))
    assert r.status_code == 204
    assert client.get(f"/api/employees/{eid}", headers=auth("admin")).status_code == 404


def test_employee_username_is_unique(client, auth):
    payload = {"full_name": "Дубль Дубль", "username": "dup-login"}
    assert client.post(
        "/api/employees", json=payload, headers=auth("admin")
    ).status_code == 201
    r = client.post("/api/employees", json=payload, headers=auth("admin"))
    assert r.status_code == 409


# ---------------------------------------------------------------------------
# Перемещение КЕ между сотрудниками + история
# ---------------------------------------------------------------------------
def _mk_employee(client, auth, name: str) -> int:
    r = client.post(
        "/api/employees", json={"full_name": name}, headers=auth("admin")
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_move_ci_between_employees_with_history(client, auth, create_ci):
    emp1 = _mk_employee(client, auth, "Иванов Иван Иванович")
    emp2 = _mk_employee(client, auth, "Петрова Анна Сергеевна")
    ci = create_ci("WS-MOVE-1", type_code="workstation")

    # перемещение "ниоткуда" -> сотрудник 1
    r = client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp1, "comment": "выдача"},
        headers=auth("engineer"),
    )
    assert r.status_code == 201, r.text
    assert r.json()["from_name"] is None
    assert r.json()["to_name"] == "Иванов Иван Иванович"

    detail = client.get(f"/api/ci/{ci['id']}", headers=auth("viewer")).json()
    assert detail["employee_id"] == emp1
    assert detail["managed_by"] == "Иванов Иван Иванович"
    assert detail["employee"]["full_name"] == "Иванов Иван Иванович"
    assert len(detail["movements"]) == 1

    # сотрудник 1 -> сотрудник 2
    r = client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp2},
        headers=auth("engineer"),
    )
    assert r.status_code == 201
    assert r.json()["from_name"] == "Иванов Иван Иванович"
    assert r.json()["to_name"] == "Петрова Анна Сергеевна"

    # история: последнее перемещение сверху
    movements = client.get(
        f"/api/ci/{ci['id']}/movements", headers=auth("viewer")
    ).json()
    assert len(movements) == 2
    assert movements[0]["to_name"] == "Петрова Анна Сергеевна"
    assert movements[0]["from_name"] == "Иванов Иван Иванович"

    # перемещение отражено в журнале аудита
    audit = client.get(
        "/api/audit",
        params={"entity_type": "ci", "entity_id": ci["id"]},
        headers=auth("admin"),
    ).json()
    assert any(a["field_name"] == "employee_id" for a in audit["items"])


def test_move_to_same_employee_rejected(client, auth, create_ci):
    emp = _mk_employee(client, auth, "Сидоров Сидор")
    ci = create_ci("WS-MOVE-2", type_code="workstation")
    assert client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp},
        headers=auth("engineer"),
    ).status_code == 201
    r = client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp},
        headers=auth("engineer"),
    )
    assert r.status_code == 422


def test_move_forbidden_for_viewer(client, auth, create_ci):
    emp = _mk_employee(client, auth, "Роликов Роль")
    ci = create_ci("WS-MOVE-3", type_code="workstation")
    r = client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp},
        headers=auth("viewer"),
    )
    assert r.status_code == 403


def test_manual_managed_by_links_and_unlinks_employee(client, auth, ci_type_id):
    emp = _mk_employee(client, auth, "Смирнов Пётр Петрович")
    r = client.post(
        "/api/ci",
        json={
            "name": "WS-LNK-1",
            "ci_type_id": ci_type_id("workstation"),
            "status": "in_service",
            "attributes": {},
            "managed_by": "Смирнов Пётр Петрович",
        },
        headers=auth("engineer"),
    )
    assert r.status_code == 201, r.text
    assert r.json()["employee_id"] == emp
    ci_id = r.json()["id"]

    # ручная правка ответственного на постороннее значение -> отвязка
    r = client.patch(
        f"/api/ci/{ci_id}",
        json={"managed_by": "Внешний подрядчик"},
        headers=auth("engineer"),
    )
    assert r.status_code == 200
    assert r.json()["employee_id"] is None


# ---------------------------------------------------------------------------
# Загрузка сотрудников из AD
# ---------------------------------------------------------------------------
def test_ad_employees_sync_idempotent_and_deactivate(db, ci_type_id):
    _configure(db, "ad", {"server": "ldap.corp", "users_base_dn": "OU=Users,DC=corp"})
    entries = fake_employee_entries()

    first = ad_sync.sync_employees(db, conn=FakeConn(entries))
    assert first["status"] == "success"
    assert first["created"] == 2

    ivanov = db.scalar(select(Employee).where(Employee.username == "iivanov"))
    assert ivanov.full_name == "Иванов Иван Иванович"
    assert ivanov.department == "ИТ"
    assert ivanov.position == "Инженер"
    assert ivanov.email == "iivanov@corp.local"
    assert ivanov.is_active is True
    # отключённая в AD учётка (UAC 0x2) -> is_active=False
    petrova = db.scalar(select(Employee).where(Employee.username == "apetrova"))
    assert petrova.is_active is False

    # повторный запуск не плодит дубли
    second = ad_sync.sync_employees(db, conn=FakeConn(entries))
    assert second["created"] == 0
    assert db.scalar(
        select(Employee).where(Employee.username == "iivanov")
    ) is not None

    # сотрудник пропал из выдачи AD -> деактивируется (только источник ad)
    db.expire_all()
    ad_sync.sync_employees(db, conn=FakeConn(entries[1:]))
    db.expire_all()
    ivanov = db.scalar(select(Employee).where(Employee.username == "iivanov"))
    assert ivanov.is_active is False


def test_ad_employees_sync_links_ci_by_managed_by(db, ci_type_id):
    _configure(db, "ad", {"server": "ldap.corp", "users_base_dn": "OU=Users,DC=corp"})
    ci = CI(
        name="PC-LINK-1",
        ci_type_id=ci_type_id("workstation"),
        status=CIStatus.IN_SERVICE,
        attributes={},
        managed_by="Иванов Иван Иванович",
    )
    db.add(ci)
    db.commit()

    result = ad_sync.sync_employees(db, conn=FakeConn(fake_employee_entries()))
    assert result["linked"] == 1

    db.expire_all()
    ci = db.scalar(select(CI).where(CI.name == "PC-LINK-1"))
    assert ci.employee_id is not None
    assert ci.employee.full_name == "Иванов Иван Иванович"


def test_ad_employees_skipped_when_unconfigured(db):
    assert ad_sync.sync_employees(db)["status"] == "skipped"


def test_sync_endpoint_admin_only(client, auth, db):
    _configure(db, "ad", {"server": "ldap.corp", "users_base_dn": "OU=Users,DC=corp"})
    # ручной запуск импорта сотрудников доступен только админу
    r = client.post("/api/employees/sync", headers=auth("viewer"))
    assert r.status_code == 403
    assert client.post(
        "/api/admin/integrations/ad/sync-employees", headers=auth("engineer")
    ).status_code == 403
