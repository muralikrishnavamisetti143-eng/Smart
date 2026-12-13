"""Module 3 — Attendance screens: read models (today, day detail, team grid, exceptions, periods, work-mode
assignments) and the remaining writes the UI needs (fence edit, period unlock, bulk work-mode assignment)."""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import org_tz, out, parse_date, today_local, utcnow
from app.modules.attendance import service as svc
from app.modules.attendance import views
from app.modules.attendance.router import FENCE_EXTRA, WorkModeAssignIn, assign_work_mode_for, fence_geometry
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(prefix="/attendance", tags=["Attendance & Geo-fencing"])
wm_router = APIRouter(prefix="/work-modes", tags=["Attendance & Geo-fencing"])

EMPLOYED = ["probation", "confirmed", "on_notice", "suspended"]
MAX_GRID_DAYS = 62


def _emp_scope(p: Principal, perm: str) -> dict:
    return p.filter(perm, emp="_id", dept="employment.department_id", fac="employment.facility_id")


def _name_filter(q: str | None) -> dict:
    if not q:
        return {}
    rx = {"$regex": re.escape(q.strip()), "$options": "i"}
    return {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]}


def _dates(start: str, end: str) -> list[str]:
    d, last, out_ = parse_date(start), parse_date(end), []
    while d <= last:
        out_.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out_


def _local_day_bounds(date: str) -> tuple[dt.datetime, dt.datetime]:
    start = dt.datetime.combine(parse_date(date), dt.time(), org_tz())
    return start, start + dt.timedelta(days=1)


async def _fences_for_mode(emp: dict, wm: dict, effective_mode: str, date: str) -> list[dict]:
    if effective_mode == "office":
        fs = await svc.fences_for("facility", facility_id=emp["employment"].get("facility_id"), date=date)
    elif effective_mode == "work_from_home":
        fs = await svc.fences_for("ids", ids=[wm["home_fence_id"]] if wm.get("home_fence_id") else [], date=date)
    elif effective_mode == "field":
        fs = await svc.fences_for("ids", ids=wm.get("zone_fence_ids") or [], date=date)
    else:
        fs = []
    return [{"id": f["_id"], "name": f["name"], "type": f["type"], "center": f.get("center"), "radius_m": f.get("radius_m")} for f in fs]


async def _daily_with_shift(emp_id: str, date: str, *, derive: bool) -> dict | None:
    daily = await db.attendance_daily.find_one({"employee_id": emp_id, "work_date": date})
    if not daily and derive and date <= today_local().isoformat():
        await svc.recompute_daily(emp_id, date)  # idempotent derivation (same as the nightly job)
        daily = await db.attendance_daily.find_one({"employee_id": emp_id, "work_date": date})
    if not daily:
        return None
    shifts = await views.shifts_for([emp_id], date, date)
    return {**out(daily), "shift": shifts.get((emp_id, date))}


