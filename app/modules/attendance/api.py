from app.modules.attendance.geo_policies import router as geo_policies_router
from app.modules.attendance.geo_requests import router as geo_requests_router
from app.modules.attendance.geo_views import router as geo_views_router
from app.modules.attendance.router import emp_router, router
from app.modules.attendance.router_views import router as views_router, wm_router

routers = [router, views_router, emp_router, wm_router, geo_views_router, geo_requests_router, geo_policies_router]
