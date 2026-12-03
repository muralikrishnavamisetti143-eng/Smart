"""Attendance demo plug-in (ORDER 40, after core HR / shifts / leave): extra geo-fences, work modes, ~2 weeks of
punches for the demo staff, derived daily records, a few flagged punches / rejected attempts and regularisations.

How the history is created
  * Punches go through the REAL pipeline `attendance.service.record_punch` (work mode, fence test, flags, audit,
    events, daily derivation). Historical punches need "now" to be the punch time, otherwise the pipeline correctly
    flags them as CLOCK_SKEW offline syncs; so while seeding, the service module's clock (`service.utcnow`) is
    pointed at each punch time (restored afterwards). No direct writes to attendance collections.
  * Absences / weekly-offs / holidays: `service.recompute_daily` for every employee-day (same as the nightly job).
  * Geo-fences, work modes and regularisations go through the API.
Idempotent: punches are keyed by deterministic client_punch_ids; a marker in demo_seed_map skips re-seeding history.
"""
from __future__ import annotations

import datetime as dt
import hashlib

ORDER = 40
DAYS = 14
MARKER = "attendance:history"

EXTRA_FENCES = [  # key, body
    ("geo_cgh_parking", {"type": "facility", "name": "CGH staff parking & east block", "facility": "fac_main",
                         "polygon": [[77.6080, 12.9750], [77.6098, 12.9750], [77.6098, 12.9764], [77.6080, 12.9764]]}),
    ("geo_home_emp010", {"type": "home", "name": "Home — Kavya Sharma", "employee": "emp_010",
                         "center": {"lat": 12.9352, "lng": 77.6245}, "radius_m": 150}),
    ("geo_zone_camp", {"type": "zone", "name": "Community health camp — Hebbal", "center": {"lat": 13.0450, "lng": 77.5960},
                       "radius_m": 400}),
]
WORK_MODES = [  # employee, body (effective today; work-mode changes cannot be back-dated)
    ("emp_010", {"mode": "hybrid", "home": "geo_home_emp010", "schedule": {"office_days": [0, 2, 4]}}),
    ("emp_006", {"mode": "anywhere"}),
    ("emp_026", {"mode": "field", "zones": ["geo_zone_camp"]}),
]
REGULARISATIONS = [  # employee login, days ago, kind, reason
    ("nurse", 3, "missed_out", "Handover ran late after a code blue; forgot to punch out."),
    ("tech", 5, "missed_in", "Kiosk at the lab entrance was down in the morning."),
    ("staff", 2, "wrong_time", "Punched in at the wrong gate; actual start was 07:00."),
]


def _h(*parts) -> int:
    return int(hashlib.sha256("|".join(map(str, parts)).encode()).hexdigest()[:8], 16)


async def _fences(ctx) -> None:
    for key, spec in EXTRA_FENCES:
        if key in ctx.ids and await ctx.db.geo_fences.find_one({"_id": ctx.ids[key]}):
            continue
        body = {"type": spec["type"], "name": spec["name"], "effective_from": "2026-01-01"}
        if "facility" in spec:
            body["facility_id"] = ctx.id(spec["facility"])
        if "employee" in spec:
            body["employee_id"] = ctx.id(spec["employee"])
        if "polygon" in spec:
            body["polygon"] = spec["polygon"]
        else:
            body.update(center=spec["center"], radius_m=spec["radius_m"])
        fence = ctx.ok(await ctx.client.post("/attendance/geofences", json=body), 201)
        await ctx.remember(key, fence["id"], kind="geo_fence")


async def _work_modes(ctx, today: str) -> None:
    hr = await ctx.login_as("hr")
    for emp_key, spec in WORK_MODES:
        eid = ctx.id(emp_key)
        if await ctx.db.employee_work_mode.find_one({"employee_id": eid, "mode": spec["mode"]}):
            continue
        body = {"mode": spec["mode"], "effective_from": today, "schedule": spec.get("schedule"),
                "home_fence_id": ctx.id(spec["home"]) if spec.get("home") else None,
                "zone_fence_ids": [ctx.id(z) for z in spec.get("zones", [])]}
        ctx.ok(await ctx.client.put(f"/employees/{eid}/work-mode", headers=hr, json=body))


