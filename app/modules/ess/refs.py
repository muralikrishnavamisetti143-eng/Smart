"""Display references shared by the ESS-family modules (helpdesk, separation, engagement, approvals inbox).

The web portal shows people as a light reference: {id, employee_code, name, department, designation}. Names of
departments / designations are resolved here so list screens never need extra round trips. Only directory-level
fields leave this helper (no contact details, no identifiers).
"""
from __future__ import annotations

from app.core.database import db


def _name(e: dict) -> str:
    i = e.get("identity") or {}
    return " ".join(x for x in (i.get("first_name"), i.get("last_name")) if x)


async def _org_names(dept_ids: set, desig_ids: set) -> tuple[dict, dict]:
    depts = {d["_id"]: d.get("name") for d in await db.departments.find({"_id": {"$in": list(dept_ids)}}, {"name": 1}).to_list(None)} \
        if dept_ids else {}
    desigs = {d["_id"]: d.get("name") for d in await db.designations.find({"_id": {"$in": list(desig_ids)}}, {"name": 1}).to_list(None)} \
        if desig_ids else {}
    return depts, desigs


async def employee_refs(employee_ids) -> dict[str, dict]:
    """employee id -> {id, employee_code, name, department, designation, department_id, facility_id}."""
    ids = [i for i in set(employee_ids or []) if i]
    if not ids:
        return {}
    emps = await db.employees.find({"_id": {"$in": ids}}, {"employee_code": 1, "identity": 1, "employment": 1}).to_list(None)
    depts, desigs = await _org_names({(e.get("employment") or {}).get("department_id") for e in emps} - {None},
                                     {(e.get("employment") or {}).get("designation_id") for e in emps} - {None})
    res = {}
    for e in emps:
        emp = e.get("employment") or {}
        res[e["_id"]] = {"id": e["_id"], "employee_code": e.get("employee_code") or "", "name": _name(e),
                         "department": depts.get(emp.get("department_id")),
                         "designation": desigs.get(emp.get("designation_id")),
                         "department_id": emp.get("department_id"), "facility_id": emp.get("facility_id"),
                         "photo_url": None}
    return res


async def user_refs(user_ids) -> dict[str, dict]:
    """user id -> employee reference whose `id` is the USER id (used where the backend stores user ids, e.g.
    ticket assignees / clearance owners), plus `employee_id`. Users without an employee get their email name."""
    ids = [i for i in set(user_ids or []) if i]
    if not ids:
        return {}
    users = await db.users.find({"_id": {"$in": ids}}, {"employee_id": 1, "email": 1, "username": 1}).to_list(None)
    emps = await employee_refs([u.get("employee_id") for u in users])
    res = {}
    for u in users:
        e = emps.get(u.get("employee_id"))
        fallback = (u.get("username") or (u.get("email") or "").split("@")[0] or "User")
        res[u["_id"]] = {**(e or {"employee_code": "", "department": None, "designation": None, "photo_url": None}),
                         "id": u["_id"], "employee_id": u.get("employee_id"),
                         "name": (e or {}).get("name") or fallback.title()}
    return res


async def users_for_employees(employee_ids) -> dict[str, str]:
    """employee id -> active user id."""
    ids = [i for i in set(employee_ids or []) if i]
    users = await db.users.find({"employee_id": {"$in": ids}, "status": "active"}, {"employee_id": 1}).to_list(None) if ids else []
    return {u["employee_id"]: u["_id"] for u in users}
