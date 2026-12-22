"""Attendance domain logic: punch validation pipeline, daily derivation, period summaries.

`record_punch()` is the single entry point used by the mobile/web API and by Module 4
(kiosk/device ingestion), so every capture channel is validated the same way.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, NamedTuple

from pymongo import ASCENDING, DESCENDING, GEOSPHERE, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.errors import BusinessRuleError
from app.core.utils import new_id, org_tz, parse_date, today_local, utcnow
from app.modules.attendance.geo import inside_fence
from app.shared import calendar, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

register_indexes("geo_fences", [IndexModel([("geometry", GEOSPHERE)]), IndexModel([("facility_id", ASCENDING), ("active", ASCENDING)]),
                                IndexModel([("employee_id", ASCENDING)])])
register_indexes("employee_work_mode", [IndexModel([("employee_id", ASCENDING), ("effective_from", DESCENDING)])])
register_indexes("attendance_events", [
    IndexModel([("employee_id", ASCENDING), ("timestamp", ASCENDING)]),
    IndexModel([("employee_id", ASCENDING), ("client_punch_id", ASCENDING)], unique=True,
               partialFilterExpression={"client_punch_id": {"$type": "string"}}),
    IndexModel([("employee_id", ASCENDING), ("work_date", ASCENDING)]),
])
register_indexes("attendance_rejections", [IndexModel([("employee_id", ASCENDING), ("client_punch_id", ASCENDING)]),
                                           IndexModel([("created_at", DESCENDING)])])
register_indexes("attendance_daily", [IndexModel([("employee_id", ASCENDING), ("work_date", ASCENDING)], unique=True),
                                      IndexModel([("facility_id", ASCENDING), ("work_date", ASCENDING)]),
                                      IndexModel([("department_id", ASCENDING), ("work_date", ASCENDING)])])
register_indexes("attendance_periods", [IndexModel([("period", ASCENDING), ("facility_id", ASCENDING)], unique=True)])

WORK_MODES = ("office", "work_from_home", "hybrid", "field", "anywhere")
SOURCES = ("mobile", "web", "kiosk", "card")
DEFAULT_MODE_POLICY: dict[str, dict[str, Any]] = {
    "office": {"allowed_sources": ["mobile", "kiosk", "web", "card"], "on_failure": "reject"},
    "work_from_home": {"allowed_sources": ["mobile", "web"], "on_failure": "flag"},
    "hybrid": {"allowed_sources": ["mobile", "kiosk", "web", "card"], "on_failure": "reject", "home_day_on_failure": "flag"},
    "field": {"allowed_sources": ["mobile"], "on_failure": "flag"},
    "anywhere": {"allowed_sources": ["mobile", "web"], "on_failure": "accept"},
}


class PunchRejected(BusinessRuleError):
    status_code = 422


# ---- configuration lookups ------------------------------------------------------------

async def mode_policy(mode: str) -> dict:
    doc = await db.work_mode_policies.find_one({"mode": mode, "active": True})
    return {**DEFAULT_MODE_POLICY[mode], **({k: v for k, v in (doc or {}).items() if k not in ("_id", "mode")})}


async def work_mode_for(employee_id: str, date: str) -> dict:
    wm = await db.employee_work_mode.find_one({"employee_id": employee_id, "effective_from": {"$lte": date}},
                                              sort=[("effective_from", -1)])
    return wm or {"mode": "office"}


async def fences_for(kind: str, *, facility_id: str | None = None, ids: list[str] | None = None, date: str) -> list[dict]:
    q: dict = {"active": True, "effective_from": {"$lte": date}}
    if ids is not None:
        q["_id"] = {"$in": ids}
    elif kind == "facility":
        q.update(type="facility", facility_id=facility_id)
    return await db.geo_fences.find(q).to_list(None)


async def period_locked(work_date: str, facility_id: str | None) -> bool:
    period = work_date[:7]
    return bool(await db.attendance_periods.find_one({"period": period, "facility_id": {"$in": [facility_id, None]}, "status": "locked"}))


# ---- business date resolution --------------------------------------------------------------

async def resolve_work_date(employee_id: str, ts: dt.datetime) -> tuple[str, dict | None]:
    """Night shift crossing midnight -> the punch belongs to the shift's business date."""
    local = ts.astimezone(org_tz())
    d = local.date()
    for cand in (d, d - dt.timedelta(days=1), d + dt.timedelta(days=1)):
        a = await db.roster_assignments.find_one({"employee_id": employee_id, "date": cand.isoformat(), "status": "assigned", "type": "shift"})
        if a and a["start_at"] - dt.timedelta(hours=4) <= ts <= a["end_at"] + dt.timedelta(hours=4):
            return cand.isoformat(), a
    return d.isoformat(), None


