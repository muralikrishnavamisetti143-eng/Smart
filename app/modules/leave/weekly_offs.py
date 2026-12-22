"""Module 6 — Weekly-off patterns (per facility), used when counting leave days.

`weekly_off_patterns` {name, facility_id, applies_to: all|clinical|non_clinical|support,
days: [0=Sun .. 6=Sat], shift_aware, active}.

Day counting reads weekly-offs through `app.shared.calendar.is_weekly_off`: the employee's roster "off"
assignment when one exists, else the `leave.general.weekly_offs` policy (0=Mon .. 6=Sun).  The active
facility-wide pattern (applies_to = "all") is therefore written through to a facility-scoped
`leave.general` policy version (effective today) so every module counts the same days.  Patterns for a
narrower staff group are stored for reference only (the policy resolver has no designation scope) —
clinical staff on a published roster take their weekly-offs from the roster anyway (`shift_aware`).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.crud import get_or_404, stamp_new
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal
from app.core.utils import new_id, out, today_local, utcnow
from app.shared import policy
from app.shared.audit import audit

router = APIRouter(prefix="/holidays/weekly-offs", tags=["Leave — Holiday calendar"])

register_indexes("weekly_off_patterns", [IndexModel([("facility_id", ASCENDING), ("active", ASCENDING)])])

APPLIES_TO = "^(all|clinical|non_clinical|support)$"


SCHEDULE_HELP = ("Work Schedule grid: 5 rows (1st..5th week of the month) x 7 columns (Sun..Sat), each 'full', 'half' "
                 "or 'off'. Week n of the month = days 7(n-1)+1 .. 7n, so '2nd Saturday' is row 1, column 6.")


class WeeklyOffIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    facility_id: str
    applies_to: str = Field("all", pattern=APPLIES_TO)
    days: list[int] = Field(default_factory=list, max_length=7, description="0 = Sunday ... 6 = Saturday")
    shift_aware: bool = True
    description: str | None = Field(None, max_length=300)
    schedule: list[list[str]] | None = Field(None, description=SCHEDULE_HELP)


class WeeklyOffPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=80)
    applies_to: str | None = Field(None, pattern=APPLIES_TO)
    days: list[int] | None = Field(None, min_length=1, max_length=7)
    shift_aware: bool | None = None
    description: str | None = Field(None, max_length=300)
    schedule: list[list[str]] | None = Field(None, description=SCHEDULE_HELP)
    status: str | None = Field(None, pattern="^(active|inactive)$")


def _check_days(days: list[int]) -> list[int]:
    if any(d < 0 or d > 6 for d in days) or len(set(days)) != len(days):
        raise BusinessRuleError("days must be distinct values 0 (Sun) .. 6 (Sat)", code="VALIDATION_ERROR")
    if len(days) == 7:
        raise BusinessRuleError("At least one working day is required", code="VALIDATION_ERROR")
    return sorted(days)


def _check_schedule(schedule: list[list[str]]) -> tuple[list[list[str]], list[int]]:
    """Validate the grid; return it with the weekdays that are off in every week (the simple `days` list)."""
    if len(schedule) != 5 or any(len(r) != 7 for r in schedule) or any(c not in ("full", "half", "off") for r in schedule for c in r):
        raise BusinessRuleError("schedule must be 5 weeks x 7 days of full / half / off", code="VALIDATION_ERROR")
    if any(all(c == "off" for c in r) for r in schedule):
        raise BusinessRuleError("Every week needs at least one working day", code="VALIDATION_ERROR")
    return schedule, [d for d in range(7) if all(r[d] == "off" for r in schedule)]


def _grid_from_days(days: list[int]) -> list[list[str]]:
    return [["off" if d in days else "full" for d in range(7)] for _ in range(5)]


def _view(doc: dict) -> dict:
    d = out(doc)
    d["status"] = "active" if doc.get("active", True) else "inactive"
    d["schedule"] = doc.get("schedule") or _grid_from_days(doc.get("days") or [])
    return d


async def sync_policy(facility_id: str, actor: str | None) -> None:
    """Write the facility's active `applies_to=all` pattern into a facility-scoped leave.general version."""
    pat = await db.weekly_off_patterns.find_one({"facility_id": facility_id, "applies_to": "all", "active": True},
                                                sort=[("updated_at", DESCENDING)])
    today = today_local().isoformat()
    same = {"key": "leave.general", "scope": "facility", "scope_ref": facility_id}
    current, _ = await policy.resolve("leave.general", facility_id=facility_id)
    grid = None
    if pat:
        weekly = sorted((d + 6) % 7 for d in pat["days"])  # Sun-based (UI) -> Mon-based (policy)
        sched = pat.get("schedule")
        if sched and sched != _grid_from_days(pat["days"]):
            grid = sched  # week-of-month or half days: the grid decides (calendar.is_weekly_off)
    else:  # no facility pattern: fall back to the group value
        group = await db.policies.find_one({"key": "leave.general", "scope": "group", "active": True,
                                            "effective_from": {"$lte": today}}, sort=[("effective_from", DESCENDING)])
        weekly = ((group or {}).get("value") or {}).get("weekly_offs", policy.DEFAULTS["leave.general"]["weekly_offs"])
        grid = ((group or {}).get("value") or {}).get("weekly_off_grid")
    if current.get("weekly_offs") == weekly and current.get("weekly_off_grid") == grid:
        return
    value = {**current, "weekly_offs": weekly, "weekly_off_grid": grid}
    existing = await db.policies.find_one({**same, "effective_from": today, "active": True})
    if existing:
        await db.policies.update_one({"_id": existing["_id"]}, {"$set": {"value": value, "updated_at": utcnow(), "updated_by": actor}})
        pid = existing["_id"]
    else:
        last = await db.policies.find_one(same, sort=[("version", DESCENDING)])
        doc = stamp_new({"_id": new_id(), **same, "effective_from": today, "value": value, "active": True,
                         "version": (last or {}).get("version", 0) + 1,
                         "note": "Synced from weekly-off pattern (Leave > Holidays)"}, actor)
        await db.policies.insert_one(doc)
        pid = doc["_id"]
    await audit("policy.sync", "policy", pid, actor_id=actor, after={"key": "leave.general", "facility_id": facility_id,
                                                                      "weekly_offs": weekly})


