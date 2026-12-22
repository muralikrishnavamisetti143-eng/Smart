"""Geo attendance screens: Policy Attendance (one geo policy, one day), Geo Reports (per employee per day) and
Monthly Attendance (codes grid, day changes with reasons, LOP calculation + overrides read by Payroll).

Reads the punch-session fields the punch engine stores on attendance_daily (sessions, punch counts,
out_of_location_minutes, in_progress, geo_policy_id, schedule); older records without them are derived from
attendance_events. Responses never carry raw coordinates or photos — only inside/outside and distance."""
from __future__ import annotations

import datetime as dt
import inspect
import re

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict
from app.core.rbac import Principal
from app.core.utils import new_id, org_tz, parse_date, today_local, utcnow
from app.modules.attendance import service as svc
from app.modules.attendance import views
from app.shared import policy
from app.shared.audit import audit

router = APIRouter(prefix="/attendance/geo", tags=["Attendance & Geo-fencing"])

register_indexes("attendance_monthly", [IndexModel([("employee_id", ASCENDING), ("month", ASCENDING)], unique=True),
                                        IndexModel([("month", ASCENDING)])])
register_indexes("attendance_monthly_days", [IndexModel([("employee_id", ASCENDING), ("date", ASCENDING)], unique=True),
                                             IndexModel([("month", ASCENDING)])])
register_indexes("attendance_monthly_reasons", [IndexModel([("month", ASCENDING), ("at", ASCENDING)])])

EMPLOYED = ["probation", "confirmed", "on_notice", "suspended"]
MODE_LABEL = {"office": "Office", "work_from_home": "Work From Home", "hybrid": "Hybrid", "anywhere": "Anywhere",
              "field": "Field"}
PREFERENCE_MODE = {"office": "office", "remote": "work_from_home", "wfh": "work_from_home", "work_from_home": "work_from_home",
                   "hybrid": "hybrid", "field": "field", "anywhere": "anywhere"}
MAX_REPORT_DAYS = 62
CODES = ("P", "HD", "A", "IP", "WO", "H", "PL", "PLN", "UL")
EDITABLE_CODES = ("P", "HD", "A", "WO", "H", "PL", "PLN", "UL")
CODE_STATUS = {"P": "present", "HD": "half_day", "A": "absent", "WO": "weekly_off", "H": "holiday",
               "PL": "on_leave", "PLN": "on_leave", "UL": "on_leave"}
TOTAL_FIELDS = ("lop", "P", "A", "HD", "PL", "PLN", "UL", "used", "balance")
DOW = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


# ---- helpers ------------------------------------------------------------------------------------------
def _check_date(d: str, name: str = "date") -> str:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d or ""):
        raise BusinessRuleError(f"{name} must be YYYY-MM-DD", code="VALIDATION_ERROR")
    return d


def _check_month(m: str) -> tuple[dt.date, dt.date]:
    if not re.fullmatch(r"\d{4}-\d{2}", m or ""):
        raise BusinessRuleError("month must be YYYY-MM", code="VALIDATION_ERROR")
    y, mo = map(int, m.split("-"))
    start = dt.date(y, mo, 1)
    return start, dt.date(y + (mo == 12), mo % 12 + 1, 1) - dt.timedelta(days=1)


def _dates(start: str, end: str) -> list[str]:
    d, last, res = parse_date(start), parse_date(end), []
    while d <= last:
        res.append(d.isoformat())
        d += dt.timedelta(days=1)
    return res


def _hm(t: dt.datetime | None) -> str:
    return t.astimezone(org_tz()).strftime("%H:%M") if t else ""


def _dur(minutes: int | float | None) -> str:
    m = int(minutes or 0)
    return f"{m // 60:02d}:{m % 60:02d}"


def _counted(e: dict) -> bool:
    return e.get("validation") == "accepted" or (e.get("validation") == "flagged" and e.get("review_status") != "rejected")


def _sessions_from_events(events: list[dict]) -> list[dict]:
    """Pair in/out punches in time order into sessions (an out without an in, or an in left open, stay unpaired)."""
    res: list[dict] = []
    cur: dict | None = None
    for e in sorted((x for x in events if _counted(x)), key=lambda x: x["timestamp"]):
        if e["direction"] == "in":
            if cur:
                res.append(cur)
            cur = {"in_at": e["timestamp"], "out_at": None, "minutes": 0, "in_inside": e.get("inside_fence"), "out_inside": None,
                   "in_distance_m": e.get("distance_m"), "out_distance_m": None, "auto_out": False}
        else:
            s = cur or {"in_at": None, "in_inside": None, "in_distance_m": None}
            s.update(out_at=e["timestamp"], out_inside=e.get("inside_fence"), out_distance_m=e.get("distance_m"),
                     auto_out=bool(e.get("auto")))
            s["minutes"] = svc._minutes(s["in_at"], s["out_at"]) if s.get("in_at") else 0
            res.append(s)
            cur = None
    if cur:
        res.append(cur)
    return res


