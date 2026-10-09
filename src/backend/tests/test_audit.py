"""Журнал аудита (ТЗ 4.7): только чтение, фильтры, запрет удаления."""
from __future__ import annotations


def test_audit_records_ci_changes(client, auth, create_ci):
    ci = create_ci("audit-ci", "server")
    client.patch(
        f"/api/ci/{ci['id']}",
        json={"description": "изменено"},
        headers=auth("engineer"),
    )

    page = client.get(
        "/api/audit",
        params={"entity_type": "ci", "entity_id": ci["id"]},
        headers=auth(),
    )
    assert page.status_code == 200
    items = page.json()["items"]
    actions = {i["action"] for i in items}
    assert {"create", "update"} <= actions
    assert "engineer" in {i["username"] for i in items}


def test_audit_filter_by_action_and_username(client, auth, create_ci):
    create_ci("audit-filter-1", "server")
    create_ci("audit-filter-2", "server", role="admin")

    by_action = client.get(
        "/api/audit", params={"action": "create"}, headers=auth()
    ).json()
    assert by_action["total"] == 2

    by_user = client.get(
        "/api/audit", params={"username": "admin"}, headers=auth()
    ).json()
    assert by_user["total"] == 1


def test_audit_entry_by_id_and_missing(client, auth, create_ci):
    ci = create_ci("audit-byid", "server")
    page = client.get(
        "/api/audit",
        params={"entity_type": "ci", "entity_id": ci["id"]},
        headers=auth(),
    ).json()
    entry_id = page["items"][0]["id"]
    assert client.get(f"/api/audit/{entry_id}", headers=auth()).status_code == 200
    assert client.get("/api/audit/999999", headers=auth()).status_code == 404


def test_audit_physical_delete_forbidden(client, auth):
    # Эндпоинтов удаления нет: метод не поддерживается (405).
    assert client.delete("/api/audit/1", headers=auth("admin")).status_code == 405
    assert client.delete("/api/audit", headers=auth("admin")).status_code == 405
