"""Настройки этикеток: GET /api/admin/integrations/labels (+ font_scale)."""

LBL = "/api/admin/integrations/labels"


def test_labels_settings_defaults_and_font_scale(client, auth):
    # дефолт (GET доступен любому аутентифицированному)
    r = client.get(LBL, headers=auth("viewer"))
    assert r.status_code == 200, r.text
    assert r.json() == {"width_mm": 70, "height_mm": 36, "font_scale": 100}

    # PUT: админ сохраняет размер и масштаб шрифта
    r = client.put(
        LBL,
        json={"width_mm": 80, "height_mm": 40, "font_scale": 130},
        headers=auth("admin"),
    )
    assert r.status_code == 200, r.text
    assert r.json() == {"width_mm": 80, "height_mm": 40, "font_scale": 130}
    assert client.get(LBL, headers=auth("viewer")).json()["font_scale"] == 130

    # PUT без font_scale (старый клиент) — полная замена, дефолт 100
    r = client.put(LBL, json={"width_mm": 90, "height_mm": 45}, headers=auth("admin"))
    assert r.status_code == 200, r.text
    assert r.json()["font_scale"] == 100

    # валидация: за границами диапазона → 422
    r = client.put(
        LBL,
        json={"width_mm": 80, "height_mm": 40, "font_scale": 300},
        headers=auth("admin"),
    )
    assert r.status_code == 422, r.text
    r = client.put(
        LBL,
        json={"width_mm": 80, "height_mm": 40, "font_scale": 50},
        headers=auth("admin"),
    )
    assert r.status_code == 422, r.text

    # не-админ менять не может
    r = client.put(
        LBL,
        json={"width_mm": 80, "height_mm": 40},
        headers=auth("viewer"),
    )
    assert r.status_code == 403, r.text
