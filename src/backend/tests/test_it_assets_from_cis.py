"""POST /api/it-assets/from-cis — актив из выделенных КЕ (реестр КЕ)."""
from __future__ import annotations


def test_asset_from_cis(client, auth, create_ci):
    """Атомарное создание: актив + состав КЕ, автополя, дубли ci_ids."""
    a = create_ci("РМ-ПК", "workstation")
    b = create_ci("РМ-монитор", "workstation")
    r = client.post(
        "/api/it-assets/from-cis",
        json={
            "name": "РМ Макарчук",
            "owner": "Макарчук",
            "ci_ids": [a["id"], b["id"], a["id"]],  # дубль ключа — дедуп
        },
        headers=auth("engineer"),
    )
    assert r.status_code == 201, r.text
    asset = r.json()
    assert asset["name"] == "РМ Макарчук"
    assert asset["category"] == "equipment"  # дефолт модалки
    assert asset["status"] == "in_use"

    detail = client.get(f"/api/it-assets/{asset['id']}", headers=auth("viewer")).json()
    assert {c["id"] for c in detail["cis"]} == {a["id"], b["id"]}
    assert detail["owner"] == "Макарчук"

    # КЕ остаётся и в старом активе (m2m), и в новом
    second = client.post(
        "/api/it-assets/from-cis",
        json={"name": "РМ Повтор", "ci_ids": [a["id"]]},
        headers=auth("engineer"),
    )
    assert second.status_code == 201, second.text
    assert a["id"] in {
        c["id"] for c in client.get(f"/api/it-assets/{second.json()['id']}", headers=auth()).json()["cis"]
    }


def test_asset_from_cis_validation(client, auth, create_ci):
    a = create_ci("Валид-ПК", "workstation")

    # несуществующая КЕ → 422, актив не создаётся
    r = client.post(
        "/api/it-assets/from-cis",
        json={"name": "битый", "ci_ids": [a["id"], 999999]},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text
    assert "999999" in r.json()["detail"]
    listed = client.get("/api/it-assets", params={"q": "битый"}, headers=auth()).json()
    assert listed["total"] == 0

    # пустой список КЕ → 422 (pydantic min_length)
    r = client.post(
        "/api/it-assets/from-cis",
        json={"name": "пусто", "ci_ids": []},
        headers=auth("engineer"),
    )
    assert r.status_code == 422, r.text

    # занятый инвентарный номер актива → 409
    client.post(
        "/api/it-assets",
        json={"name": "Занятый", "asset_code": "WRK-1"},
        headers=auth("engineer"),
    )
    r = client.post(
        "/api/it-assets/from-cis",
        json={"name": "Дубль", "asset_code": "WRK-1", "ci_ids": [a["id"]]},
        headers=auth("engineer"),
    )
    assert r.status_code == 409, r.text

    # зритель создавать не может
    r = client.post(
        "/api/it-assets/from-cis",
        json={"name": "Нет", "ci_ids": [a["id"]]},
        headers=auth("viewer"),
    )
    assert r.status_code == 403, r.text
