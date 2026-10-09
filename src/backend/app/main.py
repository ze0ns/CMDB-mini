import logging
import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import require_auth
from app.metrics import metrics_middleware, metrics_response
from app.routers import admin, assets, audit, auth, ci, dashboard

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.integrations.scheduler import scheduler, start_scheduler
    from app.security import validate_security_config

    # Блок 1 аудита: в проде запрещены слабый AUTH_SECRET и dev-заголовок
    validate_security_config()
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

# ТЗ 7.3: весь API требует аутентификации (логин открыт; /healthz и docs — нет)
app.include_router(ci.router, dependencies=[Depends(require_auth)])
app.include_router(assets.router, dependencies=[Depends(require_auth)])
app.include_router(audit.router, dependencies=[Depends(require_auth)])
app.include_router(admin.router, dependencies=[Depends(require_auth)])
app.include_router(dashboard.router, dependencies=[Depends(require_auth)])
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
