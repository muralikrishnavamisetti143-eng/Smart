"""Reusable builders for tests (org structure, employees, activated users)."""
from __future__ import annotations

import itertools

_n = itertools.count(1)


async def ok(resp, status: int = 200) -> dict:
    assert resp.status_code == status, f"{resp.status_code}: {resp.text}"
    return resp.json() if resp.content else {}


async def make_org(client, admin) -> dict:
    """Facility KMH (+ holiday calendar placeholder), ICU dept, nurse + doctor + admin designations, one grade."""
    r = await client.get("/admin/facilities", headers=admin, params={"q": "KMH"})
    items = r.json()["items"]
    fac = items[0] if items else await ok(await client.post("/admin/facilities", headers=admin, json={
        "name": "KMH Main", "code": "KMH", "address": {"line1": "1 Main Rd", "city": "Bengaluru"}}), 201)
    async def get_or_make(path, code, body):
        lst = (await client.get(path, headers=admin, params={"page_size": 200})).json()["items"]
        found = [x for x in lst if x["code"] == code]
        return found[0] if found else await ok(await client.post(path, headers=admin, json=body), 201)
    icu = await get_or_make("/org/departments", "ICU", {"name": "ICU", "code": "ICU", "facility_id": fac["id"], "type": "icu", "bed_count": 12})
    adm = await get_or_make("/org/departments", "ADM", {"name": "Administration", "code": "ADM", "facility_id": fac["id"], "type": "admin"})
    nurse = await get_or_make("/org/designations", "SN", {"name": "Staff Nurse", "code": "SN", "category": "nurse",
                                                          "is_clinical": True, "default_role_code": "nurse", "skills": ["icu"]})
    clerk = await get_or_make("/org/designations", "CLK", {"name": "Clerk", "code": "CLK", "category": "admin"})
    head = await get_or_make("/org/designations", "HOD", {"name": "Head of Department", "code": "HOD", "category": "doctor",
                                                          "default_role_code": "department_head"})
    grade = await get_or_make("/org/grades", "B2", {"name": "Band B2", "code": "B2", "rank": 2, "band": "B2"})
    return {"facility": fac, "icu": icu, "adm": adm, "nurse": nurse, "clerk": clerk, "head": head, "grade": grade}


def employee_body(org: dict, *, designation: str = "clerk", dept: str = "icu", manager_id: str | None = None,
                  national_id: str | None = None, first_name: str | None = None) -> dict:
    i = next(_n)
    return {
        "identity": {"first_name": first_name or f"Test{i}", "last_name": "User", "dob": f"199{i % 10}-0{(i % 9) + 1}-15",
                     "gender": "female", "national_id": national_id or f"NID{i:08d}X"},
        "contact": {"personal_phone": f"98{i:08d}", "official_email": f"user{i}.{first_name or 't'}@kmhospital.in".lower(),
                    "emergency": [{"name": "Kin", "phone": "9000000000"}]},
        "employment": {"facility_id": org["facility"]["id"], "department_id": org[dept]["id"],
                       "designation_id": org[designation]["id"], "grade_id": org["grade"]["id"], "type": "permanent",
                       "doj": "2026-01-05", "manager_id": manager_id},
    }


async def make_active_employee(client, admin, org, **kw) -> dict:
    emp = await ok(await client.post("/employees", headers=admin, json=employee_body(org, **kw)), 201)
    return await ok(await client.post(f"/employees/{emp['id']}/activate", headers=admin))


async def login_as(client, employee_id: str, password: str = "Passw0rd!x") -> dict:
    """Set a known password for an employee's login and return auth headers."""
    from app.core.database import db
    from app.core.security import hash_password
    from tests.conftest import login
    user = await db.users.find_one({"employee_id": employee_id})
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"password_hash": hash_password(password), "must_change_password": False}})
    return await login(client, user["email"], password)


async def head_of(client, admin, org) -> dict:
    """The (cached) department head employee used as manager in tests."""
    from app.core.database import db
    dept = await db.departments.find_one({"_id": org["icu"]["id"]})
    if dept.get("head_employee_id"):
        return await db.employees.find_one({"_id": dept["head_employee_id"]})
    head = await make_active_employee(client, admin, org, designation="head", first_name="Head")
    await client.patch(f"/org/departments/{org['icu']['id']}", headers=admin, json={"head_employee_id": head["id"]})
    return await db.employees.find_one({"_id": head["id"]})
