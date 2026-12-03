"""CycleService — appraisal cycles: rating scale, weighted criteria, phases, participants, open/close/lock."""
from __future__ import annotations

from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, model_validator
from pymongo.errors import DuplicateKeyError

from app.core.crud import stamp_new, update_versioned
from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, utcnow
from app.modules.performance.common import check_weights, dec, ensure_unlocked, get_cycle
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(prefix="/perf", tags=["Performance — Cycles"])

CYCLE_TYPES = ("annual", "half_yearly", "probation")


class ScaleLabel(BaseModel):
    value: int
    label: str


class RatingScale(BaseModel):
    min: int = 1
    max: int = 5
    labels: list[ScaleLabel] = []

    @model_validator(mode="after")
    def _chk(self):
        if self.max <= self.min:
            raise ValueError("rating_scale.max must be greater than min")
        return self


class Criterion(BaseModel):
    code: str
    name: str
    weight: Decimal = Field(gt=0)
    kind: Literal["competency", "goals"] = "competency"
    description: str | None = None


class Window(BaseModel):
    start: str
    end: str


class Phases(BaseModel):
    goal_setting: Window | None = None
    self_assessment: Window | None = None
    manager_review: Window | None = None
    feedback: Window | None = None
    calibration: Window | None = None
    signoff: Window | None = None


class Participants(BaseModel):
    facility_ids: list[str] = []
    department_ids: list[str] = []
    employee_ids: list[str] = []
    lifecycle_states: list[str] = ["probation", "confirmed"]


class FeedbackCfg(BaseModel):
    enabled: bool = True
    anonymous_default: bool = True
    include_subordinates: bool = False


class IncrementBand(BaseModel):
    min_rating: Decimal
    increment_pct: Decimal


class CycleIn(BaseModel):
    name: str
    type: Literal["annual", "half_yearly", "probation"]
    period: Window
    rating_scale: RatingScale = RatingScale()
    criteria: list[Criterion]
    phases: Phases = Phases()
    participants: Participants = Participants()
    feedback: FeedbackCfg = FeedbackCfg()
    appeal_window_days: int | None = None
    increment_matrix: list[IncrementBand] | None = None


class CyclePatch(BaseModel):
    name: str | None = None
    period: Window | None = None
    rating_scale: RatingScale | None = None
    criteria: list[Criterion] | None = None
    phases: Phases | None = None
    participants: Participants | None = None
    feedback: FeedbackCfg | None = None
    appeal_window_days: int | None = None
    increment_matrix: list[IncrementBand] | None = None
    version: int | None = None


def _validate(data: dict) -> None:
    crit = data.get("criteria")
    if crit is not None:
        if not crit:
            raise BusinessRuleError("At least one criterion is required", code="VALIDATION_ERROR")
        check_weights(crit, "Criteria")
        codes = [c["code"] for c in crit]
        if len(set(codes)) != len(codes):
            raise BusinessRuleError("Criterion codes must be unique", code="VALIDATION_ERROR")
        if sum(1 for c in crit if c.get("kind") == "goals") > 1:
            raise BusinessRuleError("Only one 'goals' criterion is allowed", code="VALIDATION_ERROR")
    per = data.get("period")
    if per and per["end"] < per["start"]:
        raise BusinessRuleError("period.end must be on/after period.start", code="VALIDATION_ERROR")


