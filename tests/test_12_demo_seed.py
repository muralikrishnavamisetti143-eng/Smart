"""Demo-data seeder (app.seed_demo + app/modules/core_hr/demo.py).

Run alone with its own DB:
  $env:MONGO_DB_TEST="hospital_hrms_demo_test"; .\\.venv\\Scripts\\python -m pytest tests/test_12_demo_seed.py -q
"""
from __future__ import annotations

from app.core.database import db
from app.seed_demo import DEMO_PASSWORD, run

USERS = {  # username -> (employee key or None, roles that must be present, landing page)
    "admin": ("emp_007", {"super_admin"}, "admin"),
    "hr": ("emp_001", {"hr_manager"}, "hr"),
    "hrexec": ("emp_010", {"hr_executive"}, "hr"),
    "payroll": ("emp_006", {"payroll_officer"}, "payroll"),
    "head": ("emp_004", {"department_head", "nurse"}, "manager"),
    "doctor": ("emp_003", {"doctor"}, "employee"),
    "nurse": ("emp_008", {"nurse"}, "employee"),
    "tech": ("emp_013", {"technician"}, "employee"),
    "staff": ("emp_014", {"employee"}, "employee"),
}


async def _login(client, username):
    r = await client.post("/auth/login", json={"email": username, "password": DEMO_PASSWORD})
    assert r.status_code == 200, f"{username}: {r.text}"
    assert r.json()["must_change_password"] is False
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


async def test_seed_and_counts(client):
    ids = await run(only={"core_hr"})   # core plug-in only: other modules add their own fences, separations, logins
    assert await db.facilities.count_documents({}) == 3
    assert {f["code"] for f in await db.facilities.find({}).to_list(None)} == {"CGH", "NWC", "WFC"}
    assert await db.geo_fences.count_documents({"type": "facility", "active": True}) == 3
    assert await db.departments.count_documents({}) == 15
    assert await db.designations.count_documents({}) == 15
    assert await db.grades.count_documents({}) == 8
    assert await db.employees.count_documents({}) == 30
    states = {}
    async for e in db.employees.find({}, {"lifecycle_state": 1}):
        states[e["lifecycle_state"]] = states.get(e["lifecycle_state"], 0) + 1
    assert states == {"confirmed": 26, "probation": 2, "on_notice": 1, "suspended": 1}
    for key, state in (("emp_015", "probation"), ("emp_025", "probation"), ("emp_022", "on_notice"), ("emp_030", "suspended")):
        assert (await db.employees.find_one({"_id": ids[key]}))["lifecycle_state"] == state
    e8 = await db.employees.find_one({"_id": ids["emp_008"]})
    assert e8["employee_code"] == "CGH-0008" and e8["employment"]["manager_id"] == ids["emp_004"]
    assert (await db.employees.find_one({"_id": ids["emp_020"]}))["employee_code"] == "NWC-0020"
    assert (await db.employees.find_one({"_id": ids["emp_002"]}))["employment"].get("manager_id") is None
    assert (await db.departments.find_one({"_id": ids["dep_icu"]}))["head_employee_id"] == ids["emp_004"]
    assert await db.users.count_documents({"username": {"$type": "string"}}) == 10   # 9 staff logins + finance
    assert await db.demo_seed_map.count_documents({"_id": {"$regex": "^(fac|dep|des|grd|emp|usr)_[a-z0-9]+$"}}) == 3 + 15 + 15 + 8 + 30 + 10
    assert await db.demo_seed_map.count_documents({"_id": {"$regex": ":geofence$"}}) == 3


async def test_logins_and_scopes(client):
    ids = {d["_id"]: d["backend_id"] for d in await db.demo_seed_map.find({}).to_list(None)}
    headers = {}
    for username, (emp_key, roles, home) in USERS.items():
        headers[username] = await _login(client, username)
        me = (await client.get("/auth/me", headers=headers[username])).json()
        assert roles <= set(me["roles"]), (username, me["roles"])
        assert me["home"] == home, (username, me["home"])
        assert me["employee"]["id"] == ids[emp_key]
    assert (await client.get("/employees", headers=headers["hr"], params={"page_size": 50})).json()["total"] == 30
    icu = (await client.get("/employees", headers=headers["head"], params={"page_size": 50})).json()
    assert icu["total"] == 7 and {e["employment"]["department_id"] for e in icu["items"]} == {ids["dep_icu"]}
    own = (await client.get("/employees", headers=headers["nurse"], params={"page_size": 50})).json()
    assert [e["id"] for e in own["items"]] == [ids["emp_008"]]
    # admin still logs in by email
    await _login(client, "admin@hospital.local")


async def test_rerun_is_idempotent(client):
    before = await db.employees.count_documents({})
    await run(only={"core_hr"})
    assert await db.employees.count_documents({}) == before == 30
    assert await db.departments.count_documents({}) == 15
    assert await db.users.count_documents({}) == 31   # one login per employee (admin linked to emp_007) + finance
    await _login(client, "nurse")
