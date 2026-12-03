"""Seed system roles and the first Super Admin.

Usage:  .venv\\Scripts\\python -m app.seed
Idempotent: system roles are upserted (permissions refreshed); the admin is created once.
"""
from __future__ import annotations

import asyncio

from app.core.config import settings
from app.core.database import close_client, db, ensure_indexes
from app.core.permissions import SYSTEM_ROLES
from app.core.utils import new_id, utcnow
import app.routers  # noqa: F401  (registers all indexes)
from app.modules.auth.service import create_user


async def seed() -> None:
    await ensure_indexes()
    for r in SYSTEM_ROLES:
        existing = await db.roles.find_one({"code": r["code"]})
        if existing:
            await db.roles.update_one({"_id": existing["_id"]}, {"$set": {"permissions": sorted(r["permissions"]),
                                                                         "data_scope": r["data_scope"], "system": True}})
        else:
            await db.roles.insert_one({"_id": new_id(), **r, "permissions": sorted(r["permissions"]), "system": True,
                                       "active": True, "version": 1, "created_at": utcnow()})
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
        print(f"admin: created {email}")
    else:
        print(f"admin: {email} already exists")
    await close_client()


if __name__ == "__main__":
    asyncio.run(seed())
