import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.routers import admin, assets, audit, ci

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.integrations.scheduler import scheduler, start_scheduler

    start_scheduler()
    yield
    if scheduler.running:
        scheduler.shutdown(wait=False)


app = FastAPI(
    title="CMDB Portal API",
    version="0.2.0",
    description="API веб-портала управления CMDB (ТЗ CMDB Portal)",
    lifespan=lifespan,
)

app.include_router(ci.router)
app.include_router(assets.router)
app.include_router(audit.router)
app.include_router(admin.router)


@app.get("/healthz", summary="Health check")
def healthz(db: Session = Depends(get_db)) -> dict:
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover
        raise HTTPException(status_code=503, detail=f"DB unavailable: {exc}")
    return {"status": "ok", "db": "ok"}
