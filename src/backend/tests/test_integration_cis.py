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


def test_integration_token_claims(db):
    """Сервисный токен несёт typ='integration' и scope ci:read по умолчанию."""
    from app.security import decode_integration_token, issue_integration_token

    token, _sha, iat, exp = issue_integration_token("claims", 3600)
    payload = decode_integration_token(token)
    assert payload is not None
    assert payload["sub"] == "integration"
    assert payload["typ"] == "integration"
    assert payload["scopes"] == ["ci:read"]
    assert payload["jti"]
    assert payload["iat"] == iat and payload["exp"] == exp


def test_integration_token_rejected_on_user_api(client, db):
    """Обратная изоляция: сервисный токен не открывает пользовательский API.

    Даже в fallback-конфигурации (общий секрет) deps.py отказывает по
    claim'у typ, а не «случайно» из-за отсутствия в БД пользователя.
    """
    from app.models import IntegrationSetting
    from app.security import issue_integration_token

    token, sha, _iat, _exp = issue_integration_token("не-пользователь", 3600)
    db.merge(IntegrationSetting(key=TOKEN_KEY, value={"sha": sha}))
    db.commit()
    h = {"Authorization": f"Bearer {token}"}

    for path in ("/api/auth/me", "/api/ci?page=1", "/api/employees?page=1"):
        r = client.get(path, headers=h)
        assert r.status_code == 401, (path, r.text)
        assert "интеграц" in r.json()["detail"].lower(), (path, r.text)


def test_integration_requires_ci_read_scope(client, db):
    """Валидный токен без scope ci:read → 403 (не 401) на списке КЕ."""
    from app.models import IntegrationSetting
    from app.security import issue_integration_token

    token, sha, _iat, _exp = issue_integration_token("без-scope", 3600, scopes=[])
    db.merge(IntegrationSetting(key=TOKEN_KEY, value={"sha": sha}))
    db.commit()
    r = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "Иванов"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 403, r.text
    assert "scope" in r.json()["detail"].lower() or "прав" in r.json()["detail"].lower()


def test_integration_secret_isolated_when_configured(
    client, db, monkeypatch, create_ci, auth
):
    """Отдельный INTEGRATION_JWT_SECRET: ключи не взаимозаменяемы.

    Подменяем модульный секрет интеграции на отличный от AUTH_SECRET и
    проверяем, что: (1) сервисный токен не декодируется основным ключом,
    (2) пользовательский токен не декодируется ключом интеграции,
    (3) эндпоинт при этом работает своим ключом.
    """
    import app.security as sec
    from app.models import IntegrationSetting, User

    monkeypatch.setattr(sec, "_integration_secret", "integration-secret-" + "x" * 32)

    token, sha, _iat, _exp = sec.issue_integration_token("изолированный", 3600)
    db.merge(IntegrationSetting(key=TOKEN_KEY, value={"sha": sha}))
    db.commit()

    # (1) основной ключ (пользовательский декодер) не принимает сервисный токен
    assert sec.decode_token(token) is None
    # (2) ключ интеграции не принимает пользовательский токен
    user = db.query(User).first()
    user_token = sec.issue_token(user)
    assert sec.decode_integration_token(user_token) is None
    # (3) эндпоинт работает своим ключом
    create_ci("ИНТ-ИЗО-1", "workstation", attributes={}, role="engineer")
    r = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "Иванов"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 200, r.text