# ---- self service ----------------------------------------------------------------------------------
@router.get("/me/today", summary="Today's shift, work mode, fences, record and punches for the web/mobile punch screen")
async def my_today(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise Forbidden("Only employees have attendance", code="FORBIDDEN")
    emp = await get_or_404(db.employees, p.employee_id, "Employee")
    work_date, assignment = await svc.resolve_work_date(emp["_id"], utcnow())
    if not assignment:
        assignment = await db.roster_assignments.find_one({"employee_id": emp["_id"], "date": work_date, "status": "assigned", "type": "shift"})
    wm = await svc.work_mode_for(emp["_id"], work_date)
    mode = wm.get("mode", "office")
    pol = await svc.mode_policy(mode)
    today_rule, effective = None, mode
    if mode == "hybrid":
        office_days = (wm.get("schedule") or {}).get("office_days", [0, 1, 2, 3, 4])
        is_office = parse_date(work_date).weekday() in office_days or bool(assignment)
        today_rule, effective = ("office", "office") if is_office else ("home", "work_from_home")
    events = await db.attendance_events.find({"employee_id": emp["_id"], "work_date": work_date}).sort("timestamp", 1).to_list(None)
    counted = [e for e in events if e["validation"] in ("accepted", "flagged") and e.get("review_status") != "rejected"]
    rules = await policy.value("attendance.rules", employee=emp)
    names = await views.shift_names()
    return {
        "work_date": work_date,
        "employee": (await views.briefs([emp["_id"]])).get(emp["_id"]),
        "shift": views.shift_info(assignment, names),
        "work_mode": {"mode": mode, "effective_from": wm.get("effective_from"), "is_default": "_id" not in wm,
                      "today_rule": today_rule, "allowed_sources": pol["allowed_sources"]},
        "record": await _daily_with_shift(emp["_id"], work_date, derive=False),
        "events": await views.events_view(events),
        "next_direction": "out" if counted and counted[-1]["direction"] == "in" else "in",
        "period_locked": await svc.period_locked(work_date, emp["employment"].get("facility_id")),
        "accuracy_threshold_m": float(rules.get("max_gps_accuracy_m", 100)),
        "fences": await _fences_for_mode(emp, wm, effective, work_date),
    }


@router.get("/days/{employee_id}/{date}", summary="One employee-day: derived record, punches (no coordinates), regularisations")
async def day_detail(employee_id: str, date: str, p: Principal = Depends(get_principal)):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise BusinessRuleError("date must be YYYY-MM-DD", code="VALIDATION_ERROR")
    emp_id = p.employee_id if employee_id == "me" else employee_id
    emp = await get_or_404(db.employees, emp_id or "", "Employee")
    if emp_id != p.employee_id:
        p.ensure_access("attendance.view", employee_id=emp_id, department_id=emp["employment"].get("department_id"),
                        facility_id=emp["employment"].get("facility_id"))
    derive = emp.get("lifecycle_state") in EMPLOYED and emp["employment"].get("doj", "9999") <= date
    events = await db.attendance_events.find({"employee_id": emp_id, "work_date": date}).sort("timestamp", 1).to_list(None)
    regs = await db.regularizations.find({"employee_id": emp_id, "work_date": date}).sort("created_at", -1).to_list(None)
    days = int((await policy.value("attendance.rules", employee=emp)).get("event_retention_days", 3650))
    return {
        "employee": (await views.briefs([emp_id])).get(emp_id),
        "record": await _daily_with_shift(emp_id, date, derive=derive),
        "events": await views.events_view(events),
        "regularizations": await views.regularization_views(regs, p),
        "location_masked": True,
        "events_retained": parse_date(date) >= today_local() - dt.timedelta(days=days),
    }


# ---- team grid -------------------------------------------------------------------------------------
@router.get("/team/grid", summary="Employees x days grid of daily statuses (scoped, paginated by employee)")
async def team_grid(date_from: str, date_to: str, department_id: str | None = None, facility_id: str | None = None,
                    q: str | None = None, status: str | None = None, params: PageParams = Depends(page_params),
                    p: Principal = Depends(require("attendance.view"))):
    dates = _dates(date_from, date_to)
    if not dates or len(dates) > MAX_GRID_DAYS:
        raise BusinessRuleError(f"Choose a range of 1-{MAX_GRID_DAYS} days", code="VALIDATION_ERROR")
    conds: list[dict] = [_emp_scope(p, "attendance.view"), {"lifecycle_state": {"$in": EMPLOYED}}]
    if department_id:
        conds.append({"employment.department_id": department_id})
    if facility_id:
        conds.append({"employment.facility_id": facility_id})
    if q:
        conds.append(_name_filter(q))
    if status:
        conds.append({"_id": {"$in": await db.attendance_daily.distinct(
            "employee_id", {"work_date": {"$gte": date_from, "$lte": date_to}, "status": status})}})
    filt = {"$and": conds}
    total = await db.employees.count_documents(filt)
    emps = await db.employees.find(filt, {"_id": 1}).sort("employee_code", 1).skip(params.skip).limit(params.page_size).to_list(None)
    ids = [e["_id"] for e in emps]
    names = await views.briefs(ids)
    dailies = await db.attendance_daily.find({"employee_id": {"$in": ids}, "work_date": {"$gte": date_from, "$lte": date_to}}).to_list(None)
    grid: dict[str, dict] = {i: {} for i in ids}
    for d in dailies:
        grid[d["employee_id"]][d["work_date"]] = {"status": d["status"], "first_in": d.get("first_in"), "last_out": d.get("last_out"),
                                                  "exceptions": d.get("exceptions", []), "source": d.get("source"),
                                                  "ot_minutes": d.get("ot_approved_minutes", 0)}
    rows = [{"employee": names.get(i), "days": grid[i]} for i in ids]
    return {"from": date_from, "to": date_to, "dates": dates, "rows": rows, "total": total, "page": params.page,
            "page_size": params.page_size}


# ---- attendance per work-mode policy ---------------------------------------------------------------
@router.get("/policy-summary", summary="Employees on one work mode with their attendance totals for a period (scoped)")
async def policy_summary(mode: str, date_from: str, date_to: str, department_id: str | None = None, q: str | None = None,
                         params: PageParams = Depends(page_params), p: Principal = Depends(require("attendance.view"))):
    if mode not in svc.WORK_MODES:
        raise BusinessRuleError(f"mode must be one of {svc.WORK_MODES}", code="VALIDATION_ERROR")
    dates = _dates(date_from, date_to)
    if not dates or len(dates) > MAX_GRID_DAYS:
        raise BusinessRuleError(f"Choose a range of 1-{MAX_GRID_DAYS} days", code="VALIDATION_ERROR")
    conds: list[dict] = [_emp_scope(p, "attendance.view"), {"lifecycle_state": {"$in": EMPLOYED}}]
    if department_id:
        conds.append({"employment.department_id": department_id})
    if q:
        conds.append(_name_filter(q))
    ids = [e["_id"] for e in await db.employees.find({"$and": conds}, {"_id": 1}).sort("employee_code", 1).to_list(None)]
    # The mode in force at the end of the period decides which policy an employee is listed under.
    current = {i: "office" for i in ids}
    async for r in db.employee_work_mode.find({"employee_id": {"$in": ids}, "effective_from": {"$lte": date_to}}).sort([("effective_from", 1), ("created_at", 1)]):
        current[r["employee_id"]] = r["mode"]
    on_mode = [i for i in ids if current[i] == mode]
    page = on_mode[params.skip: params.skip + params.page_size]
    period = {"employee_id": {"$in": page}, "work_date": {"$gte": date_from, "$lte": date_to}}
    totals: dict[str, dict] = {i: {"records": 0, "present_days": 0.0, "worked_minutes": 0, "absent_days": 0} for i in page}
    async for d in db.attendance_daily.find(period, {"employee_id": 1, "status": 1, "present_units": 1, "worked_minutes": 1}):
        r = totals[d["employee_id"]]
        r["records"] += 1
        r["present_days"] += d.get("present_units") or 0
        r["worked_minutes"] += d.get("worked_minutes") or 0
        r["absent_days"] += d["status"] == "absent"
    outside: dict[str, set[str]] = {i: set() for i in page}
    async for e in db.attendance_events.find({**period, "flags": "OUTSIDE_GEOFENCE"}, {"employee_id": 1, "work_date": 1}):
        outside[e["employee_id"]].add(e["work_date"])
    kinds = {"office": ["facility"], "hybrid": ["facility", "home"], "work_from_home": ["home"], "field": ["zone"], "anywhere": []}[mode]
    fences = await db.geo_fences.find({"type": {"$in": kinds}, "active": True}, {"name": 1, "type": 1, "employee_id": 1}).to_list(None)
    names = await views.briefs(page)
    return {"items": [{"employee": names.get(i), **totals[i], "out_of_location_days": len(outside[i])} for i in page],
            "total": len(on_mode), "page": params.page, "page_size": params.page_size,
            # Home locations are personal: only how many are registered, never whose.
            "geofences": [f["name"] for f in fences if f["type"] != "home"],
            "home_locations": sum(1 for f in fences if f["type"] == "home" and f.get("employee_id") in set(on_mode))}


# ---- exceptions ----------------------------------------------------------------------------------------
SEVERITY = {"no_show": "high", "mock_location": "high", "out_of_fence": "medium", "flagged_punch": "medium",
            "missing_punch": "medium", "late": "low", "low_accuracy": "low"}


@router.get("/exceptions", summary="Exceptions for a day: no-shows, late, missing punches, flagged / out-of-fence / mock attempts")
async def exceptions(date: str | None = None, type: str | None = None, department_id: str | None = None,
                     p: Principal = Depends(require("attendance.view"))):
    d = date or today_local().isoformat()
    now = utcnow()
    scope = p.filter("attendance.view")
    base = {"work_date": d, **({"department_id": department_id} if department_id else {})}
    items: list[dict] = []
    can_review = p.has("attendance.regularize.approve")

    def add(kind: str, emp_id: str, *, key: str, detail: str, ts=None, event_id=None, review=None):
        items.append({"id": f"{kind}:{key}", "type": kind, "severity": SEVERITY[kind], "employee_id": emp_id, "work_date": d,
                      "timestamp": ts, "detail": detail, "event_id": event_id, "review_status": review,
                      "can_review": bool(event_id and review == "pending" and can_review and emp_id != p.employee_id)})

    dailies = await db.attendance_daily.find({"$and": [base, scope]}).to_list(None)
    for r in dailies:
        if r["status"] == "absent":
            add("no_show", r["employee_id"], key=r["_id"], detail=f"Rostered {r.get('shift_code') or 'shift'} — no punch recorded")
        if r.get("late_minutes"):
            add("late", r["employee_id"], key=r["_id"], ts=r.get("first_in"), detail=f"Late by {r['late_minutes']} min")
        if "MISSING_CHECKOUT" in (r.get("exceptions") or []) and (d < today_local().isoformat()):
            add("missing_punch", r["employee_id"], key=r["_id"], ts=r.get("first_in"), detail="Checked in but no check-out")
    if d == today_local().isoformat():  # today: rostered staff 15+ min past start with no check-in
        seen = {r["employee_id"] for r in dailies if r.get("first_in")}
        af = {"date": d, "status": "assigned", "type": "shift", "start_at": {"$lte": now - dt.timedelta(minutes=15)},
              **({"department_id": department_id} if department_id else {})}
        for a in await db.roster_assignments.find({"$and": [af, scope]}).to_list(None):
            if a["employee_id"] in seen or any(i["type"] == "no_show" and i["employee_id"] == a["employee_id"] for i in items):
                continue
            if not await db.attendance_events.find_one({"employee_id": a["employee_id"], "work_date": d, "direction": "in"}):
                add("no_show", a["employee_id"], key=a["_id"], ts=a["start_at"], detail=f"{a.get('shift_code')} started — not checked in")
    for e in await db.attendance_events.find({"$and": [base, scope, {"validation": "flagged"}]}).sort("timestamp", 1).to_list(None):
        flags = e.get("flags") or []
        kind = "out_of_fence" if "OUTSIDE_GEOFENCE" in flags else "low_accuracy" if "LOW_ACCURACY" in flags else "flagged_punch"
        add(kind, e["employee_id"], key=e["_id"], ts=e["timestamp"], event_id=e["_id"], review=e.get("review_status"),
            detail=f"{e['direction'].upper()} via {e['source']}: {', '.join(flags) or 'flagged'}"
                   + (f" ({e['distance_m']:.0f} m from fence centre)" if e.get("distance_m") else ""))
    lo, hi = _local_day_bounds(d)
    rej_scope = {} if p.scope_of("attendance.view") == "all" else {
        "employee_id": {"$in": await db.employees.distinct("_id", _emp_scope(p, "attendance.view"))}}
    if department_id:
        rej_scope = {"employee_id": {"$in": await db.employees.distinct("_id", {"$and": [
            _emp_scope(p, "attendance.view"), {"employment.department_id": department_id}]})}}
    for r in await db.attendance_rejections.find({"timestamp": {"$gte": lo, "$lt": hi}, "code": {"$in": ["MOCK_LOCATION", "OUTSIDE_GEOFENCE"]},
                                                  **rej_scope}).to_list(None):
        kind = "mock_location" if r["code"] == "MOCK_LOCATION" else "out_of_fence"
        add(kind, r["employee_id"], key=r["_id"], ts=r["timestamp"], detail=f"Rejected {r.get('direction') or ''} attempt: {r['message']}")
    counts = {k: sum(1 for i in items if i["type"] == k) for k in SEVERITY}
    if type:
        items = [i for i in items if i["type"] == type]
    names = await views.briefs([i["employee_id"] for i in items])
    for i in items:
        i["employee"] = names.get(i["employee_id"])
    order = {"high": 0, "medium": 1, "low": 2}
    items.sort(key=lambda i: (order[i["severity"]], str(i["timestamp"] or "")))
    return {"date": d, "items": items, "counts": counts}


# ---- periods -------------------------------------------------------------------------------------------
def _month_bounds(period: str) -> tuple[dt.date, dt.date]:
    y, m = map(int, period.split("-"))
    start = dt.date(y, m, 1)
    return start, dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)


