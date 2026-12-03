"""Attendance background jobs: no-show / missing check-out detection, nightly derivation, location minimisation."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import today_local, utcnow
from app.modules.attendance.service import recompute_daily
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
    return res.modified_count
