"""AppraisalWorkflow + FeedbackService + CalibrationService.

Stage order is strict:
  self_assessment -> manager_review -> feedback (360, when enabled) -> calibration -> signoff
  -> acknowledgement -> completed
Every transition is a conditional update on (stage, version) so concurrent/out-of-turn calls fail.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, utcnow
from app.modules.core_hr.service import get_employee
from app.modules.performance.common import (SIGNED_STAGES, can, dec, ensure, ensure_unlocked, get_cycle, q2,
                                            reveal_allowed, check_weights)
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(prefix="/perf", tags=["Performance — Appraisals"])


# ---- schemas -------------------------------------------------------------------------------
class CriterionScore(BaseModel):
    code: str
    score: Decimal
    comment: str | None = None


class GoalScore(BaseModel):
    goal_id: str
    score: Decimal
    comment: str | None = None


class SelfIn(BaseModel):
    criteria_scores: list[CriterionScore] = []
    goal_scores: list[GoalScore] = []
    comments: str | None = None
    evidence_file_ids: list[str] = []


class ReviewIn(BaseModel):
    criteria_scores: list[CriterionScore]
    goal_scores: list[GoalScore] = []
    comments: str | None = None
    strengths: str | None = None
    development_areas: str | None = None


class ReviewerReq(BaseModel):
    employee_id: str
    relationship: Literal["peer", "subordinate", "manager", "other"] = "peer"
    anonymous: bool | None = None


class FeedbackRequestIn(BaseModel):
    reviewers: list[ReviewerReq]


class FeedbackIn(BaseModel):
    scores: list[CriterionScore] = []
    comments: str | None = None


class CalibrateIn(BaseModel):
    adjusted_rating: Decimal | None = None
    reason: str | None = None


class SignoffIn(BaseModel):
    comment: str | None = None


class AckIn(BaseModel):
    comment: str | None = None


class AppealIn(BaseModel):
    reason: str = Field(min_length=3)


class AppealResolveIn(BaseModel):
    outcome: Literal["upheld", "revised"]
    revised_rating: Decimal | None = None
    note: str = Field(min_length=3)


class AdjustmentIn(BaseModel):
    new_final_rating: Decimal
    reason: str = Field(min_length=3)


# ---- helpers ---------------------------------------------------------------------------------
async def get_appraisal(appraisal_id: str) -> dict:
    return await get_or_404(db.appraisals, appraisal_id, "Appraisal")


async def _cycle_unlocked(appr: dict) -> dict:
    cycle = await get_cycle(appr["cycle_id"])
    ensure_unlocked(cycle)
    return cycle


def _expect(appr: dict, stage: str) -> None:
    if appr["stage"] != stage:
        raise BusinessRuleError(f"Appraisal is at stage '{appr['stage']}', not '{stage}'", code="STAGE_OUT_OF_ORDER",
                                details={"current_stage": appr["stage"], "required_stage": stage})


async def _transition(appr: dict, expected: str, new_stage: str, sets: dict, actor: str | None, action: str) -> dict:
    hist = {"stage": new_stage, "from": expected, "action": action, "by": actor, "at": utcnow()}
    res = await db.appraisals.find_one_and_update(
        {"_id": appr["_id"], "stage": expected, "version": appr.get("version", 1)},
        {"$set": {**sets, "stage": new_stage, "updated_at": utcnow(), "updated_by": actor},
         "$inc": {"version": 1}, "$push": {"history": hist}}, return_document=True)
    if not res:
        raise Conflict("Appraisal changed concurrently; reload", code="VERSION_CONFLICT")
    return res


def _validate_scores(cycle: dict, scores: list[dict]) -> None:
    lo, hi = dec(cycle["rating_scale"]["min"]), dec(cycle["rating_scale"]["max"])
    for s in scores:
        if not (lo <= dec(s["score"]) <= hi):
            raise BusinessRuleError(f"Score {s['score']} is outside the rating scale {lo}-{hi}", code="RATING_OUT_OF_SCALE")


def _round_band(v: Decimal) -> int:
    return int(dec(v).to_integral_value(rounding="ROUND_HALF_UP"))


def rating_label(cycle: dict, rating) -> str | None:
    if rating is None:
        return None
    band = _round_band(rating)
    return next((lb["label"] for lb in cycle["rating_scale"].get("labels", []) if lb["value"] == band), None)


async def active_goals(appr: dict) -> list[dict]:
    return await db.goals.find({"cycle_id": appr["cycle_id"], "employee_id": appr["employee_id"],
                                "status": {"$nin": ["withdrawn"]}}).sort("created_at", 1).to_list(None)


def compute_score(cycle: dict, goals: list[dict], review: dict) -> tuple[Decimal, dict]:
    """Weighted roll-up of criteria (+ goals criterion), reproducible from the stored inputs."""
    scale = cycle["rating_scale"]
    lo, hi = dec(scale["min"]), dec(scale["max"])
    crit_scores = {c["code"]: dec(c["score"]) for c in review.get("criteria_scores", [])}
    goal_scores = {g["goal_id"]: dec(g["score"]) for g in review.get("goal_scores", [])}
    rows, total = [], Decimal(0)
    goal_rows = []
    for c in cycle["criteria"]:
        w = dec(c["weight"])
        if c.get("kind") == "goals":
            if not goals:
                raise BusinessRuleError("No goals are set for this appraisal", code="GOALS_MISSING")
            check_weights(goals, "Goal")
            gsum = Decimal(0)
            for g in goals:
                if g["_id"] in goal_scores:
                    gs, src = goal_scores[g["_id"]], "manager"
                elif g["kpi"].get("source") != "manual" and g["kpi"].get("actual") is not None and g["kpi"].get("target_value"):
                    ratio = min(dec(g["kpi"]["actual"]) / dec(g["kpi"]["target_value"]), Decimal(1))
                    gs, src = q2(lo + (hi - lo) * ratio), "kpi"
                else:
                    raise BusinessRuleError(f"A score is required for goal '{g['title']}'"
                                            + (" (KPI source unavailable — manager rating required)" if g["kpi"].get("missing") else ""),
                                            code="VALIDATION_ERROR", details={"goal_id": g["_id"]})
                if not (lo <= gs <= hi):
                    raise BusinessRuleError(f"Goal score {gs} outside the rating scale", code="RATING_OUT_OF_SCALE")
                gsum += dec(g["weight"]) * gs
                goal_rows.append({"goal_id": g["_id"], "weight": dec(g["weight"]), "score": gs, "source": src})
            score = gsum / 100
        else:
            if c["code"] not in crit_scores:
                raise BusinessRuleError(f"Score required for criterion '{c['code']}'", code="VALIDATION_ERROR")
            score = crit_scores[c["code"]]
            if not (lo <= score <= hi):
                raise BusinessRuleError(f"Score {score} outside the rating scale", code="RATING_OUT_OF_SCALE")
        rows.append({"code": c["code"], "kind": c.get("kind", "competency"), "weight": w, "score": q2(score)})
        total += w * score / 100
    final = q2(total)
    return final, {"criteria": rows, "goals": goal_rows, "scale": {"min": scale["min"], "max": scale["max"]},
                   "config_version": cycle.get("config_version", 1), "score": final}


def is_manager(p: Principal, appr: dict) -> bool:
    return bool(p.employee_id and appr.get("manager_id") == p.employee_id)


def can_manage(p: Principal, appr: dict, perm: str = "appraisal.review") -> bool:
    if appr["employee_id"] == p.employee_id:
        return False
    if is_manager(p, appr) and p.has(perm):
        return True
    return can(p, perm, employee_id=appr["employee_id"], department_id=appr.get("department_id"),
                                      facility_id=appr.get("facility_id"), allow_self=False)


def view(appr: dict, p: Principal) -> dict:
    d = out(appr)
    if appr["employee_id"] == p.employee_id and not p.is_super:
        signed = appr["stage"] in SIGNED_STAGES
        d.pop("calibration", None)
        d.pop("feedback_requests", None)
        if not signed:
            d["manager_review"] = None
            d["computed_score"] = None
            d["computation"] = None
    return d


async def read_access(p: Principal, appr: dict) -> None:
    if appr["employee_id"] == p.employee_id or is_manager(p, appr):
        return
    for perm in ("appraisal.review", "calibration.run", "appraisal.signoff", "cycle.configure"):
        if can(p, perm, employee_id=appr["employee_id"], department_id=appr.get("department_id"),
               facility_id=appr.get("facility_id"), allow_self=False):
            return
    raise Forbidden("You do not have access to this appraisal", code="FORBIDDEN")


# ---- read endpoints ---------------------------------------------------------------------------
@router.get("/appraisals/me")
async def my_appraisals(p: Principal = Depends(get_principal)):
    from app.modules.performance.views import decorate_appraisals
    rows = await db.appraisals.find({"employee_id": p.employee_id or "__none__"}).sort("created_at", -1).to_list(None)
    return await decorate_appraisals([view(r, p) for r in rows])


@router.get("/appraisals/team")
async def team_appraisals(cycle_id: str | None = None, stage: str | None = None, department_id: str | None = None,
                          q: str | None = None, params: PageParams = Depends(page_params),
                          p: Principal = Depends(get_principal)):
    import re

    from app.modules.performance.views import decorate_appraisals
    ors: list[dict] = [{"manager_id": p.employee_id or "__none__"}]
    if p.has("appraisal.review"):
        ors.append(p.filter("appraisal.review"))
    filt: dict = {"$or": ors, "employee_id": {"$ne": p.employee_id}}
    if cycle_id:
        filt["cycle_id"] = cycle_id
    if stage:
        filt["stage"] = {"$in": stage.split(",")}
    if department_id:
        filt["department_id"] = department_id
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        ids = [e["_id"] for e in await db.employees.find(
            {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]}, {"_id": 1}).to_list(None)]
        filt["employee_id"] = {"$ne": p.employee_id, "$in": ids}
    res = await paginate(db.appraisals, filt, params, projection={"history": 0})
    res["items"] = await decorate_appraisals(res["items"])
    return res


@router.get("/appraisals/{appraisal_id}")
async def get_appraisal_ep(appraisal_id: str, p: Principal = Depends(get_principal)):
    """Appraisal (field-level hidden for the appraisee until sign-off) + refs/names + the caller's action permissions."""
    from app.modules.performance.views import appraisal_permissions, decorate_appraisals
    appr = await get_appraisal(appraisal_id)
    await read_access(p, appr)
    d = (await decorate_appraisals([view(appr, p)]))[0]
    cycle = await get_cycle(appr["cycle_id"])
    d["permissions"] = appraisal_permissions(p, appr, cycle, bool(d.get("outcome_id")))
    return d