def _day_view(daily: dict | None, events: list[dict], date: str, today: str) -> dict:
    daily = daily or {}
    sessions = daily.get("sessions") if isinstance(daily.get("sessions"), list) else _sessions_from_events(events)
    counted = [e for e in events if _counted(e)]
    ins = daily.get("punch_in_count")
    outs = daily.get("punch_out_count")
    if ins is None:
        ins = sum(1 for e in counted if e["direction"] == "in")
    if outs is None:
        outs = sum(1 for e in counted if e["direction"] == "out")
    if "sessions" in daily or daily.get("source") not in (None, "punches"):
        worked = int(daily.get("worked_minutes") or 0)
    else:
        closed = [s for s in sessions if s.get("in_at") and s.get("out_at")]
        worked = sum(int(s.get("minutes") or 0) for s in closed) if closed else int(daily.get("worked_minutes") or 0)
    if daily.get("out_of_location_minutes") is not None:
        out_loc = int(daily["out_of_location_minutes"])
    else:
        out_loc = sum(int(s.get("minutes") or 0) for s in sessions if s.get("in_inside") is False)
    if "in_progress" in daily:
        in_progress = bool(daily.get("in_progress"))
    else:
        in_progress = date == today and bool(sessions) and sessions[-1].get("in_at") is not None and sessions[-1].get("out_at") is None
    return {"sessions": sessions, "punch_in_count": ins, "punch_out_count": outs, "worked_minutes": worked,
            "out_of_location_minutes": out_loc, "in_progress": in_progress}


def _status(daily: dict | None, in_progress: bool) -> str:
    s = (daily or {}).get("status") or "absent"
    if in_progress or s == "in_progress":
        return "in_progress"
    return {"weekly_off": "week_off", "early_out": "present", "not_marked": "absent"}.get(s, s)


async def _call(fn, *args):
    r = fn(*args)
    return await r if inspect.isawaitable(r) else r


def _gp_module():
    try:
        from app.modules.attendance import geo_policies as gp  # G1 (optional: may not exist yet)
        return gp
    except ImportError:
        return None


def _published_config(doc: dict, date: str) -> tuple[int | None, dict]:
    pub = [v for v in doc.get("versions") or [] if v.get("status") == "published"]
    ok_ = sorted((v for v in pub if (v.get("effective_from") or "") <= date), key=lambda v: v.get("version") or 0)
    v = ok_[-1] if ok_ else next((x for x in pub if x.get("version") == doc.get("current_version")), None)
    if not v:
        v = next((x for x in doc.get("versions") or [] if x.get("version") == doc.get("draft_version")), None)
    return ((v or {}).get("version"), (v or {}).get("config") or {})


async def _policy_info(policy_id: str, date: str) -> dict:
    """{id, name, mode, mode_label, kind: geo|mode, locations:[{id,name,radius_m}]} for a geo policy or a bare work mode."""
    doc = await db.geo_policies.find_one({"_id": policy_id, "deleted": {"$ne": True}})
    if doc:
        version, cfg = _published_config(doc, date)
        ids = cfg.get("location_ids") or []
        fences = await db.geo_fences.find({"_id": {"$in": ids}}, {"name": 1, "radius_m": 1}).to_list(None) if ids else []
        return {"id": doc["_id"], "name": doc.get("name"), "mode": doc.get("mode"), "mode_label": MODE_LABEL.get(doc.get("mode"), doc.get("mode")),
                "kind": "geo", "version": version,
                "locations": [{"id": f["_id"], "name": f["name"], "radius_m": f.get("radius_m")} for f in fences]}
    if policy_id in MODE_LABEL:
        kinds = {"office": ["facility"], "hybrid": ["facility"], "field": ["zone"]}.get(policy_id, [])
        fences = await db.geo_fences.find({"type": {"$in": kinds}, "active": True}, {"name": 1, "radius_m": 1}).to_list(None) if kinds else []
        return {"id": policy_id, "name": MODE_LABEL[policy_id], "mode": policy_id, "mode_label": MODE_LABEL[policy_id], "kind": "mode",
                "version": None, "locations": [{"id": f["_id"], "name": f["name"], "radius_m": f.get("radius_m")} for f in fences]}
    raise BusinessRuleError("Geo policy not found", code="NOT_FOUND", status_code=404)


async def _modes_on(emps: list[dict], date: str) -> dict[str, str]:
    ids = [e["_id"] for e in emps]
    cur = {e["_id"]: PREFERENCE_MODE.get(str((e.get("employment") or {}).get("work_preference") or "office").lower(), "office")
           for e in emps}
    async for r in db.employee_work_mode.find({"employee_id": {"$in": ids}, "effective_from": {"$lte": date}}).sort(
            [("effective_from", 1), ("created_at", 1)]):
        cur[r["employee_id"]] = r.get("mode") or cur[r["employee_id"]]
    return cur