# ---- punch pipeline ------------------------------------------------------------------------

class GeoFix(NamedTuple):
    """Location reported with a punch (all None for kiosk / card punches)."""
    lat: float | None = None
    lng: float | None = None
    accuracy_m: float | None = None
    mock_location: bool = False


async def record_punch(employee: dict, *, direction: str, source: str, timestamp: dt.datetime | None, geo: GeoFix,
                       client_punch_id: str | None, selfie_file_id: str | None = None, device_id: str | None = None,
                       capture_id: str | None = None, fence_override_ids: list[str] | None = None,
                       ip: str | None = None) -> dict:
    """Validate and persist a punch. Returns the event (accepted/flagged) or raises PunchRejected.
    `selfie_file_id` is accepted for old clients and ignored: no photos / biometric data are stored."""
    del selfie_file_id
    lat, lng, accuracy_m, mock_location = geo
    emp_id = employee["_id"]
    if employee.get("lifecycle_state") not in ("probation", "confirmed", "on_notice"):
        raise PunchRejected("Employee is not active for attendance", code="NOT_ACTIVE")
    if direction not in ("in", "out") or source not in SOURCES:
        raise PunchRejected("Invalid direction or source", code="VALIDATION_ERROR")
    if client_punch_id:  # idempotency: a repeated punch returns the original outcome
        prior = await db.attendance_events.find_one({"employee_id": emp_id, "client_punch_id": client_punch_id})
        if prior:
            return {**prior, "duplicate": True}
        rej = await db.attendance_rejections.find_one({"employee_id": emp_id, "client_punch_id": client_punch_id})
        if rej:
            raise PunchRejected(rej["message"], code=rej["code"], details={"duplicate": True})

    now = utcnow()
    ts = timestamp.astimezone(dt.timezone.utc) if timestamp else now
    rules = await policy.value("attendance.rules", employee=employee)
    flags: list[str] = []
    skew = (ts - now).total_seconds()
    if skew > 300:
        raise PunchRejected("Punch time is in the future (device clock skew)", code="CLOCK_SKEW")
    if -skew > 6 * 3600:
        flags.append("CLOCK_SKEW")  # offline sync of an old punch — flagged for review

    work_date, assignment = await resolve_work_date(emp_id, ts)
    facility_id = employee.get("employment", {}).get("facility_id")
    if await period_locked(work_date, facility_id):
        raise PunchRejected("Attendance period is locked", code="PERIOD_LOCKED")

    # Geo policy (versioned, auto-assigned by work preference) when one applies; else the legacy work-mode pipeline.
    gp, gcfg = None, None
    if fence_override_ids is None and source in ("mobile", "web"):
        from app.modules.attendance import geo_policies
        gp, gcfg = await geo_policies.policy_for(employee, work_date)
    wm: dict = {}
    if gp:
        mode = gp["mode"]
        pol, on_failure, effective_mode = {}, "reject", mode
    else:
        wm = await work_mode_for(emp_id, work_date)
        mode = wm.get("mode", "office")
        pol = await mode_policy(mode)
        on_failure = pol["on_failure"]
    if not gp and mode == "hybrid":
        office_days = (wm.get("schedule") or {}).get("office_days", [0, 1, 2, 3, 4])
        is_office_day = parse_date(work_date).weekday() in office_days or bool(assignment)
        effective_mode = "office" if is_office_day else "work_from_home"
        if not is_office_day:
            on_failure = pol.get("home_day_on_failure", "flag")
    elif not gp:
        effective_mode = mode

    async def reject(code: str, message: str, extra: dict | None = None):
        doc = {"_id": new_id(), "employee_id": emp_id, "client_punch_id": client_punch_id, "code": code, "message": message,
               "source": source, "direction": direction, "timestamp": ts, "mode": mode, "device_id": device_id,
               "created_at": now, **(extra or {})}
        await db.attendance_rejections.insert_one(doc)
        await audit("attendance.punch.rejected", "employee", emp_id, actor_id=None, after={"code": code, "source": source}, ip=ip)
        await publish("attendance.exception", {"employee_id": emp_id, "kind": code, "work_date": work_date})
        if code == "MOCK_LOCATION":
            recent = await db.attendance_rejections.count_documents({"employee_id": emp_id, "code": "MOCK_LOCATION",
                                                                     "created_at": {"$gte": now - dt.timedelta(days=7)}})
            if recent >= 3:
                from app.shared.workflow import users_with_role
                await notify("attendance.spoof_suspected", user_ids=await users_with_role("hr_manager", facility_id),
                             title="Repeated mock-location punches", body=f"Employee {employee.get('employee_code')}: {recent} in 7 days",
                             dedupe_key=f"spoof-{emp_id}-{work_date}")
        raise PunchRejected(message, code=code)

    fence_id, distance, inside, schedule = None, None, None, None
    if gp:
        fence_id, distance, inside, schedule = await _policy_checks(
            employee, gcfg, work_date, direction=direction, source=source, lat=lat, lng=lng, accuracy_m=accuracy_m,
            mock_location=mock_location, flags=flags, reject=reject)
    else:
        fence_id, distance, inside = await _legacy_checks(
            employee, {"wm": wm, "pol": pol, "mode": mode, "effective_mode": effective_mode, "on_failure": on_failure},
            rules, work_date, source=source, lat=lat, lng=lng,
            accuracy_m=accuracy_m, mock_location=mock_location, fence_override_ids=fence_override_ids, flags=flags,
            reject=reject)

    if not assignment and source not in ("kiosk", "card"):
        flags.append("NO_SHIFT") if not await calendar.is_weekly_off(employee, work_date) else None

    # de-duplicate rapid repeats (same direction within the window) -> return the earlier event
    window = dt.timedelta(seconds=int(rules.get("dedupe_window_seconds", 120)))
    dup = await db.attendance_events.find_one({"employee_id": emp_id, "direction": direction, "timestamp": {"$gte": ts - window, "$lte": ts + window}})
    if dup:
        return {**dup, "duplicate": True}

    validation = "flagged" if any(f in flags for f in ("OUTSIDE_GEOFENCE", "LOW_ACCURACY", "CLOCK_SKEW", "WEB_NO_LOCATION")) else "accepted"
    event = {"_id": new_id(), "employee_id": emp_id, "facility_id": facility_id,
             "department_id": employee.get("employment", {}).get("department_id"), "work_date": work_date,
             "timestamp": ts, "server_received_at": now, "direction": direction, "source": source, "mode": mode,
             "location": {"type": "Point", "coordinates": [lng, lat]} if lat is not None and lng is not None else None,
             "accuracy_m": accuracy_m, "mock_flag": mock_location, "inside_fence": inside, "fence_id": fence_id,
             "distance_m": distance, "validation": validation, "flags": flags, "review_status": "pending" if validation == "flagged" else None,
             "client_punch_id": client_punch_id, "device_id": device_id, "capture_id": capture_id,
             "shift_assignment_id": assignment["_id"] if assignment else None,
             "geo_policy_id": gp["_id"] if gp else None, "geo_policy_version": (gcfg or {}).get("version"),
             "schedule": schedule, "auto": False}
    try:
        await db.attendance_events.insert_one(event)
    except DuplicateKeyError:
        prior = await db.attendance_events.find_one({"employee_id": emp_id, "client_punch_id": client_punch_id})
        return {**prior, "duplicate": True}
    await audit("attendance.punch", "attendance_event", event["_id"], actor_id=None,
                after={"employee_id": emp_id, "direction": direction, "source": source, "validation": validation, "flags": flags}, ip=ip)
    await publish("attendance.punched", {"employee_id": emp_id, "event_id": event["_id"], "work_date": work_date, "validation": validation})
    if validation == "flagged":
        await publish("attendance.exception", {"employee_id": emp_id, "kind": "FLAGGED_PUNCH", "flags": flags, "work_date": work_date})
        mgr = employee.get("employment", {}).get("manager_id")
        await notify("attendance.punch_flagged", employee_ids=[emp_id] + ([mgr] if mgr else []), channels=("in_app", "push"),
                     title="Punch flagged for review", body=", ".join(flags), dedupe_key=f"flag-{event['_id']}")
    await recompute_daily(emp_id, work_date)
    return event


