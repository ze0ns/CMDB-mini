"""Этапы жизненного цикла: витрина настроек + применение в CSV-экспорте."""
LIFECYCLE = "/api/admin/integrations/lifecycle"

CI_KEYS = ["purchased", "deployment", "in_service", "repair", "archive"]
IT_KEYS = ["planned", "in_use", "retired"]


def _stage(key, label=None, **kw):
    return {"key": key, "label": label or f"L-{key}", **kw}


def test_lifecycle_defaults(client, auth):
    d = client.get(LIFECYCLE, headers=auth("viewer")).json()
    assert d["saved"] is False
    assert [s["key"] for s in d["ci"]] == CI_KEYS
    assert [s["key"] for s in d["it"]] == IT_KEYS
    deployment = next(s for s in d["ci"] if s["key"] == "deployment")
    assert deployment["label"] and deployment["enabled"] is True


def test_lifecycle_save_roundtrip_and_validation(client, auth):
    ci = [_stage("deployment", "Пилотные работы"), _stage("purchased")]
    it = [_stage("in_use", "Используется")]
    r = client.put(LIFECYCLE, json={"ci": ci, "it": it}, headers=auth("admin"))
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["saved"] is True
    # порядок сохранённых primero, недостающие дофолчены
    assert [s["key"] for s in d["ci"]][:2] == ["deployment", "purchased"]
    assert [s["key"] for s in d["ci"]][2:] == ["in_service", "repair", "archive"]
    assert d["ci"][0]["label"] == "Пилотные работы"
    assert d["it"][0]["label"] == "Используется"
    # дефолты дофолчены, а не потеряны
    assert next(s for s in d["ci"] if s["key"] == "archive")["label"] == "Архив"

    # валидация
    assert (
        client.put(LIFECYCLE, json={"ci": [_stage("nope")], "it": it}, headers=auth("admin")).status_code
        == 422
    )
    assert (
        client.put(
            LIFECYCLE, json={"ci": [_stage("repair", ""), _stage("repair")], "it": it},
            headers=auth("admin"),
        ).status_code
        == 422
    )
    assert (
        client.put(LIFECYCLE, json={"ci": [], "it": it}, headers=auth("admin")).status_code == 422
    )
    assert client.put(LIFECYCLE, json={"ci": ci, "it": it}, headers=auth("engineer")).status_code == 403


def test_lifecycle_labels_used_in_ci_export(client, auth, create_ci):
    client.put(
        LIFECYCLE,
        json={
            "ci": [_stage("deployment", "В пилоте", color="blue")],
            "it": [_stage("in_use")],
        },
        headers=auth("admin"),
    )
    create_ci("WS-LIFECYCLE-1", type_code="workstation", status="deployment")
    r = client.get("/api/ci/export", headers=auth("viewer"))
    assert r.status_code == 200
    text = r.content.decode("utf-8-sig")
    assert "В пилоте" in text
    assert "WS-LIFECYCLE-1" in text

def test_lifecycle_defaults_endpoint(client, auth):
    """P2: эталон для кнопки «К значениям по умолчанию» — ключи = enum, порядок = DEFAULTS."""
    r = client.get("/api/admin/integrations/lifecycle/defaults", headers=auth("engineer"))
    assert r.status_code == 200
    body = r.json()
    assert [d["key"] for d in body["ci"]] == [
        "purchased", "deployment", "in_service", "repair", "archive",
    ]
    assert [d["key"] for d in body["it"]] == ["planned", "in_use", "retired"]
    assert all(d["enabled"] and d["hex"] for d in body["ci"])

