"""ProbationService — confirmation reviews auto-created on `probation.due`; decisions applied via Core HR."""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, today_local, utcnow
from app.modules.core_hr.service import apply_transition, full_name, get_employee
from app.modules.performance.common import emp_ctx, ensure
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish, subscribe
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

router = APIRouter(prefix="/perf", tags=["Performance — Probation"])

OPEN = ["pending", "recommended"]


class ProbationCreate(BaseModel):
    employee_id: str


class RecommendIn(BaseModel):
    recommendation: Literal["confirm", "extend", "terminate"]
    comments: str = Field(min_length=3)
    extend_months: int | None = None


class DecideIn(BaseModel):
    decision: Literal["confirm", "extend", "terminate"]
    reason: str = Field(min_length=3)
    new_end: dt.date | None = None
    effective_date: dt.date | None = None


async def ensure_review(employee_id: str, probation_end: str, actor_id: str | None = None, source: str = "probation.due") -> dict | None:
    """Idempotent: one review per (employee, probation_end)."""
    existing = await db.probation_reviews.find_one({"employee_id": employee_id, "probation_end": probation_end})
    if existing:
        return existing
    emp = await db.employees.find_one({"_id": employee_id})
    if not emp or emp.get("lifecycle_state") != "probation":
        return None
    doc = stamp_new({"_id": new_id(), **emp_ctx(emp), "manager_id": emp["employment"].get("manager_id"),
                     "probation_end": probation_end, "status": "pending", "recommendation": None,
                     "decision": None, "new_end": None, "decided_by": None, "overdue": False, "source": source,
                     "extensions": []}, actor_id)
    try:
        await db.probation_reviews.insert_one(doc)
    except DuplicateKeyError:
        return await db.probation_reviews.find_one({"employee_id": employee_id, "probation_end": probation_end})
    hr = await users_with_role("hr_manager", doc["facility_id"])
    await notify("probation.review_created", employee_ids=[doc["manager_id"]] if doc["manager_id"] else [], user_ids=hr,
                 channels=("in_app", "email"), title=f"Probation review created for {full_name(emp)}",
                 body=f"Probation ends {probation_end}", data={"review_id": doc["_id"], "employee_id": employee_id},
                 dedupe_key=f"perf-prob-{doc['_id']}")
    await audit("perf.probation.create", "probation_review", doc["_id"], actor_id=actor_id, after=doc)
    return doc


@subscribe("probation.due")
async def _on_probation_due(evt: dict) -> None:
    if evt.get("employee_id") and evt.get("probation_end"):
        await ensure_review(evt["employee_id"], evt["probation_end"])


@subscribe("employee.transferred")
async def _on_transfer(evt: dict) -> None:
    """Mid-cycle manager change: open appraisals/reviews carry over to the new manager (prior input retained)."""
    after = evt.get("after") or {}
    new_mgr = after.get("employment.manager_id")
    emp_id = evt.get("employee_id")
    if not emp_id or "employment.manager_id" not in after:
        return
    sets = {"manager_id": new_mgr, "department_id": after.get("employment.department_id"),
            "facility_id": after.get("employment.facility_id")}
    sets = {k: v for k, v in sets.items() if v is not None or k == "manager_id"}
    async for a in db.appraisals.find({"employee_id": emp_id, "stage": {"$nin": ["acknowledgement", "completed"]},
                                       "locked": {"$ne": True}}):
        if a.get("manager_id") == new_mgr:
            continue
        await db.appraisals.update_one({"_id": a["_id"]}, {"$set": sets, "$push": {"history": {
            "stage": a["stage"], "action": "manager_handover", "from_manager": a.get("manager_id"), "to_manager": new_mgr,
            "at": utcnow(), "by": None}}})
        await audit("perf.appraisal.handover", "appraisal", a["_id"], before={"manager_id": a.get("manager_id")},
                    after={"manager_id": new_mgr})
    await db.probation_reviews.update_many({"employee_id": emp_id, "status": {"$in": OPEN}}, {"$set": sets})


def _review_view(r: dict) -> dict:
    d = out(r)
    d["flag"] = "PROBATION_OVERDUE" if r.get("overdue") else None
    return d


