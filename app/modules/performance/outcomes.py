"""OutcomeService — increment basis, promotion recommendation, PIPs; performance history."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, today_local, utcnow
from app.modules.core_hr.service import apply_transition, get_employee
from app.modules.performance.appraisals import get_appraisal, view
from app.modules.performance.common import SIGNED_STAGES, can, dec, emp_ctx, ensure, get_cycle, q2
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(prefix="/perf", tags=["Performance — Outcomes & History"])


class OutcomeIn(BaseModel):
    type: Literal["increment", "promotion", "pip", "none"]  # none = "no change" recorded (no hand-off)
    increment_pct: Decimal | None = None
    designation_id: str | None = None
    grade_id: str | None = None
    effective_date: dt.date | None = None
    notes: str | None = None
    basis: str | None = None   # free-text basis shown to HR (rating band / policy reference), no amounts
    # PIP
    objectives: list[str] = []
    support: str | None = None
    review_date: dt.date | None = None


class PipIn(BaseModel):
    employee_id: str
    appraisal_id: str | None = None
    objectives: list[str] = Field(min_length=1)
    support: str | None = None
    review_date: dt.date


class PipReviewIn(BaseModel):
    outcome: Literal["review", "improved", "closed", "escalated"]
    notes: str = Field(min_length=3)
    next_review_date: dt.date | None = None


async def increment_for(cycle: dict, rating: Decimal, facility_id: str | None) -> Decimal:
    bands = cycle.get("increment_matrix") or (await policy.value("performance.increment_matrix", facility_id=facility_id))["bands"]
    for b in sorted(bands, key=lambda x: dec(x["min_rating"]), reverse=True):
        if dec(rating) >= dec(b["min_rating"]):
            return q2(b["increment_pct"])
    return Decimal("0.00")


def effective_rating(appr: dict):
    return appr.get("effective_rating") or appr.get("final_rating")


async def create_pip(employee_id: str, data: dict, actor: Principal, appraisal_id: str | None) -> dict:
    emp = await get_employee(employee_id)
    doc = stamp_new({"_id": new_id(), **emp_ctx(emp), "manager_id": emp["employment"].get("manager_id"),
                     "appraisal_id": appraisal_id, "objectives": data["objectives"], "support": data.get("support"),
                     "review_date": data["review_date"].isoformat(), "status": "active", "reviews": []}, actor.user_id)
    await db.pips.insert_one(doc)
    await notify("pip.created", employee_ids=[employee_id] + ([doc["manager_id"]] if doc["manager_id"] else []),
                 title="Performance improvement plan", body=f"Review date {doc['review_date']}",
                 data={"pip_id": doc["_id"]}, dedupe_key=f"pip-{doc['_id']}")
    await audit("perf.pip.create", "pip", doc["_id"], actor_id=actor.user_id, after=doc)
    return doc


@router.post("/appraisals/{appraisal_id}/outcome", status_code=201, summary="Produce an outcome after sign-off (HR)")
async def produce_outcome(appraisal_id: str, body: OutcomeIn, request: Request, p: Principal = Depends(require("appraisal.signoff"))):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot produce outcomes for your own appraisal", code="FORBIDDEN")
    ensure(p, "appraisal.signoff", appr, allow_self=False)
    if appr["stage"] not in SIGNED_STAGES:
        raise BusinessRuleError("Outcomes can be produced only after sign-off", code="STAGE_OUT_OF_ORDER")
    cycle = await get_cycle(appr["cycle_id"])
    rating = effective_rating(appr)
    if body.type == "pip":
        if not body.objectives or not body.review_date:
            raise BusinessRuleError("objectives and review_date are required for a PIP", code="VALIDATION_ERROR")
        pip = await create_pip(appr["employee_id"], body.model_dump(), p, appraisal_id)
        return {"type": "pip", "pip": out(pip)}
    key = f"{appraisal_id}:{body.type}"
    existing = await db.performance_outcomes.find_one({"idempotency_key": key})
    if existing:
        return out(existing)  # idempotent: no second hand-off
    eff = (body.effective_date or today_local()).isoformat()
    doc = {"_id": new_id(), "idempotency_key": key, "type": body.type, "appraisal_id": appraisal_id,
           "cycle_id": appr["cycle_id"], "employee_id": appr["employee_id"], "department_id": appr.get("department_id"),
           "facility_id": appr.get("facility_id"), "rating": rating, "rating_label": appr.get("rating_label"),
           "effective_date": eff, "notes": body.notes, "basis_text": body.basis,
           "created_by": p.user_id, "created_at": utcnow()}
    event = None
    if body.type == "none":
        doc.update({"basis": "no_change", "handoff_status": "not_applicable"})
    elif body.type == "increment":
        pct = q2(body.increment_pct) if body.increment_pct is not None else await increment_for(cycle, rating, appr.get("facility_id"))
        doc.update({"increment_pct": pct, "basis": "rating_band", "handoff_status": "published"})
        event = ("outcome.increment", {"employee_id": appr["employee_id"], "cycle_id": appr["cycle_id"], "rating": rating,
                                       "increment_pct": pct, "effective_date": eff, "outcome_id": doc["_id"]})
    else:
        if not (body.designation_id or body.grade_id):
            raise BusinessRuleError("designation_id or grade_id is required", code="VALIDATION_ERROR")
        doc.update({"designation_id": body.designation_id, "grade_id": body.grade_id, "handoff_status": "recommended"})
        event = ("outcome.promotion", {"employee_id": appr["employee_id"], "cycle_id": appr["cycle_id"], "rating": rating,
                                       "designation_id": body.designation_id, "grade_id": body.grade_id,
                                       "effective_date": eff, "outcome_id": doc["_id"]})
    try:
        await db.performance_outcomes.insert_one(doc)
    except DuplicateKeyError:
        return out(await db.performance_outcomes.find_one({"idempotency_key": key}))
    if event:
        await publish(*event)
    await audit(f"perf.outcome.{body.type}", "performance_outcome", doc["_id"], actor_id=p.user_id, after=doc,
                ip=client_ip(request))
    return out(doc)


@router.post("/outcomes/{outcome_id}/apply", summary="HR applies a promotion recommendation via Core HR lifecycle 'promote'")
async def apply_promotion(outcome_id: str, request: Request, p: Principal = Depends(require("employee.lifecycle.approve"))):
    o = await get_or_404(db.performance_outcomes, outcome_id, "Outcome")
    if o["type"] != "promotion":
        raise BusinessRuleError("Only promotion outcomes are applied here", code="VALIDATION_ERROR")
    if o["employee_id"] == p.employee_id:
        raise Forbidden("You cannot apply your own promotion", code="FORBIDDEN")
    ensure(p, "employee.lifecycle.approve", o, allow_self=False)
    if o["handoff_status"] != "recommended":
        raise BusinessRuleError(f"Outcome already {o['handoff_status']}", code="ALREADY_DECIDED")
    res = await apply_transition(o["employee_id"], "promote", {"effective_date": o["effective_date"],
                                                               "designation_id": o.get("designation_id"),
                                                               "grade_id": o.get("grade_id"),
                                                               "reason": f"Performance outcome {outcome_id}"},
                                 p.user_id, client_ip(request))
    status = "scheduled" if isinstance(res, dict) and res.get("scheduled") else "applied"
    await db.performance_outcomes.update_one({"_id": outcome_id}, {"$set": {"handoff_status": status, "applied_by": p.user_id,
                                                                            "applied_at": utcnow()}})
    await audit("perf.outcome.apply", "performance_outcome", outcome_id, actor_id=p.user_id, after={"status": status},
                ip=client_ip(request))
    return out(await db.performance_outcomes.find_one({"_id": outcome_id}))


@router.get("/outcomes")
async def list_outcomes(employee_id: str | None = None, cycle_id: str | None = None, type: str | None = None,
                        p: Principal = Depends(require("appraisal.signoff"))):
    filt = p.filter("appraisal.signoff")
    for k, v in (("employee_id", employee_id), ("cycle_id", cycle_id), ("type", type)):
        if v:
            filt[k] = v
    return await _decorate(outs(await db.performance_outcomes.find(filt).sort("created_at", -1).to_list(500)))


async def _decorate(rows: list[dict]) -> list[dict]:
    """Employee ref, cycle name, creator name, designation/grade names for list screens."""
    from app.modules.performance.views import briefs, user_names
    refs = await briefs([r.get("employee_id") for r in rows])
    names = await user_names([r.get("created_by") for r in rows])
    apprs = {a["_id"]: a for a in await db.appraisals.find(
        {"_id": {"$in": [r.get("appraisal_id") for r in rows if r.get("appraisal_id")]}},
        {"cycle_id": 1, "final_rating": 1, "rating_label": 1}).to_list(None)}
    cycles = {c["_id"]: c["name"] for c in await db.appraisal_cycles.find(
        {"_id": {"$in": [r.get("cycle_id") for r in rows if r.get("cycle_id")] + [a["cycle_id"] for a in apprs.values()]}},
        {"name": 1}).to_list(None)}
    desigs = {d["_id"]: d["name"] for d in await db.designations.find(
        {"_id": {"$in": [r.get("designation_id") for r in rows if r.get("designation_id")]}}, {"name": 1}).to_list(None)}
    grades = {g["_id"]: g["code"] for g in await db.grades.find(
        {"_id": {"$in": [r.get("grade_id") for r in rows if r.get("grade_id")]}}, {"code": 1}).to_list(None)}
    for r in rows:
        a = apprs.get(r.get("appraisal_id")) or {}
        r["employee"] = refs.get(r.get("employee_id"))
        r["created_by_name"] = names.get(r.get("created_by"), "")
        r["cycle_name"] = cycles.get(r.get("cycle_id") or a.get("cycle_id"))
        r.setdefault("rating", a.get("final_rating"))
        r["rating_label"] = r.get("rating_label") or a.get("rating_label")
        r["designation_name"] = desigs.get(r.get("designation_id"))
        r["grade_code"] = grades.get(r.get("grade_id"))
    return rows


# ---- PIPs -----------------------------------------------------------------------------------------------------
@router.post("/pips", status_code=201)
async def create_pip_ep(body: PipIn, _request: Request, p: Principal = Depends(get_principal)):
    emp = await get_employee(body.employee_id)
    ensure(p, "appraisal.review", {**emp_ctx(emp), "manager_id": emp["employment"].get("manager_id")},
           allow_self=False, manager_ok=p.has("appraisal.review"))
    return out(await create_pip(body.employee_id, body.model_dump(), p, body.appraisal_id))


@router.get("/pips")
async def list_pips(employee_id: str | None = None, status: str | None = None, p: Principal = Depends(get_principal)):
    if employee_id and employee_id == p.employee_id:
        filt: dict = {"employee_id": employee_id}
    else:
        if not p.has("appraisal.review"):
            filt = {"$or": [{"employee_id": p.employee_id or "__none__"}, {"manager_id": p.employee_id or "__none__"}]}
        else:
            filt = {"$or": [p.filter("appraisal.review"), {"manager_id": p.employee_id or "__none__"}]}
        if employee_id:
            filt["employee_id"] = employee_id
    if status:
        filt["status"] = status
    return await _decorate(outs(await db.pips.find(filt).sort("created_at", -1).to_list(500)))


@router.post("/pips/{pip_id}/review")
async def review_pip(pip_id: str, body: PipReviewIn, request: Request, p: Principal = Depends(get_principal)):
    pip = await get_or_404(db.pips, pip_id, "PIP")
    ensure(p, "appraisal.review", pip, allow_self=False, manager_ok=p.has("appraisal.review"))
    if pip["status"] not in ("active", "review"):
        raise BusinessRuleError(f"PIP already {pip['status']}", code="ALREADY_DECIDED")
    entry = {"outcome": body.outcome, "notes": body.notes, "by": p.user_id, "at": utcnow()}
    sets = {"status": body.outcome if body.outcome != "review" else "review", "updated_at": utcnow()}
    if body.next_review_date:
        sets["review_date"] = body.next_review_date.isoformat()
    await db.pips.update_one({"_id": pip_id}, {"$set": sets, "$push": {"reviews": entry}, "$inc": {"version": 1}})
    await audit("perf.pip.review", "pip", pip_id, actor_id=p.user_id, before={"status": pip["status"]}, after=entry,
                ip=client_ip(request))
    return out(await db.pips.find_one({"_id": pip_id}))


# ---- history --------------------------------------------------------------------------------------------------
@router.get("/employees/{employee_id}/history", summary="Full performance history for an employee")
async def history(employee_id: str, request: Request, p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id)
    ctx = emp_ctx(emp)
    is_self = employee_id == p.employee_id
    if not is_self and not any(can(p, perm, allow_self=False, **ctx) for perm in
                               ("appraisal.review", "appraisal.signoff", "calibration.run", "cycle.configure")) \
            and emp["employment"].get("manager_id") != p.employee_id:
        raise Forbidden("You do not have access to this employee's performance history", code="FORBIDDEN")
    apprs = await db.appraisals.find({"employee_id": employee_id}).sort("created_at", -1).to_list(None)
    cycles = {c["_id"]: c for c in await db.appraisal_cycles.find({"_id": {"$in": [a["cycle_id"] for a in apprs]}}).to_list(None)}
    rows = []
    for a in apprs:
        v = view(a, p)
        v.pop("history", None) if is_self else None
        v["cycle"] = {k: cycles.get(a["cycle_id"], {}).get(k) for k in ("name", "type", "period", "status")}
        rows.append(v)
    res = {"employee_id": employee_id, "appraisals": rows,
           "probation_reviews": outs(await db.probation_reviews.find({"employee_id": employee_id}).sort("probation_end", -1).to_list(None)),
           "training_records": outs(await db.training_records.find({"employee_id": employee_id}).sort("created_at", -1).to_list(None)),
           "outcomes": outs(await db.performance_outcomes.find({"employee_id": employee_id}).sort("created_at", -1).to_list(None)),
           "pips": outs(await db.pips.find({"employee_id": employee_id}).sort("created_at", -1).to_list(None))}
    await audit("perf.history.view", "employee", employee_id, actor_id=p.user_id, ip=client_ip(request))
    return res