# ---- stage 1: self-assessment -----------------------------------------------------------------
@router.post("/appraisals/{appraisal_id}/self", summary="Submit self-assessment (employee)")
async def submit_self(appraisal_id: str, body: SelfIn, request: Request, p: Principal = Depends(require("appraisal.selfassess"))):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] != p.employee_id:
        raise Forbidden("Only the employee can submit their self-assessment", code="FORBIDDEN")
    cycle = await _cycle_unlocked(appr)
    if cycle["status"] != "open":
        raise BusinessRuleError("The cycle is not open", code="CYCLE_CLOSED")
    _expect(appr, "self_assessment")
    data = body.model_dump(mode="python")
    _validate_scores(cycle, data["criteria_scores"] + data["goal_scores"])
    res = await _transition(appr, "self_assessment", "manager_review",
                            {"self_assessment": {**data, "submitted_at": utcnow(), "submitted_by": p.user_id}},
                            p.user_id, "self_assessment.submitted")
    await publish("appraisal.submitted", {"appraisal_id": appraisal_id, "employee_id": appr["employee_id"],
                                          "cycle_id": appr["cycle_id"], "stage": "self_assessment"})
    if appr.get("manager_id"):
        await notify("appraisal.review_pending", employee_ids=[appr["manager_id"]], channels=("in_app", "email"),
                     title="Manager review pending", body="A self-assessment was submitted.",
                     data={"appraisal_id": appraisal_id}, dedupe_key=f"perf-review-{appraisal_id}")
    await audit("perf.appraisal.self", "appraisal", appraisal_id, actor_id=p.user_id, after={"stage": res["stage"]},
                ip=client_ip(request))
    return view(res, p)