@router.get("/probation")
async def list_probation(status: str | None = None, overdue: bool | None = None, params: PageParams = Depends(page_params),
                         p: Principal = Depends(get_principal)):
    ors = [{"manager_id": p.employee_id or "__none__"}]
    if p.has("probation.decide"):
        ors.append(p.filter("probation.decide"))
    filt: dict = {"$or": ors}
    if status:
        filt["status"] = {"$in": status.split(",")}
    if overdue is not None:
        filt["overdue"] = overdue
    res = await paginate(db.probation_reviews, filt, params, default_sort="probation_end")
    from app.modules.performance.views import briefs, user_names
    refs = await briefs([i["employee_id"] for i in res["items"]] + [i.get("manager_id") for i in res["items"]])
    names = await user_names([i.get("decided_by") for i in res["items"]] +
                             [(i.get("recommendation") or {}).get("by") for i in res["items"]])
    dojs = {e["_id"]: e.get("employment", {}).get("doj") for e in await db.employees.find(
        {"_id": {"$in": [i["employee_id"] for i in res["items"]]}}, {"employment.doj": 1}).to_list(None)}
    for i in res["items"]:
        i["employee"] = refs.get(i["employee_id"])
        i["manager"] = refs.get(i.get("manager_id"))
        i["probation_start"] = dojs.get(i["employee_id"])
        i["decided_by_name"] = names.get(i.get("decided_by"))
        if i.get("recommendation"):
            i["recommendation"]["by_name"] = names.get(i["recommendation"].get("by"), "")
        i["flag"] = "PROBATION_OVERDUE" if i.get("overdue") else None
    return res


@router.post("/probation", status_code=201, summary="Create a probation review manually")
async def create_probation(body: ProbationCreate, p: Principal = Depends(require("probation.decide"))):
    emp = await get_employee(body.employee_id)
    ensure(p, "probation.decide", emp_ctx(emp), allow_self=False)
    if emp.get("lifecycle_state") != "probation" or not emp["employment"].get("probation_end"):
        raise BusinessRuleError("Employee is not on probation", code="INVALID_STATE")
    r = await ensure_review(emp["_id"], emp["employment"]["probation_end"], p.user_id, source="manual")
    return _review_view(r)


@router.get("/probation/{review_id}")
async def get_probation(review_id: str, p: Principal = Depends(get_principal)):
    r = await get_or_404(db.probation_reviews, review_id, "Probation review")
    ensure(p, "probation.decide", r, allow_self=False, manager_ok=True)
    return _review_view(r)


@router.post("/probation/{review_id}/recommend", summary="Manager recommendation")
async def recommend(review_id: str, body: RecommendIn, request: Request, p: Principal = Depends(get_principal)):
    r = await get_or_404(db.probation_reviews, review_id, "Probation review")
    ensure(p, "probation.decide", r, allow_self=False, manager_ok=True)
    if r["status"] not in OPEN:
        raise BusinessRuleError(f"Review already {r['status']}", code="ALREADY_DECIDED")
    rec = {**body.model_dump(), "by": p.user_id, "by_employee_id": p.employee_id, "at": utcnow()}
    await db.probation_reviews.update_one({"_id": review_id}, {"$set": {"recommendation": rec, "status": "recommended",
                                                                        "updated_at": utcnow()}, "$inc": {"version": 1}})
    await audit("perf.probation.recommend", "probation_review", review_id, actor_id=p.user_id, after=rec, ip=client_ip(request))
    return _review_view(await db.probation_reviews.find_one({"_id": review_id}))


