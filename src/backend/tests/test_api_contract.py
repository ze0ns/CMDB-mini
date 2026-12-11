"""Контракты списочных эндпоинтов (R2-6, §11.2 п.4) + этапы R2 в целом.

Каждый реестр: total, sort/order по белому списку (неизвестное поле — откат,
не 500), дата-параметры только ISO. Плюс:
R2-1 — граф limit/truncated/total, root/depth;
R2-4 — серверный CSV-экспорт (фильтр, порядок, BOM, экранирование формул);
R2-5 — серверная группировка (cap группы + честные total);
R2-7 — окно истекающих по бизнес-календарю;
R2-8 — дефицит одной строкой на ПО.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from app import biztime


def _server_type_id(client, auth) -> int:
    types = client.get("/api/ci/types", headers=auth()).json()
    return next(t["id"] for t in types if t["code"] == "server")


# ---------------------------------------------------------------------------
# R2-1: граф — cap, флаг усечения, root/depth
# ---------------------------------------------------------------------------
def test_graph_limit_truncated_and_root(client, auth, create_ci):
    svc = create_ci("контракт-сервис", "business_service")
    for i in range(12):
        srv = create_ci(f"контракт-srv-{i:02d}", "server")
        client.post(
            f"/api/ci/{srv['id']}/relationships",
            json={"dst_ci_id": svc["id"], "rel_type": "runs_on"},
            headers=auth("engineer"),
        )
    for i in range(10):
        create_ci(f"контракт-sw-{i:02d}", "network_device")

    r = client.get("/api/ci/graph", params={"limit": 20}, headers=auth())
    assert r.status_code == 200
    body = r.json()
    assert len(body["nodes"]) == 20
    assert body["total"] == 23  # 12 серверов + сервис + 10 свитчей
    assert body["truncated"] is True

    # root/depth: подграф вокруг сервиса = сервис + 12 серверов
    sub = client.get(
        "/api/ci/graph", params={"root": svc["id"], "depth": 1}, headers=auth()
    ).json()
    ids = {n["id"] for n in sub["nodes"]}
    assert svc["id"] in ids
    assert len(sub["nodes"]) == 13
    assert sub["truncated"] is False  # обрезка по depth — осознанна, не усечение cap'ом
    assert all(e["source"] in ids and e["target"] in ids for e in sub["edges"])


def test_graph_limit_bounds(client, auth):
    assert client.get("/api/ci/graph", params={"limit": 5}, headers=auth()).status_code == 422
    assert client.get("/api/ci/graph", params={"limit": 20001}, headers=auth()).status_code == 422


# ---------------------------------------------------------------------------
# R2-6: сортировка/поиск по белым спискам
# ---------------------------------------------------------------------------
def test_lists_sort_whitelist_no_500(client, auth, create_ci):
    create_ci("сортировка-б")
    create_ci("сортировка-а")
    create_ci("сортировка-в")
    for path in (
        "/api/ci",
        "/api/it-assets",
        "/api/assets/software",
        "/api/assets/licenses",
        "/api/movements",
        "/api/audit",
    ):
        r = client.get(
            path, params={"sort": "1; DROP TABLE ci", "order": "desc"}, headers=auth()
        )
        assert r.status_code == 200, (path, r.text)
        assert "total" in r.json()

    names = [
        i["name"]
        for i in client.get(
            "/api/ci", params={"sort": "name", "order": "asc"}, headers=auth()
        ).json()["items"]
    ]
    assert names == sorted(names)


def test_movements_audit_q_and_iso(client, auth, ci_type_id):
    emp = client.post(
        "/api/employees", json={"full_name": "Контракт Тестович"}, headers=auth("admin")
    ).json()
    ci = client.post(
        "/api/ci",
        json={
            "name": "WS-CONTRACT-1",
            "ci_type_id": ci_type_id("workstation"),
            "status": "in_service",
            "attributes": {},
        },
        headers=auth("engineer"),
    ).json()
    client.post(
        f"/api/ci/{ci['id']}/move",
        json={"to_employee_id": emp["id"], "act_number": "K-1", "act_date": "2026-10-01"},
        headers=auth("engineer"),
    )

    mv = client.get("/api/movements", params={"q": "K-1", "sort": "act_number"}, headers=auth())
    assert mv.status_code == 200 and mv.json()["total"] == 1

    # дата — только ISO (D2-контракт не регрессит)
    bad = client.get("/api/movements", params={"date_from": "01.10.2026"}, headers=auth())
    assert bad.status_code == 422
    ok = client.get("/api/movements", params={"date_from": "2026-10-01"}, headers=auth())
    assert ok.status_code == 200

    ad = client.get("/api/audit", params={"q": "WS-CONTRACT"}, headers=auth())
    assert ad.status_code == 200 and ad.json()["total"] >= 1  # создание КЕ в журнале
    assert (
        client.get("/api/audit", params={"sort": "username"}, headers=auth()).status_code == 200
    )


def test_software_sort_and_license_q(client, auth):
    for name in ("Контракт-Софт-Б", "Контракт-Софт-А"):
        client.post(
            "/api/assets/software",
            json={"name": name, "vendor": "Вендор", "sw_type": "application"},
            headers=auth("engineer"),
        )
    sw = client.get(
        "/api/assets/software",
        params={"q": "Контракт-Софт", "sort": "name", "order": "asc"},
        headers=auth(),
    ).json()
    assert [s["name"] for s in sw["items"]] == ["Контракт-Софт-А", "Контракт-Софт-Б"]

    lic = client.get(
        "/api/assets/licenses",
        params={"q": "Контракт-Софт-А", "sort": "software_id", "order": "asc"},
        headers=auth(),
    )
    assert lic.status_code == 200


# ---------------------------------------------------------------------------
# R2-4: серверный CSV-экспорт
# ---------------------------------------------------------------------------
def test_ci_export_csv_contract(client, auth, create_ci):
    create_ci("экспорт-я", "server", description="сервер биллинга")
    resp = client.get("/api/ci/export", params={"q": "экспорт", "sort": "name"}, headers=auth())
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/csv")
    assert "attachment" in resp.headers["content-disposition"]
    assert resp.content.startswith(b"\xef\xbb\xbf")  # BOM для Excel
    text = resp.content.decode("utf-8-sig")
    lines = [ln for ln in text.split("\r\n") if ln]
    assert lines[0] == "ID;Имя;Тип;Статус;IP;ОС;Ответственный;Описание;Создано"
    assert any("экспорт-я" in ln for ln in lines[1:])
    assert any("сервер биллинга" in ln for ln in lines[1:])  # описание в выгрузке
    assert any("В эксплуатации" in ln for ln in lines[1:])  # русская метка статуса

    empty = client.get("/api/ci/export", params={"q": "нет-таких-ки"}, headers=auth())
    elines = [ln for ln in empty.content.decode("utf-8-sig").split("\r\n") if ln]
    assert elines == [lines[0]]  # пустой набор — только шапка


def test_ci_export_csv_columns(client, auth, create_ci):
    """Выбор колонок CSV: cols= → шапка/значения; неизвестный ключ → 422."""
    create_ci("экспорт-кол", "server", description="сервер видеонаблюдения")
    r = client.get(
        "/api/ci/export",
        params={"q": "экспорт-кол", "cols": "inv,location,description"},
        headers=auth(),
    )
    assert r.status_code == 200, r.text
    text = r.content.decode("utf-8-sig")
    lines = [ln for ln in text.split("\r\n") if ln]
    assert lines[0] == "Инвентарный №;Локация;Описание"
    assert any("сервер видеонаблюдения" in ln for ln in lines[1:])

    # повтор/другой порядок ключей — шапка повторяет запрошенный порядок
    r = client.get(
        "/api/ci/export", params={"q": "экспорт-кол", "cols": "name,id"}, headers=auth()
    )
    text = r.content.decode("utf-8-sig")
    assert text.split("\r\n")[0] == "Имя;ID"

    # пустой cols → дефолтный набор (контракт не меняется)
    r = client.get(
        "/api/ci/export", params={"q": "экспорт-кол", "cols": ",, "}, headers=auth()
    )
    text = r.content.decode("utf-8-sig")
    assert text.split("\r\n")[0] == (
        "ID;Имя;Тип;Статус;IP;ОС;Ответственный;Описание;Создано"
    )

    # неизвестный ключ → 422
    r = client.get(
        "/api/ci/export", params={"cols": "name,hacker"}, headers=auth()
    )
    assert r.status_code == 422, r.text
    assert "hacker" in r.json()["detail"]


def test_ci_export_bu_cod_column(client, auth):
    """bu_cod (Код по БУ) — отдельная колонка CSV из attributes."""
    srv = next(
        t
        for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "server"
    )
    if not any(d["key"] == "bu_cod" for d in srv["attribute_defs"]):
        r = client.post(
            f"/api/ci/types/{srv['id']}/attributes",
            json={"key": "bu_cod", "label": "Код по БУ", "field_type": "string"},
            headers=auth("admin"),
        )
        assert r.status_code == 201, r.text
    r = client.post(
        "/api/ci",
        json={
            "name": "экспорт-бу",
            "ci_type_id": srv["id"],
            "status": "in_service",
            "attributes": {"bu_cod": "БУ-42"},
        },
        headers=auth("engineer"),
    )
    assert r.status_code == 201, r.text

    resp = client.get(
        "/api/ci/export",
        params={"q": "экспорт-бу", "cols": "name,bu_cod"},
        headers=auth(),
    )
    assert resp.status_code == 200, resp.text
    lines = [ln for ln in resp.content.decode("utf-8-sig").split("\r\n") if ln]
    assert lines[0] == "Имя;Код по БУ"
    assert any("БУ-42" in ln for ln in lines[1:])


def test_ci_export_all_attributes(client, auth, create_ci):
    """cols=attrs — разворачивание ВСЕХ атрибутов отфильтрованного набора:
    шапки из конструктора атрибутов, bool → Да/Нет, json → строка JSON."""
    srv = next(
        t
        for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "server"
    )
    for key, label, ftype in (
        ("smoke_param", "Смоук-параметр", "string"),
        ("smoke_bool", "Смоук-булево", "boolean"),
        ("smoke_json", "Смоук-джейсон", "json"),
        ("inv", "Инвентарный №", "string"),
    ):
        if not any(d["key"] == key for d in srv["attribute_defs"]):
            r = client.post(
                f"/api/ci/types/{srv['id']}/attributes",
                json={"key": key, "label": label, "field_type": ftype},
                headers=auth("admin"),
            )
            assert r.status_code == 201, r.text
    ci = create_ci(
        "экспорт-атрибуты",
        "server",
        attributes={
            "smoke_param": "значение-SMOKE",
            "smoke_bool": True,
            "smoke_json": {"a": 1},
            "inv": "ИНВ-ATT-1",
        },
    )
    assert ci

    resp = client.get(
        "/api/ci/export",
        params={"q": "экспорт-атрибуты", "cols": "name,attrs"},
        headers=auth(),
    )
    assert resp.status_code == 200, resp.text
    lines = [ln for ln in resp.content.decode("utf-8-sig").split("\r\n") if ln]
    header = lines[0].split(";")
    assert header[0] == "Имя"
    assert "Смоук-параметр" in header  # label из AttributeDef, а не ключ
    assert "Смоук-булево" in header
    assert "Смоук-джейсон" in header
    row = next(ln for ln in lines[1:] if "экспорт-атрибуты" in ln)
    assert "значение-SMOKE" in row
    assert ";Да;" in f";{row};"  # bool → Да
    # json → строка JSON; csv.writer кавычает ячейку и удваивает кавычки
    assert '{""a"": 1}' in row
    # фильтр наследуется: ключи атрибутов только из отфильтрованного набора
    resp2 = client.get(
        "/api/ci/export",
        params={"q": "нет-таких-ки-атриб", "cols": "name,attrs"},
        headers=auth(),
    )
    assert resp2.content.decode("utf-8-sig").split("\r\n")[0] == "Имя"

    # дедупликация: inv выбран фиксированной колонкой — attrs его не дублирует
    resp3 = client.get(
        "/api/ci/export",
        params={"q": "экспорт-атрибуты", "cols": "inv,attrs"},
        headers=auth(),
    )
    header3 = resp3.content.decode("utf-8-sig").split("\r\n")[0].split(";")
    assert header3.count("Инвентарный №") == 1
    assert "inv" not in header3


def test_ci_export_new_fixed_columns(client, auth, create_ci):
    """type_code / updated_at / zabbix_host_id — новые фиксированные колонки."""
    create_ci("экспорт-фикс-колонки", "server")
    resp = client.get(
        "/api/ci/export",
        params={"q": "экспорт-фикс-колонки", "cols": "type_code,updated_at,zabbix_host_id"},
        headers=auth(),
    )
    assert resp.status_code == 200, resp.text
    lines = [ln for ln in resp.content.decode("utf-8-sig").split("\r\n") if ln]
    assert lines[0] == "Код типа;Обновлено;Zabbix hostid"
    assert any(ln.startswith("server;") for ln in lines[1:])


def test_ci_export_escapes_formulas(client, auth, create_ci):
    create_ci('=HYPERLINK("http://evil")', "server")
    resp = client.get("/api/ci/export", params={"q": "HYPERLINK"}, headers=auth())
    text = resp.content.decode("utf-8-sig")
    row = [ln for ln in text.split("\r\n") if "HYPERLINK" in ln]
    assert row
    # leading '=' нейтрализован апострофом (OWASP CSV-injection)
    assert "'=HYPERLINK" in row[0]


def test_asset_export_csv(client, auth):
    client.post(
        "/api/it-assets",
        json={"name": "Экспорт-Актив", "category": "equipment", "status": "in_use"},
        headers=auth("engineer"),
    )
    resp = client.get("/api/it-assets/export", params={"q": "Экспорт-Актив"}, headers=auth())
    assert resp.status_code == 200
    text = resp.content.decode("utf-8-sig")
    assert text.split("\r\n")[0] == (
        "№;Название;Инв. №;Категория;Владелец;Статус;Стоимость, ₽;Дата покупки;Описание"
    )
    assert "Экспорт-Актив" in text and "Оборудование" in text


# ---------------------------------------------------------------------------
# R2-5: серверная группировка
# ---------------------------------------------------------------------------
def test_ci_grouped_caps_and_totals(client, auth, ci_type_id):
    server_id = ci_type_id("server")
    for i in range(25):
        client.post(
            "/api/ci",
            json={
                "name": f"группа-{i:02d}",
                "ci_type_id": server_id,
                "status": "in_service",
                "attributes": {},
            },
            headers=auth("engineer"),
        )
    r = client.get("/api/ci/grouped", params={"per_group": 10}, headers=auth())
    assert r.status_code == 200
    body = r.json()
    grp = next(g for g in body["groups"] if g["type_id"] == server_id)
    assert len(grp["items"]) == 10  # cap группы
    assert grp["total"] == 25  # честное полное число
    assert body["total"] == 25
    d = client.get("/api/ci/grouped", headers=auth()).json()
    assert d["per_group"] == 50


def test_assets_grouped(client, auth):
    for i in range(3):
        client.post(
            "/api/it-assets",
            json={"name": f"группа-актив-{i}", "category": "service", "status": "in_use"},
            headers=auth("engineer"),
        )
    body = client.get(
        "/api/it-assets/grouped", params={"per_group": 2}, headers=auth()
    ).json()
    grp = next(g for g in body["groups"] if g["category"] == "service")
    assert len(grp["items"]) == 2
    assert grp["total"] == 3


# ---------------------------------------------------------------------------
# R2-7: бизнес-календарь (сервер может жить в UTC, люди — в MSK)
# ---------------------------------------------------------------------------
def test_licensing_window_business_dates(client, auth):
    sw = client.post(
        "/api/assets/software", json={"name": "Оконный-Софт"}, headers=auth("engineer")
    ).json()
    tz = biztime.business_tz()
    today = biztime.business_today()

    def midnight(offset_days: int) -> str:
        return datetime.combine(
            today + timedelta(days=offset_days), datetime.min.time(), tzinfo=tz
        ).isoformat()

    lic_today = client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "expires_at": midnight(0)},
        headers=auth("engineer"),
    ).json()
    lic_plus2 = client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "expires_at": midnight(2)},
        headers=auth("engineer"),
    ).json()
    lic_minus1 = client.post(
        "/api/assets/licenses",
        json={"software_id": sw["id"], "expires_at": midnight(-1)},
        headers=auth("engineer"),
    ).json()

    alerts = client.get(
        "/api/assets/licenses/alerts", params={"warning_days": 1}, headers=auth()
    ).json()
    exp = {e["license_id"]: e for e in alerts["expiring"]}
    assert lic_today["id"] in exp  # «сегодня» — истекает (окно 1 дня)
    assert exp[lic_today["id"]]["days_left"] == 0
    assert lic_plus2["id"] not in exp  # +2 вне окна
    assert lic_minus1["id"] not in exp  # истекшая — не «истекающая»

    # фильтр expiring_days списка — то же бизнес-окно
    lst = client.get(
        "/api/assets/licenses",
        params={"software_id": sw["id"], "expiring_days": 0},
        headers=auth(),
    ).json()
    assert [l["id"] for l in lst["items"]] == [lic_today["id"]]


# ---------------------------------------------------------------------------
# R2-8: дефицит — одна строка на ПО (не на каждую лицензию)
# ---------------------------------------------------------------------------
def test_deficit_unique_per_software(client, auth):
    sw = client.post(
        "/api/assets/software", json={"name": "Дефицит-Софт"}, headers=auth("engineer")
    ).json()
    for _ in range(3):  # три лицензии по 1 купленной
        client.post(
            "/api/assets/licenses",
            json={"software_id": sw["id"], "purchase_qty": 1},
            headers=auth("engineer"),
        )
    server_id = _server_type_id(client, auth)
    for i in range(6):  # назначаем ПО на 6 КЕ > куплено (3)
        ci = client.post(
            "/api/ci",
            json={
                "name": f"Дефицит-Хост-{i}",
                "ci_type_id": server_id,
                "status": "in_service",
                "attributes": {},
            },
            headers=auth("engineer"),
        ).json()
        client.post(
            f"/api/assets/ci/{ci['id']}/software",
            json={"software_id": sw["id"]},
            headers=auth("engineer"),
        )

    alerts = client.get("/api/assets/licenses/alerts", headers=auth()).json()
    rows = [d for d in alerts["deficit"] if d["software"] == "Дефицит-Софт"]
    assert len(rows) == 1, rows
    assert rows[0]["purchased"] == 3
    assert rows[0]["assigned"] == 6
    assert rows[0]["shortage"] == 3


# ---------------------------------------------------------------------------
# R4-8: UI-справочники — единый источник (метаэндпоинт)
# ---------------------------------------------------------------------------
def test_ui_meta_single_source(client, auth):
    meta = client.get("/api/ci/meta", headers=auth()).json()
    codes = [t["code"] for t in meta["graph_types"]]
    assert codes == ["business_service", "software", "server", "network_device"]
    assert all(t["name"] and t["color"].startswith("#") for t in meta["graph_types"])
    assert meta["edge_types"] and all(e["label"] for e in meta["edge_types"])
    vals = [f["value"] for f in meta["field_types"]]
    assert {"string", "integer", "boolean", "date", "select", "json"} <= set(vals)

    # переименование типа в БД мгновенно видно легенде — фронт не правим
    server = next(t for t in client.get("/api/ci/types", headers=auth()).json()
                  if t["code"] == "server")
    r = client.patch(
        f"/api/ci/types/{server['id']}", json={"name": "Серверы V2"}, headers=auth("admin")
    )
    assert r.status_code == 200, r.text
    meta2 = client.get("/api/ci/meta", headers=auth()).json()
    assert next(t for t in meta2["graph_types"] if t["code"] == "server")["name"] == "Серверы V2"


def test_attr_date_json_validation(client, auth, ci_type_id):
    tid = ci_type_id("server")
    for key, ft in (("warranty_date", "date"), ("topology_cfg", "json")):
        r = client.post(
            f"/api/ci/types/{tid}/attributes",
            json={"key": key, "label": key, "field_type": ft},
            headers=auth("admin"),
        )
        assert r.status_code == 201, r.text
    base = {
        "name": "attrs-date-json",
        "ci_type_id": tid,
        "status": "in_service",
        "attributes": {},
    }
    bad_date = client.post("/api/ci", json={**base, "attributes": {"warranty_date": "01.2026"}},
                           headers=auth("engineer"))
    assert bad_date.status_code == 422 and "warranty_date" in bad_date.text
    ok_date = client.post("/api/ci", json={**base, "attributes": {"warranty_date": "2026-10-01"}},
                          headers=auth("engineer"))
    assert ok_date.status_code == 201, ok_date.text
    bad_json = client.post("/api/ci", json={**base, "attributes": {"topology_cfg": "не json"}},
                            headers=auth("engineer"))
    assert bad_json.status_code == 422 and "topology_cfg" in bad_json.text
    ok_json = client.post("/api/ci", json={**base, "attributes": {"topology_cfg": {"uplinks": []}}},
                           headers=auth("engineer"))
    assert ok_json.status_code == 201, ok_json.text
