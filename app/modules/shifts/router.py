"""Module 5 — Flexible Shift & Roster Management API."""
from __future__ import annotations

import datetime as dt
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes, transaction
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, outs, parse_date, today_local, utcnow
from app.modules.core_hr.service import employee_brief, full_name
from app.modules.shifts import engine
from app.modules.shifts.engine import Candidate
from app.shared import policy as _policy_defaults
from app.shared.audit import audit
from app.shared.events import publish, subscribe
from app.shared.notifications import notify

router = APIRouter(tags=["Shifts & Roster"])

register_indexes("shifts", [IndexModel([("code", ASCENDING), ("facility_id", ASCENDING), ("effective_from", ASCENDING)], unique=True)])
register_indexes("coverage_rules", [IndexModel([("department_id", ASCENDING), ("shift_code", ASCENDING), ("day_type", ASCENDING)])])
register_indexes("rosters", [IndexModel([("department_id", ASCENDING), ("period_start", ASCENDING)], unique=True)])
register_indexes("roster_assignments", [
    IndexModel([("employee_id", ASCENDING), ("date", ASCENDING), ("shift_code", ASCENDING)], unique=True,
               partialFilterExpression={"status": "assigned"}),
    IndexModel([("roster_id", ASCENDING)]),
    IndexModel([("department_id", ASCENDING), ("date", ASCENDING)]),
    IndexModel([("employee_id", ASCENDING), ("date", ASCENDING)]),
])
register_indexes("swap_requests", [IndexModel([("status", ASCENDING), ("department_id", ASCENDING)])])
register_indexes("open_shifts", [IndexModel([("status", ASCENDING), ("department_id", ASCENDING)])])

SHIFT_TYPES = {"morning", "general", "evening", "night", "split", "twelve_hour", "on_call", "half_day", "flexible"}


def _dept_access(p: Principal, perm: str, department_id: str) -> None:
    g = p.require(perm)
    if g.scope == "all":
        return
    if g.scope == "department" and department_id in g.department_ids:
        return
    if g.scope == "facility":
        return  # facility checked by caller when needed
    raise Forbidden("Outside your department scope", code="FORBIDDEN")


def _view_access(p: Principal, roster: dict) -> None:
    scope = p.scope_of("roster.view")
    if scope == "all":
        return
    if scope == "self":
        if roster["department_id"] != p.department_id or roster["status"] != "published":
            raise Forbidden("Outside your scope")
    else:
        _dept_access(p, "roster.view", roster["department_id"])


async def _emp(employee_id: str) -> dict:
    return await get_or_404(db.employees, employee_id, "Employee")


# ---- shift definitions -----------------------------------------------------------------
class Block(BaseModel):
    start: str = Field(..., pattern=r"^\d{2}:\d{2}$")
    end: str = Field(..., pattern=r"^\d{2}:\d{2}$")


class Differential(BaseModel):
    kind: str = Field(..., pattern="^(night|weekend|shift|on_call|holiday)$")
    payroll_component: str = Field(..., description="Payroll component code this differential feeds")


class ShiftIn(BaseModel):
    code: str = Field(..., pattern=r"^[A-Z0-9_]{1,12}$")
    name: str
    type: str
    blocks: list[Block]
    grace_minutes: int = Field(10, ge=0)
    early_out_grace_minutes: int = Field(10, ge=0)
    break_minutes: int = Field(0, ge=0)
    ot_threshold_minutes: int = Field(30, ge=0)
    night_window: dict | None = None
    differentials: list[Differential] = Field(default_factory=list)
    facility_id: str | None = None
    department_ids: list[str] = Field(default_factory=list, description="Departments allowed to use it (empty = all)")
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    color: str | None = None
    breaks: list[dict] = Field(default_factory=list, description="Informational break list [{label, minutes, paid}]; "
                                                                 "break_minutes (unpaid) is what is deducted")
    description: str | None = Field(None, max_length=300)
    # flexible shifts: the block is the window people may work in; they must start by
    # `flex_latest_start` and work at least `min_work_minutes` (late / short-hours are judged on these)
    flex_latest_start: str | None = Field(None, pattern=r"^\d{2}:\d{2}$")
    min_work_minutes: int | None = Field(None, ge=1, le=24 * 60)


def _shift_data(body: ShiftIn) -> dict:
    if body.type not in SHIFT_TYPES:
        raise BusinessRuleError(f"type must be one of {sorted(SHIFT_TYPES)}", code="VALIDATION_ERROR")
    data = body.model_dump()
    engine.validate_shift_definition(data)
    if body.type == "flexible":
        if not body.min_work_minutes:
            raise BusinessRuleError("A flexible shift needs the minimum hours to work", code="VALIDATION_ERROR")
        win = engine.shift_windows(data, "2026-01-05")
        span = engine.window_minutes(win) - body.break_minutes
        if body.min_work_minutes > span:
            raise BusinessRuleError("Minimum hours are longer than the flexible window", code="VALIDATION_ERROR")
        if body.flex_latest_start:
            latest = engine.shift_windows({"blocks": [{"start": data["blocks"][0]["start"], "end": body.flex_latest_start}]}, "2026-01-05")
            if engine.window_minutes(latest) + body.min_work_minutes > engine.window_minutes(win):
                raise BusinessRuleError("Starting at the latest start time leaves too little time to work the minimum hours",
                                        code="VALIDATION_ERROR")
    else:
        data["flex_latest_start"] = data["min_work_minutes"] = None
    wins = engine.shift_windows(data, "2026-01-05")
    data["crosses_midnight"] = wins[-1][1].date() > wins[0][0].date()
    data["duration_minutes"] = engine.window_minutes(wins)
    return data


@router.get("/shifts")
async def list_shifts(facility_id: str | None = None, active: bool | None = True, include_inactive: bool = False,
                      _: Principal = Depends(get_principal)):
    filt = {} if include_inactive else clean({"active": active})
    if facility_id:
        filt["facility_id"] = {"$in": [facility_id, None]}
    rows = outs(await db.shifts.find(filt).sort([("code", 1), ("effective_from", -1)]).to_list(None))
    counts = {r["_id"]: r["n"] for r in await (await db.employee_shifts.aggregate(
        [{"$match": {"mode": "fixed"}}, {"$group": {"_id": "$shift_code", "n": {"$sum": 1}}}])).to_list(None)}
    for r in rows:
        r["employee_count"] = counts.get(r["code"], 0)
    return rows