@router.get("", summary="Weekly-off patterns (filter by facility)")
async def list_patterns(facility_id: str | None = None, include_inactive: bool = True, _: Principal = Depends(get_principal)):
    q: dict = {}
    if facility_id:
        q["facility_id"] = facility_id
    if not include_inactive:
        q["active"] = True
    return [_view(d) for d in await db.weekly_off_patterns.find(q).sort([("facility_id", 1), ("name", 1)]).to_list(None)]


@router.post("", status_code=201)
async def create_pattern(body: WeeklyOffIn, request: Request, p: Principal = Depends(require("holiday.configure"))):
    if not await db.facilities.find_one({"_id": body.facility_id}, {"_id": 1}):
        raise BusinessRuleError("Unknown facility", code="VALIDATION_ERROR")
    data = body.model_dump()
    if body.schedule:
        data["schedule"], data["days"] = _check_schedule(body.schedule)
        if data["days"]:
            _check_days(data["days"])
    else:
        if not body.days:
            raise BusinessRuleError("Choose the weekly-off days", code="VALIDATION_ERROR")
        data["days"] = _check_days(body.days)
        data["schedule"] = _grid_from_days(data["days"])
    doc = stamp_new({"_id": new_id(), **data, "active": True}, p.user_id)
    doc.setdefault("updated_at", utcnow())
    await db.weekly_off_patterns.insert_one(doc)
    await audit("leave.weekly_off.create", "weekly_off_pattern", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await sync_policy(body.facility_id, p.user_id)
    return _view(doc)


@router.patch("/{pattern_id}", summary="Edit, or deactivate with {status: 'inactive'} (never hard-deleted)")
async def update_pattern(pattern_id: str, body: WeeklyOffPatch, request: Request, p: Principal = Depends(require("holiday.configure"))):
    before = await get_or_404(db.weekly_off_patterns, pattern_id, "Weekly-off pattern")
    changes = {k: v for k, v in body.model_dump(exclude={"status"}).items() if v is not None}
    if "schedule" in changes:
        changes["schedule"], changes["days"] = _check_schedule(changes["schedule"])
    elif "days" in changes:
        changes["days"] = _check_days(changes["days"])
        changes["schedule"] = _grid_from_days(changes["days"])
    if body.status is not None:
        changes["active"] = body.status == "active"
    if not changes:
        return _view(before)
    doc = await db.weekly_off_patterns.find_one_and_update(
        {"_id": pattern_id}, {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id}, "$inc": {"version": 1}},
        return_document=True)
    await audit("leave.weekly_off.update", "weekly_off_pattern", pattern_id, actor_id=p.user_id, before=before, after=changes,
                ip=client_ip(request))
    await sync_policy(before["facility_id"], p.user_id)
    return _view(doc)
