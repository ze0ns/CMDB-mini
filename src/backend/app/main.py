from fastapi import Depends, FastAPI, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.routers import assets, audit, ci

app = FastAPI(
    title="CMDB Portal API",
    version="0.1.0",
    description="API веб-портала управления CMDB (ТЗ CMDB Portal)",
)

app.include_router(ci.router)
app.include_router(assets.router)
app.include_router(audit.router)


@app.get("/healthz", summary="Health check")
def healthz(db: Session = Depends(get_db)) -> dict:
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover
        raise HTTPException(status_code=503, detail=f"DB unavailable: {exc}")
    return {"status": "ok", "db": "ok"}
