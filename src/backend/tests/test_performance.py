"""Производительность на масштабе x5 (ТЗ 7.1: список < 0.5 с, граф < 1.5 с)."""
from __future__ import annotations

import time

from sqlalchemy import insert

from app.models import CI, CIStatus

SCALE = 5000


def test_list_and_graph_within_limits(client, auth, db, ci_type_id):
    server_id = ci_type_id("server")
    rows = [
        {
            "name": f"perf-{i:05d}",
            "ci_type_id": server_id,
            "status": CIStatus.IN_SERVICE,
            "attributes": {"ip": f"10.1.{i // 256}.{i % 256}", "os": "Linux"},
        }
        for i in range(SCALE)
    ]
    db.execute(insert(CI), rows)
    db.commit()

    started = time.perf_counter()
    page = client.get(
        "/api/ci", params={"page": 1, "page_size": 50, "q": "perf-0001"}, headers=auth()
    )
    list_ms = (time.perf_counter() - started) * 1000
    assert page.status_code == 200
    assert list_ms < 500, f"список КЕ: {list_ms:.0f} мс > 500 мс"

    started = time.perf_counter()
    graph = client.get("/api/ci/graph", headers=auth()).json()
    graph_ms = (time.perf_counter() - started) * 1000
    # R2-1: сервер ограничивает граф (защита клиента на 5000 КЕ) и честно
    # сообщает total/truncated; при этом укладывается в норматив ТЗ 1.5 с.
    assert len(graph["nodes"]) == 500
    assert graph["truncated"] is True
    assert graph["total"] == SCALE
    assert graph_ms < 1500, f"граф: {graph_ms:.0f} мс > 1500 мс"

    # полный ответ по явным узким типам — cap обходится? limit поднимается
    graph_all = client.get(
        "/api/ci/graph", params={"limit": 2000}, headers=auth()
    ).json()
    assert len(graph_all["nodes"]) == 2000
