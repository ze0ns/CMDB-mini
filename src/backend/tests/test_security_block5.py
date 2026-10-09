"""Регрессионная RBAC-матрица по всем видам эндпоинтов (Блок 5 аудита, п. 5.1).

Правила (по ролям ТЗ 4.2):
- чтение всего реестра/журнала/дашборда — любая аутентифицированная роль;
- запись КЕ/ПО/лицензий/назначений/связей — ADMIN и ENGINEER;
- удаление КЕ/ПО/лицензий, конструктор типов, админ-раздел
  (пользователи, настройки, импорт, ручные синхронизации) — только ADMIN.
"""
from __future__ import annotations

import pytest

# маршруты, доступные любой аутентифицированной роли
READ_ENDPOINTS = (
    "/api/dashboard",
    "/api/ci",
    "/api/ci/types",
    "/api/ci/graph",
    "/api/assets/software",
    "/api/assets/licenses",
    "/api/assets/licenses/alerts",
    "/api/audit",
    "/api/admin/sync-runs",
)

ADMIN_ONLY = (
    "/api/admin/users",
)


@pytest.mark.parametrize("path", READ_ENDPOINTS)
def test_read_endpoints_available_to_all_roles(client, auth, path):
    for role in ("viewer", "engineer", "admin"):
        r = client.get(path, headers=auth(role))
        assert r.status_code == 200, f"{path} [{role}] -> {r.status_code}: {r.text[:200]}"


def test_anonymous_get_rejected_on_all_read_endpoints(client, path=READ_ENDPOINTS):
    for ep in READ_ENDPOINTS:
        assert client.get(ep).status_code == 401, ep


def test_write_ci_relationships_licenses_require_engineer(
    client, auth, create_ci, ci_type_id
):
    tid = ci_type_id("server")
    ci = create_ci("RBAC-CI-1", "server")
    cid = ci["id"]
    other = create_ci("RBAC-CI-2", "server")

    # создание КЕ
    r = client.post("/api/ci", json={"name": "RBAC-CI-3", "ci_type_id": tid},
                    headers=auth("viewer"))
    assert r.status_code == 403
    r = client.post("/api/ci", json={"name": "RBAC-CI-3", "ci_type_id": tid},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text

    # изменение КЕ
    assert client.patch(f"/api/ci/{cid}", json={"description": "b5"},
                        headers=auth("viewer")).status_code == 403
    assert client.patch(f"/api/ci/{cid}", json={"description": "b5"},
                        headers=auth("engineer")).status_code == 200

    # связи
    payload = {"rel_type": "runs_on", "dst_ci_id": other["id"]}
    assert client.post(f"/api/ci/{cid}/relationships", json=payload,
                       headers=auth("viewer")).status_code == 403
    r = client.post(f"/api/ci/{cid}/relationships", json=payload,
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    rel_id = r.json()["id"]
    assert client.delete(f"/api/ci/relationships/{rel_id}",
                         headers=auth("viewer")).status_code == 403

    # ПО: создать/изменить
    r = client.post("/api/assets/software", json={"name": "RBAC-SW-1"},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    sw_id = r.json()["id"]
    assert client.post("/api/assets/software", json={"name": "RBAC-SW-2"},
                       headers=auth("viewer")).status_code == 403
    assert client.patch(f"/api/assets/software/{sw_id}", json={"version": "1.0"},
                        headers=auth("engineer")).status_code == 200

    # лицензия: создать/назначить на КЕ
    r = client.post("/api/assets/licenses", json={"software_id": sw_id, "purchase_qty": 2},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    assert client.post("/api/assets/licenses", json={"software_id": sw_id, "purchase_qty": 2},
                       headers=auth("viewer")).status_code == 403
    r = client.post(f"/api/assets/ci/{cid}/software", json={"software_id": sw_id},
                    headers=auth("engineer"))
    assert r.status_code == 201, r.text
    assert client.post(f"/api/assets/ci/{cid}/software", json={"software_id": sw_id},
                       headers=auth("viewer")).status_code == 403


def test_admin_only_endpoints(client, auth, create_ci, ci_type_id):
    cid = create_ci("RBAC-CI-DEL", "server")["id"]
    sw = client.post("/api/assets/software", json={"name": "RBAC-SW-DEL"},
                     headers=auth("admin")).json()
    tid = ci_type_id("server")

    cases = [
        # удаления — только ADMIN
        ("delete", f"/api/ci/{cid}", None, 204),
        ("delete", f"/api/assets/software/{sw['id']}", None, 204),
        # конструктор типов — только ADMIN
        ("post", "/api/ci/types", {"code": "b5_type", "name": "B5 тип"}, 201),
        # админ: пользователи, настройки, импорт, ручные синхронизации
        ("post", "/api/admin/users", {"username": "rbac_b5", "role": "viewer",
                                      "password": "b5-pass-12345"}, 201),
        ("put", "/api/admin/integrations/auth", {"auth_mode": "local"}, 200),
        ("post", "/api/admin/integrations/zabbix/sync", None, 200),
        ("post", "/api/admin/import",
         {"kind": "ci", "content": "name,type_code,status\nB5-CI,server,in_service\n"}, 200),
    ]
    for method, path, payload, admin_code in cases:
        for role in ("viewer", "engineer"):
            r = client.request(method, path, json=payload, headers=auth(role))
            assert r.status_code == 403, f"{method} {path} [{role}] -> {r.status_code}"
        r = client.request(method, path, json=payload, headers=auth("admin"))
        assert r.status_code == admin_code, f"{method} {path} [admin] -> {r.status_code}: {r.text[:200]}"