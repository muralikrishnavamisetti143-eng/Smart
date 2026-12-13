"""Demo-data seeder: fills the database with the same demo organisation the React mock uses.

Usage (from the Backend folder)::

    .\\.venv\\Scripts\\python -m app.seed_demo            # idempotent: safe to re-run
    .\\.venv\\Scripts\\python -m app.seed_demo --reset    # DROP the whole MONGO_DB database, then app.seed + demo
    .\\.venv\\Scripts\\python -m app.seed_demo --only core_hr,leave   # run selected plug-ins only

What it does
  1. Runs ``app.seed.seed()`` (system roles, group, first Super Admin) — always, it is idempotent.
  2. Discovers plug-ins ``app/modules/<name>/demo.py`` and runs them in ``ORDER`` (then name) order.
  3. Every plug-in gets a :class:`DemoContext` that drives the REAL API in-process (httpx + ASGITransport), so
     validation, audit, events and derived data run exactly as for a user.

``--reset`` drops the entire configured database (``MONGO_DB`` from .env, e.g. ``hospital_hrms``) — not just demo
records — because demo data is woven through audit logs, outbox events, history etc. and cannot be removed cleanly.
It refuses to run when ``APP_ENV=production``.  Without ``--reset`` the seeder only adds what is missing.

Demo logins (password for all: ``Demo@123``): admin, hr, hrexec, payroll, head, doctor, nurse, tech, staff.
``POST /api/v1/auth/login {"email": "nurse", "password": "Demo@123"}`` works because login matches email OR username.

Writing a module plug-in  (``app/modules/<name>/demo.py``)
------------------------------------------------------------
::

    ORDER = 30            # lower runs first; core_hr is 10 (org + 30 employees + demo users)

    async def seed_demo(ctx) -> None:
        hr = await ctx.login_as("hr")                       # auth headers of a demo user
        nurse_id = ctx.id("emp_008")                        # frontend seed id -> backend id
        if "lvt_cl" not in ctx.ids:                         # idempotency: check the map first
            r = await ctx.client.post("/leave/types", json={...})          # default headers = Super Admin
            await ctx.remember("lvt_cl", ctx.ok(r, 201)["id"], kind="leave_type")
        r = await ctx.client.post("/leave/requests", headers=await ctx.login_as("nurse"), json={...})
        ctx.ok(r, 201)

Rules for plug-ins: be idempotent (look up ``ctx.ids`` / natural keys before creating), create data through the
API, fall back to service functions or direct DB writes only where no endpoint exists (and say so in a comment),
use the frontend mock's ids (``src/lib/mock/seed/*.ts``) as keys so the UI and backend line up.

DemoContext API
  ``ctx.client``            httpx.AsyncClient, base_url ``.../api/v1``, authenticated as Super Admin by default
  ``ctx.admin``             the Super Admin auth headers (pass ``headers=`` to act as someone else)
  ``await ctx.login_as(u)`` auth headers for a demo username (admin, hr, nurse, ...) or any email
  ``ctx.ids``               dict frontend-id -> backend-id (persisted in Mongo collection ``demo_seed_map``)
  ``ctx.id(key)``           same, but raises a helpful error when the key is missing
  ``await ctx.remember(key, backend_id, kind=..., **meta)``  store/refresh a mapping
  ``ctx.ok(resp, *statuses)``  assert the status (default 200/201) and return the JSON body
  ``ctx.log(msg)``          progress output;  ``ctx.password`` the demo password;  ``ctx.db`` raw Mongo access
"""
from __future__ import annotations

import argparse
import asyncio
import importlib
import os
import pkgutil
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from dotenv import dotenv_values

# From the environment or .env (DEMO_PASSWORD); never hard-coded. Read without importing settings, which main()
# must load only after setting SCHEDULER_ENABLED=false.
DEMO_PASSWORD = os.environ.get("DEMO_PASSWORD") or dotenv_values(".env").get("DEMO_PASSWORD") or ""
MAP_COLLECTION = "demo_seed_map"


class DemoSeedError(RuntimeError):
    pass


@dataclass
class DemoContext:
    client: Any                      # httpx.AsyncClient (in-process, Super Admin headers by default)
    admin: dict
    ids: dict[str, str] = field(default_factory=dict)
    password: str = DEMO_PASSWORD
    plugin: str = ""
    _tokens: dict[str, tuple[float, dict]] = field(default_factory=dict)

    @property
    def db(self):
        from app.core.database import db
        return db

    def log(self, msg: str) -> None:
        print(f"  [{self.plugin or 'demo'}] {msg}", flush=True)

    def id(self, key: str) -> str:
        try:
            return self.ids[key]
        except KeyError:
            raise DemoSeedError(f"demo id '{key}' is not mapped yet — is the plug-in that creates it (lower ORDER) "
                                f"installed and did it run?") from None

    async def remember(self, key: str, backend_id: str, *, kind: str, **meta: Any) -> str:
        from app.core.database import db
        from app.core.utils import utcnow
        self.ids[key] = backend_id
        await db[MAP_COLLECTION].update_one(
            {"_id": key},
            {"$set": {"backend_id": backend_id, "kind": kind, "plugin": self.plugin, "updated_at": utcnow(), **meta}},
            upsert=True)
        return backend_id

    async def forget(self, key: str) -> None:
        from app.core.database import db
        self.ids.pop(key, None)
        await db[MAP_COLLECTION].delete_one({"_id": key})

    @staticmethod
    def ok(resp, *statuses: int) -> dict:
        allowed = statuses or (200, 201)
        if resp.status_code not in allowed:
            raise DemoSeedError(f"{resp.request.method} {resp.request.url} -> {resp.status_code}: {resp.text}")
        return resp.json() if resp.content else {}

    async def login_as(self, username: str) -> dict:
        """Auth headers for a demo user, obtained through the real POST /auth/login (cached ~20 min)."""
        cached = self._tokens.get(username)
        if cached and time.monotonic() - cached[0] < 1200:
            return cached[1]
        r = await self.client.post("/auth/login", json={"email": username, "password": self.password},
                                   headers={"Authorization": ""})
        body = self.ok(r, 200)
        if body.get("mfa_required"):
            raise DemoSeedError(f"{username} has MFA enabled; cannot log in non-interactively")
        headers = {"Authorization": f"Bearer {body['access_token']}"}
        self._tokens[username] = (time.monotonic(), headers)
        return headers


