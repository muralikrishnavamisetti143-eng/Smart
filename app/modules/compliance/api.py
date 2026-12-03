from app.modules.compliance import engine  # noqa: F401  (registers event subscribers + policy defaults)
from app.modules.compliance.esign import router as esign_router
from app.modules.compliance.registers import router as registers_router
from app.modules.compliance.router import router as core_router
from app.modules.compliance.views import router as views_router

routers = [core_router, esign_router, registers_router, views_router]