async def _members(pol: dict, emps: list[dict], date: str) -> list[dict]:
    """Employees whose policy on `date` is `pol`."""
    gp = _gp_module()
    if pol["kind"] == "geo" and gp is not None and hasattr(gp, "policy_for"):
        res = []
        for e in emps:
            r = await _call(gp.policy_for, e, date)
            pdoc = r[0] if isinstance(r, (tuple, list)) else r
            if pdoc and (pdoc.get("_id") or pdoc.get("id")) == pol["id"]:
                res.append(e)
        return res
    if pol["kind"] == "geo":  # no punch-engine helper: explicit assignment, else the employee's mode
        explicit = {x["employee_id"]: x.get("policy_id") async for x in db.employee_geo_policy.find(
            {"employee_id": {"$in": [e["_id"] for e in emps]}})}
        modes = await _modes_on(emps, date)
        return [e for e in emps if explicit.get(e["_id"]) == pol["id"]
                or (e["_id"] not in explicit and modes[e["_id"]] == pol["mode"])]
    modes = await _modes_on(emps, date)
    return [e for e in emps if modes[e["_id"]] == pol["mode"]]


async def _scoped_employees(p: Principal, department_id: str | None, until: str) -> list[dict]:
    conds: list[dict] = [p.filter("attendance.view", emp="_id", dept="employment.department_id", fac="employment.facility_id"),
                         {"lifecycle_state": {"$in": EMPLOYED}}, {"employment.doj": {"$lte": until}}]
    if department_id:
        conds.append({"employment.department_id": department_id})
    return await db.employees.find({"$and": conds}).sort("employee_code", 1).to_list(None)


async def _ensure_dailies(emps: list[dict], start: str, end: str) -> dict[tuple[str, str], dict]:
    """Daily records for the range; past days that were never derived are derived now (idempotent)."""
    ids = [e["_id"] for e in emps]
    rows = {(d["employee_id"], d["work_date"]): d for d in await db.attendance_daily.find(
        {"employee_id": {"$in": ids}, "work_date": {"$gte": start, "$lte": end}}).to_list(None)}
    today = today_local().isoformat()
    for e in emps:
        doj = (e.get("employment") or {}).get("doj") or "0000"
        for d in _dates(start, min(end, today)):
            if d >= doj and (e["_id"], d) not in rows:
                daily = await svc.recompute_daily(e["_id"], d)
                if daily:
                    rows[(e["_id"], d)] = daily
    return rows


async def _events(ids: list[str], start: str, end: str) -> dict[tuple[str, str], list[dict]]:
    res: dict[tuple[str, str], list[dict]] = {}
    async for e in db.attendance_events.find({"employee_id": {"$in": ids}, "work_date": {"$gte": start, "$lte": end}},
                                             {"location": 0, "selfie_file_id": 0}).sort("timestamp", 1):
        res.setdefault((e["employee_id"], e["work_date"]), []).append(e)
    return res


def _file(data: bytes, ctype: str, name: str) -> Response:
    return Response(data, media_type=ctype, headers={"Content-Disposition": f'attachment; filename="{name}"'})


def _render_xlsx(columns: list[dict], rows: list[dict], title: str, p: Principal) -> tuple[bytes, str, str]:
    from app.modules.reports.exports import render
    return render(columns, rows, "xlsx", title=title, watermark=f"{p.email or p.user_id} · {utcnow():%Y-%m-%d %H:%M} UTC")


# ---- policy options -----------------------------------------------------------------------------------
@router.get("/policy-options", summary="Geo policies to pick on the attendance screens (work modes when none are set up)")
async def policy_options(_p: Principal = Depends(require("attendance.view"))):
    docs = await db.geo_policies.find({"deleted": {"$ne": True}}).sort("name", 1).to_list(None)
    if docs:
        return [{"id": d["_id"], "name": d.get("name"), "mode": d.get("mode"), "mode_label": MODE_LABEL.get(d.get("mode"), d.get("mode")),
                 "status": d.get("status", "active"), "kind": "geo"} for d in docs]
    return [{"id": m, "name": label, "mode": m, "mode_label": label, "status": "active", "kind": "mode"} for m, label in MODE_LABEL.items()]


