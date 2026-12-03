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

# --- Ограничение кардинальности меток (находка C-3) ------------------------
# Метки не должны содержать произвольные данные из запроса: иначе клиент
# создаёт неограниченное число серий (рост памяти процесса и TSDB Prometheus).
# Путь берём только из шаблона маршрута; для несовпавших путей — первый сегмент
# из белого списка либо единый бакет. Метод — из белого списка, иначе OTHER.
UNMATCHED_LABEL = "<unmatched>"
OTHER_METHOD = "OTHER"

_KNOWN_PREFIXES = frozenset(
    {
        "api",
        "healthz",
        "docs",
        "redoc",
        "openapi.json",
        "metrics",
        "ca.crt",
        "favicon.ico",
    }
)
_KNOWN_METHODS = frozenset(
    {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE", "CONNECT"}
)


def path_label(request: Request) -> str:
    """Метка пути без кардинальности: шаблон маршрута или фиксированный бакет."""
    template = getattr(request.scope.get("route"), "path", None)
    if template:
        return template
    # Маршрут не совпал (404): сегмент пути из белого списка, иначе общий бакет.
    segment = request.url.path.strip("/").split("/", 1)[0].lower()
    return f"/{segment}/*" if segment in _KNOWN_PREFIXES else UNMATCHED_LABEL


def method_label(request: Request) -> str:
    """Метка метода: известные HTTP-методы, всё остальное — OTHER."""
    method = request.method.upper()
    return method if method in _KNOWN_METHODS else OTHER_METHOD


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
LOGIN_LIMITER_KEYS = Gauge(
    "cmdb_login_limiter_keys",
    "Ключей в in-process лимитере входа (контроль роста состояния, находка C-2)",
    ["kind"],
)
INTEGRATION_REQUESTS = Counter(
    "cmdb_integration_requests_total",
    "Запросы к API интеграций по jti сервисного токена",
    ["jti"],
)


async def metrics_middleware(request: Request, call_next):
    """Считает HTTP-метрики; метки — только из белого списка (C-3)."""
    started = time.perf_counter()
    response = await call_next(request)
    path = path_label(request)
    if path != "/metrics":
        method = method_label(request)
        HTTP_REQUESTS.labels(method, path, response.status_code).inc()
        HTTP_LATENCY.labels(method, path).observe(time.perf_counter() - started)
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
    from app.ratelimit import login_limiter

    failures, locked = login_limiter.sizes()
    LOGIN_LIMITER_KEYS.labels("failures").set(failures)
    LOGIN_LIMITER_KEYS.labels("locked").set(locked)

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
