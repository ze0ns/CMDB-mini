"""Справочник «Сотрудники», загрузка из AD и перемещение КЕ (ТЗ)."""
from __future__ import annotations

from sqlalchemy import select

from app.integrations import ad as ad_sync
from app.models import AttributeDef, CI, CIStatus, Employee, IntegrationSetting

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


# ---------------------------------------------------------------------------
# Групповое перемещение КЕ на сотрудника (POST /api/ci/move/bulk)
# ---------------------------------------------------------------------------
def test_move_bulk_to_employee(client, auth, create_ci):
    emp = _mk_employee(client, auth, "Групповов Групп")
    ci1 = create_ci("WS-BULK-1", type_code="workstation")
    ci2 = create_ci("WS-BULK-2", type_code="workstation")
    ci3 = create_ci("WS-BULK-3", type_code="workstation")
    # ci3 уже на emp — попадёт в failed, остальные переместятся
    assert client.post(
        f"/api/ci/{ci3['id']}/move", json={"to_employee_id": emp}, headers=auth("engineer")
    ).status_code == 201

    r = client.post(
        "/api/ci/move/bulk",
        json={
            "ci_ids": [ci1["id"], ci2["id"], ci3["id"], ci1["id"], 999999],
            "to_employee_id": emp,
            "act_number": "А-100",
            "act_date": "2026-10-14",
            "reason": "приказ базовый",
        },
        headers=auth("engineer"),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["moved"]) == 2  # дубликат ci1 и несуществующая 999999 — не перемещены
    errors = {f["error"] for f in body["failed"]}
    assert errors == {"Уже за этим сотрудником", "КЕ не найдена"}

    for ci in (ci1, ci2):
        detail = client.get(f"/api/ci/{ci['id']}", headers=auth("viewer")).json()
        assert detail["employee_id"] == emp
        assert detail["managed_by"] == "Групповов Групп"

    # журнал: обе записи с общим реквизитом акта
    journal = client.get("/api/movements", params={"q": "А-100"}, headers=auth("viewer")).json()
    assert journal["total"] == 2
    assert {it["ci_name"] for it in journal["items"]} == {"WS-BULK-1", "WS-BULK-2"}

    # аудит по каждой перемещённой КЕ
    for ci in (ci1, ci2):
        audit = client.get(
            "/api/audit",
            params={"entity_type": "ci", "entity_id": ci["id"]},
            headers=auth("admin"),
        ).json()
        assert any(a["field_name"] == "employee_id" for a in audit["items"])


def test_move_bulk_validation_and_roles(client, auth, create_ci):
    emp = _mk_employee(client, auth, "Проверков Провер")
    ci = create_ci("WS-BULK-4", type_code="workstation")
    # пустой набор и >200 — 422 на входе (pydantic)
    assert client.post(
        "/api/ci/move/bulk", json={"ci_ids": [], "to_employee_id": emp}, headers=auth("engineer")
    ).status_code == 422
    assert client.post(
        "/api/ci/move/bulk",
        json={"ci_ids": list(range(1, 202)), "to_employee_id": emp},
        headers=auth("engineer"),
    ).status_code == 422
    # несуществующий сотрудник — 422 и ни одна КЕ не тронута
    r = client.post(
        "/api/ci/move/bulk",
        json={"ci_ids": [ci["id"]], "to_employee_id": 999999},
        headers=auth("engineer"),
    )
    assert r.status_code == 422
    detail = client.get(f"/api/ci/{ci['id']}", headers=auth("viewer")).json()
    assert detail["employee_id"] is None
    # viewer — роль не пропускает
    assert client.post(
        "/api/ci/move/bulk", json={"ci_ids": [ci["id"]], "to_employee_id": emp}, headers=auth("viewer")
    ).status_code == 403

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