# ---- stage 2: manager review -------------------------------------------------------------------
@router.post("/appraisals/{appraisal_id}/review", summary="Manager review & rating")
async def manager_review(appraisal_id: str, body: ReviewIn, request: Request, p: Principal = Depends(get_principal)):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot review your own appraisal", code="FORBIDDEN")
    if not can_manage(p, appr, "appraisal.review"):
        raise Forbidden("Only the reporting manager or HR can review this appraisal", code="FORBIDDEN")
    cycle = await _cycle_unlocked(appr)
    gen = await policy.value("performance.general", facility_id=appr.get("facility_id"))
    if appr["stage"] == "self_assessment" and gen.get("self_assessment_required", True):
        raise BusinessRuleError("The self-assessment must be submitted first", code="SELF_ASSESSMENT_REQUIRED")
    expected = appr["stage"] if appr["stage"] == "self_assessment" else "manager_review"
    _expect(appr, expected)
    data = body.model_dump(mode="python")
    _validate_scores(cycle, data["criteria_scores"] + data["goal_scores"])
    score, computation = compute_score(cycle, await active_goals(appr), data)
    nxt = "feedback" if (cycle.get("feedback") or {}).get("enabled", True) else "calibration"
    res = await _transition(appr, expected, nxt, {
        "manager_review": {**data, "reviewer_id": p.employee_id, "reviewer_user_id": p.user_id, "submitted_at": utcnow()},
        "computed_score": score, "computation": computation, "rating_label": rating_label(cycle, score)},
        p.user_id, "manager_review.submitted")
    await publish("appraisal.submitted", {"appraisal_id": appraisal_id, "employee_id": appr["employee_id"],
                                          "cycle_id": appr["cycle_id"], "stage": "manager_review"})
    await audit("perf.appraisal.review", "appraisal", appraisal_id, actor_id=p.user_id,
                after={"stage": nxt, "computed_score": str(score)}, ip=client_ip(request))
    return view(res, p)


