"""Health-check и защита API аутентификацией (ТЗ 7.3)."""
from __future__ import annotations


def test_healthz_ok(client):
    response = client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "db": "ok"}


def test_openapi_public(client):
    response = client.get("/openapi.json")
    assert response.status_code == 200
    assert "/api/ci" in response.json()["paths"]


def test_protected_endpoint_requires_auth(client):
    response = client.get("/api/ci")
    assert response.status_code == 401
    assert "WWW-Authenticate" in response.headers


def test_ci_types_requires_auth(client):
    assert client.get("/api/ci/types").status_code == 401


def test_metrics_public_and_exposes_domain_gauges(client):
    """Этап 8: /metrics доступен без токена и содержит доменные метрики."""
    response = client.get("/metrics")
    assert response.status_code == 200
    assert "text/plain" in response.headers["content-type"]
    body = response.text
    assert "cmdb_ci_total" in body
    assert "cmdb_http_requests_total" in body