# ---------------------------------------------------------------------------
# Акт приёма-передачи и реквизиты организации
# ---------------------------------------------------------------------------
def test_org_settings_admin_only(client, auth):
    r = client.put(
        "/api/admin/integrations/org",
        json={"organization": "ООО Тест", "city": "Москва", "basis": "служебная записка"},
        headers=auth("admin"),
    )
    assert r.status_code == 200, r.text
    assert r.json()["organization"] == "ООО Тест"
    # чтение доступно любой роли (нужно для печати акта)
    got = client.get("/api/admin/integrations/org", headers=auth("viewer"))
    assert got.status_code == 200
    assert got.json()["city"] == "Москва"
    # запись — только администратор
    assert client.put(
        "/api/admin/integrations/org", json={"city": "СПб"}, headers=auth("engineer")
    ).status_code == 403


def _mk_employee_full(client, auth, **fields) -> int:
    r = client.post("/api/employees", json=fields, headers=auth("admin"))
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_move_act_payload(client, auth, db, ci_type_id):
    client.put(
        "/api/admin/integrations/org",
        json={"organization": "ООО Ромашка", "city": "Казань", "basis": "заявка №1"},
        headers=auth("admin"),
    )
    # инвентарный номер — пользовательский атрибут (добавляем к типу «workstation»)
    db.add(
        AttributeDef(
            ci_type_id=ci_type_id("workstation"),
            key="inventory_no",
            label="Инвентарный номер",
            field_type="string",
            sort_order=5,
        )
    )
    db.commit()
    from_emp = _mk_employee_full(
        client, auth, full_name="Сидоров Сидор", position="Бухгалтер",
        department="Бухгалтерия",
    )
    to_emp = _mk_employee_full(
        client, auth, full_name="Петров Пётр", position="Инженер", department="ИТ"
    )

    # КЕ сразу закрепляем за «Сидоровым» (связь по ФИО) — будет стороной «Сдал»
    ci = client.post(
        "/api/ci",
        json={
            "name": "WS-ACT-1",
            "ci_type_id": ci_type_id("workstation"),
            "status": "in_service",
            "attributes": {"serial": "SN-42", "inventory_no": "INV-7"},
            "managed_by": "Сидоров Сидор",
        },
        headers=auth("engineer"),
    ).json()
    assert ci["employee_id"] == from_emp

    mv = client.post(
        f"/api/ci/{ci['id']}/move",
        json={
            "to_employee_id": to_emp,
            "act_number": "42",
            "act_date": "2026-10-13",
            "reason": "перевод сотрудника",
            "condition": "рабочее, комплект полный",
            "comment": "по заявке",
        },
        headers=auth("engineer"),
    )
    assert mv.status_code == 201, mv.text
    movement = mv.json()
    assert movement["act_number"] == "42"
    assert movement["from_position"] == "Бухгалтер"
    assert movement["to_position"] == "Инженер"

    act = client.get(
        f"/api/ci/{ci['id']}/movements/{movement['id']}/act", headers=auth("viewer")
    )
    assert act.status_code == 200, act.text
    data = act.json()
    assert data["organization"] == "ООО Ромашка"
    assert data["city"] == "Казань"
    assert data["act_number"] == "42"
    assert data["act_date"] == "2026-10-13"
    assert data["reason"] == "перевод сотрудника"
    assert data["condition"] == "рабочее, комплект полный"
    assert data["from_person"]["full_name"] == "Сидоров Сидор"
    assert data["from_person"]["position"] == "Бухгалтер"
    assert data["from_person"]["department"] == "Бухгалтерия"
    assert data["to_person"]["full_name"] == "Петров Пётр"
    assert data["to_person"]["position"] == "Инженер"
    assert data["ci"]["name"] == "WS-ACT-1"
    assert data["ci"]["type_name"] == "Рабочая станция"
    assert data["ci"]["serial_number"] == "SN-42"
    assert data["ci"]["inventory_number"] == "INV-7"