async def _history(ctx, today: dt.date) -> int:
    from app.core.utils import org_tz, utcnow as real_utcnow
    from app.modules.attendance import service as svc
    from app.shared import calendar

    emps = await ctx.db.employees.find({"_id": {"$in": [v for k, v in ctx.ids.items() if k.startswith("emp_")]},
                                        "lifecycle_state": {"$in": ["probation", "confirmed", "on_notice"]}}).to_list(None)
    fences = {f["facility_id"]: f for f in await ctx.db.geo_fences.find({"type": "facility", "active": True, "shape_type": "circle"}).to_list(None)}
    tz = org_tz()
    now = real_utcnow()
    n = 0

    async def punch(emp, ts, direction, *, source="mobile", lat=None, lng=None, acc=12.0, mock=False, tag=""):
        nonlocal n
        if ts > now:
            return
        svc.utcnow = lambda: ts + dt.timedelta(seconds=3)  # see module docstring
        try:
            await svc.record_punch(emp, direction=direction, source=source, timestamp=ts,
                                   geo=svc.GeoFix(lat, lng, acc if lat is not None else None, mock),
                                   client_punch_id=f"demo-{emp['_id'][-8:]}-{ts:%Y%m%d%H%M}-{direction}{tag}", ip="demo-seed")
            n += 1
        except svc.PunchRejected:
            pass  # rejected attempts are recorded by the pipeline (attendance_rejections) — that's the point
        finally:
            svc.utcnow = real_utcnow

    for emp in emps:
        fence = fences.get(emp["employment"].get("facility_id"))
        if not fence:
            continue
        c = fence["center"]
        doj = dt.date.fromisoformat(emp["employment"]["doj"])
        for back in range(DAYS, -1, -1):
            day = today - dt.timedelta(days=back)
            if day < doj:
                continue
            ds = day.isoformat()
            a = await ctx.db.roster_assignments.find_one({"employee_id": emp["_id"], "date": ds, "status": "assigned"})
            if a and a.get("type") != "shift":
                continue  # off / leave rows
            if not a and (await calendar.is_weekly_off(emp, ds) or await calendar.holiday_on(emp["employment"].get("facility_id"), ds, emp["_id"])):
                continue
            if await calendar.approved_leave_on(emp["_id"], ds):
                continue
            roll = _h(emp["_id"], ds) % 100
            if roll < 6:
                continue  # absent
            start = a["start_at"] if a else dt.datetime.combine(day, dt.time(9, 0), tz).astimezone(dt.timezone.utc)
            end = a["end_at"] if a else dt.datetime.combine(day, dt.time(17, 0), tz).astimezone(dt.timezone.utc)
            late = 20 + roll % 25 if roll < 16 else 0
            t_in = start + dt.timedelta(minutes=late - 12 + (_h(ds, emp["_id"], "in") % 10))
            t_out = end + dt.timedelta(minutes=(_h(ds, emp["_id"], "out") % 20) - 3)
            jitter = (_h(emp["_id"], ds, "geo") % 60 - 30) / 100000
            lat, lng = c["lat"] + jitter, c["lng"] - jitter
            if roll == 16:  # tried from the car park outside the fence first -> rejected attempt, then inside
                await punch(emp, t_in - dt.timedelta(minutes=4), "in", lat=c["lat"] + 0.006, lng=c["lng"] + 0.006, tag="x")
            if roll == 17:  # desk staff web punch without location -> flagged for review
                await punch(emp, t_in, "in", source="web")
            else:
                await punch(emp, t_in, "in", lat=lat, lng=lng)
            if 18 <= roll < 22 and back > 0:
                continue  # forgot to punch out -> MISSING_CHECKOUT
            await punch(emp, t_out, "out", lat=lat, lng=lng)
    # derive every employee-day (absences, weekly offs, holidays), as the nightly job does
    for emp in emps:
        for back in range(DAYS, -1, -1):
            day = today - dt.timedelta(days=back)
            if day >= dt.date.fromisoformat(emp["employment"]["doj"]):
                await svc.recompute_daily(emp["_id"], day.isoformat())
    return n


def _at(day: dt.date, hh: int, mm: int, tz) -> str:
    return dt.datetime.combine(day, dt.time(hh, mm), tz).isoformat()


async def _regularisations(ctx, today: dt.date) -> None:
    from app.core.utils import org_tz
    tz = org_tz()
    for login, back, kind, reason in REGULARISATIONS:
        h = await ctx.login_as(login)
        day = (today - dt.timedelta(days=back)).isoformat()
        emp_id = ((await ctx.db.users.find_one({"username": login}, {"employee_id": 1})) or {}).get("employee_id")
        if await ctx.db.regularizations.find_one({"employee_id": emp_id, "work_date": day}):
            continue
        d = dt.date.fromisoformat(day)
        body = {"work_date": day, "type": kind, "reason": reason,
                "requested_in": _at(d, 7, 0, tz) if kind in ("missed_in", "wrong_time") else None,
                "requested_out": _at(d, 17, 5, tz) if kind in ("missed_out", "wrong_time") else None}
        r = await ctx.client.post("/attendance/regularizations", headers=h, json=body)
        if r.status_code != 201:
            ctx.log(f"regularisation for {login} skipped: {r.text[:120]}")


async def seed_demo(ctx) -> None:
    from app.core.utils import today_local
    today = today_local()
    await _fences(ctx)
    await _work_modes(ctx, today.isoformat())
    marker = await ctx.db.demo_seed_map.find_one({"_id": MARKER})
    if marker and marker.get("day") == today.isoformat():
        ctx.log("punch history already seeded today")
    else:
        n = await _history(ctx, today)
        await ctx.remember(MARKER, "done", kind="marker", day=today.isoformat())
        ctx.log(f"{n} punches recorded through the punch pipeline ({DAYS} days + today)")
    await _regularisations(ctx, today)
    ctx.log("geo-fences, work modes, punch history and regularisations ready")