# ---- policy attendance ----------------------------------------------------------------------------------
@router.get("/policy-attendance", summary="Employees on one geo policy with their punches / hours / status for a day")
async def policy_attendance(policy_id: str, date: str | None = None, department_id: str | None = None,
                            p: Principal = Depends(require("attendance.view"))):
    date = _check_date(date or today_local().isoformat())
    pol = await _policy_info(policy_id, date)
    emps = await _members(pol, await _scoped_employees(p, department_id, date), date)
    ids = [e["_id"] for e in emps]
    dailies = await _ensure_dailies(emps, date, date)
    evs = await _events(ids, date, date)
    names = await views.briefs(ids)
    today = today_local().isoformat()
    items = []
    for e in emps:
        daily = dailies.get((e["_id"], date))
        v = _day_view(daily, evs.get((e["_id"], date), []), date, today)
        b = names.get(e["_id"]) or {}
        items.append({"employee_id": e["_id"], "name": b.get("name"), "code": b.get("employee_code"), "employee": b,
                      "punch_in_count": v["punch_in_count"], "punch_out_count": v["punch_out_count"],
                      "worked_minutes": v["worked_minutes"], "out_of_location_minutes": v["out_of_location_minutes"],
                      "status": _status(daily, v["in_progress"]), "late_minutes": int((daily or {}).get("late_minutes") or 0)})
    return {"policy": pol, "date": date, "items": items}


async def _schedule(emp: dict, daily: dict | None, date: str) -> str | None:
    if daily and "schedule" in daily:
        return daily.get("schedule")
    wm = await svc.work_mode_for(emp["_id"], date)
    if wm.get("mode") != "hybrid":
        return None
    office_days = (wm.get("schedule") or {}).get("office_days", [0, 1, 2, 3, 4])
    return "office" if parse_date(date).weekday() in office_days else "home"


@router.get("/day/{employee_id}/{date}", summary="One employee-day: first in / last out with location check, sessions (no coordinates)")
async def day_detail(employee_id: str, date: str, p: Principal = Depends(get_principal)):
    _check_date(date)
    emp_id = p.employee_id if employee_id == "me" else employee_id
    emp = await get_or_404(db.employees, emp_id or "", "Employee")
    if emp_id != p.employee_id:
        p.ensure_access("attendance.view", employee_id=emp_id, department_id=emp["employment"].get("department_id"),
                        facility_id=emp["employment"].get("facility_id"))
    daily = (await _ensure_dailies([emp], date, date)).get((emp_id, date)) if emp.get("lifecycle_state") in EMPLOYED else \
        await db.attendance_daily.find_one({"employee_id": emp_id, "work_date": date})
    events = (await _events([emp_id], date, date)).get((emp_id, date), [])
    v = _day_view(daily, events, date, today_local().isoformat())
    sess = v["sessions"]
    first = next((s for s in sess if s.get("in_at")), None)
    last = next((s for s in reversed(sess) if s.get("out_at")), None)
    first_in = (daily or {}).get("first_in") or (first or {}).get("in_at")
    last_out = (daily or {}).get("last_out") or (last or {}).get("out_at")
    return {
        "employee": (await views.briefs([emp_id])).get(emp_id), "date": date,
        "first_in": first_in, "in_location": {"inside": (first or {}).get("in_inside"), "distance_m": (first or {}).get("in_distance_m")},
        "last_out": last_out, "out_auto": bool((last or {}).get("auto_out")),
        "out_location": {"inside": (last or {}).get("out_inside"), "distance_m": (last or {}).get("out_distance_m")},
        "punches": f"{v['punch_in_count']} in / {v['punch_out_count']} out",
        "punch_in_count": v["punch_in_count"], "punch_out_count": v["punch_out_count"],
        "hours": svc._minutes(first_in, last_out) if first_in and last_out else 0,
        "worked_minutes": v["worked_minutes"], "out_of_location_minutes": v["out_of_location_minutes"],
        "schedule": await _schedule(emp, daily, date), "status": _status(daily, v["in_progress"]),
        "late_minutes": int((daily or {}).get("late_minutes") or 0), "in_progress": v["in_progress"],
        "correction_reason": (daily or {}).get("correction_reason"),
        "sessions": [{"n": i + 1, "date": date, "in": s.get("in_at"), "out": s.get("out_at"), "minutes": int(s.get("minutes") or 0),
                      "auto": bool(s.get("auto_out")), "in_inside": s.get("in_inside"), "out_inside": s.get("out_inside")}
                     for i, s in enumerate(sess)],
    }


# ---- geo report -------------------------------------------------------------------------------------------
REPORT_COLUMNS = [{"key": "employee", "label": "Employee"}, {"key": "code", "label": "Emp ID"}, {"key": "date", "label": "Date"},
                  {"key": "day", "label": "Day"}, {"key": "records", "label": "Records (In/Out)"},
                  {"key": "first_in", "label": "First In"}, {"key": "last_out", "label": "Last Out"},
                  {"key": "worked", "label": "Worked Hours"}, {"key": "out_of_location", "label": "Out of Location"},
                  {"key": "status", "label": "Status"}]