def test_move_act_reason_defaults_to_org_basis(client, auth, ci_type_id):
    client.put(
        "/api/admin/integrations/org",
        json={"basis": "служебная записка"},
        headers=auth("admin"),
    )
    emp = _mk_employee_full(client, auth, full_name="Один Один")
    ci = client.post(
        "/api/ci",
        json={
            "name": "WS-ACT-2",
            "ci_type_id": ci_type_id("workstation"),
            "status": "in_service",
            "attributes": {},
        },
        headers=auth("engineer"),
    ).json()
    mv = client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp},
        headers=auth("engineer"),
    ).json()
    act = client.get(
        f"/api/ci/{ci['id']}/movements/{mv['id']}/act", headers=auth("viewer")
    ).json()
    # основание не заполнено -> подставляется из реквизитов организации
    assert act["reason"] == "служебная записка"
    assert act["from_person"] is None  # КЕ не была ни за кем закреплена


def test_move_act_not_found(client, auth, ci_type_id):
    emp = _mk_employee_full(client, auth, full_name="Два Два")
    ci = client.post(
        "/api/ci",
        json={
            "name": "WS-ACT-3",
            "ci_type_id": ci_type_id("workstation"),
            "status": "in_service",
            "attributes": {},
        },
        headers=auth("engineer"),
    ).json()
    assert client.get(
        f"/api/ci/{ci['id']}/movements/999999/act", headers=auth("viewer")
    ).status_code == 404


# ---------------------------------------------------------------------------
# Ведомость закреплённых КЕ: ответственный по ссылке ИЛИ по тексту managed_by
# ---------------------------------------------------------------------------
def test_employee_report_and_text_managed_by(client, auth, ci_type_id):
    name = "ТекстовыйТест Т. Т."
    # инвентарник/серийник рисуются из атрибутов — объявим их в конструкторе
    tid = ci_type_id("workstation")
    for key in ("inventory_no", "serial"):
        # в сиде workstation serial уже может быть — объявление идемпотентно
        assert client.post(
            f"/api/ci/types/{tid}/attributes",
            json={"key": key, "label": key, "field_type": "string"},
            headers=auth("admin"),
        ).status_code in (201, 409)
    ci = client.post(
        "/api/ci",
        json={
            "name": "WS-REPORT-1",
            "ci_type_id": ci_type_id("workstation"),
            "status": "in_service",
            "attributes": {"inventory_no": "INV-777", "serial": "SN-1"},
            "managed_by": name,
            "description": "для ведомости",
        },
        headers=auth("engineer"),
    )
    assert ci.status_code == 201, ci.text
    # сотрудник появился ПОСЛЕ КЕ: ссылка не проставлялась, только текст
    emp = client.post("/api/employees", json={"full_name": name}, headers=auth("admin"))
    assert emp.status_code == 201, emp.text
    eid = emp.json()["id"]

    cis = client.get(f"/api/employees/{eid}/cis", headers=auth("viewer")).json()
    assert cis["total"] == 1 and cis["items"][0]["name"] == "WS-REPORT-1"

    lst = client.get("/api/employees", params={"q": name}, headers=auth("viewer")).json()
    assert lst["items"][0]["cis_count"] == 1

    rep = client.get(f"/api/employees/{eid}/report", headers=auth("viewer"))
    assert rep.status_code == 200, rep.text
    r = rep.json()
    assert r["full_name"] == name
    it = r["items"][0]
    assert it["name"] == "WS-REPORT-1"
    assert it["inventory_number"] == "INV-777"
    assert it["serial_number"] == "SN-1"
    assert it["status"] == "in_service"

    # чужая ведомость пуста; несуществующий сотрудник — 404
    other = _mk_employee(client, auth, "Другой ДляТеста")
    assert client.get(f"/api/employees/{other}/report", headers=auth("viewer")).json()["items"] == []
    assert client.get("/api/employees/999999/report", headers=auth("viewer")).status_code == 404