async def _policy_checks(employee: dict, cfg: dict, work_date: str, *, direction: str, source: str, lat, lng, accuracy_m,
                         mock_location: bool, flags: list[str], reject) -> tuple:
    """Geo-policy validation: device restriction, mock location, accuracy, inside/outside the enabled locations."""
    from app.modules.attendance import geo_policies
    device = cfg.get("device") or "both"
    if device not in ("both", source):
        await reject("DEVICE_NOT_ALLOWED", f"Your geo policy allows {device} punches only")
    if mock_location:
        await reject("MOCK_LOCATION", "Mock location detected")
    if source == "mobile" and (lat is None or lng is None):
        await reject("LOCATION_REQUIRED", "Location is required for a mobile punch; enable GPS")
    rule = cfg.get(f"punch_{direction}_rule") or "inside_only"
    flag_ok = bool(cfg.get("allow_outside_with_flag"))
    override = await geo_policies.active_override(employee["_id"], work_date)
    loc = await geo_policies.evaluate_location(employee, cfg, work_date, lat, lng, override)
    inside, fence_id, distance = loc["inside"], loc["fence_id"], loc["distance_m"]
    # after an automatic punch-out for leaving the area, the next punch-in must be inside
    reentry = False
    if direction == "in" and loc["fences"]:
        last = await db.attendance_events.find_one({"employee_id": employee["_id"], "work_date": work_date,
                                                    "validation": {"$in": ["accepted", "flagged"]}}, sort=[("timestamp", -1)])
        reentry = bool(last and last.get("auto") and last.get("auto_reason") == "outside_area")
    must_be_inside = (rule == "inside_only" or reentry) and bool(loc["fences"])
    if not loc["fences"]:
        flags.append("NO_FENCE_CONFIGURED")
    if lat is None or lng is None:  # web punch without browser location
        if must_be_inside:
            if flag_ok and not reentry:
                flags.append("WEB_NO_LOCATION")
            else:
                await reject("LOCATION_REQUIRED", "Allow location access to punch: your geo policy needs your location")
        return fence_id, distance, inside, loc["schedule"]
    max_acc = float(cfg.get("gps_accuracy_m") or 100)
    if accuracy_m is not None and accuracy_m > max_acc and must_be_inside:
        if flag_ok and not reentry:
            flags.append("LOW_ACCURACY")
        else:
            await reject("LOW_ACCURACY", f"GPS accuracy {accuracy_m:.0f} m is worse than the allowed {max_acc:.0f} m")
    if inside is False and must_be_inside:
        if flag_ok and not reentry:
            flags.append("OUTSIDE_GEOFENCE")
        else:
            await reject("OUTSIDE_GEOFENCE", "You are outside the permitted location of your geo policy", {"distance_m": distance})
    return fence_id, distance, inside, loc["schedule"]