async def _period_row(period: str, facility_id: str | None, doc: dict | None, fac_names: dict[str, str],
                      users: dict[str, dict]) -> dict:
    start, end = _month_bounds(period)
    ef: dict = {"lifecycle_state": {"$in": [*EMPLOYED, "separated"]}, "employment.doj": {"$lte": end.isoformat()}}
    if facility_id:
        ef["employment.facility_id"] = facility_id
    stats = await views.period_open_items(start.isoformat(), end.isoformat(), facility_id)
    doc = doc or {}
    return {"id": doc.get("_id") or f"{period}:{facility_id or 'all'}", "period": period, "label": start.strftime("%B %Y"),
            "start_date": start.isoformat(), "end_date": end.isoformat(), "facility_scope": facility_id or "all",
            "facility_name": fac_names.get(facility_id or "", "All facilities") if facility_id else "All facilities",
            "status": doc.get("status", "open"), "locked_at": doc.get("locked_at"),
            "locked_by": users.get(doc.get("locked_by") or ""), "unlocked_at": doc.get("unlocked_at"),
            "unlock_reason": doc.get("unlock_reason"),
            "stats": {"employees": await db.employees.count_documents(ef), **stats}}


@router.get("/periods", summary="Attendance periods (last 6 months + current, plus facility-specific locks) with open items")
async def list_periods(months: int = 6, _p: Principal = Depends(require("attendance.view"))):
    first = today_local().replace(day=1)
    periods = []
    d = first
    for _ in range(max(1, min(months, 24)) + 1):
        periods.append(d.strftime("%Y-%m"))
        d = (d - dt.timedelta(days=1)).replace(day=1)
    docs = await db.attendance_periods.find({"period": {"$in": periods}}).to_list(None)
    by_key = {(x["period"], x.get("facility_id")): x for x in docs}
    fac_names = {f["_id"]: f["name"] for f in await db.facilities.find({}, {"name": 1}).to_list(None)}
    users = await views.user_briefs([x.get("locked_by") for x in docs])
    rows = []
    for per in periods:
        rows.append(await _period_row(per, None, by_key.get((per, None)), fac_names, users))
        for (pp, fid), doc in by_key.items():
            if pp == per and fid:
                rows.append(await _period_row(per, fid, doc, fac_names, users))
    return rows


