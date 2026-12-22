"""Read-model helpers for the attendance screens (shift labels, event views, regularisation enrichment).

Pure read helpers: no writes, no business rules. Used by router.py and router_views.py.
"""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.rbac import Principal
from app.core.utils import org_tz, out
from app.modules.core_hr.service import employee_brief

# event fields safe for list/detail views (never raw coordinates)
EVENT_VIEW_FIELDS = ("_id", "employee_id", "work_date", "timestamp", "direction", "source", "mode", "inside_fence",
                     "validation", "flags", "review_status", "review_reason", "reviewed_at", "fence_id", "accuracy_m",
                     "distance_m", "device_id", "client_punch_id", "mock_flag", "auto", "auto_reason",
                     "geo_policy_id", "geo_policy_version")
REASON_FLAGS = ("OUTSIDE_GEOFENCE", "LOW_ACCURACY", "CLOCK_SKEW", "WEB_NO_LOCATION", "MOCK_LOCATION", "AUTO_PUNCH_OUT")


def _hm(t: dt.datetime | None) -> str:
    return t.astimezone(org_tz()).strftime("%H:%M") if t else ""


async def shift_names() -> dict[str, str]:
    return {s["code"]: s.get("name") or s["code"] for s in await db.shifts.find({}, {"code": 1, "name": 1}).to_list(None)}


def shift_info(a: dict | None, names: dict[str, str]) -> dict | None:
    """Roster assignment -> {code, name, start, end, crosses_midnight} in org-local HH:mm."""
    if not a or a.get("type") not in (None, "shift") or not a.get("start_at"):
        return None
    start, end = a["start_at"], a.get("end_at")
    code = a.get("shift_code") or ""
    crosses = bool(end and start.astimezone(org_tz()).date() != end.astimezone(org_tz()).date())
    return {"code": code, "name": names.get(code, code), "start": _hm(start), "end": _hm(end), "crosses_midnight": crosses}


async def shifts_for(employee_ids: list[str], date_from: str, date_to: str) -> dict[tuple[str, str], dict]:
    """(employee_id, date) -> shift info for assigned shift rows in the range."""
    rows = await db.roster_assignments.find({"employee_id": {"$in": employee_ids}, "date": {"$gte": date_from, "$lte": date_to},
                                             "status": "assigned", "type": "shift"}).to_list(None)
    names = await shift_names()
    return {(r["employee_id"], r["date"]): shift_info(r, names) for r in rows}


def event_view(e: dict, fence_names: dict[str, str] | None = None) -> dict:
    d = {k: e.get(k) for k in EVENT_VIEW_FIELDS}
    d["id"] = d.pop("_id")
    d["reason_code"] = next((f for f in (e.get("flags") or []) if f in REASON_FLAGS), None)
    if fence_names is not None:
        d["fence_name"] = fence_names.get(e.get("fence_id") or "")
    return d


async def fence_names(events: list[dict]) -> dict[str, str]:
    ids = list({e["fence_id"] for e in events if e.get("fence_id")})
    if not ids:
        return {}
    return {f["_id"]: f["name"] for f in await db.geo_fences.find({"_id": {"$in": ids}}, {"name": 1}).to_list(None)}


async def events_view(events: list[dict]) -> list[dict]:
    names = await fence_names(events)
    return [event_view(e, names) for e in events]


async def briefs(employee_ids: list[str]) -> dict[str, dict]:
    """employee_brief + id (for EmployeeRef mapping on the frontend)."""
    b = await employee_brief([i for i in employee_ids if i])
    return {k: {"id": k, **v} for k, v in b.items()}


async def user_briefs(user_ids: list[str]) -> dict[str, dict]:
    """user id -> employee brief (or {name: email} for users without an employee record)."""
    ids = list({u for u in user_ids if u})
    if not ids:
        return {}
    users = await db.users.find({"_id": {"$in": ids}}, {"employee_id": 1, "email": 1, "username": 1}).to_list(None)
    emp = await briefs([u["employee_id"] for u in users if u.get("employee_id")])
    res = {}
    for u in users:
        res[u["_id"]] = emp.get(u.get("employee_id") or "") or {"id": None, "name": u.get("username") or u.get("email"),
                                                                 "employee_code": None}
    return res


async def period_open_items(start: str, end: str, facility_id: str | None) -> dict:
    """Open items in a date range (optionally one facility): pending regularisations / flagged punches, missing punches."""
    rng = {"work_date": {"$gte": start, "$lte": end}}
    fac = {"facility_id": facility_id} if facility_id else {}
    reg_filter: dict = {**rng, "status": "pending"}
    if facility_id:
        reg_filter["employee_id"] = {"$in": await db.employees.distinct("_id", {"employment.facility_id": facility_id})}
    return {
        "pending_regularizations": await db.regularizations.count_documents(reg_filter),
        "pending_flagged": await db.attendance_events.count_documents({**rng, **fac, "validation": "flagged", "review_status": "pending"}),
        "missing_punches": await db.attendance_daily.count_documents({**rng, **fac, "exceptions": "MISSING_CHECKOUT"}),
    }


async def regularization_views(regs: list[dict], p: Principal) -> list[dict]:
    """Attach employee / approver / decision info and whether the caller may decide."""
    from app.modules.attendance.service import period_locked
    insts = {i["_id"]: i for i in await db.workflow_instances.find(
        {"_id": {"$in": [r.get("workflow_instance_id") for r in regs if r.get("workflow_instance_id")]}}).to_list(None)}
    users: set[str] = set()
    for r in regs:
        users.update([r.get("raised_by"), r.get("decided_by"), r.get("cancelled_by")])
        inst = insts.get(r.get("workflow_instance_id"))
        if inst:
            users.update(inst.get("pending_approver_ids") or [])
    ub = await user_briefs([u for u in users if u])
    eb = await briefs([r["employee_id"] for r in regs])
    emp_users = {u["employee_id"]: u["_id"] for u in await db.users.find(
        {"employee_id": {"$in": [r["employee_id"] for r in regs]}}, {"employee_id": 1}).to_list(None)}
    res = []
    for r in regs:
        o = out(r)
        inst = insts.get(r.get("workflow_instance_id")) or {}
        pending = inst.get("pending_approver_ids") or []
        decided = [s for s in inst.get("steps", []) if s.get("decision")]
        emp = eb.get(r["employee_id"])
        o["employee"] = emp
        o["requested_in"] = r.get("in_at")
        o["requested_out"] = r.get("out_at")
        o["approver"] = ub.get(pending[0]) if pending else (ub.get(r.get("decided_by")) if r.get("decided_by") else None)
        o["decided_by_ref"] = ub.get(r.get("decided_by")) if r.get("decided_by") else None
        o["decision_reason"] = r.get("cancel_reason") or (decided[-1].get("comment") if decided else None)
        o["raised_by_ref"] = ub.get(r.get("raised_by"))
        o["on_behalf"] = bool(r.get("raised_by") and emp_users.get(r["employee_id"]) != r.get("raised_by"))
        o["can_decide"] = bool(r.get("status") == "pending" and r["employee_id"] != p.employee_id
                               and (p.user_id in pending or p.is_super) and p.has("attendance.regularize.approve"))
        o["period_locked"] = await period_locked(r["work_date"], (emp or {}).get("facility_id"))
        res.append(o)
    return res