@router.get("/report", summary="Per employee per day: punches, first in / last out, worked and out-of-location time, status")
async def geo_report(policy_id: str, request: Request, date_from: str = Query(..., alias="from"), date_to: str = Query(..., alias="to"),
                     department_id: str | None = None, format: str = "json", p: Principal = Depends(require("attendance.view"))):
    start = _check_date(date_from, "from")
    end = _check_date(date_to, "to")
    dates = _dates(start, end)
    if not dates or len(dates) > MAX_REPORT_DAYS:
        raise BusinessRuleError(f"Choose a range of 1-{MAX_REPORT_DAYS} days", code="VALIDATION_ERROR")
    pol = await _policy_info(policy_id, end)
    emps = await _members(pol, await _scoped_employees(p, department_id, end), end)
    ids = [e["_id"] for e in emps]
    dailies = await _ensure_dailies(emps, start, end)
    evs = await _events(ids, start, end)
    names = await views.briefs(ids)
    today = today_local().isoformat()
    rows = []
    for e in emps:
        b = names.get(e["_id"]) or {}
        doj = (e.get("employment") or {}).get("doj") or "0000"
        for d in dates:
            if d < doj or d > today:
                continue
            daily = dailies.get((e["_id"], d))
            v = _day_view(daily, evs.get((e["_id"], d), []), d, today)
            rows.append({"employee_id": e["_id"], "employee": b.get("name"), "code": b.get("employee_code"), "date": d,
                         "day": DOW[parse_date(d).weekday()], "punch_in_count": v["punch_in_count"], "punch_out_count": v["punch_out_count"],
                         "records": f"{v['punch_in_count']} / {v['punch_out_count']}",
                         "first_in": _hm((daily or {}).get("first_in")), "last_out": _hm((daily or {}).get("last_out")),
                         "worked_minutes": v["worked_minutes"], "worked": _dur(v["worked_minutes"]),
                         "out_of_location_minutes": v["out_of_location_minutes"], "out_of_location": _dur(v["out_of_location_minutes"]),
                         "status": _status(daily, v["in_progress"])})
    await audit("attendance.geo_report.run", "attendance", None, actor_id=p.user_id,
                meta={"policy_id": policy_id, "from": start, "to": end, "format": format}, ip=client_ip(request))
    if format.lower() in ("xlsx", "excel"):
        data, ctype, ext = _render_xlsx(REPORT_COLUMNS, rows, f"Geo report {start} to {end}", p)
        return _file(data, ctype, f"geo-report-{start}-{end}.{ext}")
    return {"policy": pol, "from": start, "to": end, "items": rows}


# ---- monthly attendance -------------------------------------------------------------------------------------
async def _leaves(ids: list[str], start: str, end: str) -> dict[tuple[str, str], tuple[dict, dict]]:
    """(employee, date) -> (approved leave request, its leave type)."""
    reqs = await db.leave_requests.find({"employee_id": {"$in": ids}, "status": "approved", "from_date": {"$lte": end},
                                         "to_date": {"$gte": start}}).sort("created_at", 1).to_list(None)
    types = {t["code"]: t for t in await db.leave_types.find({"code": {"$in": list({r.get("leave_type_code") for r in reqs})}}).to_list(None)}
    res: dict[tuple[str, str], tuple[dict, dict]] = {}
    for r in reqs:
        for d in _dates(max(start, r["from_date"]), min(end, r["to_date"])):
            res[(r["employee_id"], d)] = (r, types.get(r.get("leave_type_code")) or {})
    return res


def _leave_code(req: dict, ltype: dict, date: str) -> str:
    if ltype.get("paid", True) and not req.get("unpaid"):
        return "PL"
    applied = req.get("created_at")
    applied_day = applied.astimezone(org_tz()).date().isoformat() if isinstance(applied, dt.datetime) else (applied or date)[:10]
    return "PLN" if ltype.get("planned", True) and applied_day < date else "UL"


async def _gps_issue_days(ids: list[str], start: str, end: str) -> set[tuple[str, str]]:
    """Dates with an approved GPS-issue geo request (punches that day count as present)."""
    res: set[tuple[str, str]] = set()
    try:
        async for g in db.geo_requests.find({"employee_id": {"$in": ids}, "kind": "gps_issue"}):
            per = next((g[k] for k in ("date_status", "statuses", "date_statuses", "dates") if isinstance(g.get(k), dict)), None)
            if per is None and g.get("status") == "approved":
                per = dict.fromkeys(g.get("dates") or [], "approved")
            for d, st in (per or {}).items():
                if st == "approved" and start <= d <= end:
                    res.add((g["employee_id"], d))
    except Exception:  # noqa: BLE001 — geo requests are optional here
        return res
    return res


def _code(daily: dict | None, view: dict, leave: tuple[dict, dict] | None, date: str, today: str, gps_ok: bool) -> str | None:
    if date > today:
        return None
    st = (daily or {}).get("status")
    if view["in_progress"] or st == "in_progress":
        return "IP"
    if st in ("present", "late", "early_out"):
        return "P"
    if st == "half_day":
        return "HD"
    if st == "weekly_off":
        return "WO"
    if st == "holiday":
        return "H"
    if st == "on_leave" or (leave and st in (None, "absent", "not_marked")):
        if leave:
            return _leave_code(leave[0], leave[1], date)
        return "PL" if (daily or {}).get("paid_leave_units") else "UL"
    if st == "absent":
        return "P" if gps_ok and view["punch_in_count"] else "A"
    return None