class UnlockIn(BaseModel):
    facility_id: str | None = None
    reason: str = Field(..., min_length=5, max_length=500)


@router.post("/periods/{period}/unlock", summary="Re-open a locked period (audited; refused once payroll has locked it)")
async def unlock_period(period: str, body: UnlockIn, request: Request, p: Principal = Depends(require("attendance.lock"))):
    if not re.fullmatch(r"\d{4}-\d{2}", period):
        raise BusinessRuleError("period must be YYYY-MM", code="VALIDATION_ERROR")
    if body.facility_id:
        p.ensure_access("attendance.lock", facility_id=body.facility_id)
    doc = await db.attendance_periods.find_one({"period": period, "facility_id": body.facility_id, "status": "locked"})
    if not doc:
        raise BusinessRuleError("Period is not locked", code="PERIOD_NOT_LOCKED")
    if await db.period_locks.find_one({"module": "payroll", "period": period,
                                       "facility_id": {"$in": [body.facility_id, None]} if body.facility_id else {"$exists": True}}):
        raise BusinessRuleError("Payroll has already locked this period; record changes as adjustments in the next open period",
                                code="PAYROLL_LOCKED")
    start, end = _month_bounds(period)
    await db.attendance_periods.update_one({"_id": doc["_id"]}, {"$set": {
        "status": "open", "unlocked_at": utcnow(), "unlocked_by": p.user_id, "unlock_reason": body.reason}})
    lock_filter: dict = {"work_date": {"$gte": start.isoformat(), "$lte": end.isoformat()}}
    if body.facility_id:
        lock_filter["facility_id"] = body.facility_id
    await db.attendance_daily.update_many(lock_filter, {"$set": {"locked": False}})
    await db.period_locks.delete_many({"module": "attendance", "period": period, "facility_id": body.facility_id})
    await audit("attendance.period.unlock", "attendance_period", period, actor_id=p.user_id,
                before={"status": "locked"}, after={"status": "open", "facility_id": body.facility_id, "reason": body.reason},
                ip=client_ip(request))
    await publish("attendance.period.unlocked", {"period": period, "facility_id": body.facility_id, "reason": body.reason})
    from app.shared.workflow import users_with_role
    recipients = sorted(set(await users_with_role("payroll_officer")) | set(await users_with_role("hr_manager")))
    await notify("attendance.period.unlocked", user_ids=recipients, channels=("in_app", "email"), title="Attendance period re-opened",
                 body=f"{period} was re-opened: {body.reason}", dedupe_key=f"att-unlock-{period}-{body.facility_id}-{utcnow():%Y%m%d%H%M}")
    fac_names = {f["_id"]: f["name"] for f in await db.facilities.find({}, {"name": 1}).to_list(None)}
    fresh = await db.attendance_periods.find_one({"_id": doc["_id"]})
    return await _period_row(period, body.facility_id, fresh, fac_names, await views.user_briefs([fresh.get("locked_by")]))


