"""Настройки QR-кода КЕ: роли, валидация, нормализация списка полей."""
URL = "/api/admin/integrations/qr"


def test_qr_fields_roles_and_validation(client, auth):
    default = client.get(URL, headers=auth("viewer")).json()  # GET — всем рольам
    assert default["fields"]  # непустой дефолт
    assert "name" in default["fields"] and "inventory_no" in default["fields"]

    # запись — только админ
    assert (
        client.put(URL, json={"fields": ["id"]}, headers=auth("engineer")).status_code == 403
    )
    # пустой набор и мусор — 422
    assert client.put(URL, json={"fields": []}, headers=auth("admin")).status_code == 422
    assert (
        client.put(URL, json={"fields": ["x" * 65]}, headers=auth("admin")).status_code == 422
    )
    assert (
        client.put(
            URL, json={"fields": [f"f{i}" for i in range(21)]}, headers=auth("admin")
        ).status_code
        == 422
    )

    # сохранение с дублями/пробелами нормализуется и читается обратно
    r = client.put(
        URL,
        json={"fields": ["id", "name", "name", " rack ", "rack_position"]},
        headers=auth("admin"),
    )
    assert r.status_code == 200, r.text
    assert r.json()["fields"] == ["id", "name", "rack", "rack_position"]
    assert client.get(URL, headers=auth("viewer")).json()["fields"] == [
        "id",
        "name",
        "rack",
        "rack_position",
    ]
