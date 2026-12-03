import logging
import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import DataError, IntegrityError
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import require_auth
from app.metrics import metrics_middleware, metrics_response
from app.routers import (
    admin,
    assets,
    audit,
    auth,
    cart_models,
    requests,
    cartridges,
    ci,
    dashboard,
    employees,
    integration,
    it_assets,
    movements,
)
logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.integrations.scheduler import scheduler, start_scheduler
    from app.security import assert_no_known_dev_passwords, validate_security_config

    # Блок 1 аудита: в проде запрещены слабый AUTH_SECRET и dev-заголовок
    validate_security_config()
    # Находка C-4: в проде не стартуем с публично известным паролем учётки
    assert_no_known_dev_passwords()
    start_scheduler()
    yield
    if scheduler.running:
        scheduler.shutdown(wait=False)


app = FastAPI(
    title="CMDB Portal API",
    version="0.4.0",
    description="API веб-портала управления CMDB (ТЗ CMDB Portal)",
    lifespan=lifespan,
)

# CORS: фронт на другом порту (ТЗ — браузерный доступ)
_origins = os.environ.get("CORS_ORIGINS", "http://localhost:3000").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in _origins if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Этап 8: метрики Prometheus (счётчики/гистограммы HTTP + доменные показатели)
app.middleware("http")(metrics_middleware)


# Интеграции отдают ПДн (ФИО, инв. номера): запрещаем кеширование ответов
# любыми прокси/клиентами — и успешных, и ошибочных (401/403/429).
@app.middleware("http")
async def integration_no_store(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/integration/"):
        response.headers["Cache-Control"] = "no-store"
    return response

# Блок 3 аудита: не валим 500 на ошибках целостности/типов, а отдаём 409/422
@app.exception_handler(IntegrityError)
async def _integrity_error_handler(request, _exc):
    return JSONResponse(
        status_code=409,
        content={"detail": "Конфликт данных: дубликат или нарушение целостности"},
    )


@app.exception_handler(DataError)
async def _data_error_handler(request, _exc):
    return JSONResponse(
        status_code=422,
        content={"detail": "Некорректные данные (значение не помещается в поле)"},
    )


# ТЗ 7.3: весь API требует аутентификации (логин открыт; /healthz и docs — нет)
app.include_router(cart_models.router, dependencies=[Depends(require_auth)])
app.include_router(requests.router, dependencies=[Depends(require_auth)])
app.include_router(cartridges.router, dependencies=[Depends(require_auth)])
app.include_router(ci.router, dependencies=[Depends(require_auth)])
app.include_router(assets.router, dependencies=[Depends(require_auth)])
app.include_router(it_assets.router, dependencies=[Depends(require_auth)])
app.include_router(employees.router, dependencies=[Depends(require_auth)])
app.include_router(movements.router, dependencies=[Depends(require_auth)])
app.include_router(audit.router, dependencies=[Depends(require_auth)])
app.include_router(admin.router, dependencies=[Depends(require_auth)])
app.include_router(dashboard.router, dependencies=[Depends(require_auth)])
# Интеграции (внешние системы): СВОЯ схема аутентификации — сервисный JWT
# (см. app/routers/integration.py), поэтому БЕЗ require_auth; каждый
# эндпоинт защищён зависимостью integration_token. Пользовательский вход
# сюда не принимается (sub=='integration' + sha256 из настройки).
app.include_router(integration.router)
app.include_router(auth.router)  # login открыт; me/change-password сами требуют вход


@app.get("/healthz", summary="Health check")
def healthz(db: Session = Depends(get_db)) -> dict:
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover
        raise HTTPException(status_code=503, detail=f"DB unavailable: {exc}")
    return {"status": "ok", "db": "ok"}


@app.get("/metrics", include_in_schema=False)
def metrics():
    """Экспорт метрик Prometheus (внутренняя сеть, без аутентификации)."""
    return metrics_response()