# ---- stage 3: 360 feedback -------------------------------------------------------------------
@router.post("/appraisals/{appraisal_id}/feedback-requests", summary="Request 360 reviewers (manager/HR)")
async def request_feedback(appraisal_id: str, body: FeedbackRequestIn, request: Request, p: Principal = Depends(get_principal)):
    appr = await get_appraisal(appraisal_id)
    if not can_manage(p, appr, "appraisal.review"):
        raise Forbidden("Only the manager or HR can request 360 feedback", code="FORBIDDEN")
    cycle = await _cycle_unlocked(appr)
    if not (cycle.get("feedback") or {}).get("enabled", True):
        raise BusinessRuleError("360 feedback is disabled for this cycle", code="FEEDBACK_DISABLED")
    if appr["stage"] not in ("self_assessment", "manager_review", "feedback"):
        raise BusinessRuleError("Reviewers can only be requested before calibration", code="STAGE_OUT_OF_ORDER",
                                details={"current_stage": appr["stage"]})
    anon_default = (cycle.get("feedback") or {}).get("anonymous_default", True)
    existing = {r["reviewer_id"] for r in appr.get("feedback_requests", [])}
    new = []
    for r in body.reviewers:
        if r.employee_id == appr["employee_id"]:
            raise BusinessRuleError("The appraisee cannot be a 360 reviewer", code="VALIDATION_ERROR")
        if r.employee_id in existing:
            continue
        await get_employee(r.employee_id)
        new.append({"reviewer_id": r.employee_id, "relationship": r.relationship,
                    "anonymous": anon_default if r.anonymous is None else r.anonymous,
                    "status": "requested", "requested_by": p.user_id, "requested_at": utcnow()})
        existing.add(r.employee_id)
    if new:
        await db.appraisals.update_one({"_id": appraisal_id}, {"$push": {"feedback_requests": {"$each": new}}, "$inc": {"version": 1}})
        await notify("feedback.requested", employee_ids=[n["reviewer_id"] for n in new], channels=("in_app", "email"),
                     title="360 feedback requested", body="You have been asked to give feedback.",
                     data={"appraisal_id": appraisal_id}, dedupe_key=f"perf-360-{appraisal_id}")
    await audit("perf.feedback.request", "appraisal", appraisal_id, actor_id=p.user_id,
                after={"count": len(new)}, ip=client_ip(request))
    return {"requested": len(new)}