async def _legacy_checks(employee: dict, ctx: dict, rules: dict, work_date: str, *, source: str, lat, lng, accuracy_m,
                         mock_location: bool, fence_override_ids: list[str] | None, flags: list[str], reject) -> tuple:
    """Work-mode validation used when no geo policy applies (unchanged behaviour)."""
    wm, pol, mode, effective_mode, on_failure = ctx["wm"], ctx["pol"], ctx["mode"], ctx["effective_mode"], ctx["on_failure"]
    facility_id = employee.get("employment", {}).get("facility_id")
    if source not in pol["allowed_sources"]:
        await reject("SOURCE_NOT_ALLOWED", f"{source} punches are not allowed for work mode {mode}")
    if mock_location:
        await reject("MOCK_LOCATION", "Mock location detected")

    fence_id, distance, inside = None, None, None
    needs_location = effective_mode != "anywhere" and source in ("mobile",)
    if source == "mobile" and (lat is None or lng is None):
        await reject("LOCATION_REQUIRED", "Location is required for a mobile punch; use a kiosk or enable GPS")
    if accuracy_m is not None and lat is not None and accuracy_m > float(rules.get("max_gps_accuracy_m", 100)):
        if on_failure == "reject" and needs_location:
            await reject("LOW_ACCURACY", f"GPS accuracy {accuracy_m:.0f} m is worse than the allowed {rules.get('max_gps_accuracy_m')} m")
        flags.append("LOW_ACCURACY")

    if fence_override_ids is not None:  # kiosk / card captured at a registered entry point
        fences = await fences_for("ids", ids=fence_override_ids, date=work_date)
        if fences:
            inside, fence_id = True, fences[0]["_id"]
        else:  # device not mapped to an active fence: never assume "inside"
            inside = None
            flags.append("NO_FENCE_CONFIGURED")
    elif effective_mode != "anywhere" and lat is not None and lng is not None:
        if effective_mode == "office":
            fences = await fences_for("facility", facility_id=facility_id, date=work_date)
        elif effective_mode == "work_from_home":
            fences = await fences_for("ids", ids=[wm["home_fence_id"]] if wm.get("home_fence_id") else [], date=work_date)
        else:  # field
            fences = await fences_for("ids", ids=wm.get("zone_fence_ids") or [], date=work_date)
        if not fences:
            flags.append("NO_FENCE_CONFIGURED")
            inside = None
        else:
            inside = False
            for f in fences:
                ok, dist = inside_fence(f, lat, lng)
                if ok:
                    inside, fence_id, distance = True, f["_id"], dist
                    break
                distance = dist if distance is None or (dist is not None and dist < distance) else distance
        if inside is False:
            if on_failure == "reject":
                await reject("OUTSIDE_GEOFENCE", "You are outside the permitted location for your work mode",
                             {"distance_m": distance})
            if on_failure == "flag":
                flags.append("OUTSIDE_GEOFENCE")
    elif source == "web" and effective_mode == "office" and lat is None:
        flags.append("WEB_NO_LOCATION")
    return fence_id, distance, inside


