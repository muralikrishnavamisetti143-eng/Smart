from app.modules.attendance.router import emp_router, router
from app.modules.attendance.router_views import router as views_router, wm_router

routers = [router, views_router, emp_router, wm_router]
