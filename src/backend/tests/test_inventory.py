"""Инвентарные номера: шаблон в настройках, генерация, сквозной счётчик."""
from __future__ import annotations

SETTINGS = "/api/admin/integrations/inventory"
GENERATE = "/api/admin/inventory/generate"
PREVIEW = "/api/admin/integrations/inventory/preview"


def test_inventory_settings_roles_and_validation(client, auth):
    default = client.get(SETTINGS, headers=auth("engineer")).json()
    assert "{seq" in default["template"]  # дефолт: ИВ-{yyyy}-{seq:5}
    assert default["last_seq"] == 0

    # инженер не админ — сохранение запрещено (карточка живёт в /admin)
    assert (
        client.put(SETTINGS, json={"template": "X-{seq}"}, headers=auth("engineer")).status_code
        == 403
    )
    # шаблон без {seq} — все номера совпали бы
    assert (
        client.put(SETTINGS, json={"template": "без счётчика"}, headers=auth("admin")).status_code
        == 422
    )
    assert client.put(SETTINGS, json={"template": "ИВ-{yy}-{seq:3}"}, headers=auth("admin")).status_code == 200
    assert client.get(SETTINGS, headers=auth("admin")).json()["template"] == "ИВ-{yy}-{seq:3}"


def test_inventory_generate_sequence(client, auth, create_ci):
    assert client.put(SETTINGS, json={"template": "ИНВ-{seq:4}"}, headers=auth("admin")).status_code == 200
    cis = [create_ci(f"GEN-{i}", type_code="workstation") for i in (1, 2, 3)]

    r = client.post(GENERATE, json={"count": 2, "name_contains": "GEN-"}, headers=auth("admin"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert [a["ci_name"] for a in body["assigned"]] == ["GEN-1", "GEN-2"]
    assert [a["inventory_no"] for a in body["assigned"]] == ["ИНВ-0001", "ИНВ-0002"]
    assert body["last_seq"] == 2

    # значение легло в КЕ, атрибут появился в конструкторе типа
    detail = client.get(f"/api/ci/{cis[0]['id']}", headers=auth("viewer")).json()
    assert detail["attributes"]["inv"] == "ИНВ-0001"
    ws = next(t for t in client.get("/api/ci/types", headers=auth("viewer")).json() if t["code"] == "workstation")
    assert any(d["key"] == "inv" for d in ws["attribute_defs"])

    # продолжение счётчика: третий — 0003, дублей нет
    r2 = client.post(GENERATE, json={"count": 5, "name_contains": "GEN-"}, headers=auth("admin")).json()
    assert [a["inventory_no"] for a in r2["assigned"]] == ["ИНВ-0003"]
    assert client.get(SETTINGS, headers=auth("admin")).json()["last_seq"] == 3

    # dry_run показывает номер, но ничего не пишет и не двигает счётчик
    create_ci("GEN-4", type_code="workstation")
    dry = client.post(GENERATE, json={"count": 3, "dry_run": True}, headers=auth("admin"))
    assert dry.status_code == 200
    dry_body = dry.json()
    assert dry_body["assigned"][0]["ci_name"] == "GEN-4"
    assert dry_body["assigned"][0]["inventory_no"] == "ИНВ-0004"
    assert dry_body["last_seq"] == 4  # предпросмотр счётчика...
    assert client.get(SETTINGS, headers=auth("admin")).json()["last_seq"] == 3
    untouched = client.get(f"/api/ci/{dry_body['assigned'][0]['ci_id']}", headers=auth("viewer")).json()
    assert "inv" not in (untouched["attributes"] or {})

    # аудит на каждую выдачу
    audit = client.get(
        "/api/audit", params={"entity_type": "ci", "entity_id": cis[1]["id"]}, headers=auth("admin")
    ).json()
    assert any(a["field_name"] == "inv" for a in audit["items"])

    # инженер генерировать не может
    assert client.post(GENERATE, json={"count": 1}, headers=auth("engineer")).status_code == 403

def _ensure_inv_def(client, auth):
    """Дефы для тестов: inv/inv_no/inventory_no + locations/location."""
    ws = next(
        t for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "workstation"
    )
    have = {d["key"] for d in ws["attribute_defs"]}
    for key, label in (
        ("inv", "Инвентарный номер"),
        ("inv_no", "Инв. № (legacy)"),
        ("inventory_no", "Инв. № (ex-ключ)"),
        ("locations", "Локация"),
        ("location", "Локация (legacy)"),
    ):
        if key not in have:
            r = client.post(
                f"/api/ci/types/{ws['id']}/attributes",
                json={"key": key, "label": label, "field_type": "string"},
                headers=auth("admin"),
            )
            assert r.status_code == 201, r.text
    return ws


ISSUED = "/api/admin/inventory/issued"


def test_ci_inv_uniqueness_guard(client, auth, create_ci):
    """Один инвентарный номер не может быть у двух КЕ (inv + legacy ключи)."""
    _ensure_inv_def(client, auth)
    a = create_ci("INV-DUP-A", type_code="workstation", attributes={"inv": "ОС-000001"})
    # create: тот же номер → 422
    r = client.post(
        "/api/ci",
        json={"name": "INV-DUP-B", "ci_type_id": a["ci_type_id"], "status": "in_service",
              "attributes": {"inv": "ОС-000001"}},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text
    assert "уже выдан" in r.json()["detail"]

    # update: присвоить чужой номер другой КЕ → 422
    b = create_ci("INV-DUP-B", type_code="workstation")
    r = client.patch(
        f"/api/ci/{b['id']}",
        json={"attributes": {"inv": "ОС-000001"}},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text

    # переустановка СВОЕГО номера — допустима
    r = client.patch(
        f"/api/ci/{a['id']}",
        json={"attributes": {"inv": "ОС-000001"}},
        headers=auth("engineer"),
    )
    assert r.status_code == 200, r.text

    # исторический ключ учитывается: inv_no с тем же значением → 422
    r = client.post(
        "/api/ci",
        json={"name": "INV-DUP-C", "ci_type_id": a["ci_type_id"], "status": "in_service",
              "attributes": {"inv_no": "ОС-000001"}},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text

    # пустые значения не считаются занятыми
    e = create_ci("INV-DUP-E", type_code="workstation", attributes={"inv": ""})
    r = client.post(
        "/api/ci",
        json={"name": "INV-DUP-F", "ci_type_id": a["ci_type_id"], "status": "in_service",
              "attributes": {"inv": ""}},
        headers=auth("engineer"),
    )
    assert r.status_code == 201, r.text


def test_inventory_issued_table(client, auth, create_ci, db):
    """Контроль-таблица: строки, ключи (в т.ч. исторические), фильтры, пагинация.

    Дубликат теперь невозможен и на уровне БД: уникальный индекс
    uq_ci_inventory_no по COALESCE(inv, inv_no, inventory_no). Проверка
    прямого обхода API (IntegrityError) — в конце теста.
    """
    import pytest
    from sqlalchemy import update
    from sqlalchemy.exc import IntegrityError

    from app.models import CI

    _ensure_inv_def(client, auth)
    a = create_ci("ISS-A", type_code="workstation", attributes={"inv": "ОС-100", "locations": "Краснодар"})
    b = create_ci("ISS-B", type_code="workstation", attributes={"inv": "ОС-102"})
    c = create_ci("ISS-C", type_code="workstation", attributes={"inv": "ОС-101", "location": "Москва"})
    d = create_ci("ISS-D", type_code="workstation")

    # legacy-ключ прямой записью (значение уникально — индекс пропускает):
    # таблица обязана показать inv_key=inv_no
    db.execute(update(CI).where(CI.id == d["id"]).values(attributes={"inv_no": "ОС-103"}))
    db.commit()

    r = client.get(ISSUED, headers=auth("viewer"))
    assert r.status_code == 200, r.text
    body = r.json()
    by_name = {i["ci_name"]: i for i in body["items"]}
    assert set(by_name) == {"ISS-A", "ISS-B", "ISS-C", "ISS-D"}
    row_a = by_name["ISS-A"]
    assert row_a["inv"] == "ОС-100" and row_a["inv_key"] == "inv"
    assert row_a["location"] == "Краснодар"
    assert row_a["duplicate"] is False
    assert by_name["ISS-D"]["inv_key"] == "inv_no"  # исторический ключ
    assert by_name["ISS-D"]["inv"] == "ОС-103"
    assert by_name["ISS-C"]["duplicate"] is False  # legacy 'location' — не ключ номера
    assert by_name["ISS-C"]["location"] == "Москва"

    # фильтр q по номеру и по имени
    got = client.get(ISSUED, params={"q": "ОС-102"}, headers=auth("admin")).json()
    assert [i["ci_name"] for i in got["items"]] == ["ISS-B"]
    got = client.get(ISSUED, params={"q": "ISS-A"}, headers=auth("admin")).json()
    assert [i["ci_name"] for i in got["items"]] == ["ISS-A"]

    # only_duplicates: дубликатов нет (создать их больше нельзя) → пусто
    got = client.get(ISSUED, params={"only_duplicates": True}, headers=auth("admin")).json()
    assert got["total"] == 0 and got["items"] == []

    # пагинация
    got = client.get(ISSUED, params={"page_size": 2, "page": 2}, headers=auth("admin")).json()
    assert got["total"] == 4 and len(got["items"]) == 2

    # Обход API прямым UPDATE (присвоить занятый номер) → IntegrityError:
    # индекс накрывает и транзакционные гонки, и правки «мимо» валидатора
    with pytest.raises(IntegrityError):
        db.execute(update(CI).where(CI.id == d["id"]).values(attributes={"inv": "ОС-100"}))
        db.flush()
    db.rollback()
    after = client.get(ISSUED, params={"q": "ОС-103"}, headers=auth("admin")).json()
    assert [i["ci_name"] for i in after["items"]] == ["ISS-D"]  # запись не изменилась


def test_inventory_unique_index_in_schema(client, auth, create_ci, db):
    """Индекс есть в схеме (alembic) и не мешает пустым значениям номеров."""
    import sqlalchemy as sa

    from app.models import CI  # noqa: F401  (таблица в метаданных)

    _ensure_inv_def(client, auth)
    rows = db.execute(
        sa.text("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'ci'")
    ).all()
    hit = [r for r in rows if r[0] == "uq_ci_inventory_no"]
    assert hit, f"индекс uq_ci_inventory_no не накатился: {[r[0] for r in rows]}"
    definition = hit[0][1].upper()
    assert "UNIQUE" in definition and "COALESCE" in definition

    # Пустая строка и отсутствие ключа → NULL в выражении: не конфликтуют
    e = create_ci("EMPTY-IDX-1", type_code="workstation", attributes={"inv": ""})
    f = create_ci("EMPTY-IDX-2", type_code="workstation", attributes={})
    g = create_ci("EMPTY-IDX-3", type_code="workstation", attributes={"inv_no": ""})
    assert len({e["id"], f["id"], g["id"]}) == 3


def test_inventory_generate_location_filter(client, auth, create_ci):
    """Фильтр локации: только КЕ с точным совпадением locations/location."""
    assert client.put(SETTINGS, json={"template": "ЛОК-{seq:3}"}, headers=auth("admin")).status_code == 200
    ws = next(
        t for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "workstation"
    )
    for key in ("locations", "location"):
        r = client.post(
            f"/api/ci/types/{ws['id']}/attributes",
            json={"key": key, "label": "Локация", "field_type": "string"},
            headers=auth("admin"),
        )
        assert r.status_code == 201, r.text
    create_ci("LOC-Краснодар-1", type_code="workstation", attributes={"locations": "Краснодар"})
    create_ci("LOC-Краснодар-2", type_code="workstation", attributes={"location": "Краснодар"})
    create_ci("LOC-Москва-1", type_code="workstation", attributes={"locations": "Москва"})
    create_ci("LOC-без-локации", type_code="workstation")

    # dry_run: под локацию «Краснодар» попадают оба исторических ключа
    dry = client.post(
        GENERATE,
        json={"count": 10, "location": "Краснодар", "dry_run": True},
        headers=auth("admin"),
    )
    assert dry.status_code == 200, dry.text
    names = sorted(a["ci_name"] for a in dry.json()["assigned"])
    assert names == ["LOC-Краснодар-1", "LOC-Краснодар-2"]

    # реальная выдача по локации; счётчик после dry_run не сдвинулся
    gen = client.post(GENERATE, json={"count": 10, "location": "Краснодар"}, headers=auth("admin"))
    assert gen.status_code == 200, gen.text
    assigned = sorted(a["ci_name"] for a in gen.json()["assigned"])
    assert assigned == ["LOC-Краснодар-1", "LOC-Краснодар-2"]
    assert [a["inventory_no"] for a in sorted(gen.json()["assigned"], key=lambda a: a["ci_name"])] == [
        "ЛОК-001",
        "ЛОК-002",
    ]
    # КЕ без локации осталась без номера
    no_loc = client.get("/api/ci", params={"q": "LOC-без-локации"}, headers=auth("viewer")).json()
    assert "inv" not in (no_loc["items"][0]["attributes"] or {})

    # несуществующая локация — пустой результат, счётчик не двигается
    miss = client.post(GENERATE, json={"count": 10, "location": "Нигде"}, headers=auth("admin"))
    assert miss.status_code == 200 and miss.json()["assigned"] == []
    assert client.get(SETTINGS, headers=auth("admin")).json()["last_seq"] == 2

    # комбинация фильтров: локация + подстрока имени
    create_ci("LOC-Краснодар-3", type_code="workstation", attributes={"locations": "Краснодар"})
    both = client.post(
        GENERATE,
        json={"count": 10, "location": "Краснодар", "name_contains": "Краснодар-3"},
        headers=auth("admin"),
    ).json()
    assert [a["ci_name"] for a in both["assigned"]] == ["LOC-Краснодар-3"]

    # валидация длины
    assert (
        client.post(GENERATE, json={"count": 1, "location": "Л" * 129}, headers=auth("admin")).status_code
        == 422
    )


def test_inventory_preview(client, auth):
    """P2: live-preview примера номера — тот же рендер, что и у выдачи."""
    assert client.put(SETTINGS, json={"template": "ПР-{seq:2}-{type}"}, headers=auth("admin")).status_code == 200
    ok = client.get(PREVIEW, params={"template": "ПР-{seq:2}-{type}"}, headers=auth("viewer")).json()
    assert ok["ok"] is True
    assert ok["example"] == "ПР-01-server"  # last_seq=0 → следующий 1; тип-пример
    bad = client.get(PREVIEW, params={"template": "без счётчика"}, headers=auth("admin")).json()
    assert bad["ok"] is False and "{seq}" in bad["error"]
    # preview — read-only: счётчик не двигается
    assert client.get(SETTINGS, headers=auth("admin")).json()["last_seq"] == 0
    # пустой/слишком длинный шаблон — 422 от валидации Query
    assert client.get(PREVIEW, params={"template": "x" * 200}, headers=auth("admin")).status_code == 422
