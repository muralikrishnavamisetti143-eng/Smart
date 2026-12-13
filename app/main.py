"""Hospital HRMS — FastAPI application entry point.

Run:  .venv\\Scripts\\python -m uvicorn app.main:app --reload
Docs: http://localhost:8000/docs
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core import scheduler
from app.core.config import settings
from app.core.database import close_client, ensure_indexes, get_db
from app.core.tenancy import CompanyMiddleware, live_companies
from app.core.tenant_context import use_company
from app.core.errors import install_error_handlers
from app.routers import ROUTERS

logging.basicConfig(level=logging.DEBUG if settings.DEBUG else logging.INFO,
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("pymongo").setLevel(logging.WARNING)


@asynccontextmanager
async def lifespan(_: FastAPI):
    from app.modules.platform.service import ensure_platform_indexes
    await ensure_platform_indexes()
    for company in await live_companies():
        with use_company(company):
            await ensure_indexes()
    scheduler.start()
    yield
    scheduler.stop()
    await close_client()


app = FastAPI(
    title=settings.APP_NAME,
    version="1.0.0",
    description="Hospital HRMS backend — role-based, geo-fenced attendance, rostering, payroll and compliance.",
    lifespan=lifespan,
    openapi_url=f"{settings.API_PREFIX}/openapi.json",
    docs_url="/docs",
    redoc_url="/redoc",
)

app.add_middleware(CompanyMiddleware)   # added before CORS so that CORS stays outermost (errors keep their headers)

if settings.cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])

install_error_handlers(app)

for r in ROUTERS:
    app.include_router(r, prefix=settings.API_PREFIX)


@app.get("/health", tags=["System"])
async def health():
    await get_db().command("ping")
    return {"status": "ok", "env": settings.APP_ENV, "jobs": scheduler.registered()}
