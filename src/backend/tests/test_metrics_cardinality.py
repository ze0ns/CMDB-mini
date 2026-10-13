"""Кардинальность меток HTTP-метрик (находка C-3).

Метки не должны зависеть от произвольных данных запроса: иначе перебор путей
или методов создаёт неограниченное число серий (память процесса и TSDB).
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest
from prometheus_client.parser import text_string_to_metric_families

from app.metrics import UNMATCHED_LABEL, method_label, path_label


def _label_values(body: str, label: str) -> set[str]:
    """Значения метки по официальному парсеру экспозиции Prometheus."""
    values: set[str] = set()
    for family in text_string_to_metric_families(body):
        for sample in family.samples:
            if sample.name != "cmdb_http_requests_total":
                continue
            values.add(str(sample.labels.get(label)))
    return values


class _Req:
    """Двойник Starlette Request для юнит-проверок метки пути/метода."""

    def __init__(self, path: str, method: str = "GET", route: str | None = None):
        self.scope = {"route": SimpleNamespace(path=route)} if route else {}
        self.url = SimpleNamespace(path=path)
        self.method = method


# ---------------------------------------------------------------------------
# Юниты: метка пути / метода
# ---------------------------------------------------------------------------
def test_matched_route_uses_template_not_raw_path():
    assert path_label(_Req("/api/ci/987", route="/api/ci/{ci_id}")) == "/api/ci/{ci_id}"


@pytest.mark.parametrize(
    "path",
    [
        "/api/ci/12345/there-is-no-such-action",
        "/api/%D0%B0%D0%B1%D0%B2",
        "/ghost-1",
        "/-".join(["a" * 20] * 10),
        "/doctor/../etc/passwd",
    ],
)
def test_unmatched_paths_are_bucketed(path):
    label = path_label(_Req(path))
    assert label == UNMATCHED_LABEL or label == "/api/*"


def test_known_prefix_is_aggregated():
    assert path_label(_Req("/api/ghost")) == "/api/*"
    assert path_label(_Req("/HEALTHZ/extra")) == "/healthz/*"
    assert path_label(_Req("/")) == UNMATCHED_LABEL


def test_metrics_path_is_recognized():
    # /metrics — реальный маршрут; /metrics/ — несовпавший путь (учитывается)
    assert path_label(_Req("/metrics", route="/metrics")) == "/metrics"
    assert path_label(_Req("/metrics/")) == "/metrics/*"


@pytest.mark.parametrize(
    ("method", "expected"),
    [("get", "GET"), ("POST", "POST"), ("FOO", "OTHER"), ("PROPFIND", "OTHER"), ("", "OTHER")],
)
def test_method_label_whitelist(method, expected):
    assert method_label(_Req("/", method=method)) == expected


# ---------------------------------------------------------------------------
# Интеграция: перебор путей/методов не растит число серий
# ---------------------------------------------------------------------------
def test_unmatched_paths_do_not_create_series_per_path(client):
    sent = [f"/ghost{i}/deep/path-{i}" for i in range(40)] + ["/api/nonexistent-endpoint"]
    for path in sent:
        assert client.get(path).status_code == 404

    body = client.get("/metrics").text
    paths = _label_values(body, "path")

    assert UNMATCHED_LABEL in paths
    assert "/api/*" in paths  # 404 под известным префиксом агрегируется
    assert not (paths & set(sent))  # сырых путей в метках нет
    # Верхняя граница — множество шаблонов маршрутов приложения (метка =
    # шаблон) плюс служебные бакеты (/api/*, unmatched); НЕ количество
    # запросов. Так тест не ломается при добавлении новых эндпоинтов.
    from app.main import app

    route_templates = set(app.openapi()["paths"].keys())
    assert len(paths) <= len(route_templates) + 2
    assert "/metrics" not in paths  # свой эндпоинт не учитываем


def test_matched_route_template_is_used(client):
    assert client.get("/api/ci/987654321").status_code == 401  # маршрут совпал

    paths = _label_values(client.get("/metrics").text, "path")
    assert "/api/ci/{ci_id}" in paths
    assert "/api/ci/987654321" not in paths


def test_unknown_method_is_grouped(client):
    assert client.request("PROPFIND", "/healthz").status_code in (400, 405)

    body = client.get("/metrics").text
    methods = _label_values(body, "method")
    assert "OTHER" in methods
    assert "PROPFIND" not in methods
    assert "propfind" not in methods


def test_metrics_request_is_not_self_counted(client):
    client.get("/metrics")
    body = client.get("/metrics").text
    assert 'path="/metrics"' not in body
    # гистограмма длительности тоже не должна содержать собственный путь
    for line in body.splitlines():
        if line.startswith("cmdb_http_request_duration_seconds"):
            assert 'path="/metrics"' not in line
