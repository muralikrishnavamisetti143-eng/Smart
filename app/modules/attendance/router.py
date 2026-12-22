"""Module 3 — Attendance & Geo-fencing API."""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.ratelimit import check as rate_check
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, outs, parse_date, today_local, utcnow
from app.modules.attendance import service as svc
from app.modules.attendance import views
from app.modules.attendance.geo import validate_polygon
from app.modules.core_hr.service import employee_brief
from app.shared import policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish, subscribe

router = APIRouter(prefix="/attendance", tags=["Attendance & Geo-fencing"])
emp_router = APIRouter(tags=["Attendance & Geo-fencing"])

_PUBLIC_EVENT_FIELDS = ("_id", "employee_id", "work_date", "timestamp", "direction", "source", "mode", "inside_fence",
                        "validation", "flags", "review_status")


def _event_public(e: dict) -> dict:
    """List-safe view: no raw coordinates."""
    d = {k: e.get(k) for k in _PUBLIC_EVENT_FIELDS}
    d["id"] = d.pop("_id")
    return d


def _scope_check(p: Principal, perm: str, emp: dict) -> None:
    p.ensure_access(perm, employee_id=emp["_id"], department_id=emp["employment"].get("department_id"),
                    facility_id=emp["employment"].get("facility_id"))


# ---- geo-fences --------------------------------------------------------------------------
class FenceIn(BaseModel):
    type: str = Field(..., pattern="^(facility|home|zone)$")
    name: str
    facility_id: str | None = None
    employee_id: str | None = None
    center: dict | None = Field(None, description='{"lat": .., "lng": ..} for a circle')
    radius_m: float | None = Field(None, gt=0, le=5000)
    polygon: list[list[float]] | None = Field(None, description="[[lng, lat], ...] for a polygon")
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    # Per-fence capture settings shown/edited on the geo-fence screen. Enforcement uses the policy
    # `attendance.rules` (max_gps_accuracy_m) + work-mode on_failure; these are stored for the fence record.
    accuracy_threshold_m: float | None = Field(None, ge=5, le=500)
    low_accuracy_action: str | None = Field(None, pattern="^(reject|flag)$")
    reject_mock_location: bool | None = None


FENCE_EXTRA = ("accuracy_threshold_m", "low_accuracy_action", "reject_mock_location")


def fence_geometry(center: dict | None, radius_m: float | None, polygon: list[list[float]] | None) -> dict:
    """Circle (center + radius) or polygon ([[lng, lat], ...]) -> stored shape fields incl. GeoJSON geometry."""
    if polygon:
        try:
            ring = validate_polygon(polygon)
        except ValueError as exc:
            raise BusinessRuleError(str(exc), code="VALIDATION_ERROR") from None
        return {"shape_type": "polygon", "center": None, "radius_m": None,
                "geometry": {"type": "Polygon", "coordinates": [ring]}}
    if center and radius_m:
        lat, lng = float(center["lat"]), float(center["lng"])
        return {"shape_type": "circle", "center": {"lat": lat, "lng": lng}, "radius_m": radius_m,
                "geometry": {"type": "Point", "coordinates": [lng, lat]}}
    raise BusinessRuleError("Provide either center + radius_m or polygon", code="VALIDATION_ERROR")


@router.get("/geofences")
async def list_fences(facility_id: str | None = None, type: str | None = None, include_inactive: bool = False,
                      _p: Principal = Depends(require("geofence.manage"))):
    filt = clean({"facility_id": facility_id, "type": type})
    if not include_inactive:
        filt["active"] = True
    return outs(await db.geo_fences.find(filt).sort("name", 1).to_list(None))


@router.post("/geofences", status_code=201)
async def create_fence(body: FenceIn, request: Request, p: Principal = Depends(require("geofence.manage"))):
    if body.type == "facility" and not body.facility_id:
        raise BusinessRuleError("facility_id is required for a facility fence", code="VALIDATION_ERROR")
    if body.type == "home" and not body.employee_id:
        raise BusinessRuleError("employee_id is required for a home fence", code="VALIDATION_ERROR")
    geo = fence_geometry(body.center, body.radius_m, body.polygon)
    extra = {k: getattr(body, k) for k in FENCE_EXTRA if getattr(body, k) is not None}
    doc = stamp_new({"_id": new_id(), "type": body.type, "name": body.name, "facility_id": body.facility_id,
                     "employee_id": body.employee_id, "effective_from": body.effective_from, "active": True, **geo, **extra},
                    p.user_id)
    await db.geo_fences.insert_one(doc)
    await audit("geofence.create", "geo_fence", doc["_id"], actor_id=p.user_id, after={k: v for k, v in doc.items() if k != "geometry"},
                ip=client_ip(request))
    return out(doc)


@router.post("/geofences/{fence_id}/deactivate")
async def deactivate_fence(fence_id: str, request: Request, p: Principal = Depends(require("geofence.manage"))):
    await get_or_404(db.geo_fences, fence_id, "Geo-fence")
    await db.geo_fences.update_one({"_id": fence_id}, {"$set": {"active": False, "deactivated_at": utcnow()}})
    await audit("geofence.deactivate", "geo_fence", fence_id, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}