@router.post("/appraisals/{appraisal_id}/feedback", status_code=201, summary="Submit 360/peer feedback (requested reviewers only)")
async def give_feedback(appraisal_id: str, body: FeedbackIn, request: Request, p: Principal = Depends(require("feedback.give"))):
    appr = await get_appraisal(appraisal_id)
    req = next((r for r in appr.get("feedback_requests", []) if r["reviewer_id"] == p.employee_id), None)
    if not req or not p.employee_id:
        raise Forbidden("You are not an assigned reviewer for this appraisal", code="NOT_ASSIGNED_REVIEWER")
    cycle = await _cycle_unlocked(appr)
    _expect(appr, "feedback")
    if req["status"] == "submitted":
        raise BusinessRuleError("Feedback already submitted", code="ALREADY_SUBMITTED")
    data = body.model_dump(mode="python")
    _validate_scores(cycle, data["scores"])
    doc = {"_id": new_id(), "appraisal_id": appraisal_id, "cycle_id": appr["cycle_id"], "employee_id": appr["employee_id"],
           "reviewer_id": p.employee_id, "reviewer_user_id": p.user_id, "relationship": req["relationship"],
           "anonymous": req["anonymous"], "scores": data["scores"], "comments": data["comments"],
           "status": "submitted", "submitted_at": utcnow()}
    await db.feedback_360.insert_one(doc)
    await db.appraisals.update_one({"_id": appraisal_id, "feedback_requests.reviewer_id": p.employee_id},
                                   {"$set": {"feedback_requests.$.status": "submitted",
                                             "feedback_requests.$.submitted_at": utcnow()}})
    await audit("perf.feedback.give", "feedback_360", doc["_id"], actor_id=p.user_id,
                after={"appraisal_id": appraisal_id, "anonymous": doc["anonymous"]}, ip=client_ip(request))
    return {"id": doc["_id"], "status": "submitted"}


def _strip(fb: dict) -> dict:
    d = out(fb)
    if fb.get("anonymous"):
        d["reviewer_id"] = None
        d["reviewer_user_id"] = None
    return d


def _consolidate(items: list[dict]) -> dict:
    sums: dict[str, list[Decimal]] = {}
    for f in items:
        for s in f.get("scores", []):
            sums.setdefault(s["code"], []).append(dec(s["score"]))
    return {"responses": len(items),
            "averages": {k: q2(sum(v, Decimal(0)) / len(v)) for k, v in sums.items()},
            "comments": [f["comments"] for f in items if f.get("comments")]}


