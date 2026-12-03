from app.modules.ess import me_router, router, views
from app.modules.ess.push import register_push_adapter
from app.modules.ess import subscribers  # noqa: F401  (event consumers)

register_push_adapter()

routers = [router.router, views.router, me_router.router]