# ---- work modes ----------------------------------------------------------------------------
class ModePolicyIn(BaseModel):
    mode: str = Field(..., pattern="^(office|work_from_home|hybrid|field|anywhere)$")
    allowed_sources: list[str]
    on_failure: str = Field(..., pattern="^(reject|flag|accept)$")
    home_day_on_failure: str | None = Field(None, pattern="^(reject|flag|accept)$")
    require_selfie: bool | None = Field(None, description="Deprecated: ignored (no photos / biometric data at punch)")


@router.get("/work-modes")
async def list_mode_policies(_: Principal = Depends(get_principal)):
    stored = {d["mode"]: d for d in await db.work_mode_policies.find({"active": True}).to_list(None)}
    return {m: {**svc.DEFAULT_MODE_POLICY[m], **{k: v for k, v in stored.get(m, {}).items() if k not in ("_id", "require_selfie")}} for m in svc.WORK_MODES}


@router.post("/work-modes", summary="Override the default policy for a work mode")
async def set_mode_policy(body: ModePolicyIn, request: Request, p: Principal = Depends(require("workmode.assign"))):
    if set(body.allowed_sources) - set(svc.SOURCES):
        raise BusinessRuleError(f"allowed_sources must be within {svc.SOURCES}", code="VALIDATION_ERROR")
    await db.work_mode_policies.update_many({"mode": body.mode}, {"$set": {"active": False}})
    doc = stamp_new({"_id": new_id(), **body.model_dump(exclude={"require_selfie"}), "active": True}, p.user_id)
    await db.work_mode_policies.insert_one(doc)
    await audit("workmode.policy", "work_mode_policy", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


class WorkModeAssignIn(BaseModel):
    mode: str = Field(..., pattern="^(office|work_from_home|hybrid|field|anywhere)$")
    home_fence_id: str | None = None
    zone_fence_ids: list[str] = Field(default_factory=list)
    schedule: dict | None = Field(None, description='Hybrid: {"office_days": [0,1,2]} (0=Mon)')
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")


async def assign_work_mode_for(emp: dict, body: WorkModeAssignIn, p: Principal, ip: str | None) -> dict:
    """Validate + store one effective-dated work-mode assignment (shared by the single and bulk endpoints)."""
    _scope_check(p, "workmode.assign", emp)
    if body.mode in ("work_from_home",) and not body.home_fence_id:
        raise BusinessRuleError("A home fence is required for work-from-home", code="VALIDATION_ERROR")
    if body.mode == "field" and not body.zone_fence_ids:
        raise BusinessRuleError("At least one zone fence is required for field mode", code="VALIDATION_ERROR")
    if body.effective_from < today_local().isoformat():
        raise BusinessRuleError("Work-mode changes cannot be back-dated", code="VALIDATION_ERROR")
    if body.home_fence_id and not await db.geo_fences.find_one({"_id": body.home_fence_id, "type": "home", "active": True}):
        raise BusinessRuleError("Home fence not found or inactive", code="VALIDATION_ERROR")
    if body.zone_fence_ids and await db.geo_fences.count_documents(
            {"_id": {"$in": body.zone_fence_ids}, "type": "zone", "active": True}) != len(set(body.zone_fence_ids)):
        raise BusinessRuleError("One or more zone fences not found or inactive", code="VALIDATION_ERROR")
    doc = {"_id": new_id(), "employee_id": emp["_id"], **body.model_dump(), "assigned_by": p.user_id, "created_at": utcnow()}
    await db.employee_work_mode.insert_one(doc)
    await audit("workmode.assign", "employee", emp["_id"], actor_id=p.user_id, after=doc, ip=ip)
    return doc


@emp_router.put("/employees/{employee_id}/work-mode")
async def assign_work_mode(employee_id: str, body: WorkModeAssignIn, request: Request, p: Principal = Depends(require("workmode.assign"))):
    emp = await get_or_404(db.employees, employee_id, "Employee")
    return out(await assign_work_mode_for(emp, body, p, client_ip(request)))


@emp_router.get("/employees/{employee_id}/work-mode")
async def get_work_mode(employee_id: str, p: Principal = Depends(get_principal)):
    emp = await get_or_404(db.employees, employee_id, "Employee")
    if employee_id != p.employee_id:
        _scope_check(p, "attendance.view", emp)
    return out(await svc.work_mode_for(employee_id, today_local().isoformat()))


# ---- punch ------------------------------------------------------------------------------------
class PunchIn(BaseModel):
    client_punch_id: str = Field(..., min_length=8, max_length=64, description="Client-generated UUID (idempotency)")
    direction: str = Field(..., pattern="^(in|out)$")
    source: str = Field("mobile", pattern="^(mobile|web)$")
    timestamp: dt.datetime | None = Field(None, description="Client-captured time (offline sync)")
    lat: float | None = Field(None, ge=-90, le=90)
    lng: float | None = Field(None, ge=-180, le=180)
    accuracy_m: float | None = Field(None, ge=0)
    mock_location: bool = False
    selfie_file_id: str | None = Field(None, description="Deprecated: accepted from old clients and ignored (no photos are stored)")
    device_id: str | None = None


@router.post("/punch", status_code=201, summary="Geo-fenced check-in/out (idempotent by client_punch_id)")
async def punch(body: PunchIn, request: Request, p: Principal = Depends(require("attendance.punch.self"))):
    rate_check(f"punch:{p.user_id}", 20, 60)
    if not p.employee_id:
        raise Forbidden("Only employees can punch", code="FORBIDDEN")
    emp = await get_or_404(db.employees, p.employee_id, "Employee")
    if body.device_id:  # device binding (Module 10): a revoked/unknown device cannot punch
        dev = await db.app_devices.find_one({"device_id": body.device_id, "user_id": p.user_id})
        if dev and dev.get("status") == "revoked":
            raise Forbidden("This device has been revoked", code="DEVICE_REVOKED")
    ts = body.timestamp
    if ts and ts.tzinfo is None:
        ts = ts.replace(tzinfo=dt.timezone.utc)
    ev = await svc.record_punch(emp, direction=body.direction, source=body.source, timestamp=ts,
                                geo=svc.GeoFix(body.lat, body.lng, body.accuracy_m, body.mock_location),
                                client_punch_id=body.client_punch_id, device_id=body.device_id, ip=client_ip(request))
    res = (await views.events_view([ev]))[0]
    res["duplicate"] = ev.get("duplicate", False)
    res["distance_m"] = ev.get("distance_m")
    return res


# ---- views -------------------------------------------------------------------------------------
@router.get("/me", summary="My daily records + punches for a date range")
async def my_attendance(date_from: str | None = None, date_to: str | None = None, p: Principal = Depends(get_principal)):
    end = date_to or today_local().isoformat()
    start = date_from or (parse_date(end).replace(day=1)).isoformat()
    dailies = await db.attendance_daily.find({"employee_id": p.employee_id, "work_date": {"$gte": start, "$lte": end}}).sort("work_date", 1).to_list(None)
    events = await db.attendance_events.find({"employee_id": p.employee_id, "work_date": {"$gte": start, "$lte": end}}).sort("timestamp", 1).to_list(None)
    shifts = await views.shifts_for([p.employee_id or ""], start, end)
    month = end[:7]
    emp = await db.employees.find_one({"_id": p.employee_id}) if p.employee_id else None
    cap = int((await policy.value("attendance.rules", employee=emp)).get("regularization_monthly_cap", 5)) if emp else 0
    used = await db.regularizations.count_documents({"employee_id": p.employee_id, "work_date": {"$regex": f"^{month}"},
                                                     "status": {"$in": ["pending", "approved"]}})
    return {"dailies": [{**out(d), "shift": shifts.get((d["employee_id"], d["work_date"]))} for d in dailies],
            "events": await views.events_view(events),
            "summary": (await svc.period_summary(start[:7], [p.employee_id]) or [None])[0],
            "regularization_cap": cap, "regularizations_used": used}


@router.get("/team", summary="Team daily records (scoped)")
async def team_attendance(date: str | None = None, department_id: str | None = None, status: str | None = None,
                          params: PageParams = Depends(page_params), p: Principal = Depends(require("attendance.view"))):
    d = date or today_local().isoformat()
    filt = {"work_date": d, **p.filter("attendance.view")}
    if department_id:
        filt["department_id"] = department_id
    if status:
        filt["status"] = status
    page = await paginate(db.attendance_daily, filt, params, default_sort="employee_id")
    names = await employee_brief([i["employee_id"] for i in page["items"]])
    for i in page["items"]:
        i["employee"] = names.get(i["employee_id"])
    return page


@router.get("/employees/{employee_id}", summary="One employee's dailies + punches (scoped)")
async def employee_attendance(employee_id: str, date_from: str, date_to: str, p: Principal = Depends(require("attendance.view"))):
    emp = await get_or_404(db.employees, employee_id, "Employee")
    _scope_check(p, "attendance.view", emp)
    dailies = await db.attendance_daily.find({"employee_id": employee_id, "work_date": {"$gte": date_from, "$lte": date_to}}).sort("work_date", 1).to_list(None)
    events = await db.attendance_events.find({"employee_id": employee_id, "work_date": {"$gte": date_from, "$lte": date_to}}).sort("timestamp", 1).to_list(None)
    return {"dailies": outs(dailies), "events": [_event_public(e) for e in events]}


@router.get("/live", summary="Live presence board vs rostered + required headcount")
async def live_board(department_id: str | None = None, facility_id: str | None = None,
                     p: Principal = Depends(require("attendance.monitor"))):
    today = today_local().isoformat()
    now = utcnow()
    filt: dict = {"date": today, "status": {"$in": ["assigned", "gap"]}, "type": "shift"}
    g = p.grant("attendance.monitor")
    if department_id:
        filt["department_id"] = department_id
    if facility_id:
        filt["facility_id"] = facility_id
    if g.scope == "department":
        filt["department_id"] = department_id if department_id in g.department_ids else {"$in": sorted(g.department_ids)}
    elif g.scope == "facility":
        filt["facility_id"] = {"$in": sorted(g.facility_ids)}
    assigns = await db.roster_assignments.find(filt).to_list(None)
    emp_ids = [a["employee_id"] for a in assigns]
    events = await db.attendance_events.find({"employee_id": {"$in": emp_ids}, "work_date": today,
                                              "validation": {"$in": ["accepted", "flagged"]}}).sort("timestamp", 1).to_list(None)
    last: dict[str, dict] = {}
    for e in events:
        last[e["employee_id"]] = e
    names = await views.briefs(emp_ids)
    snames = await views.shift_names()
    dailies = {d["employee_id"]: d for d in await db.attendance_daily.find({"employee_id": {"$in": emp_ids}, "work_date": today}).to_list(None)}
    first: dict[str, dict] = {}
    for e in events:
        first.setdefault(e["employee_id"], e)
    modes = {}
    for eid in set(emp_ids):
        modes[eid] = (await svc.work_mode_for(eid, today)).get("mode", "office")
    board, slots = [], {}
    for a in assigns:
        e = last.get(a["employee_id"])
        if a["status"] == "gap":
            st = "on_leave"
        elif e and e["direction"] == "in":
            st = "present"
        elif e and e["direction"] == "out":
            st = "checked_out"
        elif now < a["start_at"]:
            st = "not_yet_in"
        else:
            st = "absent"
        d = dailies.get(a["employee_id"]) or {}
        f = first.get(a["employee_id"])
        board.append({"employee_id": a["employee_id"], "employee": names.get(a["employee_id"]), "shift_code": a["shift_code"],
                      "department_id": a["department_id"], "facility_id": a.get("facility_id"), "status": st,
                      "since": e["timestamp"] if e else None, "shift": views.shift_info(a, snames),
                      "first_in": d.get("first_in") or (f["timestamp"] if f and f["direction"] == "in" else None),
                      "last_out": d.get("last_out"), "late_minutes": d.get("late_minutes", 0),
                      "work_mode": modes.get(a["employee_id"], "office"), "source": (e or {}).get("source"),
                      "flagged": any(x["validation"] == "flagged" and x.get("review_status") == "pending"
                                     for x in events if x["employee_id"] == a["employee_id"])})
        key = (a["department_id"], a["shift_code"])
        s = slots.setdefault(key, {"department_id": key[0], "shift_code": key[1], "rostered": 0, "present": 0,
                                   "facility_id": a.get("facility_id"), "shift": views.shift_info(a, snames),
                                   "active": a["start_at"] <= now <= a["end_at"]})
        s["rostered"] += 1 if a["status"] == "assigned" else 0
        s["present"] += 1 if st == "present" else 0
    for s in slots.values():
        rule = await db.coverage_rules.find_one({"department_id": s["department_id"], "shift_code": s["shift_code"], "active": True})
        if rule:
            from app.modules.shifts.engine import required_for
            dept = await db.departments.find_one({"_id": s["department_id"]})
            s["required"] = await required_for(rule, dept or {})
            s["below_min"] = s["present"] < s["required"]
        else:
            s["required"], s["below_min"] = None, None  # no rule -> coverage not asserted
    return {"date": today, "board": board, "coverage": list(slots.values())}


@router.get("/map", summary="Punch points with coordinates (permissioned; audited). Never a trail.")
async def punch_map(date: str, request: Request, department_id: str | None = None, facility_id: str | None = None,
                    p: Principal = Depends(require("attendance.correct"))):
    filt = {"work_date": date, "location": {"$ne": None}, **p.filter("attendance.correct")}
    if department_id:
        filt["department_id"] = department_id
    if facility_id:
        filt["facility_id"] = facility_id
    rows = await db.attendance_events.find(filt, {"employee_id": 1, "timestamp": 1, "direction": 1, "location": 1, "inside_fence": 1,
                                                  "validation": 1, "source": 1, "facility_id": 1}).to_list(2000)
    await audit("attendance.map.view", "attendance", None, actor_id=p.user_id, meta={"date": date, "rows": len(rows)}, ip=client_ip(request))
    names = await views.briefs([r["employee_id"] for r in rows])
    return [{**out(r), "employee": names.get(r["employee_id"])} for r in rows]


# ---- flagged punch review ---------------------------------------------------------------------
class ReviewIn(BaseModel):
    approve: bool
    reason: str | None = None


@router.get("/flagged", summary="Flagged punches awaiting review (scoped)")
async def flagged(p: Principal = Depends(require("attendance.regularize.approve"))):
    filt = {"validation": "flagged", "review_status": "pending", **p.filter("attendance.regularize.approve")}
    return [_event_public(e) | {"distance_m": e.get("distance_m")} for e in await db.attendance_events.find(filt).sort("timestamp", -1).to_list(500)]


@router.post("/events/{event_id}/review")
async def review_flagged(event_id: str, body: ReviewIn, request: Request, p: Principal = Depends(require("attendance.regularize.approve"))):
    ev = await get_or_404(db.attendance_events, event_id, "Punch", {"validation": "flagged"})
    emp = await get_or_404(db.employees, ev["employee_id"], "Employee")
    _scope_check(p, "attendance.regularize.approve", emp)
    if ev["employee_id"] == p.employee_id:
        raise Forbidden("You cannot review your own punch", code="SELF_APPROVAL_FORBIDDEN")
    if await svc.period_locked(ev["work_date"], ev.get("facility_id")):
        raise BusinessRuleError("Period is locked", code="PERIOD_LOCKED")
    if not body.approve and not body.reason:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    await db.attendance_events.update_one({"_id": event_id}, {"$set": {"review_status": "approved" if body.approve else "rejected",
                                                                       "reviewed_by": p.user_id, "reviewed_at": utcnow(), "review_reason": body.reason}})
    await svc.recompute_daily(ev["employee_id"], ev["work_date"])
    await audit("attendance.flag.review", "attendance_event", event_id, actor_id=p.user_id, after=body.model_dump(), ip=client_ip(request))
    return {"ok": True, **(await views.events_view([await db.attendance_events.find_one({"_id": event_id})]))[0]}


# ---- regularisation ------------------------------------------------------------------------------
class RegularizationIn(BaseModel):
    employee_id: str | None = Field(None, description="On behalf of (manager/HR); default self")
    work_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    requested_in: dt.datetime | None = None
    requested_out: dt.datetime | None = None
    reason: str = Field(..., min_length=3)
    evidence_file_id: str | None = None
    type: str | None = Field(None, pattern="^(missed_in|missed_out|missed_both|wrong_time|off_site)$")
    evidence_ref: str | None = Field(None, max_length=200, description="Free-text evidence reference (log page, incident no.)")


def _reg_type(body: RegularizationIn, daily: dict | None) -> str:
    if body.type:
        return body.type
    if body.requested_in and body.requested_out:
        return "wrong_time" if (daily or {}).get("first_in") else "missed_both"
    return "missed_in" if body.requested_in else "missed_out"


@router.post("/regularizations", status_code=201)
async def raise_regularization(body: RegularizationIn, request: Request, p: Principal = Depends(get_principal)):
    emp_id = body.employee_id or p.employee_id
    emp = await get_or_404(db.employees, emp_id or "", "Employee")
    if emp_id != p.employee_id:
        p.require("attendance.regularize.approve")
        _scope_check(p, "attendance.regularize.approve", emp)
    if not (body.requested_in or body.requested_out):
        raise BusinessRuleError("Provide the corrected in and/or out time", code="VALIDATION_ERROR")
    if body.work_date > today_local().isoformat():
        raise BusinessRuleError("Cannot regularise a future date", code="VALIDATION_ERROR")
    rules = await policy.value("attendance.rules", employee=emp)
    cap = int(rules.get("regularization_monthly_cap", 5))
    used = await db.regularizations.count_documents({"employee_id": emp_id, "work_date": {"$regex": f"^{body.work_date[:7]}"},
                                                     "status": {"$in": ["pending", "approved"]}})
    if used >= cap:
        raise BusinessRuleError(f"Monthly regularisation limit ({cap}) reached", code="REGULARIZATION_CAP")
    def to_utc(x):
        return (x if x.tzinfo else x.replace(tzinfo=dt.timezone.utc)).astimezone(dt.timezone.utc) if x else None
    daily = await db.attendance_daily.find_one({"employee_id": emp_id, "work_date": body.work_date})
    doc = {"_id": new_id(), "employee_id": emp_id, "work_date": body.work_date, "in_at": to_utc(body.requested_in),
           "out_at": to_utc(body.requested_out), "reason": body.reason, "evidence_file_id": body.evidence_file_id,
           "type": _reg_type(body, daily), "evidence_ref": body.evidence_ref,
           "original": {"first_in": (daily or {}).get("first_in"), "last_out": (daily or {}).get("last_out"), "status": (daily or {}).get("status")},
           "status": "pending", "raised_by": p.user_id, "department_id": emp["employment"].get("department_id"), "created_at": utcnow()}
    await db.regularizations.insert_one(doc)
    inst = await wf.start("attendance.regularization", record_id=doc["_id"], requester_user_id=p.user_id,
                          requester_employee_id=emp_id, summary=f"Regularisation for {body.work_date}",
                          default_steps=[{"order": 1, "name": "Reporting manager", "approver": {"type": "reporting_manager"}}])
    await db.regularizations.update_one({"_id": doc["_id"]}, {"$set": {"workflow_instance_id": inst["_id"]}})
    await audit("attendance.regularization.raise", "regularization", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out({**doc, "workflow_instance_id": inst["_id"]})


@router.get("/regularizations")
async def list_regularizations(status: str | None = None, mine: bool = False, department_id: str | None = None,
                               q: str | None = None, params: PageParams = Depends(page_params),
                               p: Principal = Depends(get_principal)):
    """Items carry employee / approver / decision info and `can_decide`; `pending_count` = pending in the same scope."""
    conds: list[dict] = []
    if mine or not p.has("attendance.regularize.approve"):
        conds.append({"employee_id": p.employee_id})
    else:
        conds.append(p.filter("attendance.regularize.approve"))
    if department_id:
        conds.append({"department_id": department_id})
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        ids = await db.employees.distinct("_id", {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]})
        conds.append({"employee_id": {"$in": ids}})
    status_cond = [{"status": status}] if status and status != "all" else []
    page = await paginate(db.regularizations, {"$and": conds + status_cond}, params)
    raw = {r["_id"]: r for r in await db.regularizations.find({"_id": {"$in": [i["id"] for i in page["items"]]}}).to_list(None)}
    page["items"] = await views.regularization_views([raw[i["id"]] for i in page["items"]], p)
    page["pending_count"] = await db.regularizations.count_documents({"$and": [*conds, {"status": "pending"}]})
    return page


@router.post("/regularizations/{reg_id}/approve", summary="Approve/reject (body: approve, reason) via the approval engine")
async def decide_regularization(reg_id: str, body: ReviewIn, request: Request, p: Principal = Depends(require("attendance.regularize.approve"))):
    reg = await get_or_404(db.regularizations, reg_id, "Regularisation", {"status": "pending"})
    await wf.decide(reg["workflow_instance_id"], p, "approve" if body.approve else "reject", body.reason, ip=client_ip(request))
    return (await views.regularization_views([await db.regularizations.find_one({"_id": reg_id})], p))[0]


@router.post("/regularizations/{reg_id}/cancel", summary="Withdraw a pending regularisation (employee or the person who raised it)")
async def cancel_regularization(reg_id: str, request: Request, p: Principal = Depends(get_principal)):
    reg = await get_or_404(db.regularizations, reg_id, "Regularisation")
    if reg["employee_id"] != p.employee_id and reg.get("raised_by") != p.user_id:
        raise Forbidden("Only the employee or the person who raised it can withdraw this request", code="FORBIDDEN")
    if reg["status"] != "pending":
        raise BusinessRuleError(f"Regularisation is already {reg['status']}", code="ALREADY_DECIDED")
    res = await db.regularizations.update_one({"_id": reg_id, "status": "pending"}, {"$set": {
        "status": "cancelled", "cancelled_by": p.user_id, "cancelled_at": utcnow()}})
    if not res.modified_count:
        raise BusinessRuleError("Regularisation changed concurrently; reload", code="CONFLICT", status_code=409)
    if reg.get("workflow_instance_id"):
        await wf.cancel(reg["workflow_instance_id"], p.user_id, "Withdrawn by requester")
    await audit("attendance.regularization.cancel", "regularization", reg_id, actor_id=p.user_id,
                before={"status": "pending"}, after={"status": "cancelled"}, ip=client_ip(request))
    return (await views.regularization_views([await db.regularizations.find_one({"_id": reg_id})], p))[0]


@wf.on_decision("attendance.regularization")
async def _reg_decided(inst: dict, status: str, actor: str | None) -> None:
    reg = await db.regularizations.find_one({"_id": inst["record_id"]})
    if not reg or reg["status"] != "pending":
        return
    emp = await db.employees.find_one({"_id": reg["employee_id"]})
    locked = await svc.period_locked(reg["work_date"], emp["employment"].get("facility_id"))
    sets = {"status": status, "decided_by": actor, "decided_at": utcnow()}
    if status == "approved" and locked:
        sets["status"] = "approved"
        sets["adjustment"] = True  # locked period -> carried to the next open period as an adjustment
        await db.attendance_adjustments.insert_one({"_id": new_id(), "employee_id": reg["employee_id"], "work_date": reg["work_date"],
                                                    "regularization_id": reg["_id"], "status": "pending_payroll", "created_at": utcnow()})
    await db.regularizations.update_one({"_id": reg["_id"]}, {"$set": sets})
    if status == "approved" and not locked:
        await svc.recompute_daily(reg["employee_id"], reg["work_date"])
        await publish("attendance.regularized", {"employee_id": reg["employee_id"], "work_date": reg["work_date"]})


# ---- overtime approval -------------------------------------------------------------------------
class OTDecisionIn(BaseModel):
    approve: bool
    approved_minutes: int | None = Field(None, ge=0)
    reason: str | None = None


@router.get("/overtime")
async def list_overtime(status: str = "pending", p: Principal = Depends(require("attendance.regularize.approve"))):
    filt = {"status": status, **p.filter("attendance.regularize.approve")}
    rows = await db.overtime_requests.find(filt).sort("work_date", -1).to_list(500)
    names = await employee_brief([r["employee_id"] for r in rows])
    return [{**out(r), "employee": names.get(r["employee_id"])} for r in rows]


@router.post("/overtime/{ot_id}/decide")
async def decide_overtime(ot_id: str, body: OTDecisionIn, request: Request, p: Principal = Depends(require("attendance.regularize.approve"))):
    ot = await get_or_404(db.overtime_requests, ot_id, "Overtime")
    emp = await get_or_404(db.employees, ot["employee_id"], "Employee")
    _scope_check(p, "attendance.regularize.approve", emp)
    if ot["employee_id"] == p.employee_id:
        raise Forbidden("You cannot approve your own overtime", code="SELF_APPROVAL_FORBIDDEN")
    if await svc.period_locked(ot["work_date"], emp["employment"].get("facility_id")):
        raise BusinessRuleError("Period is locked", code="PERIOD_LOCKED")
    minutes = min(body.approved_minutes if body.approved_minutes is not None else ot["candidate_minutes"], ot["candidate_minutes"]) if body.approve else 0
    await db.overtime_requests.update_one({"_id": ot_id}, {"$set": {"status": "approved" if body.approve else "rejected",
                                                                    "approved_minutes": minutes, "decided_by": p.user_id,
                                                                    "decided_at": utcnow(), "reason": body.reason}})
    await svc.recompute_daily(ot["employee_id"], ot["work_date"])
    await audit("attendance.overtime.decide", "overtime", ot_id, actor_id=p.user_id, after={"minutes": minutes}, ip=client_ip(request))
    return out(await db.overtime_requests.find_one({"_id": ot_id}))


# ---- HR bulk correction ---------------------------------------------------------------------------
class CorrectionIn(BaseModel):
    employee_ids: list[str] = Field(..., min_length=1)
    work_dates: list[str] = Field(..., min_length=1)
    in_at: dt.datetime | None = None
    out_at: dt.datetime | None = None
    reason: str = Field(..., min_length=5, description="Documented situation, e.g. system outage")
    status: str | None = Field(None, pattern="^(present|late|early_out|half_day|absent|on_leave|weekly_off|holiday)$",
                               description="Optional status override for the corrected day(s)")


def _correction_instant(x: dt.datetime | None, base: dt.date, single: bool) -> dt.datetime | None:
    """UTC instant for a corrected punch. One day: the instant is taken as given (a night-shift check-out may be
    the next day); several days: the time of day is applied to each `base` date."""
    if not x:
        return None
    x = x if x.tzinfo else x.replace(tzinfo=dt.timezone.utc)
    if single:
        return x.astimezone(dt.timezone.utc)
    return dt.datetime.combine(base, x.timetz()).astimezone(dt.timezone.utc)


@router.post("/correct", summary="HR bulk correction (open periods only; audited)")
async def correct(body: CorrectionIn, request: Request, p: Principal = Depends(require("attendance.correct"))):
    if not (body.in_at or body.out_at or body.status):
        raise BusinessRuleError("Provide corrected times and/or a status", code="VALIDATION_ERROR")
    single = len(body.work_dates) == 1
    n = 0
    for emp_id in body.employee_ids:
        emp = await get_or_404(db.employees, emp_id, "Employee")
        _scope_check(p, "attendance.correct", emp)
        for d in body.work_dates:
            if await svc.period_locked(d, emp["employment"].get("facility_id")):
                raise BusinessRuleError(f"{d} is in a locked period", code="PERIOD_LOCKED")
            base = parse_date(d)
            await db.attendance_corrections.insert_one({"_id": new_id(), "employee_id": emp_id, "work_date": d,
                                                        "in_at": _correction_instant(body.in_at, base, single),
                                                        "out_at": _correction_instant(body.out_at, base, single),
                                                        "status": body.status, "reason": body.reason,
                                                        "by": p.user_id, "created_at": utcnow()})
            await svc.recompute_daily(emp_id, d)
            n += 1
    await audit("attendance.correct", "attendance", None, actor_id=p.user_id, after=body.model_dump(mode="json"), ip=client_ip(request))
    return {"corrected": n}


# ---- periods ----------------------------------------------------------------------------------------
@router.get("/periods/{period}/summary", summary="Payable days / OT / night / LOP per employee (what Payroll reads)")
async def summary(period: str, facility_id: str | None = None, p: Principal = Depends(require("attendance.view"))):
    rows = await svc.period_summary(period, facility_id=facility_id)
    g = p.grant("attendance.view")
    if g.scope != "all":
        allowed = set(await db.employees.distinct("_id", p.filter("attendance.view", emp="_id", dept="employment.department_id",
                                                                   fac="employment.facility_id")))
        rows = [r for r in rows if r["employee_id"] in allowed]
    return rows


class LockIn(BaseModel):
    facility_id: str | None = None
    force: bool = Field(False, description="Lock even when regularisations / flagged punches are still pending")


@router.post("/periods/{period}/lock", summary="Derive every day for every employee, then lock (unlock: Super Admin only)")
async def lock_period(period: str, body: LockIn, request: Request, p: Principal = Depends(require("attendance.lock"))):
    if not re.fullmatch(r"\d{4}-\d{2}", period):
        raise BusinessRuleError("period must be YYYY-MM", code="VALIDATION_ERROR")
    if body.facility_id:
        p.ensure_access("attendance.lock", facility_id=body.facility_id)
    y, m = map(int, period.split("-"))
    start = dt.date(y, m, 1)
    end = dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)
    if end >= today_local():
        raise BusinessRuleError("A period can be locked only after it ends", code="PERIOD_NOT_ENDED")
    if await db.attendance_periods.find_one({"period": period, "facility_id": body.facility_id, "status": "locked"}):
        raise BusinessRuleError("Period already locked", code="PERIOD_LOCKED")
    if not body.force:
        stats = await views.period_open_items(start.isoformat(), end.isoformat(), body.facility_id)
        regs, flagged = stats["pending_regularizations"], stats["pending_flagged"]
        if regs or flagged:
            raise BusinessRuleError(f"{regs} regularisation(s) and {flagged} flagged punch(es) are still pending.",
                                    code="PENDING_ITEMS", details={"pending_regularizations": regs, "pending_flagged": flagged})
    efilt: dict = {"lifecycle_state": {"$in": ["probation", "confirmed", "on_notice", "suspended", "separated"]},
                   "employment.doj": {"$lte": end.isoformat()}}
    if body.facility_id:
        efilt["employment.facility_id"] = body.facility_id
    emps = await db.employees.find(efilt, {"_id": 1, "employment.doj": 1, "separation": 1}).to_list(None)
    for e in emps:
        d = max(start, parse_date(e["employment"]["doj"]))
        sep = (e.get("separation") or {}).get("separation_date")
        last = min(end, parse_date(sep)) if sep else end
        while d <= last:
            await svc.recompute_daily(e["_id"], d.isoformat())
            d += dt.timedelta(days=1)
    lock_filter = {"work_date": {"$gte": start.isoformat(), "$lte": end.isoformat()}}
    if body.facility_id:
        lock_filter["facility_id"] = body.facility_id
    await db.attendance_daily.update_many(lock_filter, {"$set": {"locked": True}})
    await db.attendance_periods.update_one({"period": period, "facility_id": body.facility_id},
                                           {"$set": {"status": "locked", "locked_at": utcnow(), "locked_by": p.user_id},
                                            "$setOnInsert": {"_id": new_id()}}, upsert=True)
    await db.period_locks.insert_one({"_id": new_id(), "module": "attendance", "period": period, "period_end": end.isoformat(),
                                      "facility_id": body.facility_id, "at": utcnow()})
    await audit("attendance.period.lock", "attendance_period", period, actor_id=p.user_id, after={"facility_id": body.facility_id},
                ip=client_ip(request))
    await publish("attendance.period.locked", {"period": period, "facility_id": body.facility_id})
    return {"period": period, "locked": True, "employees": len(emps)}


