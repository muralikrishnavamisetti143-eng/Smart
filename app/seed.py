"""Seed system roles, the default company's admin and the first platform Super Admin.

Usage:  .venv\\Scripts\\python -m app.seed
Idempotent: system roles are upserted (permissions refreshed); the admin is created once.
"""
from __future__ import annotations

import asyncio

from app.core.config import settings
from app.core.database import close_client, db, ensure_indexes, platform_db
from app.core.permissions import SYSTEM_ROLES
from app.core.tenancy import default_company, live_companies
from app.core.tenant_context import use_company
from app.core.utils import new_id, utcnow
import app.routers  # noqa: F401  (registers all indexes)
from app.modules.auth.service import create_user
from app.modules.platform.service import create_platform_user, ensure_platform_indexes, seed_document_types, seed_roles


async def seed() -> None:
    # The default company owns MONGO_DB (the original single-company database).
    await ensure_platform_indexes()
    await ensure_indexes()
    await seed_roles()
    print(f"roles: {len(SYSTEM_ROLES)} system roles ready")

    if not await db.groups.find_one({}):
        await db.groups.insert_one({"_id": new_id(), "name": "Hospital Group", "branding": {}, "settings": {},
                                    "version": 1, "created_at": utcnow()})
        print("group: default group created (rename via PUT /api/v1/admin/group)")

    email = settings.SEED_ADMIN_EMAIL.lower()
    if not await db.users.find_one({"email": email}):
        if not settings.SEED_ADMIN_PASSWORD:
            raise SystemExit("Set SEED_ADMIN_PASSWORD in .env")
        user = await create_user(email=email, password=settings.SEED_ADMIN_PASSWORD, must_change_password=False)
        role = await db.roles.find_one({"code": "super_admin"})
        await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"],
                                        "assigned_by": None, "scope": {}})
        print(f"company admin: created {email}")
    else:
        print(f"company admin: {email} already exists")

    # Platform Super Admin (creates and manages companies) + refresh the system roles of every other company.
    await default_company()
    if not await platform_db().users.find_one({}):
        password = settings.SEED_PLATFORM_PASSWORD or settings.SEED_ADMIN_PASSWORD
        if not password:
            raise SystemExit("Set SEED_PLATFORM_PASSWORD in .env")
        await create_platform_user(email=settings.SEED_PLATFORM_EMAIL, name="Super Admin", password=password, must_change_password=False)
        print(f"super admin: created {settings.SEED_PLATFORM_EMAIL}")
    for company in await live_companies():
        if not company["is_default"]:
            with use_company(company):
                await ensure_indexes()
                await seed_roles()
                await seed_document_types()
    await close_client()


if __name__ == "__main__":
    asyncio.run(seed())