async def _monthly_rows(p: Principal, month: str, policy_id: str | None, department_id: str | None,
                        only: list[dict] | None = None) -> tuple[dict | None, list[dict], list[dict]]:
    start_d, end_d = _check_month(month)
    start, end = start_d.isoformat(), end_d.isoformat()
    emps = only if only is not None else await _scoped_employees(p, department_id, end)
    pol = None
    if policy_id:
        pol = await _policy_info(policy_id, end)
        emps = await _members(pol, emps, end)
    ids = [e["_id"] for e in emps]
    dailies = await _ensure_dailies(emps, start, end)
    evs = await _events(ids, start, end)
    leaves = await _leaves(ids, start, end)
    gps = await _gps_issue_days(ids, start, end)
    day_over = {(x["employee_id"], x["date"]): x for x in await db.attendance_monthly_days.find(
        {"employee_id": {"$in": ids}, "month": month}).to_list(None)}
    monthly = {x["employee_id"]: x for x in await db.attendance_monthly.find({"employee_id": {"$in": ids}, "month": month}).to_list(None)}
    names = await views.briefs(ids)
    today = today_local().isoformat()
    dates = _dates(start, end)
    rows = []
    for e in emps:
        emp_id = e["_id"]
        doj = (e.get("employment") or {}).get("doj") or "0000"
        allowance = float((await policy.value("attendance.monthly_leaves", employee=e)).get("count", 1) or 0)
        codes: dict[str, str | None] = {}
        hd_lop = 0.0
        for d in dates:
            day = int(d[-2:])
            if d < doj:
                codes[str(day)] = None
                continue
            daily = dailies.get((emp_id, d))
            ov = day_over.get((emp_id, d))
            c = ov["code"] if ov and d <= today else _code(daily, _day_view(daily, evs.get((emp_id, d), []), d, today),
                                                          leaves.get((emp_id, d)), d, today, (emp_id, d) in gps)
            codes[str(day)] = c
            if c == "HD":
                hd_lop += float((daily or {}).get("lop", 0.5) if not ov else 0.5)
        totals = {k: sum(1 for c in codes.values() if c == k) for k in ("P", "A", "HD", "PL", "PLN", "UL", "WO", "H", "IP")}
        used = totals["PLN"] + totals["UL"]
        lop_est = round(totals["A"] + hd_lop + max(0.0, used - allowance), 2)
        m = monthly.get(emp_id) or {}
        overrides = m.get("overrides") or {}
        shown = {**totals, **{k: o["value"] for k, o in overrides.items() if k in totals}}
        used_shown = overrides.get("used", {}).get("value", used)
        balance = overrides.get("balance", {}).get("value", max(0.0, allowance - used))
        b = names.get(emp_id) or {}
        rows.append({"employee_id": emp_id, "employee": b, "name": b.get("name"), "code": b.get("employee_code"),
                     "codes": codes, "totals": shown, "monthly_leaves": allowance, "used": used_shown, "balance": balance,
                     "lop": m.get("lop") if m else None, "lop_estimate": lop_est, "lop_calculated": bool(m),
                     "calculated_at": m.get("calculated_at"), "stale": bool(m.get("stale")),
                     "overrides": {k: {"value": o.get("value"), "previous": o.get("previous"), "reason": o.get("reason")}
                                   for k, o in overrides.items()},
                     "changed_days": {str(int(x["date"][-2:])): x.get("reason") for (eid, _d), x in day_over.items() if eid == emp_id},
                     "_lop_computed": lop_est, "_totals_raw": totals, "_used_raw": used, "_allowance": allowance})
    return pol, [{"d": int(d[-2:]), "date": d, "dow": DOW[parse_date(d).weekday()]} for d in dates], rows


def _public(row: dict) -> dict:
    return {k: v for k, v in row.items() if not k.startswith("_")}


