"""Интеграционный доступ: гейт аутентификации сервисного JWT (шаг 1).

Полный контракт (match/employee_id/updated_since/лимиты) — в следующих
шагах; здесь — что роутер примонтирован БЕЗ require_auth, отвечает и не
пропускает пользовательский вход.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

INTEGRATION_CIS = "/api/integration/v1/cis"
INTEGRATION_RESPONSIBLES = "/api/integration/v1/responsibles"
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


# ---------------------------------------------------------------------------
# Контракт выборки v1: match/status/updated_since/employee_id/ip + responsibles
# ---------------------------------------------------------------------------
def _set_manager(client, auth, ci_id: int, manager: str) -> None:
    r = client.patch(
        f"/api/ci/{ci_id}", json={"managed_by": manager}, headers=auth("engineer")
    )
    assert r.status_code == 200, r.text


def test_v1_match_exact_and_contains(client, auth, db, create_ci):
    """exact: регистр и лишние пробелы не мешают; contains — подстрока."""
    token = _issue(db)
    h = _bearer(token)
    a = create_ci("V1-EXACT", "server")
    _set_manager(client, auth, a["id"], "Петров Пётр Петрович")
    b = create_ci("V1-OTHER", "server")
    _set_manager(client, auth, b["id"], "Петрова Анна Сергеевна")

    def names(**params):
        body = client.get(INTEGRATION_CIS, params=params, headers=h).json()
        return sorted(i["name"] for i in body["items"])

    # exact по умолчанию: лишние пробелы и регистр нормализуются
    assert names(managed_by="  петров   Пётр Петрович ") == ["V1-EXACT"]
    # contains: «петров» находит обоих
    assert names(managed_by="петров", match="contains") == ["V1-EXACT", "V1-OTHER"]
    # exact с подстрокой — никого
    assert names(managed_by="петров") == []
    # недопустимый match — 422
    r = client.get(INTEGRATION_CIS, params={"managed_by": "x", "match": "prefix"}, headers=h)
    assert r.status_code == 422, r.text


def test_v1_status_and_updated_since(client, auth, db, create_ci):
    """status — CSV ключей (неизвестный → 422); updated_since — TIMESTAMPTZ."""
    token = _issue(db)
    h = _bearer(token)
    a = create_ci("V1-STAT-A", "server", status="in_service")
    b = create_ci("V1-STAT-B", "server", status="repair")
    for ci in (a, b):
        _set_manager(client, auth, ci["id"], "Сидоров Сидор Сидорович")

    def total(**params):
        r = client.get(
            INTEGRATION_CIS,
            params={"managed_by": "Сидоров Сидор Сидорович", **params},
            headers=h,
        )
        assert r.status_code == 200, r.text
        return r.json()["total"]

    assert total(status="in_service") == 1
    assert total(status="in_service,repair") == 2
    # неизвестный ключ статуса — 422, а не пустая выборка
    r = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "Сидоров", "match": "contains", "status": "bogus"},
        headers=h,
    )
    assert r.status_code == 422, r.text

    now = datetime.now(timezone.utc)
    past = (now - timedelta(days=1)).isoformat()
    future = (now + timedelta(days=1)).isoformat()
    assert total(updated_since=past) == 2
    assert total(updated_since=future) == 0


def test_v1_employee_id_and_required_responsible(client, auth, db, create_ci):
    """employee_id — стабильный ключ; без managed_by/employee_id → 422."""
    from app.models import CI, Employee

    emp = Employee(full_name="Иванов Иван Иванович")
    db.add(emp)
    db.commit()
    db.refresh(emp)

    a = create_ci("V1-EMP", "server")
    row = db.get(CI, a["id"])
    row.employee_id = emp.id
    row.managed_by = "Иванов Иван Иванович"
    db.commit()

    token = _issue(db)
    h = _bearer(token)
    body = client.get(INTEGRATION_CIS, params={"employee_id": emp.id}, headers=h).json()
    assert body["total"] == 1
    assert body["items"][0]["name"] == "V1-EMP"
    assert body["items"][0]["managed_by"] == "Иванов Иван Иванович"

    # ни один идентификатор не передан — 422 (не «вся база»)
    r = client.get(INTEGRATION_CIS, headers=h)
    assert r.status_code == 422, r.text


def test_v1_ip_only_when_token_allows(client, auth, db, create_ci):
    """ip — PII: null по умолчанию, отдаётся только при fields=['ip']."""
    from app.models import CI

    a = create_ci("V1-IP", "server")
    row = db.get(CI, a["id"])
    row.managed_by = "IP Тестов"
    row.attributes = {**(row.attributes or {}), "ip": "10.1.2.3"}
    db.commit()

    legacy = _issue(db)  # дефолтный набор полей — без ip
    item = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "IP Тестов"},
        headers=_bearer(legacy),
    ).json()["items"][0]
    assert item["ip"] is None

    issued = client.post(
        ADMIN_TOKENS,
        json={"label": "с ip", "fields": ["id", "name", "ip"]},
        headers=auth("admin"),
    ).json()
    item = client.get(
        INTEGRATION_CIS,
        params={"managed_by": "IP Тестов"},
        headers=_bearer(issued["token"]),
    ).json()["items"][0]
    assert item["ip"] == "10.1.2.3"


def test_v1_responsibles(client, auth, db, create_ci):
    """responsibles: нормализация, счётчики, employee_id, q-фильтр, пагинация."""
    from app.models import Employee

    emp = Employee(full_name="Смирнов Сергей Сергеевич")
    db.add(emp)
    db.commit()
    db.refresh(emp)

    for name, manager in (
        ("V1-R1", "Смирнов Сергей Сергеевич"),
        ("V1-R2", "смирнов  сергей сергеевич"),  # иной регистр + двойной пробел
        ("V1-R3", "Кузнецов Кузьма Кузьмич"),
    ):
        ci = create_ci(name, "server")
        _set_manager(client, auth, ci["id"], manager)

    token = _issue(db)
    h = _bearer(token)
    body = client.get(INTEGRATION_RESPONSIBLES, headers=h).json()
    # две нормализованные формы: Смирнов (2 КЕ) и Кузнецов (1)
    assert body["total"] == 2
    smirnov = next(
        i for i in body["items"] if i["normalized"] == "смирнов сергей сергеевич"
    )
    assert smirnov["count"] == 2
    assert smirnov["employee_id"] == emp.id  # сопоставление со справочником
    kuznetsov = next(
        i for i in body["items"] if i["normalized"] == "кузнецов кузьма кузьмич"
    )
    assert kuznetsov["count"] == 1 and kuznetsov["employee_id"] is None

    # q — подстрока без учёта регистра
    found = client.get(
        INTEGRATION_RESPONSIBLES, params={"q": "КУЗНЕЦ"}, headers=h
    ).json()
    assert found["total"] == 1
    assert found["items"][0]["normalized"] == "кузнецов кузьма кузьмич"

    # пагинация (page_size ≤ 500)
    page = client.get(
        INTEGRATION_RESPONSIBLES, params={"page_size": 1}, headers=h
    ).json()
    assert page["total"] == 2 and len(page["items"]) == 1
    assert client.get(
        INTEGRATION_RESPONSIBLES, params={"page_size": 501}, headers=h
    ).status_code == 422


# ---------------------------------------------------------------------------
# Hardening: no-store, rate-limit по jti, метрика, last_used_at, индекс
# ---------------------------------------------------------------------------
def test_cache_control_no_store(client, auth, db):
    """Ответы /api/integration/* не кешируются — и успешные, и ошибочные."""
    r = client.get(INTEGRATION_CIS)
    assert r.status_code == 401
    assert r.headers["cache-control"] == "no-store"

    token = _issue(db)
    r = client.get(
        INTEGRATION_CIS, params={"managed_by": "X"}, headers=_bearer(token)
    )
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


def test_rate_limit_per_jti(client, auth, monkeypatch):
    """Лимит на jti: 3 разрешено → 4-й 429 + Retry-After; чужой jti не задет."""
    from app.metrics import INTEGRATION_REQUESTS
    from app.ratelimit import integration_limiter

    integration_limiter.clear()
    monkeypatch.setattr(integration_limiter, "limit", 3)
    monkeypatch.setattr(integration_limiter, "window_seconds", 60)
    try:
        issued = client.post(
            ADMIN_TOKENS, json={"label": "rate"}, headers=auth("admin")
        ).json()
        h = _bearer(issued["token"])
        for _ in range(3):
            r = client.get(INTEGRATION_CIS, params={"managed_by": "X"}, headers=h)
            assert r.status_code == 200, r.text

        r = client.get(INTEGRATION_CIS, params={"managed_by": "X"}, headers=h)
        assert r.status_code == 429, r.text
        assert int(r.headers["retry-after"]) >= 1
        assert r.headers["cache-control"] == "no-store"

        # метрика по jti: 4 обращения (3 успешных + 1 отклонённое)
        assert INTEGRATION_REQUESTS.labels(issued["jti"])._value.get() >= 4

        # у другого токена свой bucket — он не заблокирован
        other = client.post(
            ADMIN_TOKENS, json={"label": "rate-2"}, headers=auth("admin")
        ).json()
        assert client.get(
            INTEGRATION_CIS, params={"managed_by": "X"}, headers=_bearer(other["token"])
        ).status_code == 200
    finally:
        integration_limiter.clear()


def test_last_used_at_throttled(client, auth):
    """last_used_at пишется при первом запросе и не меняется в пределах минуты."""
    issued = client.post(
        ADMIN_TOKENS, json={"label": "used"}, headers=auth("admin")
    ).json()
    h = _bearer(issued["token"])

    assert client.get(INTEGRATION_CIS, params={"managed_by": "X"}, headers=h).status_code == 200
    first = client.get(ADMIN_TOKENS, headers=auth("admin")).json()["items"][0]["last_used_at"]
    assert first is not None

    assert client.get(INTEGRATION_CIS, params={"managed_by": "X"}, headers=h).status_code == 200
    second = client.get(ADMIN_TOKENS, headers=auth("admin")).json()["items"][0]["last_used_at"]
    assert second == first  # троттлинг: не чаще раза в минуту


def test_managed_by_lower_index_exists(db):
    """Миграция d8f3a1c62b47 создала индекс по нормализованному managed_by."""
    from sqlalchemy import text

    rows = db.execute(
        text(
            "SELECT indexname FROM pg_indexes "
            "WHERE tablename = 'ci' AND indexname = 'ix_ci_managed_by_lower'"
        )
    ).all()
    assert rows


def test_v1_employee_email_exact(client, auth, db, create_ci):
    """employee_email — точный email (lower), резолвится в employee_id."""
    from app.models import CI, Employee

    emp = Employee(full_name="Смирнова Анна", email="smirnov_a@example.com")
    db.add(emp)
    db.commit()
    db.refresh(emp)

    a = create_ci("V1-EMAIL", "server")
    row = db.get(CI, a["id"])
    row.employee_id = emp.id
    db.commit()

    token = _issue(db)
    h = _bearer(token)

    # регистр не важен
    r = client.get(
        INTEGRATION_CIS,
        params={"employee_email": "Smirnov_A@EXAMPLE.COM"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 1
    assert body["items"][0]["name"] == "V1-EMAIL"

    # неизвестный email — 422 (не «вся база»)
    r = client.get(
        INTEGRATION_CIS, params={"employee_email": "net@example.com"}, headers=h
    )
    assert r.status_code == 422, r.text

    # пустое значение — 422
    r = client.get(INTEGRATION_CIS, params={"employee_email": " "}, headers=h)
    assert r.status_code == 422

    # employee_email сам по себе — достаточный идентификатор (не 422 «укажите»)
    r = client.get(
        INTEGRATION_CIS, params={"employee_email": "smirnov_a@example.com"}, headers=h
    )
    assert r.status_code == 200
