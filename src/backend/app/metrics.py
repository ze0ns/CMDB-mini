"""Метрики Prometheus (Этап 8 — наблюдаемость, ТЗ 6.1).

Экспортирует `/metrics` в формате Prometheus:
- HTTP: счётчик запросов и гистограмма длительности по методу/маршруту/статусу;
- домен: количество КЕ (всего и по статусу), неразрешённые критичные алармы,
  лицензии с дефицитом мест.

Эндпоинт `/metrics` открыт без аутентификации (его опрашивает Prometheus из
внутренней сети; наружу не публикуется) — как и `/healthz`.
"""
from __future__ import annotations

import time

from prometheus_client import (
    CONTENT_TYPE_LATEST,
    Counter,
    Gauge,
    Histogram,
    generate_latest,
)
from starlette.requests import Request
from starlette.responses import Response

HTTP_REQUESTS = Counter(
    "cmdb_http_requests_total",
    "HTTP-запросы API",
    ["method", "path", "status"],
)
HTTP_LATENCY = Histogram(
    "cmdb_http_request_duration_seconds",
    "Длительность обработки HTTP-запросов",
    ["method", "path"],
)

CI_TOTAL = Gauge("cmdb_ci_total", "Всего конфигурационных единиц")
CI_BY_STATUS = Gauge(
    "cmdb_ci_status_total",
    "КЕ по статусу жизненного цикла",
    ["status"],
)
ALARMS_CRITICAL = Gauge(
    "cmdb_critical_alarms",
    "Неразрешённые алармы Zabbix уровня High/Disaster",
)
LICENSE_DEFICIT = Gauge(
    "cmdb_license_deficit",
    "Позиции ПО с дефицитом лицензий (назначено больше, чем куплено)",
)


async def metrics_middleware(request: Request, call_next):
    """Считает HTTP-метрики; маршрут берёт шаблонный (без id → нет кардинальности)."""
    started = time.perf_counter()
    response = await call_next(request)
    route = request.scope.get("route")
    path = getattr(route, "path", None) or request.url.path
    if not path.startswith("/metrics"):
        HTTP_REQUESTS.labels(request.method, path, response.status_code).inc()
        HTTP_LATENCY.labels(request.method, path).observe(
            time.perf_counter() - started
        )
    return response


def _collect_domain_metrics() -> None:
    from sqlalchemy import func, select

    from app.db import SessionLocal
    from app.models import (
        Alarm,
        AlarmSeverity,
        AlarmState,
        CI,
        CIStatus,
        CISoftware,
        License,
    )

    db = SessionLocal()
    try:
        CI_TOTAL.set(db.scalar(select(func.count(CI.id))) or 0)

        counts = dict(
            db.execute(select(CI.status, func.count(CI.id)).group_by(CI.status)).all()
        )
        for status in CIStatus:
            CI_BY_STATUS.labels(status.value).set(counts.get(status, 0))

        ALARMS_CRITICAL.set(
            db.scalar(
                select(func.count(Alarm.id)).where(
                    Alarm.state == AlarmState.PROBLEM,
                    Alarm.severity.in_(
                        [AlarmSeverity.HIGH, AlarmSeverity.DISASTER]
                    ),
                )
            )
            or 0
        )

        purchased = dict(
            db.execute(
                select(
                    License.software_id,
                    func.coalesce(func.sum(License.purchase_qty), 0),
                ).group_by(License.software_id)
            ).all()
        )
        assigned = dict(
            db.execute(
                select(CISoftware.software_id, func.count(CISoftware.id)).group_by(
                    CISoftware.software_id
                )
            ).all()
        )
        LICENSE_DEFICIT.set(
            sum(1 for sw_id, total in purchased.items() if assigned.get(sw_id, 0) > total)
        )
    finally:
        db.close()


def metrics_response() -> Response:
    try:
        _collect_domain_metrics()
    except Exception:  # метрики не должны ронять портал
        pass
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