async def auto_punch_out(employee: dict, work_date: str, ts: dt.datetime, reason: str, *, geo_policy_id: str | None = None,
                         geo_policy_version: int | None = None, inside: bool | None = None, distance_m: float | None = None,
                         ip: str | None = None) -> dict:
    """System out-punch closing an open session (reason: outside_area | end_of_day). No coordinates are stored."""
    emp_id = employee["_id"]
    event = {"_id": new_id(), "employee_id": emp_id, "facility_id": employee.get("employment", {}).get("facility_id"),
             "department_id": employee.get("employment", {}).get("department_id"), "work_date": work_date,
             "timestamp": ts, "server_received_at": utcnow(), "direction": "out", "source": "system",
             "mode": None, "location": None, "accuracy_m": None, "mock_flag": False, "inside_fence": inside, "fence_id": None,
             "distance_m": distance_m, "validation": "accepted", "flags": ["AUTO_PUNCH_OUT"], "review_status": None,
             "client_punch_id": None, "device_id": None, "capture_id": None, "shift_assignment_id": None,
             "geo_policy_id": geo_policy_id, "geo_policy_version": geo_policy_version, "auto": True, "auto_reason": reason}
    await db.attendance_events.insert_one(event)
    await audit("attendance.punch.auto_out", "attendance_event", event["_id"], actor_id=None,
                after={"employee_id": emp_id, "work_date": work_date, "reason": reason}, ip=ip)
    await publish("attendance.punched", {"employee_id": emp_id, "event_id": event["_id"], "work_date": work_date, "validation": "accepted"})
    await recompute_daily(emp_id, work_date)
    return event


# ---- daily derivation -------------------------------------------------------------------------

