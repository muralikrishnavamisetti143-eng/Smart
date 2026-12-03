from app.modules.admin import access, audit_router, configuration, org_setup, overview

# overview first: its literal paths (/admin/facilities/setup-status) must win over org_setup's /admin/facilities/{id}.
routers = [overview.router, org_setup.router, access.router, configuration.router, audit_router.router]