@router.post("/shifts", status_code=201, summary="Create a shift (or a new effective-dated version of a code)")
async def create_shift(body: ShiftIn, request: Request, p: Principal = Depends(require("shift.configure"))):
    data = _shift_data(body)
    prev = await db.shifts.find_one({"code": body.code, "facility_id": body.facility_id}, sort=[("version", -1)])
    doc = stamp_new({"_id": new_id(), **data, "active": True}, p.user_id)
    if prev:
        doc["version"] = int(prev.get("version") or 1) + 1
    try:
        await db.shifts.insert_one(doc)
    except DuplicateKeyError:
        raise Conflict("This shift code already has a version starting that date", code="DUPLICATE_CODE") from None
    await audit("shift.create", "shift", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


TIMING_FIELDS = {"type", "blocks", "grace_minutes", "early_out_grace_minutes", "break_minutes", "ot_threshold_minutes",
                 "night_window", "differentials", "breaks", "facility_id", "effective_from", "flex_latest_start",
                 "min_work_minutes"}


@router.patch("/shifts/{shift_id}", summary="Rename/deactivate; timing changes create a new effective-dated version "
                                            "(or correct an unused version in place)")
async def update_shift(shift_id: str, body: dict[str, Any], request: Request, p: Principal = Depends(require("shift.configure"))):
    before = await get_or_404(db.shifts, shift_id, "Shift")
    timing = {k: v for k, v in body.items() if k in TIMING_FIELDS and v != before.get(k)}
    if timing:
        merged = ShiftIn(**{**{k: before.get(k) for k in ShiftIn.model_fields if before.get(k) is not None},
                            **{k: v for k, v in body.items() if k in ShiftIn.model_fields}, "code": before["code"]})
        data = _shift_data(merged)
        if merged.effective_from > before["effective_from"]:
            # new version: history is never rewritten, published rosters keep the old timing
            return await create_shift(merged, request, p)
        if await db.roster_assignments.find_one({"shift_id": shift_id}):
            raise BusinessRuleError("This shift version is already used in rosters; choose a later effective date to create a new version",
                                    code="SHIFT_IN_USE")
        changes = {k: v for k, v in data.items() if k != "code"}
        if "active" in body:
            changes["active"] = bool(body["active"])
    else:
        changes = {k: v for k, v in body.items() if k in {"name", "active", "color", "department_ids", "description"}}
    doc = await update_versioned(db.shifts, shift_id, changes, p.user_id)
    await audit("shift.update", "shift", shift_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return out(doc)


# ---- coverage rules & rotation patterns -----------------------------------------------------
class SkillMin(BaseModel):
    skill: str
    min: int = Field(..., ge=1)


class CoverageRuleIn(BaseModel):
    department_id: str
    shift_code: str
    day_type: str = Field("all", pattern="^(weekday|weekend|holiday|all)$")
    min_headcount: int = Field(..., ge=0)
    skill_mix: list[SkillMin] = Field(default_factory=list)
    nurse_bed_ratio: float | None = Field(None, gt=0, description="Beds per nurse; drives required headcount from bed count")
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")


@router.get("/coverage-rules")
async def list_coverage_rules(department_id: str | None = None, _: Principal = Depends(get_principal)):
    return outs(await db.coverage_rules.find(clean({"department_id": department_id, "active": True})).to_list(None))


@router.post("/coverage-rules", status_code=201)
async def create_coverage_rule(body: CoverageRuleIn, request: Request, p: Principal = Depends(require("coverage.configure"))):
    await get_or_404(db.departments, body.department_id, "Department")
    # a new rule for the same slot supersedes the previous one from its effective date
    await db.coverage_rules.update_many({"department_id": body.department_id, "shift_code": body.shift_code,
                                         "day_type": body.day_type, "active": True}, {"$set": {"active": False, "superseded_on": body.effective_from}})
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "active": True}, p.user_id)
    await db.coverage_rules.insert_one(doc)
    await audit("coverage_rule.create", "coverage_rule", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


class CoverageRulePatch(BaseModel):
    shift_code: str | None = None
    day_type: str | None = Field(None, pattern="^(weekday|weekend|holiday|all)$")
    min_headcount: int | None = Field(None, ge=0)
    skill_mix: list[SkillMin] | None = None
    nurse_bed_ratio: float | None = Field(None, gt=0)
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    version: int | None = None


@router.patch("/coverage-rules/{rule_id}")
async def update_coverage_rule(rule_id: str, body: CoverageRulePatch, request: Request, p: Principal = Depends(require("coverage.configure"))):
    before = await get_or_404(db.coverage_rules, rule_id, "Coverage rule", {"active": True})
    changes = body.model_dump(exclude_unset=True, exclude={"version"})
    doc = await update_versioned(db.coverage_rules, rule_id, changes, p.user_id, expected_version=body.version)
    await audit("coverage_rule.update", "coverage_rule", rule_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return out(doc)


@router.delete("/coverage-rules/{rule_id}", summary="Retire a coverage rule (soft delete)")
async def delete_coverage_rule(rule_id: str, request: Request, p: Principal = Depends(require("coverage.configure"))):
    before = await get_or_404(db.coverage_rules, rule_id, "Coverage rule", {"active": True})
    doc = await update_versioned(db.coverage_rules, rule_id, {"active": False, "retired_on": today_local().isoformat()}, p.user_id)
    await audit("coverage_rule.delete", "coverage_rule", rule_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return {"ok": True}


# ---- fatigue rules (group policy `roster.fatigue`, read by the constraint validator) ---------
FATIGUE_KEY = "roster.fatigue"
# module default (placeholder pending HR confirmation): legal weekly maximum, never overridable
_policy_defaults.DEFAULTS.setdefault(FATIGUE_KEY, {}).setdefault("legal_weekly_hours", 72)


class FatigueIn(BaseModel):
    min_rest_hours: float | None = Field(None, ge=0, le=48)
    max_consecutive_nights: int | None = Field(None, ge=1, le=14)
    max_weekly_hours: float | None = Field(None, gt=0, le=168)
    legal_weekly_hours: float | None = Field(None, gt=0, le=168)
    max_consecutive_days: int | None = Field(None, ge=1, le=31)
    overridable: dict[str, bool] | None = None


async def _fatigue_out() -> dict:
    from app.shared import policy
    value, version_id = await policy.resolve(FATIGUE_KEY)
    doc = await db.policies.find_one({"_id": version_id}) if version_id else None
    return {"id": version_id or "default", **value,
            "overridable": {"rest": False, "consecutive_nights": True, "hour_cap": False, "coverage": True, **(value.get("overridable") or {})},
            "updated_at": (doc or {}).get("updated_at"), "updated_by": (doc or {}).get("updated_by")}


@router.get("/fatigue-rules", summary="Effective group fatigue rules (rest, nights, weekly hours)")
async def get_fatigue_rules(_: Principal = Depends(require("roster.view"))):
    return await _fatigue_out()


@router.put("/fatigue-rules", summary="Save group fatigue rules (new policy version effective today)")
async def put_fatigue_rules(body: FatigueIn, request: Request, p: Principal = Depends(require("shift.configure"))):
    from app.shared import policy
    current, _ = await policy.resolve(FATIGUE_KEY)
    value = {**current, **body.model_dump(exclude_none=True)}
    if value.get("legal_weekly_hours") and float(value["max_weekly_hours"]) > float(value["legal_weekly_hours"]):
        raise BusinessRuleError("Weekly hour cap cannot exceed the legal maximum", code="VALIDATION_ERROR",
                                details={"field_errors": {"weekly_hour_cap": "Above legal maximum"}})
    today = today_local().isoformat()
    same = {"key": FATIGUE_KEY, "scope": "group", "scope_ref": None}
    existing = await db.policies.find_one({**same, "effective_from": today, "active": True})
    if existing:
        await db.policies.update_one({"_id": existing["_id"]}, {"$set": {"value": value, "updated_at": utcnow(), "updated_by": p.user_id}})
        pid = existing["_id"]
    else:
        last = await db.policies.find_one(same, sort=[("version", -1)])
        doc = stamp_new({"_id": new_id(), **same, "effective_from": today, "value": value, "active": True,
                         "version": (last or {}).get("version", 0) + 1, "note": "Saved from Shifts & Rules > Fatigue rules"}, p.user_id)
        await db.policies.insert_one(doc)
        pid = doc["_id"]
    await audit("roster.fatigue.update", "policy", pid, actor_id=p.user_id, before=current, after=value, ip=client_ip(request))
    return await _fatigue_out()


class RotationIn(BaseModel):
    name: str
    sequence: list[str] = Field(..., min_length=1, description='Shift codes per day; "OFF" for weekly-off, e.g. ["M","M","E","E","N","N","OFF"]')
    department_ids: list[str] = Field(default_factory=list)
    description: str | None = None
    unit: str = Field("day", pattern="^(day|week)$", description="Each sequence entry lasts one day, or one whole week")


class RotationPatch(BaseModel):
    name: str | None = None
    sequence: list[str] | None = Field(None, min_length=1)
    department_ids: list[str] | None = None
    description: str | None = None
    unit: str | None = Field(None, pattern="^(day|week)$")


@router.get("/rotation-patterns")
async def list_rotations(department_id: str | None = None, _: Principal = Depends(get_principal)):
    filt: dict = {"active": True}
    if department_id:  # patterns scoped to this department, or to all departments
        filt["$or"] = [{"department_ids": department_id}, {"department_ids": {"$size": 0}}, {"department_ids": None}]
    return outs(await db.rotation_patterns.find(filt).sort("name", 1).to_list(None))


@router.post("/rotation-patterns", status_code=201)
async def create_rotation(body: RotationIn, request: Request, p: Principal = Depends(require("coverage.configure"))):
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "cycle_length": len(body.sequence), "active": True}, p.user_id)
    await db.rotation_patterns.insert_one(doc)
    await audit("rotation.create", "rotation_pattern", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/rotation-patterns/{pattern_id}")
async def update_rotation(pattern_id: str, body: RotationPatch, request: Request, p: Principal = Depends(require("coverage.configure"))):
    before = await get_or_404(db.rotation_patterns, pattern_id, "Rotation pattern", {"active": True})
    changes = body.model_dump(exclude_unset=True)
    if body.sequence:
        changes["cycle_length"] = len(body.sequence)
    doc = await update_versioned(db.rotation_patterns, pattern_id, changes, p.user_id)
    await audit("rotation.update", "rotation_pattern", pattern_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return out(doc)


@router.delete("/rotation-patterns/{pattern_id}", summary="Retire a rotation pattern (soft delete)")
async def delete_rotation(pattern_id: str, request: Request, p: Principal = Depends(require("coverage.configure"))):
    before = await get_or_404(db.rotation_patterns, pattern_id, "Rotation pattern", {"active": True})
    await update_versioned(db.rotation_patterns, pattern_id, {"active": False}, p.user_id)
    await audit("rotation.delete", "rotation_pattern", pattern_id, actor_id=p.user_id, before=before, ip=client_ip(request))
    return {"ok": True}


# ---- rosters ---------------------------------------------------------------------------
class RosterIn(BaseModel):
    department_id: str
    period_start: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    period_end: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    name: str | None = None


@router.get("/rosters")
async def list_rosters(department_id: str | None = None, status: str | None = None, params: PageParams = Depends(page_params),
                       p: Principal = Depends(require("roster.view"))):
    filt = clean({"department_id": department_id, "status": status})
    g = p.grant("roster.view")
    if g.scope == "department":
        filt["department_id"] = department_id if department_id else {"$in": sorted(g.department_ids)}
    elif g.scope == "self":
        filt["department_id"] = p.department_id
        filt["status"] = "published"
    page = await paginate(db.rosters, filt, params, default_sort="-period_start")
    for r in page["items"]:  # list extras for the roster list screen
        rows = await db.roster_assignments.find({"roster_id": r["id"], "status": "assigned", "type": "shift"},
                                                {"employee_id": 1}).to_list(None)
        cov = await engine.coverage(r["department_id"], r["period_start"], r["period_end"])
        r["assignment_count"] = len(rows)
        r["staff_count"] = len({x["employee_id"] for x in rows})
        r["below_min_count"] = sum(1 for c in cov if not c["ok"])
    return page


@router.post("/rosters", status_code=201)
async def create_roster(body: RosterIn, request: Request, p: Principal = Depends(require("roster.edit"))):
    _dept_access(p, "roster.edit", body.department_id)
    dept = await get_or_404(db.departments, body.department_id, "Department")
    if body.period_end < body.period_start or (parse_date(body.period_end) - parse_date(body.period_start)).days > 62:
        raise BusinessRuleError("Roster period must be 1–62 days", code="VALIDATION_ERROR")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "facility_id": dept["facility_id"], "status": "draft",
                     "published_at": None, "changes": []}, p.user_id)
    try:
        await db.rosters.insert_one(doc)
    except DuplicateKeyError:
        raise Conflict("A roster already exists for this department and start date", code="DUPLICATE_ROSTER") from None
    await audit("roster.create", "roster", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.get("/rosters/me", summary="My upcoming shifts (published rosters only)")
async def my_roster(date_from: str | None = None, date_to: str | None = None, p: Principal = Depends(get_principal)):
    start = date_from or today_local().isoformat()
    end = date_to or (parse_date(start) + dt.timedelta(days=30)).isoformat()
    published = [r["_id"] for r in await db.rosters.find({"status": "published"}, {"_id": 1}).to_list(None)]
    rows = await db.roster_assignments.find({"employee_id": p.employee_id, "date": {"$gte": start, "$lte": end},
                                             "status": "assigned", "$or": [{"roster_id": {"$in": published}}, {"roster_id": None}]}
                                            ).sort("date", 1).to_list(None)
    return outs(rows)


@router.get("/rosters/team", summary="Team roster grid for a date range (manager scope; employees see their department)")
async def team_roster(date_from: str, date_to: str, department_id: str | None = None, p: Principal = Depends(require("roster.view"))):
    department_id = department_id or p.department_id
    if not department_id:
        raise BusinessRuleError("department_id is required", code="VALIDATION_ERROR")
    g = p.grant("roster.view")
    if g.scope == "self" and department_id != p.department_id:
        raise Forbidden("Outside your department", code="FORBIDDEN")
    if g.scope == "department":
        _dept_access(p, "roster.view", department_id)
    filt: dict = {"department_id": department_id, "date": {"$gte": date_from, "$lte": date_to}, "status": {"$in": ["assigned", "gap"]}}
    if g.scope == "self":
        pub = [r["_id"] for r in await db.rosters.find({"department_id": department_id, "status": "published"}, {"_id": 1}).to_list(None)]
        filt["roster_id"] = {"$in": pub}
    rows = await db.roster_assignments.find(filt).sort([("date", 1), ("shift_code", 1)]).to_list(None)
    names = await employee_brief([r["employee_id"] for r in rows])
    return [{**out(r), "employee": names.get(r["employee_id"])} for r in rows]


@router.get("/rosters/{roster_id}")
async def get_roster(roster_id: str, p: Principal = Depends(require("roster.view"))):
    roster = await get_or_404(db.rosters, roster_id, "Roster")
    _view_access(p, roster)
    rows = await db.roster_assignments.find({"roster_id": roster_id, "status": {"$in": ["assigned", "gap"]}}).sort("date", 1).to_list(None)
    staff = await _roster_staff(roster)
    names = await employee_brief([r["employee_id"] for r in rows])
    users = {u["_id"]: u for u in await db.users.find({"_id": {"$in": [c.get("by") for c in roster.get("changes") or []]}},
                                                      {"employee_id": 1, "email": 1}).to_list(None)}
    user_names = await employee_brief([u.get("employee_id") for u in users.values() if u.get("employee_id")])

    def actor(uid):
        u = users.get(uid) or {}
        return (user_names.get(u.get("employee_id")) or {}).get("name") or u.get("email") or "System"

    holidays = []
    for cal in await db.holiday_calendars.find({"active": True, "facility_id": {"$in": [roster["facility_id"], None]}}).to_list(None):
        holidays += [{"date": h["date"], "name": h["name"]} for h in cal.get("holidays", [])
                     if roster["period_start"] <= h["date"] <= roster["period_end"] and not h.get("optional")]
    dept_ok = p.can_access("roster.edit", department_id=roster["department_id"], facility_id=roster["facility_id"]) if p.has("roster.edit") else False
    pub_ok = p.can_access("roster.publish", department_id=roster["department_id"], facility_id=roster["facility_id"]) if p.has("roster.publish") else False
    return {**out(roster), "assignments": [{**out(r), "employee": names.get(r["employee_id"])} for r in rows],
            "staff": staff, "holidays": sorted({h["date"]: h for h in holidays}.values(), key=lambda h: h["date"]),
            "changes": [{**c, "actor_name": actor(c.get("by"))} for c in roster.get("changes") or []],
            "can_edit": dept_ok, "can_publish": pub_ok, "can_override": p.has("roster.override")}


async def _roster_staff(roster: dict) -> list[dict]:
    """Department staff for the builder: brief, cadre, fitness block, approved-leave dates in the period."""
    emps = await db.employees.find({"employment.department_id": roster["department_id"],
                                    "lifecycle_state": {"$in": ["probation", "confirmed", "on_notice"]}},
                                   {"identity": 1, "employee_code": 1, "employment": 1, "lifecycle_state": 1}).sort("employee_code", 1).to_list(None)
    # staff from other departments who are rostered here (cross-cover)
    extra = set(await db.roster_assignments.distinct("employee_id", {"roster_id": roster["_id"], "status": "assigned"})) - {e["_id"] for e in emps}
    if extra:
        emps += await db.employees.find({"_id": {"$in": list(extra)}}, {"identity": 1, "employee_code": 1, "employment": 1,
                                                                       "lifecycle_state": 1}).to_list(None)
    ids = [e["_id"] for e in emps]
    des = {d["_id"]: d for d in await db.designations.find({}, {"category": 1, "name": 1}).to_list(None)}
    blocks = {b["employee_id"]: b for b in await db.fitness_blocks.find({"employee_id": {"$in": ids}, "status": "active"}).to_list(None)}
    leave: dict[str, set[str]] = {}
    for lr in await db.leave_requests.find({"employee_id": {"$in": ids}, "status": "approved", "from_date": {"$lte": roster["period_end"]},
                                            "to_date": {"$gte": roster["period_start"]}}).to_list(None):
        d = max(parse_date(lr["from_date"]), parse_date(roster["period_start"]))
        while d <= min(parse_date(lr["to_date"]), parse_date(roster["period_end"])):
            leave.setdefault(lr["employee_id"], set()).add(d.isoformat())
            d += dt.timedelta(days=1)
    result = []
    for e in emps:
        desig_id = e.get("employment", {}).get("designation_id")
        blk = blocks.get(e["_id"])
        result.append({"employee_id": e["_id"], "name": full_name(e), "employee_code": e.get("employee_code"),
                       "department_id": e.get("employment", {}).get("department_id"), "designation_id": desig_id,
                       "cadre": (des.get(desig_id) or {}).get("category"), "status": e.get("lifecycle_state"),
                       "blocked": bool(blk), "blocked_reason": (blk or {}).get("reason"),
                       "leave_dates": sorted(leave.get(e["_id"], set()))})
    return result


@router.get("/rosters/{roster_id}/validate", summary="Re-check every assignment + coverage (publish blockers / warnings)")
async def validate_roster(roster_id: str, p: Principal = Depends(require("roster.view"))):
    roster = await get_or_404(db.rosters, roster_id, "Roster")
    _view_access(p, roster)
    res = await engine.validate_roster(roster)
    names = await employee_brief([i["employee_id"] for i in res["blockers"] + res["warnings"] if i.get("employee_id")])
    for i in res["blockers"] + res["warnings"]:
        if i.get("employee_id"):
            i["employee_name"] = (names.get(i["employee_id"]) or {}).get("name")
    return {**res, "can_override": p.has("roster.override")}


async def _editable_roster(roster_id: str, p: Principal, change_reason: str | None) -> dict:
    roster = await get_or_404(db.rosters, roster_id, "Roster")
    _dept_access(p, "roster.edit", roster["department_id"])
    if roster["status"] == "published" and not change_reason:
        raise BusinessRuleError("Roster is published; supply change_reason to make a tracked change", code="ROSTER_LOCKED")
    return roster


async def _track_change(roster: dict, p: Principal, kind: str, detail: dict, reason: str | None) -> None:
    if roster["status"] != "published":
        return
    await db.rosters.update_one({"_id": roster["_id"]}, {"$push": {"changes": {"at": utcnow(), "by": p.user_id, "kind": kind,
                                                                             "detail": detail, "reason": reason}}, "$inc": {"version": 1}})


class AssignmentIn(BaseModel):
    employee_id: str
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    shift_code: str
    override_reason: str | None = None
    change_reason: str | None = Field(None, description="Required when editing a published roster")
    acknowledge_published: bool = Field(False, description="UI acknowledgement of a tracked change (used as change_reason when none given)")
    replace: bool = Field(False, description="Replace the employee's existing assignment(s) on that date (cell edit)")
    oncall: bool = False


@router.post("/rosters/{roster_id}/assignments", status_code=201, summary="Add an assignment (all rules validated)")
async def add_assignment(roster_id: str, body: AssignmentIn, request: Request, p: Principal = Depends(require("roster.edit"))):
    if body.acknowledge_published and not body.change_reason:
        body.change_reason = "Tracked edit of published roster"
    roster = await _editable_roster(roster_id, p, body.change_reason)
    if not roster["period_start"] <= body.date <= roster["period_end"]:
        raise BusinessRuleError("Date outside roster period", code="VALIDATION_ERROR")
    emp = await _emp(body.employee_id)
    replaced = []
    if body.replace:
        replaced = await db.roster_assignments.find({"roster_id": roster_id, "employee_id": emp["_id"], "date": body.date,
                                                     "status": "assigned"}).to_list(None)
    if body.shift_code == "OFF":
        doc = {"_id": new_id(), "roster_id": roster_id, "employee_id": emp["_id"], "department_id": roster["department_id"],
               "facility_id": roster["facility_id"], "date": body.date, "type": "off", "shift_code": "OFF", "status": "assigned",
               "source": "manual", "minutes": 0, "created_by": p.user_id, "created_at": utcnow()}
        overridden = []
    else:
        shift = await engine.get_shift(body.shift_code, roster["facility_id"], body.date)
        cand = Candidate(emp, body.date, shift, roster["department_id"], {r["_id"] for r in replaced})
        overridden = engine.enforce(await engine.validate_assignment(cand), can_override=p.has("roster.override"),
                                    override_reason=body.override_reason)
        doc = await engine.build_assignment(cand, roster, source="manual", actor=p.user_id)
        doc["overrides"] = overridden
        doc["override_reason"] = body.override_reason if overridden else None
        doc["oncall"] = doc.get("oncall") or body.oncall
    if replaced:
        await db.roster_assignments.update_many({"_id": {"$in": [r["_id"] for r in replaced]}},
                                                {"$set": {"status": "cancelled", "cancelled_by": p.user_id, "cancelled_at": utcnow(),
                                                          "replaced_by": doc["_id"]}})
    try:
        await db.roster_assignments.insert_one(doc)
    except DuplicateKeyError:
        if replaced:  # restore what we replaced
            await db.roster_assignments.update_many({"_id": {"$in": [r["_id"] for r in replaced]}},
                                                    {"$set": {"status": "assigned"}, "$unset": {"replaced_by": ""}})
        raise Conflict("Employee already has this shift on that date", code="DOUBLE_BOOKED") from None
    await _track_change(roster, p, "replace" if replaced else "add",
                        {"assignment_id": doc["_id"], "employee_id": emp["_id"], "date": body.date, "shift_code": body.shift_code,
                         "replaced": [r["shift_code"] for r in replaced]}, body.change_reason)
    await audit("roster.assign", "roster_assignment", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request),
                meta={"overrides": overridden, "override_reason": body.override_reason} if overridden else None)
    if roster["status"] == "published":
        await publish("shift.changed", {"employee_id": emp["_id"], "date": body.date, "assignment_id": doc["_id"]})
        await notify("roster.shift_changed", employee_ids=[emp["_id"]], channels=("in_app", "push"), title="Your shift changed",
                     body=f"{body.date}: {body.shift_code}", dedupe_key=f"shiftchg-{doc['_id']}")
    else:
        await publish("shift.assigned", {"employee_id": emp["_id"], "date": body.date, "assignment_id": doc["_id"]})
    return out(doc)


@router.delete("/assignments/{assignment_id}", status_code=204)
async def remove_assignment(assignment_id: str, request: Request, change_reason: str | None = None,
                            p: Principal = Depends(require("roster.edit"))):
    a = await get_or_404(db.roster_assignments, assignment_id, "Assignment")
    roster = await _editable_roster(a["roster_id"], p, change_reason) if a.get("roster_id") else None
    await db.roster_assignments.update_one({"_id": assignment_id}, {"$set": {"status": "cancelled", "cancelled_by": p.user_id,
                                                                             "cancelled_at": utcnow()}})
    if roster:
        await _track_change(roster, p, "remove", {"assignment_id": assignment_id, "employee_id": a["employee_id"], "date": a["date"],
                                                  "shift_code": a["shift_code"]}, change_reason)
    await audit("roster.unassign", "roster_assignment", assignment_id, actor_id=p.user_id, before=a, ip=client_ip(request))
    await publish("shift.changed", {"employee_id": a["employee_id"], "date": a["date"], "assignment_id": assignment_id, "removed": True})


class GenerateIn(BaseModel):
    mode: str = Field("rotation", pattern="^(rotation|auto)$")
    pattern_id: str | None = None
    employee_ids: list[str] = Field(default_factory=list, description="Default: all active staff of the department")
    offsets: dict[str, int] = Field(default_factory=dict, description="Rotation start offset per employee (staggering)")
    replace_existing: bool = False
    proposal: bool = Field(False, description="Dry run: store a proposal (diff + unmet) to commit or discard later; "
                                              "nothing is written to the roster until /generate/{job_id}/commit")


async def _plan(roster: dict, body: GenerateIn, p: Principal, replaced: list[dict], keep_existing: bool) -> tuple[list[dict], list[dict], list[str]]:
    """Build assignments (not saved) for a rotation or assisted auto-schedule. Returns (created, unmet, explanations)."""
    roster_id = roster["_id"]
    emp_filter: dict = {"employment.department_id": roster["department_id"], "lifecycle_state": {"$in": ["probation", "confirmed", "on_notice"]}}
    if body.employee_ids:
        emp_filter = {"_id": {"$in": body.employee_ids}}
    emps = await db.employees.find(emp_filter).sort("employee_code", 1).to_list(None)
    excl = {r["_id"] for r in replaced}
    kept = [] if not keep_existing else await db.roster_assignments.find(
        {"roster_id": roster_id, "status": "assigned", "_id": {"$nin": list(excl)}}, {"employee_id": 1, "date": 1}).to_list(None)
    occupied = {(k["employee_id"], k["date"]) for k in kept}
    created: list[dict] = []
    unmet: list[dict] = []
    explanations: list[str] = []
    dates = []
    d = parse_date(roster["period_start"])
    while d <= parse_date(roster["period_end"]):
        dates.append(d.isoformat())
        d += dt.timedelta(days=1)

    if body.mode == "rotation":
        pattern = await get_or_404(db.rotation_patterns, body.pattern_id or "", "Rotation pattern")
        seq = pattern["sequence"]
        step = 7 if pattern.get("unit") == "week" else 1
        explanations.append(f"Rotation '{pattern['name']}' ({len(seq)}-{'week' if step == 7 else 'day'} cycle) applied to "
                            f"{len(emps)} staff, staggered by one step per person so each day is covered.")
        for idx, emp in enumerate(emps):
            offset = body.offsets.get(emp["_id"], idx)
            for di, ds in enumerate(dates):
                if (emp["_id"], ds) in occupied:
                    continue
                code = seq[(di // step + offset) % len(seq)]
                if code == "OFF":
                    created.append({"_id": new_id(), "roster_id": roster_id, "employee_id": emp["_id"], "department_id": roster["department_id"],
                                    "facility_id": roster["facility_id"], "date": ds, "type": "off", "shift_code": "OFF",
                                    "status": "assigned", "source": "rotation", "minutes": 0, "created_by": p.user_id, "created_at": utcnow()})
                    continue
                shift = await engine.get_shift(code, roster["facility_id"], ds)
                cand = Candidate(emp, ds, shift, roster["department_id"], excl)
                viol = await engine.validate_assignment(cand, extra=created)
                if viol:
                    unmet.append({"employee_id": emp["_id"], "date": ds, "shift_code": code, "violations": [v.as_dict() for v in viol]})
                    continue
                created.append(await engine.build_assignment(cand, roster, source="rotation", actor=p.user_id))
    else:  # assisted auto-schedule: fill coverage minimums, fairness = fewest minutes, then fewest nights
        rules = await db.coverage_rules.find({"department_id": roster["department_id"], "active": True}).to_list(None)
        if not rules:
            raise BusinessRuleError("Auto-schedule needs coverage rules for this department", code="NO_COVERAGE_RULES")
        dept = await db.departments.find_one({"_id": roster["department_id"]})
        from app.shared import calendar as cal
        holidays = await cal.holidays_between(roster["facility_id"], roster["period_start"], roster["period_end"])
        load = {e["_id"]: [0, 0] for e in emps}
        explanations.append(f"Filled {len(rules)} coverage rule(s) up to their minimum headcount for {len(dates)} day(s) "
                            f"from {len(emps)} eligible staff.")
        explanations.append("Fairness: each slot goes to the eligible person with the fewest hours so far, then the fewest nights.")
        explanations.append("Skipped anyone on approved leave, fitness-blocked, already working that day, or who would break "
                            "rest, consecutive-night, consecutive-day or weekly-hour rules.")
        for ds in dates:
            dtype = cal.day_type(ds, ds in holidays)
            for rule in sorted([r for r in rules if r["day_type"] in (dtype, "all")], key=lambda r: r["shift_code"]):
                shift = await engine.get_shift(rule["shift_code"], roster["facility_id"], ds)
                need = await engine.required_for(rule, dept)
                have = sum(1 for a in created if a["date"] == ds and a["shift_code"] == rule["shift_code"])
                have += await db.roster_assignments.count_documents({"roster_id": roster_id, "date": ds, "shift_code": rule["shift_code"],
                                                                     "status": "assigned", "_id": {"$nin": list(excl)}})
                for emp in sorted(emps, key=lambda e: (load[e["_id"]][0], load[e["_id"]][1], e.get("employee_code") or "")):
                    if have >= need:
                        break
                    if (emp["_id"], ds) in occupied or any(a["employee_id"] == emp["_id"] and a["date"] == ds for a in created):
                        continue
                    cand = Candidate(emp, ds, shift, roster["department_id"], excl)
                    if await engine.validate_assignment(cand, extra=created):
                        continue
                    a = await engine.build_assignment(cand, roster, source="auto", actor=p.user_id)
                    created.append(a)
                    load[emp["_id"]][0] += a["minutes"]
                    load[emp["_id"]][1] += 1 if a["is_night"] else 0
                    have += 1
                if have < need:
                    unmet.append({"date": ds, "shift_code": rule["shift_code"], "required": need, "assigned": have,
                                  "reason": "No eligible staff satisfies rest/hour/leave/fitness constraints"})
    return created, unmet, explanations


def _unmet_message(u: dict) -> str:
    if u.get("violations"):
        return u["violations"][0].get("message") or u["violations"][0].get("code")
    return f"{u.get('assigned', 0)}/{u.get('required', 0)} staff — {u.get('reason', 'not enough eligible staff')}"


@router.post("/rosters/{roster_id}/generate", summary="Apply a rotation pattern or assisted auto-schedule (deterministic). "
                                                    "With proposal=true nothing is written until the proposal is committed.")
async def generate(roster_id: str, body: GenerateIn, request: Request, p: Principal = Depends(require("roster.edit"))):
    roster = await _editable_roster(roster_id, p, None)
    if roster["status"] != "draft":
        raise BusinessRuleError("Only draft rosters can be generated", code="ROSTER_LOCKED")
    replaced = await db.roster_assignments.find({"roster_id": roster_id, "status": "assigned",
                                                 "source": {"$in": ["auto", "rotation"]}}).to_list(None) if body.replace_existing else []

    if body.proposal:
        created, unmet, explanations = await _plan(roster, body, p, replaced, keep_existing=True)
        names = await employee_brief([a["employee_id"] for a in created + replaced])
        nm = lambda eid: (names.get(eid) or {}).get("name") or eid  # noqa: E731
        new_by = {(a["employee_id"], a["date"]): a for a in created}
        old_by = {(a["employee_id"], a["date"]): a for a in replaced}
        added = [{"employee_id": a["employee_id"], "employee_name": nm(a["employee_id"]), "date": a["date"], "shift_code": a["shift_code"]}
                 for k, a in new_by.items() if k not in old_by]
        removed = [{"employee_id": a["employee_id"], "employee_name": nm(a["employee_id"]), "date": a["date"], "shift_code": a["shift_code"]}
                   for k, a in old_by.items() if k not in new_by]
        changed = [{"employee_id": a["employee_id"], "employee_name": nm(a["employee_id"]), "date": a["date"],
                    "from": old_by[k]["shift_code"], "to": a["shift_code"]}
                   for k, a in new_by.items() if k in old_by and old_by[k]["shift_code"] != a["shift_code"]]
        if unmet:
            explanations.append(f"{len(unmet)} slot(s) could not be filled without breaking a rule — they are listed as unmet, never silently violated.")
        job = {"_id": new_id(), "roster_id": roster_id, "mode": body.mode, "status": "completed", "proposal": True,
               "base_version": roster.get("version", 1), "proposed_docs": created, "replaced_ids": [r["_id"] for r in replaced],
               "diff": {"added": sorted(added, key=lambda x: (x["date"], x["employee_name"])),
                        "removed": sorted(removed, key=lambda x: (x["date"], x["employee_name"])),
                        "changed": sorted(changed, key=lambda x: (x["date"], x["employee_name"]))},
               "unmet": [{"date": u["date"], "shift_code": u["shift_code"], "employee_id": u.get("employee_id"), "message": _unmet_message(u)}
                         for u in unmet],
               "explanations": explanations, "started_at": utcnow(), "created_at": utcnow(), "by": p.user_id}
        await db.roster_jobs.insert_one(job)
        await audit("roster.generate.proposal", "roster", roster_id, actor_id=p.user_id,
                    after={"mode": body.mode, "proposed": len(created), "unmet": len(unmet)}, ip=client_ip(request))
        return _job_out(job)

    if replaced:
        await db.roster_assignments.update_many({"_id": {"$in": [r["_id"] for r in replaced]}}, {"$set": {"status": "cancelled"}})
    job = {"_id": new_id(), "roster_id": roster_id, "mode": body.mode, "status": "generating", "started_at": utcnow(), "by": p.user_id}
    await db.roster_jobs.insert_one(job)
    created, unmet, _ = await _plan(roster, body, p, [], keep_existing=False)
    if created:
        for a in created:
            try:
                await db.roster_assignments.insert_one(a)
            except DuplicateKeyError:
                unmet.append({"employee_id": a["employee_id"], "date": a["date"], "shift_code": a["shift_code"], "violations": [{"code": "DOUBLE_BOOKED"}]})
    status = "partial" if unmet else "done"
    await db.roster_jobs.update_one({"_id": job["_id"]}, {"$set": {"status": status, "created": len(created), "unmet": unmet, "finished_at": utcnow()}})
    await audit("roster.generate", "roster", roster_id, actor_id=p.user_id, after={"mode": body.mode, "created": len(created), "unmet": len(unmet)},
                ip=client_ip(request))
    return {"job_id": job["_id"], "status": status, "created": len(created), "unmet": unmet}


def _job_out(job: dict) -> dict:
    return {"id": job["_id"], "job_id": job["_id"], "roster_id": job["roster_id"], "mode": job["mode"], "status": job["status"],
            "base_version": job.get("base_version"),
            "proposed": [{"employee_id": a["employee_id"], "date": a["date"], "shift_code": a["shift_code"]} for a in job.get("proposed_docs", [])],
            "diff": job.get("diff"), "unmet": job.get("unmet", []), "explanations": job.get("explanations", []),
            "created_at": job.get("created_at"), "committed": job.get("committed"), "skipped": job.get("skipped")}


@router.post("/rosters/{roster_id}/generate/{job_id}/commit", summary="Apply a generated proposal to the draft roster")
async def commit_proposal(roster_id: str, job_id: str, request: Request, p: Principal = Depends(require("roster.edit"))):
    roster = await _editable_roster(roster_id, p, None)
    if roster["status"] != "draft":
        raise BusinessRuleError("Only draft rosters can be generated", code="ROSTER_LOCKED")
    job = await get_or_404(db.roster_jobs, job_id, "Proposal", {"roster_id": roster_id, "proposal": True})
    if job["status"] != "completed":
        raise Conflict(f"Proposal is already {job['status']}", code="INVALID_STATE")
    if job.get("base_version") != roster.get("version", 1):
        raise Conflict("The roster changed since this proposal was generated. Generate a new proposal.", code="VERSION_CONFLICT")
    if job.get("replaced_ids"):
        await db.roster_assignments.update_many({"_id": {"$in": job["replaced_ids"]}, "status": "assigned"},
                                                {"$set": {"status": "cancelled", "cancelled_by": p.user_id, "cancelled_at": utcnow()}})
    committed, skipped = 0, []
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": list({a["employee_id"] for a in job["proposed_docs"]})}}).to_list(None)}
    for a in job["proposed_docs"]:
        if a.get("type") == "shift":
            # re-check against the live roster (someone may have edited it since the proposal)
            shift = await db.shifts.find_one({"_id": a.get("shift_id")})
            emp = emps.get(a["employee_id"])
            if not shift or not emp or await engine.validate_assignment(Candidate(emp, a["date"], shift, a["department_id"])):
                skipped.append({"employee_id": a["employee_id"], "date": a["date"], "shift_code": a["shift_code"]})
                continue
        try:
            await db.roster_assignments.insert_one({**a, "created_by": p.user_id, "created_at": utcnow()})
            committed += 1
        except DuplicateKeyError:
            skipped.append({"employee_id": a["employee_id"], "date": a["date"], "shift_code": a["shift_code"]})
    await db.roster_jobs.update_one({"_id": job_id}, {"$set": {"status": "committed", "committed": committed, "skipped": skipped,
                                                               "committed_at": utcnow(), "committed_by": p.user_id}})
    await audit("roster.generate.commit", "roster", roster_id, actor_id=p.user_id, after={"job_id": job_id, "committed": committed,
                                                                                          "skipped": len(skipped)}, ip=client_ip(request))
    return _job_out(await db.roster_jobs.find_one({"_id": job_id}))


@router.post("/rosters/{roster_id}/generate/{job_id}/discard", summary="Discard a generated proposal")
async def discard_proposal(roster_id: str, job_id: str, p: Principal = Depends(require("roster.edit"))):
    await _editable_roster(roster_id, p, "discard")
    job = await get_or_404(db.roster_jobs, job_id, "Proposal", {"roster_id": roster_id, "proposal": True})
    if job["status"] == "completed":
        await db.roster_jobs.update_one({"_id": job_id}, {"$set": {"status": "discarded", "discarded_at": utcnow(), "discarded_by": p.user_id}})
    return _job_out(await db.roster_jobs.find_one({"_id": job_id}))


@router.get("/rosters/{roster_id}/coverage", summary="Coverage vs required per date and shift")
async def roster_coverage(roster_id: str, _p: Principal = Depends(require("roster.view"))):
    roster = await get_or_404(db.rosters, roster_id, "Roster")
    return await engine.coverage(roster["department_id"], roster["period_start"], roster["period_end"])


class PublishIn(BaseModel):
    override_reason: str | None = None
    version: int | None = Field(None, description="Roster version the user reviewed (optimistic concurrency)")


@router.post("/rosters/{roster_id}/publish", summary="Validate coverage and publish (locks; versioned)")
async def publish_roster(roster_id: str, body: PublishIn, request: Request, p: Principal = Depends(require("roster.publish"))):
    roster = await get_or_404(db.rosters, roster_id, "Roster")
    _dept_access(p, "roster.publish", roster["department_id"])
    if body.version is not None and body.version != roster.get("version", 1):
        raise Conflict("The roster changed since you opened it.", code="VERSION_CONFLICT")
    republish = roster["status"] == "published"
    check = await engine.validate_roster(roster)
    hard = [b for b in check["blockers"] if not b["overridable"]]
    if hard:
        raise BusinessRuleError(f"{len(hard)} hard rule violation(s) must be fixed before publishing: {hard[0]['message']}",
                                code=hard[0]["code"], details={"violations": hard})
    cov = await engine.coverage(roster["department_id"], roster["period_start"], roster["period_end"])
    gaps = [c for c in cov if not c["ok"]]
    if gaps and not (p.has("roster.override") and body.override_reason):
        raise BusinessRuleError(f"{len(gaps)} shift slots are below minimum coverage", code="COVERAGE_BELOW_MIN", details={"gaps": gaps})
    async with transaction() as s:
        await db.rosters.update_one({"_id": roster_id}, {"$set": {"status": "published", "published_at": utcnow(), "published_by": p.user_id,
                                                                  "override_reason": body.override_reason if gaps else None,
                                                                  "coverage_override": {"reason": body.override_reason, "gaps": gaps} if gaps else None},
                                                         "$inc": {"version": 1},
                                                         **({"$push": {"changes": {"at": utcnow(), "by": p.user_id, "kind": "republish",
                                                                                   "detail": {}, "reason": body.override_reason}}} if republish else {})},
                                    session=s)
        await publish("roster.published", {"roster_id": roster_id, "department_id": roster["department_id"],
                                           "period_start": roster["period_start"], "period_end": roster["period_end"]}, session=s)
    await audit("roster.publish", "roster", roster_id, actor_id=p.user_id, after={"gaps": len(gaps), "override_reason": body.override_reason},
                ip=client_ip(request))
    staff = await db.roster_assignments.distinct("employee_id", {"roster_id": roster_id, "status": "assigned"})
    await notify("roster.published", employee_ids=staff, channels=("in_app", "push"),
                 title="Roster updated" if republish else "New roster published",
                 body=f"{roster['period_start']} to {roster['period_end']}", dedupe_key=f"roster-pub-{roster_id}-{roster.get('version', 1)}")
    if gaps:
        await publish("coverage.below_min", {"roster_id": roster_id, "gaps": gaps})
    return out(await db.rosters.find_one({"_id": roster_id}))


# ---- swaps ------------------------------------------------------------------------------
class SwapIn(BaseModel):
    from_assignment_id: str
    to_assignment_id: str
    reason: str | None = None


@router.post("/swaps", status_code=201, summary="Request a swap of my shift with a colleague's shift")
async def request_swap(body: SwapIn, request: Request, p: Principal = Depends(require("swap.request"))):
    a = await get_or_404(db.roster_assignments, body.from_assignment_id, "Assignment", {"status": "assigned"})
    b = await get_or_404(db.roster_assignments, body.to_assignment_id, "Assignment", {"status": "assigned"})
    if a["employee_id"] != p.employee_id:
        raise Forbidden("You can only swap your own shift", code="FORBIDDEN")
    if a["employee_id"] == b["employee_id"] or a["department_id"] != b["department_id"]:
        raise BusinessRuleError("Swaps are between two colleagues of the same department", code="VALIDATION_ERROR")
    if a["date"] < today_local().isoformat():
        raise BusinessRuleError("Past shifts cannot be swapped", code="VALIDATION_ERROR")
    if a["date"] == b["date"] and a["shift_code"] == b["shift_code"]:
        raise BusinessRuleError("Both shifts are identical; nothing to swap", code="VALIDATION_ERROR")
    doc = {"_id": new_id(), "from_emp": a["employee_id"], "to_emp": b["employee_id"], "from_assignment": a["_id"],
           "to_assignment": b["_id"], "department_id": a["department_id"], "reason": body.reason, "status": "requested",
           "approvals": [], "created_at": utcnow(), "requested_by": p.user_id}
    await db.swap_requests.insert_one(doc)
    await publish("swap.requested", {"swap_id": doc["_id"]})
    await notify("swap.requested", employee_ids=[b["employee_id"]], channels=("in_app", "push"), title="Shift swap request",
                 body=f"Swap your {b['shift_code']} on {b['date']} for {a['shift_code']} on {a['date']}?", dedupe_key=f"swap-{doc['_id']}")
    await audit("swap.request", "swap_request", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return (await _swap_views([doc], p, with_validation=False))[0]


def _status_filter(status: str | None, aliases: dict[str, list[str]] | None = None) -> dict:
    if not status or status == "all":
        return {}
    vals = [v for s in status.split(",") for v in (aliases or {}).get(s.strip(), [s.strip()]) if v]
    return {"status": vals[0]} if len(vals) == 1 else {"status": {"$in": vals}}


async def _swap_views(rows: list[dict], p: Principal, *, with_validation: bool) -> list[dict]:
    asg_ids = [x for r in rows for x in (r["from_assignment"], r["to_assignment"])]
    asg = {a["_id"]: a for a in await db.roster_assignments.find({"_id": {"$in": asg_ids}}).to_list(None)}
    names = await employee_brief([x for r in rows for x in (r["from_emp"], r["to_emp"])] +
                                 [h.get("by_employee") for r in rows for h in r.get("approvals", []) if h.get("by_employee")])
    depts = {d["_id"]: d["name"] for d in await db.departments.find({"_id": {"$in": list({r["department_id"] for r in rows})}}, {"name": 1}).to_list(None)}
    users = {u["_id"]: u for u in await db.users.find({"_id": {"$in": list({h.get("by") for r in rows for h in r.get("approvals", [])} |
                                                                           {r.get("requested_by") for r in rows})}},
                                                      {"employee_id": 1, "email": 1}).to_list(None)}
    unames = await employee_brief([u.get("employee_id") for u in users.values() if u.get("employee_id")])

    def actor(uid):
        u = users.get(uid) or {}
        return (unames.get(u.get("employee_id")) or {}).get("name") or u.get("email") or "System"

    can_approve = p.has("swap.approve") and p.scope_of("swap.approve") != "self"
    result = []
    for r in rows:
        a, b = asg.get(r["from_assignment"]) or {}, asg.get(r["to_assignment"]) or {}
        # original slots: once approved the assignments carry swapped employees, but date/shift stay with the slot
        history = [{"at": r["created_at"], "actor": actor(r.get("requested_by")), "action": "requested", "note": r.get("reason")}]
        history += [{"at": h["at"], "actor": actor(h.get("by")), "action": h.get("decision"), "note": h.get("comment")} for h in r.get("approvals", [])]
        validation: list[dict] = []
        if with_validation and r["status"] == "accepted" and a and b:
            validation = [v.as_dict() for v in await _swap_violations(a, b)]
        decided = [h for h in r.get("approvals", []) if h.get("role") == "manager"]
        result.append({**out(r), "from_assignment_id": r["from_assignment"], "to_assignment_id": r["to_assignment"],
                       "from_date": a.get("date"), "from_shift": a.get("shift_code"), "to_date": b.get("date"), "to_shift": b.get("shift_code"),
                       "from_employee": names.get(r["from_emp"]), "to_employee": names.get(r["to_emp"]),
                       "department_name": depts.get(r["department_id"]), "history": history,
                       "decision_comment": decided[-1].get("comment") if decided else None,
                       "validation": validation,
                       "can_decide": bool(can_approve and r["status"] == "accepted" and p.employee_id not in (r["from_emp"], r["to_emp"])
                                          and p.can_access("swap.approve", department_id=r["department_id"]))})
    return result


async def _swap_violations(a: dict, b: dict) -> list:
    emp_a, emp_b = await db.employees.find_one({"_id": a["employee_id"]}), await db.employees.find_one({"_id": b["employee_id"]})
    shift_a = await db.shifts.find_one({"_id": a.get("shift_id")})
    shift_b = await db.shifts.find_one({"_id": b.get("shift_id")})
    if not (emp_a and emp_b and shift_a and shift_b):
        return []
    excl = {a["_id"], b["_id"]}
    v1 = await engine.validate_assignment(Candidate(emp_a, b["date"], shift_b, b["department_id"], excl))
    v2 = await engine.validate_assignment(Candidate(emp_b, a["date"], shift_a, a["department_id"], excl))
    return [x for x in v1 + v2 if x.code != "OTHER_DEPARTMENT"]


@router.get("/swaps", summary="view=mine: my swaps; view=manage (default for approvers): department swaps. status: comma list or 'open'")
async def list_swaps(status: str | None = None, view: str | None = None, p: Principal = Depends(get_principal)):
    filt: dict = _status_filter(status, {"open": ["requested", "accepted"]})
    manage = p.has("swap.approve") and p.scope_of("swap.approve") != "self" and view != "mine"
    if manage:
        g = p.grant("swap.approve")
        if g.scope == "department":
            filt["department_id"] = {"$in": sorted(g.department_ids)}
    else:
        filt["$or"] = [{"from_emp": p.employee_id}, {"to_emp": p.employee_id}]
    rows = await db.swap_requests.find(filt).sort("created_at", -1).to_list(200)
    return await _swap_views(rows, p, with_validation=manage)


@router.post("/swaps/{swap_id}/cancel", summary="Requester withdraws a swap that is not yet decided")
async def cancel_swap(swap_id: str, request: Request, p: Principal = Depends(get_principal)):
    sw = await get_or_404(db.swap_requests, swap_id, "Swap")
    if sw["from_emp"] != p.employee_id:
        raise Forbidden("Only the requester can cancel this swap", code="FORBIDDEN")
    if sw["status"] not in ("requested", "accepted"):
        raise Conflict(f"Swap is already {sw['status']}", code="INVALID_STATE")
    await db.swap_requests.update_one({"_id": swap_id}, {"$set": {"status": "cancelled"}, "$push": {"approvals": {
        "by": p.user_id, "role": "requester", "decision": "cancelled", "comment": None, "at": utcnow()}}})
    await notify("swap.cancelled", employee_ids=[sw["to_emp"]], title="Swap request withdrawn", dedupe_key=f"swap-cancel-{swap_id}")
    await audit("swap.cancel", "swap_request", swap_id, actor_id=p.user_id, before=sw, ip=client_ip(request))
    return (await _swap_views([await db.swap_requests.find_one({"_id": swap_id})], p, with_validation=False))[0]


class SwapDecisionIn(BaseModel):
    accept: bool = True
    comment: str | None = None


@router.post("/swaps/{swap_id}/accept", summary="Counterpart accepts or declines")
async def accept_swap(swap_id: str, body: SwapDecisionIn, p: Principal = Depends(get_principal)):
    sw = await get_or_404(db.swap_requests, swap_id, "Swap", {"status": "requested"})
    if sw["to_emp"] != p.employee_id:
        raise Forbidden("Only the counterpart can respond", code="FORBIDDEN")
    status = "accepted" if body.accept else "declined"
    await db.swap_requests.update_one({"_id": swap_id}, {"$set": {"status": status}, "$push": {"approvals": {
        "by": p.user_id, "role": "counterpart", "decision": status, "comment": body.comment, "at": utcnow()}}})
    await notify("swap.counterpart_" + status, employee_ids=[sw["from_emp"]], title=f"Swap {status} by colleague",
                 dedupe_key=f"swap-cp-{swap_id}")
    return (await _swap_views([await db.swap_requests.find_one({"_id": swap_id})], p, with_validation=False))[0]


@router.post("/swaps/{swap_id}/approve", summary="Manager approves (re-validates rules for both) or rejects")
async def approve_swap(swap_id: str, body: SwapDecisionIn, request: Request, p: Principal = Depends(require("swap.approve"))):
    sw = await get_or_404(db.swap_requests, swap_id, "Swap", {"status": "accepted"})
    _dept_access(p, "swap.approve", sw["department_id"])
    if p.employee_id in (sw["from_emp"], sw["to_emp"]):
        raise Forbidden("You cannot approve a swap you are part of", code="SELF_APPROVAL_FORBIDDEN")
    if not body.accept:
        await db.swap_requests.update_one({"_id": swap_id}, {"$set": {"status": "rejected"}, "$push": {"approvals": {
            "by": p.user_id, "role": "manager", "decision": "rejected", "comment": body.comment, "at": utcnow()}}})
        await notify("swap.decided", employee_ids=[sw["from_emp"], sw["to_emp"]], title="Swap rejected", body=body.comment or "",
                     dedupe_key=f"swap-dec-{swap_id}")
        return (await _swap_views([await db.swap_requests.find_one({"_id": swap_id})], p, with_validation=False))[0]
    a = await get_or_404(db.roster_assignments, sw["from_assignment"], "Assignment", {"status": "assigned"})
    b = await get_or_404(db.roster_assignments, sw["to_assignment"], "Assignment", {"status": "assigned"})
    emp_a, emp_b = await _emp(a["employee_id"]), await _emp(b["employee_id"])
    shift_a = await db.shifts.find_one({"_id": a["shift_id"]})
    shift_b = await db.shifts.find_one({"_id": b["shift_id"]})
    excl = {a["_id"], b["_id"]}
    v1 = await engine.validate_assignment(Candidate(emp_a, b["date"], shift_b, b["department_id"], excl))
    v2 = await engine.validate_assignment(Candidate(emp_b, a["date"], shift_a, a["department_id"], excl))
    problems = [x for x in v1 + v2 if x.code != "OTHER_DEPARTMENT"]
    if problems:
        await db.swap_requests.update_one({"_id": swap_id}, {"$set": {"status": "rejected", "violations": [x.as_dict() for x in problems]}})
        raise BusinessRuleError(problems[0].message, code=problems[0].code, details={"violations": [x.as_dict() for x in problems]})
    async with transaction() as s:
        await db.roster_assignments.update_one({"_id": a["_id"]}, {"$set": {"employee_id": emp_b["_id"], "source": "swap"}}, session=s)
        await db.roster_assignments.update_one({"_id": b["_id"]}, {"$set": {"employee_id": emp_a["_id"], "source": "swap"}}, session=s)
        await db.swap_requests.update_one({"_id": swap_id}, {"$set": {"status": "approved"}, "$push": {"approvals": {
            "by": p.user_id, "role": "manager", "decision": "approved", "comment": body.comment, "at": utcnow()}}}, session=s)
        await publish("swap.approved", {"swap_id": swap_id, "assignments": [a["_id"], b["_id"]]}, session=s)
    await audit("swap.approve", "swap_request", swap_id, actor_id=p.user_id, after={"a": a["_id"], "b": b["_id"]}, ip=client_ip(request))
    await notify("swap.decided", employee_ids=[sw["from_emp"], sw["to_emp"]], channels=("in_app", "push"), title="Swap approved",
                 dedupe_key=f"swap-dec-{swap_id}")
    return (await _swap_views([await db.swap_requests.find_one({"_id": swap_id})], p, with_validation=False))[0]


# ---- open shifts -------------------------------------------------------------------------
class OpenShiftIn(BaseModel):
    roster_id: str
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    shift_code: str
    designation_ids: list[str] = Field(default_factory=list, description="Eligibility; empty = anyone in the department")
    cadre: str | None = Field(None, description="Eligibility by designation category (nurse, doctor, technician ...)")
    note: str | None = None


async def _cadre_designations(cadre: str | None) -> list[str]:
    return await db.designations.distinct("_id", {"category": cadre}) if cadre else []


def _eligible_issue(osd: dict, emp: dict, cadre_ids: list[str]) -> str | None:
    e = emp.get("employment", {})
    if e.get("department_id") != osd["department_id"]:
        return "Not in this department"
    if osd.get("designation_ids") and e.get("designation_id") not in osd["designation_ids"]:
        return "Designation not eligible"
    if osd.get("cadre") and e.get("designation_id") not in cadre_ids:
        return f"Only {osd['cadre']} staff are eligible"
    return None


async def _open_views(rows: list[dict], p: Principal) -> list[dict]:
    emp_ids = [v["employee_id"] for r in rows for v in r.get("volunteers", [])] + [r["filled_by"] for r in rows if r.get("filled_by")]
    names = await employee_brief(emp_ids)
    depts = {d["_id"]: d["name"] for d in await db.departments.find({"_id": {"$in": list({r["department_id"] for r in rows})}}, {"name": 1}).to_list(None)}
    result = []
    for r in rows:
        vols = [{**v, "employee": names.get(v["employee_id"])} for v in r.get("volunteers", [])]
        result.append({**out(r), "eligibility": {"cadre": r.get("cadre"), "designation_ids": r.get("designation_ids") or []},
                       "department_name": depts.get(r["department_id"]), "volunteers": vols,
                       "filled_employee": names.get(r["filled_by"]) if r.get("filled_by") else None,
                       "i_volunteered": any(v["employee_id"] == p.employee_id for v in r.get("volunteers", []))})
    return result


async def _open_view(open_id: str, p: Principal) -> dict:
    return (await _open_views([await db.open_shifts.find_one({"_id": open_id})], p))[0]


@router.post("/open-shifts", status_code=201)
async def create_open_shift(body: OpenShiftIn, request: Request, p: Principal = Depends(require("openshift.manage"))):
    roster = await get_or_404(db.rosters, body.roster_id, "Roster")
    _dept_access(p, "openshift.manage", roster["department_id"])
    if not roster["period_start"] <= body.date <= roster["period_end"]:
        raise BusinessRuleError("Date must fall inside the roster period", code="VALIDATION_ERROR", details={"field_errors": {"date": "Outside roster period"}})
    if body.date < today_local().isoformat():
        raise BusinessRuleError("Date is in the past", code="VALIDATION_ERROR", details={"field_errors": {"date": "Past date"}})
    await engine.get_shift(body.shift_code, roster["facility_id"], body.date)
    doc = {"_id": new_id(), **body.model_dump(), "department_id": roster["department_id"], "facility_id": roster["facility_id"],
           "status": "open", "volunteers": [], "filled_by": None, "created_by": p.user_id, "created_at": utcnow()}
    await db.open_shifts.insert_one(doc)
    eligible = {"employment.department_id": roster["department_id"], "lifecycle_state": {"$in": ["probation", "confirmed"]}}
    des_ids = list(body.designation_ids)
    if body.cadre:
        cadre_ids = await _cadre_designations(body.cadre)
        des_ids = [d for d in des_ids if d in cadre_ids] if des_ids else cadre_ids
    if body.designation_ids or body.cadre:
        eligible["employment.designation_id"] = {"$in": des_ids}
    staff = [s for s in await db.employees.distinct("_id", eligible) if s != p.employee_id]
    await notify("openshift.published", employee_ids=staff, channels=("in_app", "push"), title="Open shift available",
                 body=f"{body.shift_code} on {body.date}", dedupe_key=f"open-{doc['_id']}")
    await publish("openshift.published", {"open_shift_id": doc["_id"]})
    await audit("openshift.create", "open_shift", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return await _open_view(doc["_id"], p)


@router.get("/open-shifts", summary="view=manage: department open shifts (managers); view=mine: ones I can volunteer for / did")
async def list_open_shifts(status: str | None = "open", view: str | None = None, p: Principal = Depends(get_principal)):
    filt: dict = _status_filter(status)
    manage = p.has("openshift.manage") and view != "mine"
    if manage:
        g = p.grant("openshift.manage")
        if g.scope == "department":
            filt["department_id"] = {"$in": sorted(g.department_ids)}
    else:
        filt["$or"] = [{"department_id": p.department_id}, {"volunteers.employee_id": p.employee_id}]
    rows = await db.open_shifts.find(filt).sort("date", 1).to_list(200)
    if not manage and p.employee_id:  # self-service: hide shifts I am not eligible for (unless I volunteered / got it)
        emp = await db.employees.find_one({"_id": p.employee_id}) or {}
        cadres = {r.get("cadre") for r in rows if r.get("cadre")}
        cadre_ids = {c: await _cadre_designations(c) for c in cadres}
        rows = [r for r in rows if r.get("filled_by") == p.employee_id or any(v["employee_id"] == p.employee_id for v in r.get("volunteers", []))
                or (r["status"] == "open" and r["date"] >= today_local().isoformat()
                    and not _eligible_issue(r, emp, cadre_ids.get(r.get("cadre"), [])))]
    return await _open_views(rows, p)


@router.post("/open-shifts/{open_id}/volunteer")
async def volunteer(open_id: str, p: Principal = Depends(require("swap.request"))):
    osd = await get_or_404(db.open_shifts, open_id, "Open shift")
    if osd["status"] != "open":
        raise Conflict("This open shift is no longer available.", code="INVALID_STATE")
    emp = await _emp(p.employee_id or "")
    if any(v["employee_id"] == emp["_id"] for v in osd.get("volunteers", [])):
        raise Conflict("You have already volunteered for this shift.", code="ALREADY_VOLUNTEERED")
    why = _eligible_issue(osd, emp, await _cadre_designations(osd.get("cadre")))
    if why:
        raise Forbidden(f"You are not eligible for this open shift: {why}", code="NOT_ELIGIBLE")
    shift = await engine.get_shift(osd["shift_code"], osd["facility_id"], osd["date"])
    viol = await engine.validate_assignment(Candidate(emp, osd["date"], shift, osd["department_id"]))
    if any(v.hard for v in viol):
        raise BusinessRuleError(viol[0].message, code=viol[0].code, details={"violations": [v.as_dict() for v in viol]})
    await db.open_shifts.update_one({"_id": open_id}, {"$addToSet": {"volunteers": {"employee_id": emp["_id"], "at": utcnow(),
                                                                                  "issues": [v.message for v in viol]}}})
    await audit("openshift.volunteer", "open_shift", open_id, actor_id=p.user_id)
    return await _open_view(open_id, p)


@router.post("/open-shifts/{open_id}/withdraw", summary="Withdraw my volunteering")
async def withdraw_volunteer(open_id: str, p: Principal = Depends(get_principal)):
    osd = await get_or_404(db.open_shifts, open_id, "Open shift")
    if osd["status"] != "open":
        raise Conflict("This open shift is closed.", code="INVALID_STATE")
    await db.open_shifts.update_one({"_id": open_id}, {"$pull": {"volunteers": {"employee_id": p.employee_id}}})
    await audit("openshift.withdraw", "open_shift", open_id, actor_id=p.user_id)
    return await _open_view(open_id, p)


class ConfirmIn(BaseModel):
    employee_id: str
    override_reason: str | None = None


@router.post("/open-shifts/{open_id}/confirm", summary="Confirm a volunteer: creates the roster assignment")
async def confirm_open_shift(open_id: str, body: ConfirmIn, request: Request, p: Principal = Depends(require("openshift.manage"))):
    osd = await get_or_404(db.open_shifts, open_id, "Open shift")
    if osd["status"] not in ("open", "escalated"):
        raise Conflict("This open shift is already closed.", code="INVALID_STATE")
    _dept_access(p, "openshift.manage", osd["department_id"])
    if body.employee_id not in [v["employee_id"] for v in osd["volunteers"]]:
        raise BusinessRuleError("Employee has not volunteered", code="VALIDATION_ERROR")
    if body.employee_id == p.employee_id:
        raise Forbidden("You cannot confirm yourself for an open shift.", code="SELF_APPROVAL_FORBIDDEN")
    roster = await get_or_404(db.rosters, osd["roster_id"], "Roster")
    emp = await _emp(body.employee_id)
    shift = await engine.get_shift(osd["shift_code"], osd["facility_id"], osd["date"])
    cand = Candidate(emp, osd["date"], shift, osd["department_id"])
    engine.enforce(await engine.validate_assignment(cand), can_override=p.has("roster.override"), override_reason=body.override_reason)
    a = await engine.build_assignment(cand, roster, source="openshift", actor=p.user_id)
    async with transaction() as s:
        await db.roster_assignments.insert_one(a, session=s)
        await db.open_shifts.update_one({"_id": open_id}, {"$set": {"status": "filled", "filled_by": emp["_id"], "assignment_id": a["_id"]}}, session=s)
    await _track_change(roster, p, "open_shift", {"assignment_id": a["_id"], "employee_id": emp["_id"], "date": osd["date"],
                                                  "shift_code": osd["shift_code"]}, "Open shift filled")
    await publish("openshift.filled", {"open_shift_id": open_id, "employee_id": emp["_id"]})
    await publish("shift.changed" if roster["status"] == "published" else "shift.assigned",
                  {"employee_id": emp["_id"], "date": osd["date"], "assignment_id": a["_id"]})
    others = [v["employee_id"] for v in osd["volunteers"] if v["employee_id"] != emp["_id"]]
    await notify("openshift.filled", employee_ids=[emp["_id"]], title="You got the open shift", body=f"{osd['shift_code']} on {osd['date']}",
                 dedupe_key=f"open-fill-{open_id}")
    await notify("openshift.taken", employee_ids=others, title="Open shift has been filled", dedupe_key=f"open-taken-{open_id}")
    await audit("openshift.fill", "open_shift", open_id, actor_id=p.user_id, after={"employee_id": emp["_id"]}, ip=client_ip(request))
    return {**await _open_view(open_id, p), "assignment": out(a)}


@router.post("/open-shifts/{open_id}/escalate", summary="No suitable volunteer: escalate to the department head for manual assignment")
async def escalate_open_shift(open_id: str, request: Request, p: Principal = Depends(require("openshift.manage"))):
    osd = await get_or_404(db.open_shifts, open_id, "Open shift")
    _dept_access(p, "openshift.manage", osd["department_id"])
    if osd["status"] != "open":
        raise Conflict("Only open shifts can be escalated.", code="INVALID_STATE")
    await db.open_shifts.update_one({"_id": open_id}, {"$set": {"status": "escalated", "escalated_at": utcnow(), "escalated_by": p.user_id}})
    dept = await db.departments.find_one({"_id": osd["department_id"]}, {"head_employee_id": 1})
    if dept and dept.get("head_employee_id"):
        await notify("openshift.escalated", employee_ids=[dept["head_employee_id"]], channels=("in_app", "email"), title="Open shift escalated",
                     body=f"{osd['shift_code']} on {osd['date']} has no eligible volunteer — manual assignment needed.",
                     dedupe_key=f"open-esc-{open_id}")
    await audit("openshift.escalate", "open_shift", open_id, actor_id=p.user_id, ip=client_ip(request))
    return await _open_view(open_id, p)


@router.post("/open-shifts/{open_id}/cancel")
async def cancel_open_shift(open_id: str, request: Request, p: Principal = Depends(require("openshift.manage"))):
    osd = await get_or_404(db.open_shifts, open_id, "Open shift")
    _dept_access(p, "openshift.manage", osd["department_id"])
    if osd["status"] in ("filled", "cancelled"):
        raise Conflict("Filled shifts cannot be cancelled here — edit the roster instead." if osd["status"] == "filled"
                       else "Already cancelled.", code="INVALID_STATE")
    await db.open_shifts.update_one({"_id": open_id}, {"$set": {"status": "cancelled", "cancelled_at": utcnow(), "cancelled_by": p.user_id}})
    if osd.get("volunteers"):
        await notify("openshift.cancelled", employee_ids=[v["employee_id"] for v in osd["volunteers"]], title="Open shift cancelled",
                     body=f"{osd['shift_code']} on {osd['date']}", dedupe_key=f"open-cancel-{open_id}")
    await audit("openshift.cancel", "open_shift", open_id, actor_id=p.user_id, before=osd, ip=client_ip(request))
    return await _open_view(open_id, p)


# ---- on-call --------------------------------------------------------------------------------
class OnCallIn(BaseModel):
    department_id: str
    employee_id: str
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    window_start: str = Field(..., pattern=r"^\d{2}:\d{2}$")
    window_end: str = Field(..., pattern=r"^\d{2}:\d{2}$")
    payroll_component: str = "ONCALL"
    note: str | None = None


def _oncall_window(doc: dict) -> tuple[dt.datetime, dt.datetime]:
    w = engine.shift_windows({"blocks": [{"start": doc["window_start"], "end": doc["window_end"]}]}, doc["date"])
    return w[0][0].astimezone(dt.timezone.utc), w[0][1].astimezone(dt.timezone.utc)


async def _oncall_views(rows: list[dict]) -> list[dict]:
    names = await employee_brief([r["employee_id"] for r in rows])
    depts = {d["_id"]: d["name"] for d in await db.departments.find({"_id": {"$in": list({r["department_id"] for r in rows})}}, {"name": 1}).to_list(None)}
    res = []
    for r in rows:
        s, e = _oncall_window(r)
        res.append({**out(r), "start": s.isoformat().replace("+00:00", "Z"), "end": e.isoformat().replace("+00:00", "Z"),
                    "employee": names.get(r["employee_id"]), "department_name": depts.get(r["department_id"])})
    return res


@router.get("/oncall", summary="view=mine: my on-call windows; otherwise department scope")
async def list_oncall(department_id: str | None = None, date_from: str | None = None, date_to: str | None = None,
                      view: str | None = None, status: str | None = None, p: Principal = Depends(require("roster.view"))):
    filt = clean({"department_id": department_id, **_status_filter(status)})
    if date_from or date_to:
        # windows may start the evening before date_from and run past midnight
        lo = (parse_date(date_from) - dt.timedelta(days=1)).isoformat() if date_from else None
        filt["date"] = clean({"$gte": lo, "$lte": date_to})
    scope = p.scope_of("roster.view")
    if scope == "self" or view == "mine":
        filt["employee_id"] = p.employee_id
    elif scope == "department":
        g = p.grant("roster.view")
        if department_id and department_id not in g.department_ids:
            raise Forbidden("Outside your department scope", code="FORBIDDEN")
        filt.setdefault("department_id", {"$in": sorted(g.department_ids)})
    return await _oncall_views(await db.oncall_schedules.find(filt).sort([("date", 1), ("window_start", 1)]).to_list(500))


@router.post("/oncall", status_code=201)
async def schedule_oncall(body: OnCallIn, request: Request, p: Principal = Depends(require("oncall.manage"))):
    _dept_access(p, "oncall.manage", body.department_id)
    emp = await _emp(body.employee_id)
    if emp.get("employment", {}).get("department_id") != body.department_id:
        raise BusinessRuleError("Choose a staff member of this department", code="VALIDATION_ERROR",
                                details={"field_errors": {"employee_id": "Not in this department"}})
    if emp.get("lifecycle_state") not in ("probation", "confirmed", "on_notice"):
        raise BusinessRuleError(f"Employee is {emp.get('lifecycle_state')}", code="NOT_ROSTERABLE")
    from app.shared import calendar as cal, fitness
    block = await fitness.active_block(emp["_id"])
    if block:
        raise BusinessRuleError(f"{full_name(emp)} cannot be scheduled: {block.get('reason', 'fitness-to-work block')}", code="FITNESS_BLOCKED")
    start, end = _oncall_window(body.model_dump())
    for d in {start.astimezone(engine.org_tz()).date().isoformat(), end.astimezone(engine.org_tz()).date().isoformat()}:
        if await cal.approved_leave_on(emp["_id"], d):
            raise BusinessRuleError(f"{full_name(emp)} is on approved leave during this window.", code="LEAVE_COLLISION")
    near = await db.oncall_schedules.find({"employee_id": emp["_id"], "status": {"$ne": "cancelled"},
                                           "date": {"$gte": (parse_date(body.date) - dt.timedelta(days=1)).isoformat(),
                                                    "$lte": (parse_date(body.date) + dt.timedelta(days=1)).isoformat()}}).to_list(None)
    for o in near:
        s2, e2 = _oncall_window(o)
        if s2 < end and start < e2:
            raise Conflict(f"{full_name(emp)} already has an on-call window overlapping this period.", code="DOUBLE_BOOKED")
    doc = {"_id": new_id(), **body.model_dump(), "status": "scheduled", "created_by": p.user_id, "created_at": utcnow()}
    await db.oncall_schedules.insert_one(doc)
    await publish("oncall.scheduled", {"oncall_id": doc["_id"], "employee_id": body.employee_id, "date": body.date,
                                       "payroll_component": body.payroll_component})
    await notify("oncall.assigned", employee_ids=[body.employee_id], channels=("in_app", "push"), title="On-call assigned",
                 body=f"{body.date} {body.window_start}-{body.window_end}", dedupe_key=f"oncall-{doc['_id']}")
    await audit("oncall.schedule", "oncall", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return (await _oncall_views([doc]))[0]


class OnCallPatch(BaseModel):
    status: str = Field(..., pattern="^(scheduled|called_in|completed|cancelled)$")
    note: str | None = None


@router.patch("/oncall/{oncall_id}", summary="Status change: completed | cancelled | called_in (= call-in for the whole window)")
async def update_oncall(oncall_id: str, body: OnCallPatch, request: Request, p: Principal = Depends(require("oncall.manage"))):
    oc = await get_or_404(db.oncall_schedules, oncall_id, "On-call")
    _dept_access(p, "oncall.manage", oc["department_id"])
    if oc["status"] == "cancelled":
        raise Conflict("This on-call window was cancelled.", code="INVALID_STATE")
    if body.status == "called_in":
        if oc["status"] != "scheduled":
            raise Conflict(f"On-call is already {oc['status']}", code="INVALID_STATE")
        await call_in(oncall_id, CallInIn(start=oc["window_start"], end=oc["window_end"]), request, p)
    else:
        if body.status == "scheduled" and oc["status"] == "called_in":
            raise Conflict("A call-in cannot be undone here — edit the worked shift instead.", code="INVALID_STATE")
        changes: dict = {"status": body.status, "updated_at": utcnow(), "updated_by": p.user_id}
        await db.oncall_schedules.update_one({"_id": oncall_id}, {"$set": changes})
        await audit(f"oncall.{body.status}", "oncall", oncall_id, actor_id=p.user_id, before=oc, after=changes, ip=client_ip(request))
        if body.status == "cancelled":
            await notify("oncall.cancelled", employee_ids=[oc["employee_id"]], channels=("in_app", "push"), title="On-call cancelled",
                         body=f"{oc['date']} {oc['window_start']}-{oc['window_end']}", dedupe_key=f"oncall-cancel-{oncall_id}")
            await publish("oncall.cancelled", {"oncall_id": oncall_id, "employee_id": oc["employee_id"], "date": oc["date"]})
    if body.note:
        await db.oncall_schedules.update_one({"_id": oncall_id}, {"$set": {"note": body.note}})
    return (await _oncall_views([await db.oncall_schedules.find_one({"_id": oncall_id})]))[0]


class CallInIn(BaseModel):
    start: str = Field(..., pattern=r"^\d{2}:\d{2}$")
    end: str = Field(..., pattern=r"^\d{2}:\d{2}$")


@router.post("/oncall/{oncall_id}/call-in", summary="Convert on-call to a worked shift (counts toward rest, caps, OT)")
async def call_in(oncall_id: str, body: CallInIn, request: Request, p: Principal = Depends(require("oncall.manage"))):
    oc = await get_or_404(db.oncall_schedules, oncall_id, "On-call", {"status": "scheduled"})
    emp = await _emp(oc["employee_id"])
    adhoc = {"_id": f"adhoc-{oncall_id}", "code": "CALLIN", "type": "on_call", "blocks": [{"start": body.start, "end": body.end}],
             "break_minutes": 0, "differentials": [{"kind": "on_call", "payroll_component": oc["payroll_component"]}]}
    cand = Candidate(emp, oc["date"], adhoc, oc["department_id"])
    viol = [v for v in await engine.validate_assignment(cand) if v.code != "REST_VIOLATION"]  # emergency call-in: rest flagged, not blocked
    if any(v.hard for v in viol):
        raise BusinessRuleError(viol[0].message, code=viol[0].code)
    a = await engine.build_assignment(cand, None, source="oncall", actor=p.user_id)
    await db.roster_assignments.insert_one(a)
    await db.oncall_schedules.update_one({"_id": oncall_id}, {"$set": {"status": "called_in", "assignment_id": a["_id"]}})
    await audit("oncall.call_in", "oncall", oncall_id, actor_id=p.user_id, after={"assignment_id": a["_id"]}, ip=client_ip(request))
    return out(a)


# ---- reports -----------------------------------------------------------------------------
@router.get("/rosters/reports/{key}", summary="night-distribution | weekend-fairness | override-log | coverage")
async def roster_reports(key: str, department_id: str, date_from: str, date_to: str, p: Principal = Depends(require("roster.view"))):
    _dept_access(p, "roster.view", department_id) if p.scope_of("roster.view") != "self" else None
    if key == "coverage":
        return await engine.coverage(department_id, date_from, date_to)
    rows = await db.roster_assignments.find({"department_id": department_id, "status": "assigned", "type": "shift",
                                             "date": {"$gte": date_from, "$lte": date_to}}).to_list(None)
    if key in ("night-distribution", "weekend-fairness"):
        agg: dict[str, dict] = {}
        for r in rows:
            x = agg.setdefault(r["employee_id"], {"nights": 0, "weekends": 0, "hours": 0.0})
            x["nights"] += 1 if r.get("is_night") else 0
            x["weekends"] += 1 if parse_date(r["date"]).weekday() >= 5 else 0
            x["hours"] += r.get("minutes", 0) / 60
        names = await employee_brief(list(agg))
        return [{"employee_id": k, "employee": names.get(k), **v} for k, v in sorted(agg.items())]
    if key == "override-log":
        return [{"assignment_id": r["_id"], "employee_id": r["employee_id"], "date": r["date"], "overrides": r.get("overrides")}
                for r in rows if r.get("overrides")]
    raise BusinessRuleError("Unknown report", code="NOT_FOUND", status_code=404)


# ---- event consumers ----------------------------------------------------------------------
@subscribe("leave.approved")
async def _on_leave_approved(evt: dict) -> None:
    rows = await db.roster_assignments.find({"employee_id": evt["employee_id"], "status": "assigned", "type": "shift",
                                             "date": {"$gte": evt["from_date"], "$lte": evt["to_date"]}}).to_list(None)
    for r in rows:
        await db.roster_assignments.update_one({"_id": r["_id"]}, {"$set": {"status": "gap", "released_by_leave": evt["leave_request_id"]}})
    if rows:
        dept = await db.departments.find_one({"_id": rows[0]["department_id"]}, {"head_employee_id": 1})
        if dept and dept.get("head_employee_id"):
            await notify("roster.gap_from_leave", employee_ids=[dept["head_employee_id"]], channels=("in_app", "email"),
                         title="Leave created roster gaps", body=f"{len(rows)} shift(s) released between {evt['from_date']} and {evt['to_date']}",
                         dedupe_key=f"gap-{evt['leave_request_id']}")
        await publish("coverage.recheck", {"department_id": rows[0]["department_id"], "dates": [r["date"] for r in rows]})


@subscribe("leave.cancelled")
async def _on_leave_cancelled(evt: dict) -> None:
    await db.roster_assignments.update_many({"released_by_leave": evt["leave_request_id"], "status": "gap"},
                                            {"$set": {"status": "assigned"}, "$unset": {"released_by_leave": ""}})


@subscribe("employee.transferred", "employee.suspended", "employee.separated")
async def _on_employee_moved(evt: dict) -> None:
    eff = evt.get("effective_date") or today_local().isoformat()
    filt = {"employee_id": evt["employee_id"], "status": "assigned", "date": {"$gte": eff}}
    if evt["event"] == "employee.transferred":
        new_dept = (evt.get("after") or {}).get("employment.department_id")
        if new_dept:
            filt["department_id"] = {"$ne": new_dept}
    await db.roster_assignments.update_many(filt, {"$set": {"status": "gap", "released_reason": evt["event"]}})
