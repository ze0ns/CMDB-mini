"""Отчёт «Техника в ремонте»: дата входа из аудита, комментарий, дата возврата."""
import datetime


def _type_id(client, auth, code):
    types = client.get("/api/ci/types", headers=auth("viewer")).json()
    return next(t["id"] for t in types if t["code"] == code)


def _ensure_locations_attr(client, auth, type_id):
    """Рабочий ключ локаций есть не у всех типов в сиде — заводим для теста."""
    client.post(f"/api/ci/types/{type_id}/attributes",
                json={"key": "locations", "label": "Локация", "field_type": "string"},
                headers=auth("admin"))


def test_repair_report_flow(client, auth):
    ws = _type_id(client, auth, "workstation")
    _ensure_locations_attr(client, auth, ws)
    r = client.post("/api/ci", json={
        "name": "PC-REPAIR-1", "ci_type_id": ws, "status": "in_service",
        "description": "Не включается БП, отправлен в сервис",
        "attributes": {"locations": "Краснодар"},
    }, headers=auth("engineer"))
    assert r.status_code == 201, r.text
    cid = r.json()["id"]

    # в отчёте пока пусто (КЕ в эксплуатации)
    rep = client.get("/api/ci/report/repairs", headers=auth("viewer")).json()
    assert all(x["id"] != cid for x in rep)

    # переводим в ремонт — дата входа фиксируется в журнале (status→repair)
    assert client.patch(f"/api/ci/{cid}", json={"status": "repair"},
                        headers=auth("engineer")).status_code == 200

    rep = client.get("/api/ci/report/repairs", headers=auth("viewer")).json()
    row = next(x for x in rep if x["id"] == cid)
    assert row["entered_at"] is not None
    assert row["comment"] == "Не включается БП, отправлен в сервис"
    assert row["location"] == "Краснодар"
    assert row["return_date"] is None
    assert row["days_in_repair"] == 0

    # дата получения из ремонта (столбец, проверяем через отчёт)
    today = datetime.date.today().isoformat()
    assert client.post(f"/api/ci/{cid}/repair-return", json={"date": today},
                       headers=auth("engineer")).status_code == 200
    rep = client.get("/api/ci/report/repairs", headers=auth("viewer")).json()
    row = next(x for x in rep if x["id"] == cid)
    assert row["return_date"] == today


def test_repair_return_guards(client, auth):
    ws = _type_id(client, auth, "workstation")
    r = client.post("/api/ci", json={"name": "PC-REPAIR-2", "ci_type_id": ws,
                                     "status": "in_service", "attributes": {}},
                    headers=auth("engineer"))
    cid = r.json()["id"]
    today = datetime.date.today().isoformat()
    # не в ремонте — 422
    assert client.post(f"/api/ci/{cid}/repair-return", json={"date": today},
                       headers=auth("engineer")).status_code == 422
    # viewer не может ставить дату возврата
    client.patch(f"/api/ci/{cid}", json={"status": "repair"}, headers=auth("engineer"))
    assert client.post(f"/api/ci/{cid}/repair-return", json={"date": today},
                       headers=auth("viewer")).status_code == 403


def test_repair_report_csv(client, auth):
    ws = _type_id(client, auth, "workstation")
    r = client.post("/api/ci", json={"name": "PC-REPAIR-CSV", "ci_type_id": ws,
                                     "status": "repair", "description": "Матрица",
                                     "attributes": {}}, headers=auth("engineer"))
    assert r.status_code == 201, r.text
    r = client.get("/api/ci/report/repairs", params={"format": "csv"},
                   headers=auth("viewer"))
    assert r.status_code == 200 and "text/csv" in r.headers["content-type"]
    assert "В ремонте с" in r.text and "Дата из ремонта" in r.text
    assert "PC-REPAIR-CSV" in r.text
