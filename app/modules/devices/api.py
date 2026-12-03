from app.modules.devices.capture_router import router as capture_router
from app.modules.devices.router import router
from app.modules.devices.router_views import router as views_router

# views_router first: its static paths (/devices/alerts) must win over /devices/{device_id}
routers = [views_router, router, capture_router]