# ---------------------------------------------------------------------------
# Журнал приёма-передачи (реестр актов)
# ---------------------------------------------------------------------------
def test_movements_journal(client, auth, ci_type_id):
    emp1 = _mk_employee_full(client, auth, full_name="Журналов Иван")
    emp2 = _mk_employee_full(client, auth, full_name="Журналов Пётр")
    ci = client.post(
        "/api/ci",
        json={
            "name": "WS-JRN-1",
            "ci_type_id": ci_type_id("workstation"),
            "status": "in_service",
            "attributes": {},
        },
        headers=auth("engineer"),
    ).json()

    # два перемещения: с номером акта и без
    mv1 = client.post(
        f"/api/ci/{ci['id']}/move",
        json={
            "to_employee_id": emp1,
            "act_number": "A-100",
            "act_date": "2026-10-01",
            "reason": "ввод в эксплуатацию",
        },
        headers=auth("engineer"),
    ).json()
    client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp2, "comment": "передано без акта"},
        headers=auth("engineer"),
    )

    # список доступен любой роли
    r = client.get("/api/movements", headers=auth("viewer"))
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["total"] == 2
    # сортировка: новые сверху
    assert data["items"][0]["to_name"] == "Журналов Пётр"
    item = next(i for i in data["items"] if i["id"] == mv1["id"])
    assert item["ci_name"] == "WS-JRN-1"
    assert item["act_number"] == "A-100"
    assert item["act_date"] == "2026-10-01"
    assert item["from_name"] is None  # до первого перемещения ответственного не было
    assert item["to_name"] == "Журналов Иван"

    # фильтр «только с номером акта»
    only = client.get(
        "/api/movements?with_act_only=true", headers=auth("viewer")
    ).json()
    assert only["total"] == 1
    assert only["items"][0]["act_number"] == "A-100"

    # поиск по номеру акта и по имени КЕ
    assert client.get("/api/movements?q=A-100", headers=auth("viewer")).json()["total"] == 1
    assert client.get("/api/movements?q=WS-JRN", headers=auth("viewer")).json()["total"] == 2

    # фильтр по дате перемещения
    assert (
        client.get("/api/movements?date_from=2000-01-01", headers=auth("viewer")).json()["total"]
        == 2
    )
    assert (
        client.get("/api/movements?date_from=2999-01-01", headers=auth("viewer")).json()["total"]
        == 0
    )


def test_movements_journal_requires_auth(client):
    assert client.get("/api/movements").status_code == 401


# ---------------------------------------------------------------------------
# Одношаговый доступ «email -> КЕ сотрудника» (/by-email/{email}/cis)
# ---------------------------------------------------------------------------
def test_cis_by_email_exact_one_step(client, auth, db, create_ci):
    r = client.post(
        "/api/employees",
        json={"full_name": "Петров Пётр", "email": "petrov_p@example.com"},
        headers=auth("admin"),
    )
    assert r.status_code == 201, r.text
    eid = r.json()["id"]

    ci = create_ci("WS-EMAIL-1", type_code="workstation")
    row = db.get(CI, ci["id"])
    row.employee_id = eid
    db.commit()

    # точный email, регистр не важен — один запрос
    r = client.get(
        "/api/employees/by-email/Petrov_P@example.COM/cis", headers=auth("viewer")
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 1
    assert body["items"][0]["name"] == "WS-EMAIL-1"

    # подстрока НЕ считается совпадением (строгая семантика, в отличие от q)
    r = client.get("/api/employees/by-email/petrov_p/cis", headers=auth("viewer"))
    assert r.status_code == 404

    # неизвестный email — 404
    r = client.get(
        "/api/employees/by-email/net@example.com/cis", headers=auth("viewer")
    )
    assert r.status_code == 404

    # пустое значение (пробелы) — 422
    r = client.get("/api/employees/by-email/%20%20/cis", headers=auth("viewer"))
    assert r.status_code == 422


def test_cis_by_email_duplicate_returns_409(client, auth):
    for name in ("Дублев Алексей", "Дублев Борис"):
        r = client.post(
            "/api/employees",
            json={"full_name": name, "email": "dup@example.com"},
            headers=auth("admin"),
        )
        assert r.status_code == 201, r.text
    r = client.get(
        "/api/employees/by-email/dup@example.com/cis", headers=auth("viewer")
    )
    assert r.status_code == 409
    assert "id" in r.json()["detail"]