@router.get("/appraisals/{appraisal_id}/feedback", summary="360 feedback (raw for HR; consolidated for managers)")
async def list_feedback(appraisal_id: str, request: Request, p: Principal = Depends(get_principal)):
    appr = await get_appraisal(appraisal_id)
    items = await db.feedback_360.find({"appraisal_id": appraisal_id}).to_list(None)
    raw_ok = p.is_super or can(p, "calibration.run", employee_id=appr["employee_id"], department_id=appr.get("department_id"),
                                facility_id=appr.get("facility_id"), allow_self=False)
    if raw_ok:
        from app.modules.performance.views import briefs
        await audit("perf.feedback.view_raw", "appraisal", appraisal_id, actor_id=p.user_id, ip=client_ip(request))
        rows = [_strip(f) for f in items]
        refs = await briefs([r["reviewer_id"] for r in rows if r.get("reviewer_id")])
        for r in rows:
            r["reviewer"] = refs.get(r.get("reviewer_id"))
        return {"mode": "raw", "items": rows, "summary": _consolidate(items)}
    if can_manage(p, appr, "appraisal.review"):
        return {"mode": "consolidated", "summary": _consolidate(items)}
    raise Forbidden("You cannot view feedback for this appraisal", code="FORBIDDEN")


@router.get("/feedback/mine", summary="Feedback I have given (own only)")
async def my_feedback(p: Principal = Depends(get_principal)):
    rows = await db.feedback_360.find({"reviewer_id": p.employee_id or "__none__"}).to_list(None)
    return outs(rows)


@router.get("/feedback/{feedback_id}/reviewer", summary="Reveal an anonymous reviewer (permitted roles only; audited)")
async def reveal_reviewer(feedback_id: str, reason: str, request: Request, p: Principal = Depends(get_principal)):
    fb = await get_or_404(db.feedback_360, feedback_id, "Feedback")
    allowed = await reveal_allowed(p) and fb["employee_id"] != p.employee_id
    await audit("perf.feedback.reveal" if allowed else "perf.feedback.reveal_denied", "feedback_360", feedback_id,
                actor_id=p.user_id, after={"reason": reason, "anonymous": fb.get("anonymous")}, ip=client_ip(request))
    if not allowed:
        raise Forbidden("Reviewer identity is protected", code="FORBIDDEN")
    return {"feedback_id": feedback_id, "reviewer_id": fb["reviewer_id"], "relationship": fb["relationship"],
            "anonymous": fb.get("anonymous")}


@router.post("/appraisals/{appraisal_id}/feedback/close", summary="Close 360 collection and move to calibration")
async def close_feedback(appraisal_id: str, request: Request, p: Principal = Depends(get_principal)):
    appr = await get_appraisal(appraisal_id)
    if not can_manage(p, appr, "appraisal.review"):
        raise Forbidden("Only the manager or HR can close feedback", code="FORBIDDEN")
    await _cycle_unlocked(appr)
    _expect(appr, "feedback")
    missing = [r["reviewer_id"] for r in appr.get("feedback_requests", []) if r["status"] != "submitted"]
    res = await _transition(appr, "feedback", "calibration", {"feedback_closed": {"at": utcnow(), "missing": len(missing)}},
                            p.user_id, "feedback.closed")
    await audit("perf.feedback.close", "appraisal", appraisal_id, actor_id=p.user_id, after={"missing": len(missing)},
                ip=client_ip(request))
    return view(res, p)


# ---- stage 4: calibration --------------------------------------------------------------------------
@router.post("/appraisals/{appraisal_id}/calibrate", summary="Calibrate (adjusted rating requires a reason)")
async def calibrate(appraisal_id: str, body: CalibrateIn, request: Request, p: Principal = Depends(require("calibration.run"))):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot calibrate your own appraisal", code="FORBIDDEN")
    ensure(p, "calibration.run", appr, allow_self=False)
    cycle = await _cycle_unlocked(appr)
    _expect(appr, "calibration")
    original = appr.get("computed_score")
    adjusted = q2(body.adjusted_rating) if body.adjusted_rating is not None else dec(original)
    changed = original is None or adjusted != dec(original)
    if changed and not body.reason:
        raise BusinessRuleError("A reason is required for a calibration adjustment", code="REASON_REQUIRED")
    _validate_scores(cycle, [{"score": adjusted}])
    cal = {"original_rating": original, "adjusted_rating": adjusted, "changed": changed, "reason": body.reason,
           "by": p.user_id, "at": utcnow()}
    res = await _transition(appr, "calibration", "signoff", {"calibration": cal, "rating_label": rating_label(cycle, adjusted)},
                            p.user_id, "calibration.done")
    await audit("perf.appraisal.calibrate", "appraisal", appraisal_id, actor_id=p.user_id,
                before={"rating": str(original)}, after={"rating": str(adjusted), "reason": body.reason}, ip=client_ip(request))
    return view(res, p)


