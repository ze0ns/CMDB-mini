"""Регрессионные тесты Блока 4 аудита (инфраструктура и hardening).

Покрывают контракты, проверяемые внутри контейнера:
- спеки/метрики открыты по решению (внутренний портал), а все маршруты /api
  защищены аутентификацией (4.5);
- импорт CSV ограничен 5 МБ — превышение даёт 422, а не 500/413 молча (4.3);
- образ backend запускается от непривилегированного пользователя (4.1).
"""
from __future__ import annotations

from pathlib import Path


def test_openapi_metrics_docs_open_by_design_without_auth(client):
    # Решение (4.5): портал внутренний — спеки и метрики не прячем,
    # но весь /api требует токен (см. следующий тест).
    assert client.get("/openapi.json").status_code == 200
    assert client.get("/docs").status_code == 200
    assert client.get("/metrics").status_code == 200


def test_api_closed_without_token(client):
    for path in ("/api/ci", "/api/assets/licenses", "/api/audit", "/api/admin/users"):
        r = client.get(path)
        assert r.status_code == 401, f"{path} -> {r.status_code}: {r.text}"
    r = client.post("/api/admin/import", json={})
    assert r.status_code == 401, f"/api/admin/import -> {r.status_code}"


def test_import_content_over_5mb_rejected(client, auth):
    r = client.post(
        "/api/admin/import",
        json={"kind": "ci", "content": "x" * 5_000_001},
        headers=auth("admin"),
    )
    assert r.status_code == 422


def test_backend_dockerfile_runs_nonroot():
    """Блок 4, п. 4.1: контейнер backend стартует от непривилегированного юзера."""
    df = Path("/app/Dockerfile").read_text(encoding="utf-8")
    assert "USER app" in df, "образ должен переключаться на USER app"
    assert "groupadd --system app" in df and "useradd --system" in df