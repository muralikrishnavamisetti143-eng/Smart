"""Shift & roster engine: shift timing, ConstraintValidator, coverage, rotation and assisted auto-schedule."""
from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass, field

from app.core.database import db
from app.core.errors import BusinessRuleError
from app.core.utils import org_tz, parse_date
from app.shared import calendar, fitness, policy
import itertools

# ---- shift timing --------------------------------------------------------------------


def _hm(s: str) -> dt.time:
    h, m = s.split(":")
    return dt.time(int(h), int(m))


def shift_windows(shift: dict, date: str) -> list[tuple[dt.datetime, dt.datetime]]:
    """Local, tz-aware [start, end) windows of a shift on its business date (handles midnight + split)."""
    d = parse_date(date)
    tz = org_tz()
    out = []
    for b in shift.get("blocks", []):
        start = dt.datetime.combine(d, _hm(b["start"]), tzinfo=tz)
        end = dt.datetime.combine(d, _hm(b["end"]), tzinfo=tz)
        if end <= start:
            end += dt.timedelta(days=1)
        if out and start < out[-1][1]:  # later split block that starts after midnight
            start += dt.timedelta(days=1)
            end += dt.timedelta(days=1)
        out.append((start, end))
    return out


def window_minutes(windows) -> int:
    return int(sum((e - s).total_seconds() for s, e in windows) // 60)


def overlap_minutes(a_start, a_end, b_start, b_end) -> int:
    s, e = max(a_start, b_start), min(a_end, b_end)
    return max(0, int((e - s).total_seconds() // 60))


def night_minutes(windows, night_window: dict | None) -> int:
    if not night_window:
        return 0
    total = 0
    for s, e in windows:
        d = s.date() - dt.timedelta(days=1)
        for _ in range(3):  # night windows touching the shift (prev, same, next day)
            ns = dt.datetime.combine(d, _hm(night_window["start"]), tzinfo=s.tzinfo)
            ne = dt.datetime.combine(d, _hm(night_window["end"]), tzinfo=s.tzinfo)
            if ne <= ns:
                ne += dt.timedelta(days=1)
            total += overlap_minutes(s, e, ns, ne)
            d += dt.timedelta(days=1)
    return total


def validate_shift_definition(body: dict) -> None:
    blocks = body.get("blocks") or []
    if not blocks:
        raise BusinessRuleError("A shift needs at least one time block", code="VALIDATION_ERROR")
    if body.get("type") == "split" and len(blocks) < 2:
        raise BusinessRuleError("A split shift needs two blocks", code="VALIDATION_ERROR")
    wins = shift_windows({"blocks": blocks}, "2026-01-05")
    for (_s1, e1), (s2, _e2) in itertools.pairwise(wins):
        if s2 < e1:
            raise BusinessRuleError("Split blocks overlap", code="VALIDATION_ERROR")
    total = window_minutes(wins)
    if total <= 0 or total > 24 * 60:
        raise BusinessRuleError("Shift length must be between 1 minute and 24 hours", code="VALIDATION_ERROR")
    if body.get("break_minutes", 0) >= total:
        raise BusinessRuleError("Break must be shorter than the shift", code="VALIDATION_ERROR")
    if body.get("grace_minutes", 0) * 2 >= total:
        raise BusinessRuleError("Grace is too large for this shift", code="VALIDATION_ERROR")


async def get_shift(shift_code: str, facility_id: str | None, date: str) -> dict:
    """Shift version effective on `date` (facility-specific first, then group-wide)."""
    for fac in (facility_id, None):
        s = await db.shifts.find_one({"code": shift_code, "facility_id": fac, "active": True, "effective_from": {"$lte": date}},
                                     sort=[("effective_from", -1)])
        if s:
            return s
    raise BusinessRuleError(f"Shift {shift_code} is not defined for {date}", code="NO_SHIFT")


async def is_night_shift(shift: dict) -> bool:
    if shift.get("type") == "night":
        return True
    nw = shift.get("night_window") or (await policy.value("attendance.rules")).get("night_window")
    wins = shift_windows(shift, "2026-01-05")
    return night_minutes(wins, nw) >= window_minutes(wins) / 2


# ---- constraint validator --------------------------------------------------------------

@dataclass
class Violation:
    code: str
    message: str
    hard: bool

    def as_dict(self):
        return {"code": self.code, "message": self.message, "hard": self.hard}


@dataclass
class Candidate:
    employee: dict
    date: str
    shift: dict
    department_id: str
    exclude_ids: set[str] = field(default_factory=set)  # assignments being replaced (swaps / edits)


async def _employee_assignments(employee_id: str, start: str, end: str, exclude: set[str]) -> list[dict]:
    rows = await db.roster_assignments.find({"employee_id": employee_id, "status": "assigned", "date": {"$gte": start, "$lte": end}}).to_list(None)
    return [r for r in rows if r["_id"] not in exclude]


async def validate_assignment(c: Candidate, *, extra: list[dict] | None = None) -> list[Violation]:
    """All roster rules for placing `c.employee` on `c.shift` on `c.date`.
    `extra` = not-yet-saved assignments of the same batch (auto-schedule / rotation)."""
    v: list[Violation] = []
    emp = c.employee
    if emp.get("lifecycle_state") not in ("probation", "confirmed", "on_notice"):
        v.append(Violation("NOT_ROSTERABLE", f"Employee is {emp.get('lifecycle_state')}", True))
        return v
    if await calendar.approved_leave_on(emp["_id"], c.date):
        v.append(Violation("LEAVE_COLLISION", "Employee is on approved leave", True))
    if await fitness.is_clinical_department(c.department_id):
        block = await fitness.active_block(emp["_id"])
        if block:
            v.append(Violation("FITNESS_BLOCKED", block.get("reason", "Fitness-to-work block"), True))

    rules = await policy.value("roster.fatigue", employee=emp)
    ovr = rules.get("overridable") or {}
    wins = shift_windows(c.shift, c.date)
    start, end = wins[0][0], wins[-1][1]
    d = parse_date(c.date)
    lo, hi = (d - dt.timedelta(days=14)).isoformat(), (d + dt.timedelta(days=14)).isoformat()
    existing = await _employee_assignments(emp["_id"], lo, hi, c.exclude_ids) + [x for x in (extra or []) if x["employee_id"] == emp["_id"]]
    work = [a for a in existing if a.get("type", "shift") == "shift"]

    # 1. double booking / overlap
    for a in work:
        if a["start_at"] < end.astimezone(dt.timezone.utc) and start.astimezone(dt.timezone.utc) < a["end_at"]:
            v.append(Violation("DOUBLE_BOOKED", f"Overlaps {a['shift_code']} on {a['date']}", True))
    # 2. minimum rest (hard legal limit)
    min_rest = dt.timedelta(hours=float(rules.get("min_rest_hours", 11)))
    for a in work:
        if a["end_at"] <= start.astimezone(dt.timezone.utc) and start.astimezone(dt.timezone.utc) - a["end_at"] < min_rest:
            v.append(Violation("REST_VIOLATION", f"Only {(start.astimezone(dt.timezone.utc) - a['end_at'])} rest after {a['shift_code']} on {a['date']}",
                               not ovr.get("rest", False)))
        if a["start_at"] >= end.astimezone(dt.timezone.utc) and a["start_at"] - end.astimezone(dt.timezone.utc) < min_rest:
            v.append(Violation("REST_VIOLATION", f"Less than {rules.get('min_rest_hours', 11)}h rest before {a['shift_code']} on {a['date']}",
                               not ovr.get("rest", False)))
    # 3. consecutive nights (overridable)
    if await is_night_shift(c.shift):
        nights = {a["date"] for a in work if a.get("is_night")} | {c.date}
        run, cur = 1, d - dt.timedelta(days=1)
        while cur.isoformat() in nights:
            run, cur = run + 1, cur - dt.timedelta(days=1)
        cur = d + dt.timedelta(days=1)
        while cur.isoformat() in nights:
            run, cur = run + 1, cur + dt.timedelta(days=1)
        if run > int(rules.get("max_consecutive_nights", 3)):
            v.append(Violation("CONSECUTIVE_NIGHTS_EXCEEDED", f"{run} consecutive nights (max {rules.get('max_consecutive_nights')})",
                               not ovr.get("consecutive_nights", True)))
    # 4. weekly hour cap: the legal maximum is never overridable; the org cap is hard unless configured otherwise
    week_start = d - dt.timedelta(days=d.weekday())
    week = {(week_start + dt.timedelta(days=i)).isoformat() for i in range(7)}
    minutes = sum(a.get("minutes", 0) for a in work if a["date"] in week) + window_minutes(wins)
    legal = float(rules.get("legal_weekly_hours") or 0)
    if legal and minutes > legal * 60:
        v.append(Violation("HOUR_CAP_EXCEEDED", f"{minutes / 60:.1f}h in week exceeds the legal maximum of {legal:g}h", True))
    elif minutes > float(rules.get("max_weekly_hours", 60)) * 60:
        v.append(Violation("HOUR_CAP_EXCEEDED", f"{minutes / 60:.1f}h in week (max {rules.get('max_weekly_hours')})",
                           not ovr.get("hour_cap", False)))
    # 5. consecutive working days (overridable)
    days = {a["date"] for a in work} | {c.date}
    run, cur = 1, d - dt.timedelta(days=1)
    while cur.isoformat() in days:
        run, cur = run + 1, cur - dt.timedelta(days=1)
    cur = d + dt.timedelta(days=1)
    while cur.isoformat() in days:
        run, cur = run + 1, cur + dt.timedelta(days=1)
    if run > int(rules.get("max_consecutive_days", 6)):
        v.append(Violation("CONSECUTIVE_DAYS_EXCEEDED", f"{run} consecutive working days (max {rules.get('max_consecutive_days')})", False))
    # 6. department membership (cross-cover allowed only with override)
    if emp.get("employment", {}).get("department_id") != c.department_id:
        v.append(Violation("OTHER_DEPARTMENT", "Employee belongs to another department (cross-cover)", False))
    return v


def enforce(violations: list[Violation], *, can_override: bool, override_reason: str | None) -> list[dict]:
    """Raise on hard violations, or on soft ones without a permitted override. Returns overridden soft rules."""
    hard = [x for x in violations if x.hard]
    soft = [x for x in violations if not x.hard]
    if hard:
        raise BusinessRuleError(hard[0].message, code=hard[0].code, details={"violations": [x.as_dict() for x in violations]})
    if soft and not (can_override and override_reason):
        raise BusinessRuleError(soft[0].message + " (override with reason required)", code=soft[0].code,
                                details={"violations": [x.as_dict() for x in soft], "overridable": True})
    return [x.as_dict() for x in soft]


async def build_assignment(c: Candidate, roster: dict | None, *, source: str, actor: str | None) -> dict:
    from app.core.utils import new_id, utcnow
    wins = shift_windows(c.shift, c.date)
    nw = c.shift.get("night_window") or (await policy.value("attendance.rules")).get("night_window")
    return {"_id": new_id(), "roster_id": roster["_id"] if roster else None, "employee_id": c.employee["_id"],
            "department_id": c.department_id, "facility_id": c.employee.get("employment", {}).get("facility_id"),
            "date": c.date, "type": "shift", "shift_code": c.shift["code"], "shift_id": c.shift["_id"],
            "start_at": wins[0][0].astimezone(dt.timezone.utc), "end_at": wins[-1][1].astimezone(dt.timezone.utc),
            "minutes": window_minutes(wins) - int(c.shift.get("break_minutes", 0)),
            "night_minutes": night_minutes(wins, nw), "is_night": await is_night_shift(c.shift),
            "differentials": c.shift.get("differentials", []), "status": "assigned", "source": source,
            "oncall": c.shift.get("type") == "on_call", "created_by": actor, "created_at": utcnow()}


# ---- coverage ------------------------------------------------------------------------------

async def required_for(rule: dict, department: dict) -> int:
    req = int(rule.get("min_headcount", 0))
    ratio = rule.get("nurse_bed_ratio")  # beds per nurse
    if ratio and department.get("bed_count"):
        req = max(req, math.ceil(department["bed_count"] / float(ratio)))
    return req


async def coverage(department_id: str, start: str, end: str) -> list[dict]:
    """Per date x shift with a coverage rule: required vs assigned, skill-mix gaps.  No rule -> not asserted."""
    dept = await db.departments.find_one({"_id": department_id})
    if not dept:
        return []
    rules = await db.coverage_rules.find({"department_id": department_id, "active": True}).to_list(None)
    if not rules:
        return []
    holidays = await calendar.holidays_between(dept["facility_id"], start, end)
    assigns = await db.roster_assignments.find({"department_id": department_id, "status": "assigned", "type": "shift",
                                                "date": {"$gte": start, "$lte": end}}).to_list(None)
    emp_ids = list({a["employee_id"] for a in assigns})
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": emp_ids}}, {"employment.designation_id": 1}).to_list(None)}
    des = {d["_id"]: d for d in await db.designations.find({}, {"skills": 1, "code": 1, "category": 1}).to_list(None)}
    out = []
    d = parse_date(start)
    while d <= parse_date(end):
        ds = d.isoformat()
        dtype = calendar.day_type(ds, ds in holidays)
        for rule in [r for r in rules if r["day_type"] in (dtype, "all")]:
            staff = [a for a in assigns if a["date"] == ds and a["shift_code"] == rule["shift_code"]]
            required = await required_for(rule, dept)
            skills_present: dict[str, int] = {}
            for a in staff:
                dz = des.get(emps.get(a["employee_id"], {}).get("employment", {}).get("designation_id"), {})
                for sk in set(dz.get("skills") or []) | {dz.get("code"), dz.get("category")} - {None}:
                    skills_present[sk] = skills_present.get(sk, 0) + 1
            skill_gaps = [{"skill": m["skill"], "required": m["min"], "assigned": skills_present.get(m["skill"], 0)}
                          for m in rule.get("skill_mix", []) if skills_present.get(m["skill"], 0) < m["min"]]
            out.append({"date": ds, "day_type": dtype, "shift_code": rule["shift_code"], "required": required,
                        "assigned": len(staff), "gap": max(0, required - len(staff)), "skill_gaps": skill_gaps,
                        "ok": len(staff) >= required and not skill_gaps})
        d += dt.timedelta(days=1)
    return out


# ---- roster validation (builder + publish gate) ---------------------------------------------

async def validate_roster(roster: dict) -> dict:
    """Re-check every live assignment of a roster plus coverage.

    Returns {"blockers", "warnings", "has_hard_blockers"} with issue dicts
    {code, message, severity: blocker|warning, overridable, date, shift_code, employee_id, overridden}.
    Hard rule breaks (leave, fitness block, rest, legal hours ...) are non-overridable blockers; coverage gaps are
    overridable blockers; soft rules that were overridden with a reason at assignment time are warnings.
    """
    blockers: list[dict] = []
    warnings: list[dict] = []
    seen: set[tuple] = set()
    rows = await db.roster_assignments.find({"roster_id": roster["_id"], "status": "assigned", "type": "shift"}).sort("date", 1).to_list(None)
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": list({r["employee_id"] for r in rows})}}).to_list(None)}
    shifts: dict[str, dict | None] = {}
    for r in rows:
        emp = emps.get(r["employee_id"])
        if not emp:
            continue
        if r.get("shift_id") not in shifts:
            shifts[r.get("shift_id")] = await db.shifts.find_one({"_id": r.get("shift_id")})
        shift = shifts[r.get("shift_id")]
        if not shift:
            continue
        overridden = {o.get("code") for o in (r.get("overrides") or [])}
        for viol in await validate_assignment(Candidate(emp, r["date"], shift, r["department_id"], {r["_id"]})):
            key = (r["employee_id"], viol.code, r["date"])
            if key in seen:
                continue
            seen.add(key)
            issue = {"code": viol.code, "message": viol.message, "date": r["date"], "shift_code": r["shift_code"],
                     "employee_id": r["employee_id"], "overridable": not viol.hard, "assignment_id": r["_id"]}
            if not viol.hard and viol.code in overridden:
                warnings.append({**issue, "severity": "warning", "overridden": True})
            elif viol.hard:
                blockers.append({**issue, "severity": "blocker", "overridden": False})
            else:
                warnings.append({**issue, "severity": "warning", "overridden": False})
    for c in await coverage(roster["department_id"], roster["period_start"], roster["period_end"]):
        if c["ok"]:
            continue
        parts = []
        if c["gap"]:
            parts.append(f"{c['assigned']}/{c['required']} staff")
        parts += [f"{g['skill']} {g['assigned']}/{g['required']}" for g in c["skill_gaps"]]
        blockers.append({"code": "COVERAGE_BELOW_MIN", "message": f"{c['shift_code']} on {c['date']}: below minimum ({', '.join(parts)})",
                         "severity": "blocker", "overridable": True, "date": c["date"], "shift_code": c["shift_code"],
                         "overridden": False})
    return {"blockers": blockers, "warnings": warnings, "has_hard_blockers": any(not b["overridable"] for b in blockers)}
