"""Test harness: runs the app in-process against a throwaway database `<MONGO_DB>_test`."""
from __future__ import annotations

import os

os.environ["MONGO_DB"] = os.environ.get("MONGO_DB_TEST", "hospital_hrms_test")
os.environ["SCHEDULER_ENABLED"] = "false"
os.environ.setdefault("RATE_LIMIT_ENABLED", "false")  # rate-limit tests set it back explicitly

import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402

from app.core.database import close_client, ensure_indexes, get_client  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.main import app  # noqa: E402
from app.seed import seed  # noqa: E402

ADMIN = {"email": "admin@hospital.local", "password": "ChangeMe@123"}


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def client():
    """Fresh database per test module, so suites are independent in any order."""
    assert settings.MONGO_DB.endswith("_test"), "refusing to run tests against a non-test database"
    for name in await get_client().list_database_names():   # main, platform and every company database of this run
        if name == settings.MONGO_DB or name.startswith((settings.MONGO_DB + "_platform", settings.MONGO_DB + "__")):
            await get_client().drop_database(name)
    os.environ.setdefault("SEED_ADMIN_PASSWORD", ADMIN["password"])
    await seed()
    await ensure_indexes()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1") as c:
        yield c
    await close_client()


async def login(client: AsyncClient, email: str, password: str) -> dict:
    r = await client.post("/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def admin(client):
    return await login(client, ADMIN["email"], ADMIN["password"])


def pytest_collection_modifyitems(items):
    marker = pytest.mark.asyncio(loop_scope="session")
    for item in items:
        item.add_marker(marker)