# ---- geo-fence edit ------------------------------------------------------------------------------------
class FencePatch(BaseModel):
    name: str | None = Field(None, min_length=3)
    facility_id: str | None = None
    employee_id: str | None = None
    center: dict | None = None
    radius_m: float | None = Field(None, gt=0, le=5000)
    polygon: list[list[float]] | None = Field(None, description="[[lng, lat], ...]")
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    status: str | None = Field(None, pattern="^(active|inactive)$")
    accuracy_threshold_m: float | None = Field(None, ge=5, le=500)
    low_accuracy_action: str | None = Field(None, pattern="^(reject|flag)$")
    reject_mock_location: bool | None = None


@router.patch("/geofences/{fence_id}", summary="Edit a geo-fence (shape, name, settings, active). Past punches are not re-evaluated.")
async def update_fence(fence_id: str, body: FencePatch, request: Request, p: Principal = Depends(require("geofence.manage"))):
    fence = await get_or_404(db.geo_fences, fence_id, "Geo-fence")
    sets: dict = {k: v for k, v in body.model_dump(include={"name", "facility_id", "employee_id", "effective_from", *FENCE_EXTRA}).items()
                  if v is not None}
    if body.polygon or (body.center and body.radius_m):
        sets.update(fence_geometry(body.center, body.radius_m, body.polygon))
    elif body.center or body.radius_m:  # partial circle edit on an existing circle
        if fence.get("shape_type") != "circle":
            raise BusinessRuleError("Provide both center and radius_m to turn a polygon into a circle", code="VALIDATION_ERROR")
        sets.update(fence_geometry(body.center or fence["center"], body.radius_m or fence["radius_m"], None))
    if body.status:
        sets["active"] = body.status == "active"
        if body.status == "inactive" and fence.get("active", True):
            sets["deactivated_at"] = utcnow()
    if not sets:
        return out(fence)
    before = {k: fence.get(k) for k in sets if k != "geometry"}
    await db.geo_fences.update_one({"_id": fence_id}, {"$set": {**sets, "updated_at": utcnow(), "updated_by": p.user_id},
                                                       "$inc": {"version": 1}})
    await audit("geofence.update", "geo_fence", fence_id, actor_id=p.user_id, before=before,
                after={k: v for k, v in sets.items() if k != "geometry"}, ip=client_ip(request))
    return out(await db.geo_fences.find_one({"_id": fence_id}))


