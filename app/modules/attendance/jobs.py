"""Attendance background jobs: no-show / missing check-out detection, nightly derivation, location minimisation."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import today_local, utcnow
from app.modules.attendance.geo_policies import local_day_end
from app.modules.attendance.service import auto_punch_out, recompute_daily
from app.shared import policy
from app.shared.events import publish
from app.shared.notifications import notify


@job("attendance.no_show", minutes=10)
async def no_show_detector() -> int:
    now = utcnow()
    today = today_local()
    n = 0
    for d in (today - dt.timedelta(days=1), today):
        async for a in db.roster_assignments.find({"date": d.isoformat(), "status": "assigned", "type": "shift",
                                                   "start_at": {"$lte": now - dt.timedelta(minutes=15)}, "end_at": {"$gte": now}}):
            has_in = await db.attendance_events.find_one({"employee_id": a["employee_id"], "work_date": a["date"], "direction": "in"})
            if has_in:
                continue
            dept = await db.departments.find_one({"_id": a["department_id"]}, {"head_employee_id": 1})
            emp = await db.employees.find_one({"_id": a["employee_id"]}, {"employment.manager_id": 1})
            mgrs = {x for x in ((dept or {}).get("head_employee_id"), (emp or {}).get("employment", {}).get("manager_id")) if x}
            sent = await notify("attendance.no_show", employee_ids=list(mgrs), channels=("in_app", "push"), title="No-show",
                                body=f"Rostered {a['shift_code']} has not punched in", data={"employee_id": a["employee_id"], "date": a["date"]},
                                dedupe_key=f"noshow-{a['_id']}")
            if sent:
                await publish("attendance.exception", {"employee_id": a["employee_id"], "kind": "NO_SHOW", "work_date": a["date"]})
                n += 1
    return n


@job("attendance.missing_checkout", minutes=30)
async def missing_checkout() -> int:
    now = utcnow()
    n = 0
    async for a in db.roster_assignments.find({"status": "assigned", "type": "shift", "end_at": {"$lte": now - dt.timedelta(hours=2),
                                                                                                 "$gte": now - dt.timedelta(hours=26)}}):
        ins = await db.attendance_events.count_documents({"employee_id": a["employee_id"], "work_date": a["date"], "direction": "in"})
        outs = await db.attendance_events.count_documents({"employee_id": a["employee_id"], "work_date": a["date"], "direction": "out"})
        if ins and not outs:
            n += await notify("attendance.missing_checkout", employee_ids=[a["employee_id"]], channels=("push", "in_app"),
                              title="You forgot to punch out", body=f"Raise a regularisation for {a['date']}",
                              dedupe_key=f"miss-out-{a['_id']}")
    return n


@job("attendance.nightly_derive", cron="30 2 * * *")
async def nightly_derive() -> int:
    """Recompute yesterday for everyone employed (marks absences / weekly-offs / holidays)."""
    y = (today_local() - dt.timedelta(days=1)).isoformat()
    n = 0
    async for e in db.employees.find({"lifecycle_state": {"$in": ["probation", "confirmed", "on_notice", "suspended"]},
                                      "employment.doj": {"$lte": y}}, {"_id": 1}):
        await recompute_daily(e["_id"], y)
        n += 1
    return n


@job("attendance.location_minimisation", cron="0 3 * * *")
async def minimise_locations() -> int:
    days = int((await policy.value("attendance.rules")).get("coordinate_retention_days", 90))
    cutoff = utcnow() - dt.timedelta(days=days)
    res = await db.attendance_events.update_many({"timestamp": {"$lt": cutoff}, "location": {"$ne": None}},
                                                 {"$set": {"location": None, "accuracy_m": None, "location_minimised": True}})
    pings = await db.attendance_location_pings.delete_many({"timestamp": {"$lt": cutoff}})
    return res.modified_count + pings.deleted_count


@job("attendance.auto_punch_out", minutes=30)
async def end_of_day_auto_out(now: dt.datetime | None = None) -> int:
    """Close sessions left open by employees on a geo policy: out at the shift end (run 4 h later), or at 23:59 local
    when there is no shift. The out-punch is marked `auto` and the employee is told."""
    now = now or utcnow()
    today = today_local()
    dates = [(today - dt.timedelta(days=i)).isoformat() for i in (3, 2, 1, 0)]
    emp_ids = await db.attendance_events.distinct("employee_id", {"work_date": {"$in": dates}, "geo_policy_id": {"$ne": None},
                                                                "direction": "in"})
    n = 0
    for emp_id in emp_ids:
        emp = await db.employees.find_one({"_id": emp_id})
        if not emp:
            continue
        for d in dates:
            events = await db.attendance_events.find({"employee_id": emp_id, "work_date": d,
                                                      "validation": {"$in": ["accepted", "flagged"]},
                                                      "review_status": {"$ne": "rejected"}}).sort("timestamp", 1).to_list(None)
            if not events or events[-1]["direction"] != "in" or not events[-1].get("geo_policy_id"):
                continue
            last_in = events[-1]
            out_at, deadline = await _session_cutoff(emp, d)
            if now < deadline:
                continue
            ev = await auto_punch_out(emp, d, max(out_at, last_in["timestamp"]), "end_of_day",
                                      geo_policy_id=last_in["geo_policy_id"], geo_policy_version=last_in.get("geo_policy_version"))
            await notify("attendance.auto_punch_out", employee_ids=[emp_id], channels=("in_app", "email"),
                         title="You were punched out automatically",
                         body=f"You did not punch out on {d}; an automatic punch-out was recorded. Raise a regularisation if the time is wrong.",
                         data={"work_date": d, "event_id": ev["_id"]}, dedupe_key=f"auto-out-{ev['_id']}")
            n += 1
    return n


async def _session_cutoff(emp: dict, date: str) -> tuple[dt.datetime, dt.datetime]:
    """(auto out time, when the job may close the session) for an employee-day."""
    a = await db.roster_assignments.find_one({"employee_id": emp["_id"], "date": date, "status": "assigned", "type": "shift"})
    if not a:
        from app.modules.shifts.assignments import default_for, virtual_assignment
        kind, shift = await default_for(emp, date)
        a = virtual_assignment(shift, date) if shift and kind != "off" else None
    if a and a.get("end_at"):
        end = a["end_at"] if a["end_at"].tzinfo else a["end_at"].replace(tzinfo=dt.timezone.utc)
        return end, end + dt.timedelta(hours=4)
    end = local_day_end(date)
    return end, end + dt.timedelta(minutes=1)