# ---------------------------------------------------------------------------
# Admin API выпуска/списка/отзыва/ротации (шаг 3)
# ---------------------------------------------------------------------------
ADMIN_TOKENS = "/api/admin/integration-token"


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_admin_issue_and_list(client, auth, db):
    """Выпуск: полный JWT один раз; в БД — только sha; GET без секретов."""
    from app.models import IntegrationSetting
    from app.security import token_sha256

    h = auth("admin")
    r = client.post(
        ADMIN_TOKENS,
        json={"label": "Скрипт инвентаризации", "ttl_days": 7, "fields": ["id", "name", "ip"]},
        headers=h,
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["token"] and body["jti"] and body["label"] == "Скрипт инвентаризации"
    assert body["scopes"] == ["ci:read"]
    assert body["fields"] == ["id", "name", "ip"]
    assert body["sha_prefix"] and len(body["sha_prefix"]) == 8

    stored = db.get(IntegrationSetting, TOKEN_KEY).value
    assert isinstance(stored["tokens"], list) and len(stored["tokens"]) == 1
    entry = stored["tokens"][0]
    assert entry["jti"] == body["jti"]
    assert entry["sha"] == token_sha256(body["token"])
    assert body["token"] not in str(stored)  # полного JWT в БД нет

    lst = client.get(ADMIN_TOKENS, headers=h).json()
    assert lst["issued"] is True and lst["max_tokens"] == 5
    item = lst["items"][0]
    assert item["jti"] == body["jti"]
    assert "token" not in item  # GET не отдаёт полный токен
    assert item["sha_prefix"] == body["sha_prefix"]

    # выпущенный токен работает
    r = client.get(
        INTEGRATION_CIS, params={"managed_by": "Иванов"}, headers=_bearer(body["token"])
    )
    assert r.status_code == 200, r.text


def test_admin_revoke(client, auth):
    """Отзыв: удаление записи → следующий запрос 401, повторный отзыв 404."""
    h = auth("admin")
    issued = client.post(ADMIN_TOKENS, json={"label": "на отзыв"}, headers=h).json()
    assert client.get(
        INTEGRATION_CIS, params={"managed_by": "Иванов"}, headers=_bearer(issued["token"])
    ).status_code == 200

    r = client.delete(f"{ADMIN_TOKENS}/{issued['jti']}", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["revoked"] == issued["jti"]

    r = client.get(
        INTEGRATION_CIS, params={"managed_by": "Иванов"}, headers=_bearer(issued["token"])
    )
    assert r.status_code == 401, r.text
    assert "отозван" in r.json()["detail"].lower()

    assert client.get(ADMIN_TOKENS, headers=h).json()["items"] == []
    assert client.delete(f"{ADMIN_TOKENS}/{issued['jti']}", headers=h).status_code == 404


def test_admin_rotate_grace(client, auth, db):
    """Ротация: новый токен работает, старый живёт в grace до своего exp."""
    from app.models import IntegrationSetting

    h = auth("admin")
    old = client.post(
        ADMIN_TOKENS,
        json={"label": "ротация", "ttl_days": 10, "fields": ["id", "name"]},
        headers=h,
    ).json()

    r = client.post(f"{ADMIN_TOKENS}/{old['jti']}/rotate", headers=h)
    assert r.status_code == 201, r.text
    new = r.json()
    assert new["jti"] != old["jti"]
    assert new["label"] == "ротация" and new["ttl_days"] == 10
    assert new["fields"] == ["id", "name"]  # поля унаследованы

    # оба токена валидны: старый в grace, новый — основной
    for token in (old["token"], new["token"]):
        assert client.get(
            INTEGRATION_CIS, params={"managed_by": "Иванов"}, headers=_bearer(token)
        ).status_code == 200

    stored = db.get(IntegrationSetting, TOKEN_KEY).value
    old_entry = next(e for e in stored["tokens"] if e["jti"] == old["jti"])

    def _dt(value: str):
        from datetime import datetime

        return datetime.fromisoformat(value.replace("Z", "+00:00"))

    assert _dt(old_entry["grace_until"]) == _dt(old["expires_at"])
    assert old_entry["rotated_to"] == new["jti"]

    jtis = {i["jti"] for i in client.get(ADMIN_TOKENS, headers=h).json()["items"]}
    assert jtis == {old["jti"], new["jti"]}


def test_admin_token_limit(client, auth):
    """До 5 активных токенов; 6-й → 409; после отзыва место освобождается."""
    h = auth("admin")
    issued = []
    for i in range(5):
        r = client.post(ADMIN_TOKENS, json={"label": f"токен-{i}"}, headers=h)
        assert r.status_code == 201, r.text
        issued.append(r.json())

    r = client.post(ADMIN_TOKENS, json={"label": "шестой"}, headers=h)
    assert r.status_code == 409, r.text

    # отзыв одного освобождает слот
    assert client.delete(f"{ADMIN_TOKENS}/{issued[0]['jti']}", headers=h).status_code == 200
    assert client.post(ADMIN_TOKENS, json={"label": "шестой"}, headers=h).status_code == 201


def test_admin_token_requires_admin(client, auth):
    """Выпуск/список/отзыв — только администратор (engineer/viewer → 403)."""
    for role in ("engineer", "viewer"):
        assert client.get(ADMIN_TOKENS, headers=auth(role)).status_code == 403
        assert (
            client.post(ADMIN_TOKENS, json={"label": "нельзя"}, headers=auth(role)).status_code
            == 403
        )


def test_admin_token_validation(client, auth, db):
    """Неизвестные scope/поле и лишние ключи → 422, без записи в БД."""
    from app.models import IntegrationSetting

    h = auth("admin")
    assert (
        client.post(ADMIN_TOKENS, json={"scopes": ["admin:all"]}, headers=h).status_code
        == 422
    )
    assert (
        client.post(ADMIN_TOKENS, json={"fields": ["password_hash"]}, headers=h).status_code
        == 422
    )
    assert client.post(ADMIN_TOKENS, json={"unknown": 1}, headers=h).status_code == 422
    db.expire_all()
    assert db.get(IntegrationSetting, TOKEN_KEY) is None