@router.get("/monthly", summary="Monthly attendance codes grid with leave allowance, LOP and overrides")
async def monthly(month: str, request: Request, policy_id: str | None = None, department_id: str | None = None, format: str = "json",
                  p: Principal = Depends(require("attendance.view"))):
    pol, days, rows = await _monthly_rows(p, month, policy_id, department_id)
    _, end = _check_month(month)
    reasons = await db.attendance_monthly_reasons.count_documents({"month": month, "employee_id": {"$in": [r["employee_id"] for r in rows]}})
    if format.lower() in ("xlsx", "excel"):
        cols = [{"key": "name", "label": "Employee"}, {"key": "code", "label": "Emp ID"}]
        cols += [{"key": f"d{d['d']}", "label": f"{d['d']:02d} {d['dow']}"} for d in days]
        cols += [{"key": k, "label": k} for k in ("P", "A", "HD", "PL", "PLN", "UL")]
        cols += [{"key": "monthly_leaves", "label": "Monthly Leaves"}, {"key": "used", "label": "Used"},
                 {"key": "balance", "label": "Balance"}, {"key": "lop", "label": "LOP"}]
        flat = [{"name": r["name"], "code": r["code"], **{f"d{k}": v or "" for k, v in r["codes"].items()}, **r["totals"],
                 "monthly_leaves": r["monthly_leaves"], "used": r["used"], "balance": r["balance"], "lop": r["lop"]} for r in rows]
        await audit("attendance.monthly.export", "attendance", None, actor_id=p.user_id, meta={"month": month}, ip=client_ip(request))
        data, ctype, ext = _render_xlsx(cols, flat, f"Monthly attendance {month}", p)
        return _file(data, ctype, f"monthly-attendance-{month}.{ext}")
    return {"month": month, "policy": pol, "days": days, "rows": [_public(r) for r in rows],
            "lop_calculated": bool(rows) and all(r["lop_calculated"] for r in rows),
            "can_calculate": today_local() >= end, "reasons_count": reasons, "codes": list(CODES)}


class DayCodeIn(BaseModel):
    employee_id: str
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    code: str = Field(..., pattern="^(P|HD|A|WO|H|PL|PLN|UL)$")
    reason: str = Field(..., min_length=3, max_length=500)


@router.post("/monthly/day", summary="Change one day's code (dates up to today) with a reason; recorded as an HR correction")
async def monthly_day(body: DayCodeIn, request: Request, p: Principal = Depends(require("attendance.correct"))):
    if body.date > today_local().isoformat():
        raise BusinessRuleError("Only days up to today can be changed", code="FUTURE_DATE")
    emp = await get_or_404(db.employees, body.employee_id, "Employee")
    p.ensure_access("attendance.correct", employee_id=emp["_id"], department_id=emp["employment"].get("department_id"),
                    facility_id=emp["employment"].get("facility_id"))
    if await svc.period_locked(body.date, emp["employment"].get("facility_id")):
        raise BusinessRuleError(f"{body.date} is in a locked period", code="PERIOD_LOCKED")
    month = body.date[:7]
    prev = await db.attendance_monthly_days.find_one({"employee_id": emp["_id"], "date": body.date})
    if not prev:
        _, _, rows = await _monthly_rows(p, month, None, None, only=[emp])
        prev_code = (rows[0]["codes"].get(str(int(body.date[-2:]))) if rows else None)
    else:
        prev_code = prev["code"]
    now = utcnow()
    await db.attendance_corrections.insert_one({"_id": new_id(), "employee_id": emp["_id"], "work_date": body.date, "in_at": None,
                                                "out_at": None, "status": CODE_STATUS[body.code], "reason": body.reason,
                                                "by": p.user_id, "created_at": now, "source": "monthly_attendance"})
    await svc.recompute_daily(emp["_id"], body.date)
    await db.attendance_monthly_days.update_one({"employee_id": emp["_id"], "date": body.date}, {
        "$set": {"month": month, "code": body.code, "previous": prev_code, "reason": body.reason, "by": p.user_id, "at": now},
        "$setOnInsert": {"_id": new_id()}}, upsert=True)
    await db.attendance_monthly_reasons.insert_one({"_id": new_id(), "month": month, "employee_id": emp["_id"], "kind": "day",
                                                    "date": body.date, "field": None, "value": body.code, "previous": prev_code,
                                                    "reason": body.reason, "by": p.user_id, "at": now})
    await db.attendance_monthly.update_one({"employee_id": emp["_id"], "month": month}, {"$set": {"stale": True}})
    await audit("attendance.monthly.day", "employee", emp["_id"], actor_id=p.user_id, before={"code": prev_code},
                after={"date": body.date, "code": body.code, "reason": body.reason}, ip=client_ip(request))
    return {"employee_id": emp["_id"], "date": body.date, "code": body.code, "previous": prev_code}


class CalcIn(BaseModel):
    month: str = Field(..., pattern=r"^\d{4}-\d{2}$")
    policy_id: str | None = None
    department_id: str | None = None


