from fastapi import FastAPI

app = FastAPI(title="CMDB Backend")

@app.get("/healthz")
async def health() -> dict:
    return {"status": "ok"}
