"""Default shift of each employee, used on days without a roster assignment.

An employee either works one fixed shift (a normal or flexible shift) every working day, or follows
a rotation pattern from a start date (e.g. one week morning, one week night). A roster assignment for a
day always wins; without either, the company default shift from `attendance.rules.default_shift_code`
applies (if set).
"""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal
from app.core.utils import new_id, parse_date, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES as EMPLOYED
from app.modules.core_hr.service import full_name
from app.modules.shifts import engine
from app.shared import policy
from app.shared.audit import audit

router = APIRouter(tags=["Shifts & Roster"])
MANAGE = "shift.configure"

register_indexes("employee_shifts", [IndexModel([("employee_id", ASCENDING)], unique=True),
                                     IndexModel([("shift_code", ASCENDING)]), IndexModel([("rotation_id", ASCENDING)])])


# ---- resolution (used by attendance) -------------------------------------------------------------
async def _shift_on(code: str, emp: dict, date: str) -> dict | None:
    try:
        return await engine.get_shift(code, emp.get("employment", {}).get("facility_id"), date)
    except BusinessRuleError:
        return None


async def default_for(emp: dict, date: str) -> tuple[str | None, dict | None]:
    """('shift', shift) for a fixed/company shift, ('rotation', shift) or ('off', None) from a rotation,
    or (None, None), for an employee on a day with no roster entry."""
    row = await db.employee_shifts.find_one({"employee_id": emp["_id"]})
    if row and row.get("mode") == "rotational":
        pattern = await db.rotation_patterns.find_one({"_id": row.get("rotation_id"), "active": True})
        start = row.get("rotation_start")
        if pattern and start and date >= start:
            days = (parse_date(date) - parse_date(start)).days
            step = 7 if pattern.get("unit") == "week" else 1
            seq = pattern["sequence"]
            code = seq[(days // step) % len(seq)]
            if code == "OFF":
                return "off", None
            shift = await _shift_on(code, emp, date)
            return ("rotation", shift) if shift else (None, None)
    code = (row or {}).get("shift_code") if (row or {}).get("mode") == "fixed" else None
    if not code:
        code = (await policy.value("attendance.rules", employee=emp)).get("default_shift_code")
    if not code:
        return None, None
    shift = await _shift_on(code, emp, date)
    return ("shift", shift) if shift else (None, None)


def virtual_assignment(shift: dict, date: str) -> dict:
    """The parts of a roster assignment attendance needs, built from a shift definition."""
    wins = engine.shift_windows(shift, date)
    return {"type": "shift", "shift_code": shift["code"], "shift_id": shift["_id"],
            "start_at": wins[0][0].astimezone(dt.timezone.utc), "end_at": wins[-1][1].astimezone(dt.timezone.utc),
            "minutes": engine.window_minutes(wins) - int(shift.get("break_minutes", 0)), "virtual": True}


# ---- API ------------------------------------------------------------------------------------------
class AssignIn(BaseModel):
    employee_ids: list[str] = Field(..., min_length=1, max_length=1000)
    mode: str = Field(..., pattern="^(fixed|rotational|none)$", description="none removes the default shift")
    shift_code: str | None = None
    rotation_id: str | None = None
    rotation_start: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")


@router.get("/shift-assignments", summary="Employees with their default shift or rotation")
async def list_assignments(q: str | None = None, shift_code: str | None = None, rotation_id: str | None = None,
                           _: Principal = Depends(require(MANAGE))):
    filt: dict = {"lifecycle_state": {"$in": list(EMPLOYED)}}
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        filt["$or"] = [{"employee_code": rx}, {"identity.first_name": rx}, {"identity.last_name": rx}]
    rows = {r["employee_id"]: r for r in await db.employee_shifts.find({}).to_list(None)}
    if shift_code or rotation_id:
        keep = [e for e, r in rows.items() if (shift_code and r.get("shift_code") == shift_code and r.get("mode") == "fixed")
                or (rotation_id and r.get("rotation_id") == rotation_id and r.get("mode") == "rotational")]
        filt["_id"] = {"$in": keep}
    emps = await db.employees.find(filt, {"employee_code": 1, "identity": 1, "employment": 1}).sort("employee_code", 1).limit(1000).to_list(None)
    rotations = {r["_id"]: r["name"] for r in await db.rotation_patterns.find({}, {"name": 1}).to_list(None)}
    out = []
    for e in emps:
        r = rows.get(e["_id"]) or {}
        out.append({"employee_id": e["_id"], "employee_code": e.get("employee_code"), "name": full_name(e),
                    "department_id": e.get("employment", {}).get("department_id"),
                    "mode": r.get("mode") or "none", "shift_code": r.get("shift_code"), "rotation_id": r.get("rotation_id"),
                    "rotation_name": rotations.get(r.get("rotation_id")), "rotation_start": r.get("rotation_start")})
    return out


@router.put("/shift-assignments", summary="Give employees a fixed shift or a rotation (or remove it)")
async def assign(body: AssignIn, request: Request, p: Principal = Depends(require(MANAGE))):
    if body.mode == "fixed":
        if not body.shift_code or not await db.shifts.find_one({"code": body.shift_code, "active": True}):
            raise BusinessRuleError("Choose an active shift", code="VALIDATION_ERROR")
        data = {"mode": "fixed", "shift_code": body.shift_code, "rotation_id": None, "rotation_start": None}
    elif body.mode == "rotational":
        if not body.rotation_id or not body.rotation_start:
            raise BusinessRuleError("Choose a rotation and the date it starts", code="VALIDATION_ERROR")
        await get_or_404(db.rotation_patterns, body.rotation_id, "Rotation pattern", {"active": True})
        data = {"mode": "rotational", "shift_code": None, "rotation_id": body.rotation_id, "rotation_start": body.rotation_start}
    else:
        res = await db.employee_shifts.delete_many({"employee_id": {"$in": body.employee_ids}})
        await audit("shift.assignment.remove", "employee_shift", None, actor_id=p.user_id,
                    after={"employee_ids": body.employee_ids}, ip=client_ip(request))
        return {"updated": res.deleted_count}
    found = await db.employees.count_documents({"_id": {"$in": body.employee_ids}})
    if found != len(set(body.employee_ids)):
        raise BusinessRuleError("Some employees were not found", code="VALIDATION_ERROR")
    for eid in set(body.employee_ids):
        await db.employee_shifts.update_one({"employee_id": eid},
                                            {"$set": {**data, "updated_by": p.user_id, "updated_at": utcnow()},
                                             "$setOnInsert": {"_id": new_id()}}, upsert=True)
    await audit("shift.assignment.set", "employee_shift", None, actor_id=p.user_id,
                after={"employee_ids": body.employee_ids, **data}, ip=client_ip(request))
    return {"updated": len(set(body.employee_ids))}
