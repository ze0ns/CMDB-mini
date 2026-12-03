"""Интеграционный доступ: гейт аутентификации сервисного JWT (шаг 1).

Полный контракт (match/employee_id/updated_since/лимиты) — в следующих
шагах; здесь — что роутер примонтирован БЕЗ require_auth, отвечает и не
пропускает пользовательский вход.
"""
from __future__ import annotations

INTEGRATION_CIS = "/api/integration/cis"
TOKEN_KEY = "ci_list"


def _issue(db, name: str = "тест", ttl: int = 3600) -> str:
    """Выпустить сервисный JWT и записать его sha256 в настройку."""
    from app.models import IntegrationSetting
    from app.security import issue_integration_token

    token, sha, _iat, _exp = issue_integration_token(name, ttl)
    db.merge(IntegrationSetting(key=TOKEN_KEY, value={"sha": sha, "label": name}))
    db.commit()
    return token


def test_integration_route_mounted_and_requires_token(client, auth):
    # без токена — 401 (не 404: роутер примонтирован; не 422: зависимость
    # резолвится раньше валидации параметров)
    r = client.get(INTEGRATION_CIS, params={"managed_by": "Иванов"})
    assert r.status_code == 401, r.text
    assert r.headers.get("www-authenticate") == "Bearer"

    # пользовательский JWT — тоже отвергается (нужен сервисный токен)
    r = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "Иванов"},
        headers=auth("engineer"),
    )
    assert r.status_code == 401, r.text
    assert "сервисн" in r.json()["detail"].lower() or "интеграци" in r.json()["detail"].lower()

    # мусорный Bearer — 401, а не 500 (значение заголовка — ASCII)
    r = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "Иванов"},
        headers={"Authorization": "Bearer not-a-jwt"},
    )
    assert r.status_code == 401, r.text


def test_integration_revoked_or_absent_token(client, auth, db):
    token = _issue(db, "живой")
    # выпущен, но в настройке другой sha (токен заменён/отозван) → 401
    from app.models import IntegrationSetting

    row = db.get(IntegrationSetting, TOKEN_KEY)
    row.value = {"sha": "0" * 64, "label": "подмена"}
    db.commit()
    r = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "Иванов"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 401, r.text
    assert "отозван" in r.json()["detail"].lower() or "замен" in r.json()["detail"].lower()


def _ensure_inv_def(client, auth) -> int:
    """Деф 'inv' для workstation (валидатор КЕ отклоняет неизвестные атрибуты)."""
    ws = next(
        t
        for t in client.get("/api/ci/types", headers=auth("admin")).json()
        if t["code"] == "workstation"
    )
    if not any(d["key"] == "inv" for d in ws["attribute_defs"]):
        r = client.post(
            f"/api/ci/types/{ws['id']}/attributes",
            json={"key": "inv", "label": "Инвентарный номер", "field_type": "string"},
            headers=auth("admin"),
        )
        assert r.status_code == 201, r.text
    return ws["id"]


def test_integration_list_by_responsible(client, auth, db, create_ci):
    """Сквозной путь: валидный сервисный токен → список КЕ по ФИО."""
    _ensure_inv_def(client, auth)
    token = _issue(db)
    h = {"Authorization": f"Bearer {token}"}
    create_ci("ИНТ-ПК-1", "workstation", attributes={}, role="engineer")
    a = create_ci("ИНТ-ПК-2", "workstation", attributes={"inv": "ОС-900"}, role="engineer")
    # назначаем ответственного через PATCH (managed_by — системное поле)
    r = client.patch(f"/api/ci/{a['id']}", json={"managed_by": "Макарчук Н. Г."}, headers=auth("engineer"))
    assert r.status_code == 200, r.text

    # точное совпадение без учёта регистра и пробелов по краям
    r = client.get(INTEGRATION_CIS, params={"managed_by": "  макарчук н. г. "}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 1, body
    row = body["items"][0]
    assert row["id"] == a["id"] and row["name"] == "ИНТ-ПК-2"
    assert row["inv"] == "ОС-900"
    assert row["type"]  # имя типа
    assert row["status"] == "in_service"

    # чужое ФИО — пусто; обязательный параметр без токена — 401 (см. выше)
    empty = client.get(INTEGRATION_CIS, params={"managed_by": "Нет Такого"}, headers=h)
    assert empty.json()["total"] == 0

    # просроченный токен — 401
    expired = _issue(db, "истёк", ttl=-10)
    r = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "Макарчук Н. Г."},
        headers={"Authorization": f"Bearer {expired}"},
    )
    assert r.status_code == 401, r.text