# ---- stage 5: sign-off --------------------------------------------------------------------------
@router.post("/appraisals/{appraisal_id}/signoff", summary="Sign off (manager/HR; never your own)")
async def signoff(appraisal_id: str, body: SignoffIn, request: Request, p: Principal = Depends(require("appraisal.signoff"))):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot sign off your own appraisal", code="SELF_SIGNOFF_FORBIDDEN")
    if not is_manager(p, appr):
        ensure(p, "appraisal.signoff", appr, allow_self=False)
    cycle = await _cycle_unlocked(appr)
    _expect(appr, "signoff")
    final = (appr.get("calibration") or {}).get("adjusted_rating") or appr.get("computed_score")
    res = await _transition(appr, "signoff", "acknowledgement", {
        "final_rating": final, "rating_label": rating_label(cycle, final),
        "signoff": {"by": p.user_id, "by_employee_id": p.employee_id, "at": utcnow(), "comment": body.comment}},
        p.user_id, "signed_off")
    payload = {"appraisal_id": appraisal_id, "employee_id": appr["employee_id"], "cycle_id": appr["cycle_id"],
               "rating": final, "rating_label": res.get("rating_label")}
    await publish("appraisal.signed", payload)
    await publish("rating.finalized", payload)
    await notify("appraisal.signed", employee_ids=[appr["employee_id"]], channels=("in_app", "email"),
                 title="Your appraisal has been signed off", body="Your final rating is available.",
                 data={"appraisal_id": appraisal_id}, dedupe_key=f"perf-signed-{appraisal_id}")
    await audit("perf.appraisal.signoff", "appraisal", appraisal_id, actor_id=p.user_id, after={"final_rating": str(final)},
                ip=client_ip(request))
    return view(res, p)


@router.post("/appraisals/{appraisal_id}/acknowledge", summary="Employee acknowledges the signed appraisal")
async def acknowledge(appraisal_id: str, body: AckIn, request: Request, p: Principal = Depends(get_principal)):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] != p.employee_id:
        raise Forbidden("Only the employee can acknowledge", code="FORBIDDEN")
    await _cycle_unlocked(appr)
    _expect(appr, "acknowledgement")
    res = await _transition(appr, "acknowledgement", "completed",
                            {"acknowledgement": {"at": utcnow(), "comment": body.comment}}, p.user_id, "acknowledged")
    await audit("perf.appraisal.acknowledge", "appraisal", appraisal_id, actor_id=p.user_id, ip=client_ip(request))
    return view(res, p)


# ---- appeal --------------------------------------------------------------------------------------------
@router.post("/appraisals/{appraisal_id}/appeal", summary="Raise an appeal within the appeal window")
async def appeal(appraisal_id: str, body: AppealIn, request: Request, p: Principal = Depends(get_principal)):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] != p.employee_id:
        raise Forbidden("Only the employee can appeal", code="FORBIDDEN")
    cycle = await _cycle_unlocked(appr)
    if appr["stage"] not in SIGNED_STAGES:
        raise BusinessRuleError("Only a signed-off appraisal can be appealed", code="STAGE_OUT_OF_ORDER")
    if appr.get("appeal"):
        raise BusinessRuleError("An appeal has already been raised", code="ALREADY_SUBMITTED")
    days = cycle.get("appeal_window_days") or (await policy.value("performance.general")).get("appeal_window_days", 15)
    signed = appr["signoff"]["at"]
    if utcnow() > signed + dt.timedelta(days=int(days)):
        raise BusinessRuleError("The appeal window has passed", code="APPEAL_WINDOW_CLOSED")
    ap = {"reason": body.reason, "raised_at": utcnow(), "status": "open", "original_rating": appr.get("final_rating")}
    await db.appraisals.update_one({"_id": appraisal_id}, {"$set": {"appeal": ap}, "$inc": {"version": 1}})
    await audit("perf.appraisal.appeal", "appraisal", appraisal_id, actor_id=p.user_id, after=ap, ip=client_ip(request))
    return view(await get_appraisal(appraisal_id), p)