# ---- work-mode assignments -----------------------------------------------------------------------------
@wm_router.get("/assignments", summary="Current + scheduled work mode per employee (scoped); counts by mode")
async def list_assignments(q: str | None = None, department_id: str | None = None, facility_id: str | None = None,
                           mode: str | None = None, params: PageParams = Depends(page_params),
                           p: Principal = Depends(require("workmode.assign"))):
    conds: list[dict] = [_emp_scope(p, "workmode.assign"), {"lifecycle_state": {"$in": EMPLOYED}}]
    if department_id:
        conds.append({"employment.department_id": department_id})
    if facility_id:
        conds.append({"employment.facility_id": facility_id})
    if q:
        conds.append(_name_filter(q))
    emps = await db.employees.find({"$and": conds}, {"_id": 1, "employee_code": 1}).sort("employee_code", 1).to_list(None)
    ids = [e["_id"] for e in emps]
    today = today_local().isoformat()
    rows: dict[str, list[dict]] = {}
    for r in await db.employee_work_mode.find({"employee_id": {"$in": ids}}).sort([("effective_from", 1), ("created_at", 1)]).to_list(None):
        rows.setdefault(r["employee_id"], []).append(r)
    items = []
    for eid in ids:
        hist = rows.get(eid, [])
        cur = next((r for r in reversed(hist) if r["effective_from"] <= today), None)
        nxt = next((r for r in hist if r["effective_from"] > today), None)
        items.append({"employee_id": eid, "current": cur, "scheduled": nxt})
    counts: dict[str, int] = {}
    for i in items:
        m = (i["current"] or {}).get("mode", "office")
        counts[m] = counts.get(m, 0) + 1
    if mode:
        items = [i for i in items if (i["current"] or {}).get("mode", "office") == mode]
    total = len(items)
    page = items[params.skip: params.skip + params.page_size]
    names = await views.briefs([i["employee_id"] for i in page])
    fence_ids = [i["current"]["home_fence_id"] for i in page if i["current"] and i["current"].get("home_fence_id")]
    fnames = {f["_id"]: f["name"] for f in await db.geo_fences.find({"_id": {"$in": fence_ids}}, {"name": 1}).to_list(None)}
    users = await views.user_briefs([i["current"].get("assigned_by") for i in page if i["current"]])
    res = []
    for i in page:
        c = i["current"] or {}
        s = i["scheduled"]
        res.append({"employee": names.get(i["employee_id"]), "mode": c.get("mode", "office"), "home_fence_id": c.get("home_fence_id"),
                    "home_fence_name": fnames.get(c.get("home_fence_id") or ""), "zone_fence_ids": c.get("zone_fence_ids") or [],
                    "office_days": (c.get("schedule") or {}).get("office_days", []), "effective_from": c.get("effective_from"),
                    "assigned_by": (users.get(c.get("assigned_by") or "") or {}).get("name"), "updated_at": c.get("created_at"),
                    "is_default": not c, "scheduled_change": {"mode": s["mode"], "effective_from": s["effective_from"]} if s else None})
    return {"items": res, "total": total, "page": params.page, "page_size": params.page_size, "counts": counts}