def _minutes(a: dt.datetime, b: dt.datetime) -> int:
    return max(0, int((b - a).total_seconds() // 60))


def build_sessions(events: list[dict]) -> list[dict]:
    """Pair counted punches (sorted by time) into in -> out sessions. A repeated 'in' while a session is open is
    ignored; an 'out' with no open session is ignored."""
    sessions: list[dict] = []
    cur: dict | None = None
    for e in events:
        if e["direction"] == "in":
            if cur is None:
                cur = {"in_at": e["timestamp"], "out_at": None, "minutes": 0, "in_inside": e.get("inside_fence"),
                       "out_inside": None, "in_distance_m": e.get("distance_m"), "out_distance_m": None, "auto_out": False,
                       "in_event_id": e["_id"], "out_event_id": None}
                sessions.append(cur)
        elif cur is not None:
            cur.update(out_at=e["timestamp"], minutes=_minutes(cur["in_at"], e["timestamp"]), out_inside=e.get("inside_fence"),
                       out_distance_m=e.get("distance_m"), auto_out=bool(e.get("auto")), out_event_id=e["_id"])
            cur = None
    return sessions


async def _geo_day(emp: dict, work_date: str, events: list[dict], sessions: list[dict]) -> dict:
    """Geo fields of a daily record: geo_policy_id/version, schedule (hybrid office/home) and out-of-location minutes
    (sessions whose punch-in was outside the fence + outside time seen by location pings)."""
    tagged = [e for e in events if e.get("geo_policy_id")]
    pid = tagged[-1]["geo_policy_id"] if tagged else None
    version = tagged[-1].get("geo_policy_version") if tagged else None
    schedule = next((e["schedule"] for e in reversed(tagged) if e.get("schedule")), None)
    if not pid:
        from app.modules.attendance import geo_policies
        pol, cfg = await geo_policies.policy_for(emp, work_date)
        if pol:
            pid, version = pol["_id"], cfg.get("version")
            ov = await geo_policies.active_override(emp["_id"], work_date)
            if ov and ov.get("kind") == "wfh":
                schedule = "home"
            elif pol["mode"] == "hybrid":
                office_days = (cfg.get("hybrid") or {}).get("office_days", [0, 1, 2, 3, 4])
                schedule = "office" if parse_date(work_date).weekday() in office_days else "home"
    outside = 0
    if sessions:
        pings = await db.attendance_location_pings.find({"employee_id": emp["_id"], "work_date": work_date}).sort("timestamp", 1).to_list(None)
        from app.modules.attendance.geo_policies import outside_minutes_in
        for s in sessions:
            if s["in_at"] is None:
                continue
            end = s["out_at"] or (pings[-1]["timestamp"] if pings and pings[-1]["timestamp"] > s["in_at"] else s["in_at"])
            if s.get("in_inside") is False:
                outside += _minutes(s["in_at"], end)
            elif pings:
                outside += outside_minutes_in(pings, s["in_at"], end)
    return {"geo_policy_id": pid, "geo_policy_version": version, "schedule": schedule, "out_of_location_minutes": outside}


async def recompute_daily(employee_id: str, work_date: str, *, force: bool = False) -> dict | None:
    """Idempotently derive attendance_daily from events + roster + leave + holidays + overlays."""
    emp = await db.employees.find_one({"_id": employee_id})
    if not emp:
        return None
    existing = await db.attendance_daily.find_one({"employee_id": employee_id, "work_date": work_date})
    if existing and existing.get("locked") and not force:
        return existing
    rules = await policy.value("attendance.rules", employee=emp)
    facility_id = emp.get("employment", {}).get("facility_id")
    events = await db.attendance_events.find({"employee_id": employee_id, "work_date": work_date,
                                              "$or": [{"validation": "accepted"}, {"validation": "flagged", "review_status": "approved"}]}
                                             ).sort("timestamp", 1).to_list(None)
    pending_flags = await db.attendance_events.count_documents({"employee_id": employee_id, "work_date": work_date,
                                                                "validation": "flagged", "review_status": "pending"})
    overlay = await db.regularizations.find_one({"employee_id": employee_id, "work_date": work_date, "status": "approved"},
                                                sort=[("decided_at", -1)])
    correction = await db.attendance_corrections.find_one({"employee_id": employee_id, "work_date": work_date}, sort=[("created_at", -1)])
    assignment = await db.roster_assignments.find_one({"employee_id": employee_id, "date": work_date, "status": "assigned"})
    shift = None
    if assignment and assignment.get("type") == "shift" and assignment.get("shift_id"):
        shift = await db.shifts.find_one({"_id": assignment["shift_id"]})
    kind = None
    if not assignment:  # no roster entry: the employee's own shift / rotation, else the company default shift
        from app.modules.shifts.assignments import default_for, virtual_assignment
        kind, dshift = await default_for(emp, work_date)
        if dshift:
            shift, assignment = dshift, virtual_assignment(dshift, work_date)
    default_off = kind == "off"
    leave = await calendar.approved_leave_on(employee_id, work_date)
    holiday = await calendar.holiday_on(facility_id, work_date, employee_id)
    # a roster entry or rotation decides the day; a fixed default shift still follows the company's weekly offs
    rostered = bool(assignment) and (not assignment.get("virtual") or kind == "rotation")
    weekly_off = (assignment or {}).get("type") == "off" or default_off or \
        (not rostered and await calendar.is_weekly_off(emp, work_date))
    # a half working day in the Work Schedule (e.g. Saturday half day) halves the hours needed
    hours_factor = 0.5 if (not rostered and not weekly_off and await calendar.schedule_day(emp, work_date) == "half") else 1.0

    ins = [e["timestamp"] for e in events if e["direction"] == "in"]
    outs_ = [e["timestamp"] for e in events if e["direction"] == "out"]
    first_in = min(ins) if ins else None
    last_out = max(outs_) if outs_ else None
    src = "punches"
    for ov, name in ((correction, "hr_correction"), (overlay, "regularization")):
        if ov:
            first_in = ov.get("in_at") or first_in
            last_out = ov.get("out_at") or last_out
            src = name
            break
    if last_out and first_in and last_out < first_in:
        last_out = None

    exceptions: list[str] = []
    status, late, early, worked = None, 0, 0, 0
    shift_minutes = (assignment or {}).get("minutes") or 0
    break_min = int((shift or {}).get("break_minutes", 0))
    today = today_local().isoformat()
    sessions = build_sessions(events)
    closed = [s for s in sessions if s["out_at"]]
    last_open = bool(sessions) and sessions[-1]["out_at"] is None
    if src != "punches":  # an HR correction / regularisation replaces the punches with one session
        sessions = [{"in_at": first_in, "out_at": last_out, "minutes": _minutes(first_in, last_out) if first_in and last_out else 0,
                     "in_inside": None, "out_inside": None, "in_distance_m": None, "out_distance_m": None, "auto_out": False}] \
            if first_in else []
        closed, last_open = [s for s in sessions if s["out_at"]], bool(sessions) and not sessions[0]["out_at"]
    multi = src == "punches" and len(sessions) > 1
    if multi:
        # several in/out sessions: worked time is the sum of the closed sessions (the gaps are the breaks)
        worked = sum(s["minutes"] for s in closed)
    elif first_in and last_out:
        worked = max(0, _minutes(first_in, last_out) - break_min)
    if (first_in and not last_out) or (last_open and work_date < today):
        exceptions.append("MISSING_CHECKOUT")
    in_progress = last_open and work_date == today
    if any(s.get("auto_out") for s in sessions):
        exceptions.append("AUTO_PUNCH_OUT")

    leave_half = bool(leave and leave.get("half_day"))
    leave_paid = bool(leave and not leave.get("unpaid"))
    if leave and not leave_half:
        status = "on_leave"
    elif first_in:
        status = "present"
        if assignment and assignment.get("type") == "shift":
            grace = int((shift or {}).get("grace_minutes", rules.get("grace_minutes", 10)))
            eog = int((shift or {}).get("early_out_grace_minutes", rules.get("early_out_grace_minutes", 10)))
            if (shift or {}).get("type") == "flexible":
                # flexible: late only after the latest allowed start; short only if the minimum hours are not worked
                start_by = assignment["start_at"]
                if shift.get("flex_latest_start"):
                    from app.modules.shifts.engine import shift_windows
                    start_by = shift_windows({"blocks": [{"start": shift["blocks"][0]["start"], "end": shift["flex_latest_start"]}]},
                                             work_date)[0][1].astimezone(dt.timezone.utc)
                late = max(0, _minutes(start_by, first_in) - grace) if first_in > start_by else 0
                need = int(shift.get("min_work_minutes") or 0)
                if last_out and not last_open and need and worked < need:
                    early = max(0, need - worked - eog)
            else:
                late = max(0, _minutes(assignment["start_at"], first_in) - grace) if first_in > assignment["start_at"] else 0
                if last_out and not last_open and last_out < assignment["end_at"]:
                    early = max(0, _minutes(last_out, assignment["end_at"]) - eog)
            if not rules.get("mark_late", True):
                late = 0
            if not rules.get("mark_early_out", True):
                early = 0
            if late:
                status = "late"
            if early and status == "present":
                status = "early_out"
        elif not (holiday or weekly_off):
            exceptions.append("NO_SHIFT")
        if last_out and rules.get("hour_rules"):
            # Attendance Timings: full day >= full_day_minutes, half day >= absent_below_minutes, else absent
            if holiday or weekly_off:
                pass  # work on a day off is never turned into an absence
            elif worked < int(rules.get("absent_below_minutes") or 0) * hours_factor:
                status = "absent"
            elif worked < int(rules.get("full_day_minutes", 480)) * hours_factor:
                status = "half_day"
        elif last_out and worked < int(rules.get("half_day_minutes", 240)) * hours_factor:
            status = "half_day"
    elif holiday:
        status = "holiday"
    elif weekly_off:
        status = "weekly_off"
    elif leave_half:
        status = "half_day"
    else:
        is_future = work_date >= today_local().isoformat()
        status = "not_marked" if is_future else "absent"
    if correction and correction.get("status"):  # HR correction may override the derived status (audited upstream)
        status = correction["status"]
        if status in ("absent", "on_leave", "holiday", "weekly_off"):
            late = early = 0
    elif in_progress and status in ("present", "early_out", "half_day", "absent"):
        status = "in_progress"  # today, currently punched in: the day is not final yet (late stays visible as late)

    # payable components (sum to 1 for a working day)
    present_units = 0.0
    paid_leave_units = unpaid_leave_units = lop = 0.0
    if status in ("present", "late", "early_out", "in_progress"):
        present_units = 1.0
    elif status == "half_day":
        present_units = 0.5 if first_in else 0.0
        if leave_half:
            paid_leave_units, unpaid_leave_units = (0.5, 0) if leave_paid else (0, 0.5)
        # whatever part of the day is neither worked nor paid leave is loss of pay (unpaid leave included)
        lop = 0.0 if (holiday or weekly_off) else max(0.0, round(1.0 - present_units - paid_leave_units, 2))
    elif status == "on_leave":
        paid_leave_units, unpaid_leave_units = (1.0, 0) if leave_paid else (0, 1.0)
        lop = unpaid_leave_units
    elif status == "absent":
        lop = 1.0

    # overtime candidate & night minutes
    ot_candidate = 0
    if worked:
        if holiday or weekly_off or not shift_minutes:
            ot_candidate = worked if (holiday or weekly_off) else 0
        else:
            extra = worked - shift_minutes
            if extra > int((shift or {}).get("ot_threshold_minutes", 30)):
                ot_candidate = extra
    night = 0
    if first_in and last_out:
        from app.modules.shifts.engine import night_minutes
        nw = (shift or {}).get("night_window") or rules.get("night_window")
        spans = [(s["in_at"], s["out_at"]) for s in closed] if multi else [(first_in, last_out)]
        night = night_minutes([(a.astimezone(org_tz()), b.astimezone(org_tz())) for a, b in spans], nw)
    ot_req = await db.overtime_requests.find_one({"employee_id": employee_id, "work_date": work_date})
    if ot_candidate and not ot_req:
        auto = not rules.get("overtime_requires_approval", True)
        ot_req = {"_id": new_id(), "employee_id": employee_id, "work_date": work_date, "candidate_minutes": ot_candidate,
                  "approved_minutes": ot_candidate if auto else 0, "status": "approved" if auto else "pending",
                  "department_id": emp["employment"].get("department_id"), "created_at": utcnow()}
        await db.overtime_requests.insert_one(ot_req)
    elif ot_req and ot_req["status"] == "pending" and ot_req["candidate_minutes"] != ot_candidate:
        await db.overtime_requests.update_one({"_id": ot_req["_id"]}, {"$set": {"candidate_minutes": ot_candidate}})
    if pending_flags:
        exceptions.append("FLAGGED_PUNCH_PENDING")
    geo = await _geo_day(emp, work_date, events, sessions)

    daily = {"employee_id": employee_id, "work_date": work_date, "facility_id": facility_id,
             "department_id": emp["employment"].get("department_id"),
             "shift_code": (assignment or {}).get("shift_code"), "shift_id": (assignment or {}).get("shift_id"),
             "first_in": first_in, "last_out": last_out, "worked_minutes": worked, "status": status,
             "late_minutes": late, "early_out_minutes": early, "night_minutes": night,
             "ot_candidate_minutes": ot_candidate, "ot_approved_minutes": (ot_req or {}).get("approved_minutes", 0) if ot_candidate else 0,
             "present_units": present_units, "paid_leave_units": paid_leave_units, "unpaid_leave_units": unpaid_leave_units,
             "holiday": bool(holiday) and not first_in, "weekly_off": bool(weekly_off) and not first_in, "lop": lop,
             "leave_request_id": (leave or {}).get("_id"), "source": src, "exceptions": exceptions,
             "correction_reason": (correction or {}).get("reason"),
             "sessions": sessions, "punch_in_count": sum(1 for e in events if e["direction"] == "in"),
             "punch_out_count": sum(1 for e in events if e["direction"] == "out"), "in_progress": in_progress, **geo,
             "updated_at": utcnow()}
    await db.attendance_daily.update_one({"employee_id": employee_id, "work_date": work_date},
                                         {"$set": daily, "$setOnInsert": {"_id": new_id(), "locked": False}}, upsert=True)
    await publish("attendance.daily.updated", {"employee_id": employee_id, "work_date": work_date, "status": status})
    return daily


async def period_summary(period: str, employee_ids: list[str] | None = None, facility_id: str | None = None) -> list[dict]:
    """Per-employee figures for a YYYY-MM period — what Payroll consumes.
    payable_days = present + paid_leave + holidays + weekly_off  (LOP days are excluded)."""
    start = f"{period}-01"
    y, m = map(int, period.split("-"))
    end = (dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)).isoformat()
    match: dict = {"work_date": {"$gte": start, "$lte": end}}
    if employee_ids:
        match["employee_id"] = {"$in": employee_ids}
    if facility_id:
        match["facility_id"] = facility_id
    pipeline = [{"$match": match}, {"$group": {
        "_id": "$employee_id",
        "present_days": {"$sum": "$present_units"}, "paid_leave_days": {"$sum": "$paid_leave_units"},
        "unpaid_leave_days": {"$sum": "$unpaid_leave_units"},
        "holidays": {"$sum": {"$cond": ["$holiday", 1, 0]}}, "weekly_offs": {"$sum": {"$cond": ["$weekly_off", 1, 0]}},
        "lop_days": {"$sum": "$lop"}, "late_count": {"$sum": {"$cond": [{"$gt": ["$late_minutes", 0]}, 1, 0]}},
        "ot_minutes": {"$sum": "$ot_approved_minutes"}, "night_minutes": {"$sum": "$night_minutes"},
        "days_recorded": {"$sum": 1}}}]
    rows = await (await db.attendance_daily.aggregate(pipeline)).to_list(None)
    for r in rows:
        r["employee_id"] = r.pop("_id")
        r["payable_days"] = round(r["present_days"] + r["paid_leave_days"] + r["holidays"] + r["weekly_offs"], 2)
        r["period"], r["period_days"] = period, (dt.date.fromisoformat(end) - dt.date.fromisoformat(start)).days + 1
    return rows