@router.post("/cycles", status_code=201, summary="Create an appraisal cycle (draft)")
async def create_cycle(body: CycleIn, request: Request, p: Principal = Depends(require("cycle.configure"))):
    data = body.model_dump(mode="python")
    _validate(data)
    doc = stamp_new({"_id": new_id(), **data, "status": "draft", "config_version": 1}, p.user_id)
    await db.appraisal_cycles.insert_one(doc)
    await audit("perf.cycle.create", "appraisal_cycle", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.get("/cycles")
async def list_cycles(status: str | None = None, type: str | None = None, params: PageParams = Depends(page_params),
                      _p: Principal = Depends(require("performance.view"))):
    filt: dict = {}
    if status:
        filt["status"] = {"$in": status.split(",")}
    if type:
        filt["type"] = type
    from app.modules.performance.views import cycle_stats
    res = await paginate(db.appraisal_cycles, filt, params)
    stats = await cycle_stats([c["id"] for c in res["items"]])
    for c in res["items"]:
        c["stats"] = stats.get(c["id"])  # appraisal counts by (UI) stage, all participants
    return res


@router.get("/cycles/{cycle_id}")
async def get_cycle_ep(cycle_id: str, _p: Principal = Depends(require("performance.view"))):
    from app.modules.performance.views import cycle_stats
    c = out(await get_cycle(cycle_id))
    c["stats"] = (await cycle_stats([cycle_id]))[cycle_id]
    return c


@router.patch("/cycles/{cycle_id}")
async def patch_cycle(cycle_id: str, body: CyclePatch, request: Request, p: Principal = Depends(require("cycle.configure"))):
    cycle = await get_cycle(cycle_id)
    ensure_unlocked(cycle)
    changes = body.model_dump(mode="python", exclude_unset=True)
    expected = changes.pop("version", None)
    if cycle["status"] != "draft" and ({"criteria", "rating_scale"} & changes.keys()):
        raise BusinessRuleError("Criteria and rating scale can only change while the cycle is a draft",
                                code="CYCLE_IN_PROGRESS")
    if cycle["status"] == "closed" and changes:
        raise BusinessRuleError("A closed cycle can only be locked", code="CYCLE_CLOSED")
    _validate({**changes, "period": changes.get("period")})
    if {"criteria", "rating_scale"} & changes.keys():
        changes["config_version"] = cycle.get("config_version", 1) + 1
    res = await update_versioned(db.appraisal_cycles, cycle_id, changes, p.user_id, expected)
    await audit("perf.cycle.update", "appraisal_cycle", cycle_id, actor_id=p.user_id,
                before={k: cycle.get(k) for k in changes}, after=changes, ip=client_ip(request))
    return out(res)


async def _participants(cycle: dict, extra_ids: list[str] | None = None) -> list[dict]:
    part = cycle.get("participants") or {}
    filt: dict = {"lifecycle_state": {"$in": part.get("lifecycle_states") or ["probation", "confirmed"]}}
    if extra_ids is not None:
        filt["_id"] = {"$in": extra_ids}
    else:
        ors = []
        if part.get("employee_ids"):
            ors.append({"_id": {"$in": part["employee_ids"]}})
        sub: dict = {}
        if part.get("facility_ids"):
            sub["employment.facility_id"] = {"$in": part["facility_ids"]}
        if part.get("department_ids"):
            sub["employment.department_id"] = {"$in": part["department_ids"]}
        if sub:
            ors.append(sub)
        if ors:
            filt["$or"] = ors
    return await db.employees.find(filt, {"employment": 1, "identity": 1}).to_list(None)


async def create_appraisals(cycle: dict, employees: list[dict], actor_id: str | None) -> int:
    n = 0
    for emp in employees:
        e = emp.get("employment", {})
        doc = stamp_new({"_id": new_id(), "employee_id": emp["_id"], "cycle_id": cycle["_id"],
                         "cycle_config_version": cycle.get("config_version", 1), "cycle_type": cycle["type"],
                         "facility_id": e.get("facility_id"), "department_id": e.get("department_id"),
                         "manager_id": e.get("manager_id"), "stage": "self_assessment",
                         "self_assessment": None, "manager_review": None, "feedback_requests": [],
                         "computed_score": None, "computation": None, "calibration": None, "final_rating": None,
                         "rating_label": None, "signoff": None, "acknowledgement": None, "appeal": None,
                         "adjustments": [], "history": [{"stage": "self_assessment", "action": "created",
                                                          "by": actor_id, "at": utcnow()}]}, actor_id)
        try:
            await db.appraisals.insert_one(doc)
        except DuplicateKeyError:
            continue
        n += 1
    return n


@router.post("/cycles/{cycle_id}/start", summary="Open the cycle and create appraisals for participants")
async def start_cycle(cycle_id: str, request: Request, p: Principal = Depends(require("cycle.configure"))):
    cycle = await get_cycle(cycle_id)
    ensure_unlocked(cycle)
    if cycle["status"] != "draft":
        raise BusinessRuleError(f"Cycle is already {cycle['status']}", code="INVALID_STATE")
    emps = await _participants(cycle)
    cycle = await update_versioned(db.appraisal_cycles, cycle_id, {"status": "open", "started_at": utcnow()}, p.user_id)
    n = await create_appraisals(cycle, emps, p.user_id)
    await publish("cycle.started", {"cycle_id": cycle_id, "type": cycle["type"], "participants": n})
    await notify("appraisal.self_due", employee_ids=[e["_id"] for e in emps], channels=("in_app", "email"),
                 title=f"{cycle['name']}: self-assessment is open", body="Please complete your self-assessment.",
                 data={"cycle_id": cycle_id}, dedupe_key=f"perf-cycle-start-{cycle_id}")
    await audit("perf.cycle.start", "appraisal_cycle", cycle_id, actor_id=p.user_id, after={"appraisals": n}, ip=client_ip(request))
    return {**out(cycle), "appraisals_created": n}


class ParticipantsAdd(BaseModel):
    employee_ids: list[str]


@router.post("/cycles/{cycle_id}/participants", summary="Add participants (e.g. late joiners) to an open cycle")
async def add_participants(cycle_id: str, body: ParticipantsAdd, request: Request,
                           p: Principal = Depends(require("cycle.configure"))):
    cycle = await get_cycle(cycle_id)
    ensure_unlocked(cycle)
    if cycle["status"] != "open":
        raise BusinessRuleError("Participants can be added only to an open cycle", code="INVALID_STATE")
    n = await create_appraisals(cycle, await _participants(cycle, body.employee_ids), p.user_id)
    await audit("perf.cycle.participants", "appraisal_cycle", cycle_id, actor_id=p.user_id,
                after={"employee_ids": body.employee_ids, "created": n}, ip=client_ip(request))
    return {"appraisals_created": n}


@router.post("/cycles/{cycle_id}/close", summary="Close the cycle window")
async def close_cycle(cycle_id: str, request: Request, p: Principal = Depends(require("cycle.configure"))):
    cycle = await get_cycle(cycle_id)
    ensure_unlocked(cycle)
    if cycle["status"] != "open":
        raise BusinessRuleError(f"Cannot close a {cycle['status']} cycle", code="INVALID_STATE")
    pending = await db.appraisals.count_documents({"cycle_id": cycle_id, "stage": {"$nin": ["acknowledgement", "completed"]}})
    res = await update_versioned(db.appraisal_cycles, cycle_id, {"status": "closed", "closed_at": utcnow(),
                                                                 "unfinished_at_close": pending}, p.user_id)
    await audit("perf.cycle.close", "appraisal_cycle", cycle_id, actor_id=p.user_id, after={"unfinished": pending}, ip=client_ip(request))
    return out(res)


@router.post("/cycles/{cycle_id}/lock", summary="Lock the cycle — history becomes immutable")
async def lock_cycle(cycle_id: str, request: Request, p: Principal = Depends(require("cycle.configure"))):
    cycle = await get_cycle(cycle_id)
    ensure_unlocked(cycle)
    if cycle["status"] != "closed":
        raise BusinessRuleError("Close the cycle before locking it", code="INVALID_STATE")
    res = await update_versioned(db.appraisal_cycles, cycle_id, {"status": "locked", "locked_at": utcnow(),
                                                                 "locked_by": p.user_id}, p.user_id)
    await db.goals.update_many({"cycle_id": cycle_id}, {"$set": {"fixed": True}})
    await db.appraisals.update_many({"cycle_id": cycle_id}, {"$set": {"locked": True}})
    await audit("perf.cycle.lock", "appraisal_cycle", cycle_id, actor_id=p.user_id, ip=client_ip(request))
    return out(res)


@router.get("/cycles/{cycle_id}/calibration", summary="Calibration grid: rating distribution (server-side aggregated)")
async def calibration_view(cycle_id: str, department_id: str | None = None,
                           p: Principal = Depends(require("calibration.run"))):
    cycle = await get_cycle(cycle_id)
    match: dict = {"cycle_id": cycle_id, **p.filter("calibration.run")}
    if department_id:
        match["department_id"] = department_id
    rows = await db.appraisals.find(match, {"computed_score": 1, "final_rating": 1, "calibration": 1, "stage": 1,
                                            "employee_id": 1, "department_id": 1}).to_list(None)
    scale = cycle["rating_scale"]
    dist = {str(v): 0 for v in range(scale["min"], scale["max"] + 1)}
    for r in rows:
        val = r.get("final_rating") or (r.get("calibration") or {}).get("adjusted_rating") or r.get("computed_score")
        if val is None:
            continue
        band = int(dec(val).to_integral_value(rounding="ROUND_HALF_UP"))
        band = min(max(band, scale["min"]), scale["max"])
        dist[str(band)] += 1
    return {"cycle_id": cycle_id, "distribution": dist, "total": len(rows),
            "awaiting_calibration": sum(1 for r in rows if r["stage"] == "calibration")}