@router.post("/appraisals/{appraisal_id}/appeal/resolve", summary="Resolve an appeal (HR)")
async def resolve_appeal(appraisal_id: str, body: AppealResolveIn, request: Request,
                         p: Principal = Depends(require("appraisal.signoff"))):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot resolve your own appeal", code="FORBIDDEN")
    ensure(p, "appraisal.signoff", appr, allow_self=False)
    cycle = await _cycle_unlocked(appr)
    if not appr.get("appeal") or appr["appeal"]["status"] != "open":
        raise BusinessRuleError("No open appeal", code="INVALID_STATE")
    sets = {"appeal.status": "resolved", "appeal.outcome": body.outcome, "appeal.note": body.note,
            "appeal.resolved_by": p.user_id, "appeal.resolved_at": utcnow()}
    if body.outcome == "revised":
        if body.revised_rating is None:
            raise BusinessRuleError("revised_rating is required", code="VALIDATION_ERROR")
        _validate_scores(cycle, [{"score": body.revised_rating}])
        sets.update({"appeal.revised_rating": q2(body.revised_rating), "final_rating": q2(body.revised_rating),
                     "rating_label": rating_label(cycle, body.revised_rating)})
    await db.appraisals.update_one({"_id": appraisal_id}, {"$set": sets, "$inc": {"version": 1}})
    if body.outcome == "revised":
        await publish("rating.finalized", {"appraisal_id": appraisal_id, "employee_id": appr["employee_id"],
                                           "cycle_id": appr["cycle_id"], "rating": q2(body.revised_rating), "appeal": True})
    await audit("perf.appraisal.appeal_resolve", "appraisal", appraisal_id, actor_id=p.user_id,
                before={"final_rating": str(appr.get("final_rating"))}, after={k: str(v) for k, v in sets.items()},
                ip=client_ip(request))
    return view(await get_appraisal(appraisal_id), p)


# ---- post-lock tracked adjustment ------------------------------------------------------------------------
@router.post("/appraisals/{appraisal_id}/adjustments", status_code=201, summary="Tracked correction after the cycle is locked")
async def adjust(appraisal_id: str, body: AdjustmentIn, request: Request, p: Principal = Depends(require("cycle.configure"))):
    appr = await get_appraisal(appraisal_id)
    if appr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot adjust your own appraisal", code="FORBIDDEN")
    cycle = await get_cycle(appr["cycle_id"])
    if appr["stage"] not in SIGNED_STAGES:
        raise BusinessRuleError("Only signed-off appraisals can be adjusted", code="STAGE_OUT_OF_ORDER")
    _validate_scores(cycle, [{"score": body.new_final_rating}])
    adj = {"id": new_id(), "field": "final_rating", "old_value": appr.get("final_rating"),
           "new_value": q2(body.new_final_rating), "reason": body.reason, "by": p.user_id, "at": utcnow()}
    # the original stays in `adjustments[].old_value`; effective rating is the latest adjustment
    await db.appraisals.update_one({"_id": appraisal_id}, {"$push": {"adjustments": adj},
                                                           "$set": {"effective_rating": adj["new_value"]}, "$inc": {"version": 1}})
    await audit("perf.appraisal.adjust", "appraisal", appraisal_id, actor_id=p.user_id,
                before={"final_rating": str(adj["old_value"])}, after={"new": str(adj["new_value"]), "reason": body.reason},
                ip=client_ip(request))
    return adj