# ---- reports -------------------------------------------------------------------------------------------
@router.get("/reports/{key}", summary="daily | muster | late-early | absenteeism | overtime | exceptions | work-mode | regularizations")
async def reports(key: str, date_from: str, date_to: str, request: Request, department_id: str | None = None,
                  facility_id: str | None = None, p: Principal = Depends(require("attendance.view"))):
    filt = {"work_date": {"$gte": date_from, "$lte": date_to}, **p.filter("attendance.view")}
    if department_id:
        filt["department_id"] = department_id
    if facility_id:
        filt["facility_id"] = facility_id
    await audit("attendance.report.run", "attendance", None, actor_id=p.user_id,
                meta={"key": key, "from": date_from, "to": date_to}, ip=client_ip(request))
    if key == "muster":
        rows = await db.attendance_daily.find(filt, {"employee_id": 1, "work_date": 1, "status": 1}).to_list(None)
        code = {"present": "P", "late": "P", "early_out": "P", "half_day": "HD", "absent": "A", "on_leave": "L", "holiday": "H",
                "weekly_off": "WO", "not_marked": "-"}
        grid: dict[str, dict] = {}
        for r in rows:
            grid.setdefault(r["employee_id"], {})[r["work_date"]] = code.get(r["status"], "?")
        names = await views.briefs(list(grid))
        return [{"employee_id": k, "employee": names.get(k), "days": v} for k, v in grid.items()]
    if key == "regularizations":
        rf = {k: v for k, v in filt.items() if k != "facility_id"}
        if facility_id:
            rf["employee_id"] = {"$in": await db.employees.distinct("_id", {"employment.facility_id": facility_id})}
        regs = await db.regularizations.find(rf).sort("work_date", 1).to_list(5000)
        return await views.regularization_views(regs, p)
    if key == "geofence":  # out-of-fence / flagged events + rejected attempts (mock location etc.)
        ef = {**filt, "$or": [{"validation": "flagged"}, {"inside_fence": False}]}
        evs = await db.attendance_events.find(ef).sort("timestamp", 1).to_list(5000)
        rf = {"timestamp": {"$gte": dt.datetime.combine(parse_date(date_from), dt.time(), svc.org_tz()),
                            "$lt": dt.datetime.combine(parse_date(date_to) + dt.timedelta(days=1), dt.time(), svc.org_tz())}}
        g = p.grant("attendance.view")
        if g.scope != "all":
            rf["employee_id"] = {"$in": await db.employees.distinct("_id", p.filter("attendance.view", emp="_id",
                                                                                      dept="employment.department_id",
                                                                                      fac="employment.facility_id"))}
        rejs = await db.attendance_rejections.find(rf).sort("timestamp", 1).to_list(5000)
        names = await views.briefs([e["employee_id"] for e in evs + rejs])
        rows = [{**views.event_view(e), "employee": names.get(e["employee_id"]), "outcome": e["validation"]} for e in evs]
        rows += [{"id": r["_id"], "employee_id": r["employee_id"], "employee": names.get(r["employee_id"]), "timestamp": r["timestamp"],
                  "direction": r.get("direction"), "source": r.get("source"), "mode": r.get("mode"), "reason_code": r["code"],
                  "outcome": "rejected", "review_status": None} for r in rejs]
        return sorted(rows, key=lambda x: x["timestamp"])
    if key == "late-early":
        filt["$or"] = [{"late_minutes": {"$gt": 0}}, {"early_out_minutes": {"$gt": 0}}]
    elif key == "absenteeism":
        filt["status"] = "absent"
    elif key == "overtime":
        filt["ot_candidate_minutes"] = {"$gt": 0}
    elif key == "exceptions":
        filt["exceptions.0"] = {"$exists": True}
    elif key == "work-mode":
        cur = await db.attendance_events.aggregate([{"$match": filt},
                                                    {"$group": {"_id": {"mode": "$mode", "validation": "$validation"}, "count": {"$sum": 1}}}])
        return await cur.to_list(None)
    elif key != "daily":
        raise BusinessRuleError("Unknown report", code="NOT_FOUND", status_code=404)
    rows = await db.attendance_daily.find(filt).sort([("work_date", 1), ("employee_id", 1)]).to_list(5000)
    names = await views.briefs([r["employee_id"] for r in rows])
    return [{**out(r), "employee": names.get(r["employee_id"])} for r in rows]


# ---- event consumers --------------------------------------------------------------------------------
@subscribe("leave.approved", "leave.cancelled")
async def _leave_changed(evt: dict) -> None:
    d, end = parse_date(evt["from_date"]), parse_date(evt["to_date"])
    while d <= end:
        if d <= today_local():
            await svc.recompute_daily(evt["employee_id"], d.isoformat())
        d += dt.timedelta(days=1)


@subscribe("swap.approved")
async def _swap(evt: dict) -> None:
    for aid in evt.get("assignments", []):
        a = await db.roster_assignments.find_one({"_id": aid})
        if a and a["date"] <= today_local().isoformat():
            await svc.recompute_daily(a["employee_id"], a["date"])