class BulkAssignIn(BaseModel):
    employee_ids: list[str] = Field(default_factory=list)
    department_id: str | None = None
    mode: str = Field(..., pattern="^(office|work_from_home|hybrid|field|anywhere)$")
    home_fence_id: str | None = Field(None, description="Ignored for bulk: each employee's own active home fence is used")
    zone_fence_ids: list[str] = Field(default_factory=list)
    office_days: list[int] = Field(default_factory=list, description="Hybrid office days, 0=Mon")
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")


@wm_router.post("/assignments/bulk", summary="Assign a work mode to several employees or a whole department (effective-dated)")
async def bulk_assign(body: BulkAssignIn, request: Request, p: Principal = Depends(require("workmode.assign"))):
    if not body.employee_ids and not body.department_id:
        raise BusinessRuleError("Provide employee_ids or department_id", code="VALIDATION_ERROR")
    if body.department_id:
        emps = await db.employees.find({"$and": [_emp_scope(p, "workmode.assign"), {"lifecycle_state": {"$in": EMPLOYED}},
                                                 {"employment.department_id": body.department_id}]}).to_list(None)
    else:
        emps = await db.employees.find({"_id": {"$in": body.employee_ids}}).to_list(None)
        if len(emps) != len(set(body.employee_ids)):
            raise BusinessRuleError("One or more employees not found", code="VALIDATION_ERROR")
    ip = client_ip(request)
    assigned, skipped = 0, []
    for emp in emps:
        home = None
        if body.mode in ("work_from_home", "hybrid"):
            f = await db.geo_fences.find_one({"type": "home", "employee_id": emp["_id"], "active": True})
            home = f["_id"] if f else None
            if body.mode == "work_from_home" and not home:
                skipped.append({"employee_id": emp["_id"], "reason": "No registered home fence"})
                continue
        one = WorkModeAssignIn(mode=body.mode, home_fence_id=home, zone_fence_ids=body.zone_fence_ids,
                               schedule={"office_days": body.office_days} if body.mode == "hybrid" else None,
                               effective_from=body.effective_from)
        await assign_work_mode_for(emp, one, p, ip)
        assigned += 1
    return {"assigned": assigned, "skipped": skipped}