@router.post("/monthly/calculate-lop", summary="Calculate loss of pay for the month (after its last day); Payroll reads it")
async def calculate_lop(body: CalcIn, request: Request, p: Principal = Depends(require("attendance.correct"))):
    _, end = _check_month(body.month)
    if today_local() < end:
        raise Conflict(f"LOP can be calculated from {end.isoformat()} (the last day of the month)", code="MONTH_NOT_ENDED")
    _, _, rows = await _monthly_rows(p, body.month, body.policy_id, body.department_id)
    now = utcnow()
    for r in rows:
        prev = await db.attendance_monthly.find_one({"employee_id": r["employee_id"], "month": body.month}) or {}
        overrides = prev.get("overrides") or {}
        lop = overrides["lop"]["value"] if "lop" in overrides else r["_lop_computed"]
        await db.attendance_monthly.update_one({"employee_id": r["employee_id"], "month": body.month}, {
            "$set": {"totals": r["_totals_raw"], "monthly_leaves": r["_allowance"], "used": r["_used_raw"],
                     "balance": max(0.0, r["_allowance"] - r["_used_raw"]), "lop_computed": r["_lop_computed"], "lop": lop,
                     "overrides": overrides, "policy_id": body.policy_id, "calculated_at": now, "calculated_by": p.user_id,
                     "stale": False},
            "$setOnInsert": {"_id": new_id()}}, upsert=True)
    await audit("attendance.monthly.calculate_lop", "attendance", None, actor_id=p.user_id,
                after={"month": body.month, "employees": len(rows), "policy_id": body.policy_id}, ip=client_ip(request))
    return {"month": body.month, "calculated": len(rows), "lop_total": round(sum(
        (r.get("lop") if r.get("lop") is not None else 0) for r in await db.attendance_monthly.find(
            {"month": body.month, "employee_id": {"$in": [x["employee_id"] for x in rows]}}).to_list(None)), 2)}


class TotalIn(BaseModel):
    employee_id: str
    month: str = Field(..., pattern=r"^\d{4}-\d{2}$")
    field: str = Field(..., pattern="^(lop|P|A|HD|PL|PLN|UL|used|balance)$")
    value: float = Field(..., ge=0, le=31)
    reason: str = Field(..., min_length=3, max_length=500)


@router.post("/monthly/total", summary="Override a monthly total (LOP etc.) with a reason — after LOP is calculated")
async def monthly_total(body: TotalIn, request: Request, p: Principal = Depends(require("attendance.correct"))):
    emp = await get_or_404(db.employees, body.employee_id, "Employee")
    p.ensure_access("attendance.correct", employee_id=emp["_id"], department_id=emp["employment"].get("department_id"),
                    facility_id=emp["employment"].get("facility_id"))
    doc = await db.attendance_monthly.find_one({"employee_id": emp["_id"], "month": body.month})
    if not doc:
        raise Conflict("Calculate LOP for this month first", code="LOP_NOT_CALCULATED")
    overrides = doc.get("overrides") or {}
    if body.field == "lop":
        previous = doc.get("lop")
    elif body.field in ("used", "balance"):
        previous = (overrides.get(body.field) or {}).get("value", doc.get(body.field))
    else:
        previous = (overrides.get(body.field) or {}).get("value", (doc.get("totals") or {}).get(body.field))
    now = utcnow()
    sets: dict = {f"overrides.{body.field}": {"value": body.value, "previous": previous, "reason": body.reason, "by": p.user_id, "at": now}}
    if body.field == "lop":
        sets["lop"] = body.value
    await db.attendance_monthly.update_one({"_id": doc["_id"]}, {"$set": sets})
    await db.attendance_monthly_reasons.insert_one({"_id": new_id(), "month": body.month, "employee_id": emp["_id"], "kind": "total",
                                                    "date": None, "field": body.field, "value": body.value, "previous": previous,
                                                    "reason": body.reason, "by": p.user_id, "at": now})
    await audit("attendance.monthly.total", "employee", emp["_id"], actor_id=p.user_id, before={body.field: previous},
                after={"month": body.month, body.field: body.value, "reason": body.reason}, ip=client_ip(request))
    return {"employee_id": emp["_id"], "month": body.month, "field": body.field, "value": body.value, "previous": previous}


@router.get("/monthly/reasons", summary="Day changes and total overrides made for a month, with reasons")
async def monthly_reasons(month: str, p: Principal = Depends(require("attendance.view"))):
    _check_month(month)
    docs = await db.attendance_monthly_reasons.find({"month": month}).sort("at", -1).to_list(2000)
    if p.scope_of("attendance.view") != "all":
        allowed = set(await db.employees.distinct("_id", p.filter("attendance.view", emp="_id", dept="employment.department_id",
                                                                   fac="employment.facility_id")))
        docs = [d for d in docs if d["employee_id"] in allowed]
    names = await views.briefs([d["employee_id"] for d in docs])
    users = await views.user_briefs([d.get("by") for d in docs])
    return [{"id": d["_id"], "employee": names.get(d["employee_id"]), "employee_id": d["employee_id"], "kind": d["kind"],
             "date": d.get("date"), "field": d.get("field"), "value": d.get("value"), "previous": d.get("previous"),
             "reason": d.get("reason"), "by": (users.get(d.get("by") or "") or {}).get("name"), "at": d.get("at")} for d in docs]