# ---- plug-in discovery ----------------------------------------------------------------
def discover_plugins(only: set[str] | None = None) -> list[tuple[int, str, Any]]:
    modules_dir = Path(__file__).parent / "modules"
    found = []
    for m in pkgutil.iter_modules([str(modules_dir)]):
        if not m.ispkg or not (modules_dir / m.name / "demo.py").exists():
            continue
        if only and m.name not in only:
            continue
        mod = importlib.import_module(f"app.modules.{m.name}.demo")
        fn = getattr(mod, "seed_demo", None)
        if fn is None:
            raise DemoSeedError(f"app/modules/{m.name}/demo.py must define `async def seed_demo(ctx)`")
        found.append((int(getattr(mod, "ORDER", 100)), m.name, fn))
    return sorted(found, key=lambda t: (t[0], t[1]))


async def _admin_headers() -> dict:
    """Super Admin token minted directly (does not depend on the admin's current password)."""
    from app.core.config import settings
    from app.core.database import db
    from app.core.security import create_access_token
    admin = await db.users.find_one({"email": settings.SEED_ADMIN_EMAIL.lower()})
    if not admin:
        raise DemoSeedError("Super Admin missing — app.seed did not run?")
    token, _ = create_access_token(admin["_id"], extra={"tv": admin.get("token_version", 0)})
    return {"Authorization": f"Bearer {token}"}


async def _drain_background_tasks() -> None:
    """Event dispatch runs as fire-and-forget tasks; let them finish before the loop closes."""
    for _ in range(20):
        pending = [t for t in asyncio.all_tasks() if t is not asyncio.current_task() and not t.done()]
        if not pending:
            return
        await asyncio.wait(pending, timeout=5)


async def run(*, reset: bool = False, only: set[str] | None = None, app=None) -> dict[str, str]:
    """Seed demo data; returns the frontend-id -> backend-id map. Usable from tests (pass nothing)."""
    from httpx import ASGITransport, AsyncClient

    from app.core.config import settings
    from app.core.database import db, ensure_indexes, get_client
    from app.seed import seed

    if app is None:
        from app.main import app as fastapi_app
        app = fastapi_app
    if not DEMO_PASSWORD:
        raise DemoSeedError("DEMO_PASSWORD is not set in .env")
    if reset:
        if settings.APP_ENV.lower() in ("prod", "production"):
            raise DemoSeedError("--reset refused: APP_ENV is production")
        print(f"reset: dropping database '{settings.MONGO_DB}'", flush=True)
        for name in await get_client().list_database_names():
            if name in (settings.MONGO_DB, f"{settings.MONGO_DB}_platform") or name.startswith(f"{settings.MONGO_DB}__"):
                await get_client().drop_database(name)
    if not settings.SEED_ADMIN_PASSWORD and not await db.users.find_one({"email": settings.SEED_ADMIN_EMAIL.lower()}):
        settings.SEED_ADMIN_PASSWORD = DEMO_PASSWORD  # fresh DB without a configured password: use the demo one
    await seed()            # roles / group / Super Admin (closes the client; it reconnects lazily)
    await ensure_indexes()
    settings.RATE_LIMIT_ENABLED = False   # this process only: many logins in a few seconds

    ids = {d["_id"]: d["backend_id"] for d in await db[MAP_COLLECTION].find({}).to_list(None)}
    admin = await _admin_headers()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://demo-seed/api/v1",
                           headers=admin, timeout=120) as client:
        ctx = DemoContext(client=client, admin=admin, ids=ids)
        plugins = discover_plugins(only)
        print(f"demo: {len(plugins)} plug-in(s): {', '.join(f'{n}({o})' for o, n, _ in plugins) or '-'}", flush=True)
        for order, name, fn in plugins:
            ctx.plugin = name
            print(f"demo: running {name} (ORDER {order})", flush=True)
            await fn(ctx)
        ctx.plugin = ""
    await _drain_background_tasks()
    print(f"demo: done — {len(ctx.ids)} ids mapped in '{MAP_COLLECTION}'. Logins: admin, hr, hrexec, payroll, head, "
          f"doctor, nurse, tech, staff / {DEMO_PASSWORD}", flush=True)
    return dict(ctx.ids)


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="python -m app.seed_demo", description="Seed the hospital HRMS demo data.")
    ap.add_argument("--reset", action="store_true",
                    help="DROP the entire MONGO_DB database first (all data, not only demo data), then seed")
    ap.add_argument("--only", help="comma-separated module names whose demo.py should run (default: all)")
    args = ap.parse_args(argv)
    os.environ.setdefault("SCHEDULER_ENABLED", "false")
    only = {s.strip() for s in args.only.split(",") if s.strip()} if args.only else None

    async def _go():
        from app.core.database import close_client
        try:
            await run(reset=args.reset, only=only)
        finally:
            await close_client()
    try:
        asyncio.run(_go())
    except DemoSeedError as exc:
        print(f"demo seed FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