@router.post("/probation/{review_id}/decide", summary="Confirm / extend / terminate — applied through Core HR lifecycle")
async def decide(review_id: str, body: DecideIn, request: Request, p: Principal = Depends(require("probation.decide"))):
    r = await get_or_404(db.probation_reviews, review_id, "Probation review")
    if r["employee_id"] == p.employee_id:
        raise Forbidden("You cannot decide your own probation", code="FORBIDDEN")
    ensure(p, "probation.decide", r, allow_self=False)
    gen = await policy.value("performance.general", facility_id=r.get("facility_id"))
    if not p.is_super and p.scope_of("probation.decide") in ("department", "self") and not gen.get("manager_can_decide_probation"):
        raise Forbidden("Managers recommend; HR decides probation outcomes", code="FORBIDDEN")
    if r["status"] not in OPEN:
        raise BusinessRuleError(f"Review already {r['status']}", code="ALREADY_DECIDED")
    ip = client_ip(request)
    today = today_local()
    end = dt.date.fromisoformat(r["probation_end"])
    sets: dict = {"decision": body.decision, "decision_reason": body.reason, "decided_by": p.user_id, "decided_at": utcnow(),
                  "decided_late": today > end, "updated_at": utcnow()}
    if body.decision == "confirm":
        eff = body.effective_date or min(end, today)
        await apply_transition(r["employee_id"], "confirm", {"effective_date": eff.isoformat(), "reason": body.reason}, p.user_id, ip)
        sets.update({"status": "confirmed", "confirmation_date": eff.isoformat()})
    elif body.decision == "extend":
        if not body.new_end or body.new_end <= end or body.new_end <= today:
            raise BusinessRuleError("new_end must be after the current probation end and today", code="VALIDATION_ERROR")
        await apply_transition(r["employee_id"], "extend_probation", {"effective_date": today.isoformat(),
                                                                       "probation_end": body.new_end.isoformat(),
                                                                       "reason": body.reason}, p.user_id, ip)
        sets.update({"status": "extended", "new_end": body.new_end.isoformat()})
    else:
        eff = body.effective_date or today
        await apply_transition(r["employee_id"], "terminate", {"effective_date": eff.isoformat(), "reason": body.reason},
                               p.user_id, ip)
        sets.update({"status": "not_confirmed", "separation_date": eff.isoformat()})
    await db.probation_reviews.update_one({"_id": review_id}, {"$set": sets, "$inc": {"version": 1}})
    nxt = None
    if body.decision == "extend":  # next review scheduled for the new end (every extension recorded)
        nxt = await ensure_review(r["employee_id"], body.new_end.isoformat(), p.user_id, source="extension")
        if nxt:
            await db.probation_reviews.update_one({"_id": nxt["_id"]}, {"$set": {
                "extensions": [*r.get("extensions", []), {"from": r["probation_end"], "to": body.new_end.isoformat(), "review_id": review_id, "reason": body.reason}]}})
    if body.decision == "confirm":
        await publish("probation.confirmed", {"employee_id": r["employee_id"], "review_id": review_id,
                                              "confirmation_date": sets["confirmation_date"], "applied": True})
    await audit(f"perf.probation.{body.decision}", "probation_review", review_id, actor_id=p.user_id,
                before={"status": r["status"]}, after=sets, ip=ip)
    res = _review_view(await db.probation_reviews.find_one({"_id": review_id}))
    res["next_review_id"] = nxt["_id"] if nxt else None
    return res


async def escalate_overdue() -> int:
    """Flag + escalate open reviews whose probation end has passed without a decision (PROBATION_OVERDUE)."""
    today = today_local().isoformat()
    n = 0
    async for r in db.probation_reviews.find({"status": {"$in": OPEN}, "probation_end": {"$lt": today}}):
        first = not r.get("overdue")
        if first:
            await db.probation_reviews.update_one({"_id": r["_id"]}, {"$set": {"overdue": True, "escalated_at": utcnow()}})
            await publish("probation.overdue", {"employee_id": r["employee_id"], "review_id": r["_id"],
                                                "probation_end": r["probation_end"], "code": "PROBATION_OVERDUE"})
        hr = await users_with_role("hr_manager", r.get("facility_id"))
        dept = await db.departments.find_one({"_id": r.get("department_id")}, {"head_employee_id": 1}) if r.get("department_id") else None
        emp_ids = [x for x in {r.get("manager_id"), (dept or {}).get("head_employee_id")} if x and x != r["employee_id"]]
        n += await notify("probation.overdue", employee_ids=emp_ids, user_ids=hr, channels=("in_app", "email"),
                          title="Overdue probation decision", body=f"Probation ended {r['probation_end']} without a decision",
                          data={"review_id": r["_id"], "employee_id": r["employee_id"], "code": "PROBATION_OVERDUE"},
                          dedupe_key=f"perf-prob-overdue-{r['_id']}")
    return n


async def scan_due() -> int:
    """Safety net in case a `probation.due` event was missed: create reviews within the lead time."""
    lead = (await policy.value("performance.general")).get("probation_review_lead_days", 30)
    horizon = (today_local() + dt.timedelta(days=int(lead))).isoformat()
    n = 0
    async for emp in db.employees.find({"lifecycle_state": "probation", "employment.probation_end": {"$lte": horizon}},
                                       {"employment.probation_end": 1}):
        before = await db.probation_reviews.count_documents({"employee_id": emp["_id"],
                                                              "probation_end": emp["employment"]["probation_end"]})
        if not before and await ensure_review(emp["_id"], emp["employment"]["probation_end"], source="scan"):
            n += 1
    return n
