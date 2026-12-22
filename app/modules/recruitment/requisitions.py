"""Manpower requisitions, sanctioned headcount budgets and the requisition approval workflow."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, Conflict
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, today_local, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.recruitment.common import REQ_ACTIVE, REQ_PENDING, ensure
from app.shared import policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish, subscribe

router = APIRouter(tags=["Recruitment — Requisitions"])

WF_KEY = "requisition.approval"
_SCOPE = {"emp": "requested_by_employee_id", "dept": "department_id", "fac": "facility_id"}


# ---- headcount budget -------------------------------------------------------------------
class BudgetIn(BaseModel):
    department_id: str
    designation_id: str
    sanctioned: int = Field(..., ge=0)
    remarks: str | None = None


async def budget_check(department_id: str, designation_id: str, requested: int, exclude_req_id: str | None = None) -> dict:
    """Sanctioned headcount vs (active employees + open approved requisitions + this request)."""
    budget = await db.headcount_budgets.find_one({"department_id": department_id, "designation_id": designation_id, "active": True})
    cfg = await policy.value("recruitment.headcount")
    active = await db.employees.count_documents({"employment.department_id": department_id,
                                                 "employment.designation_id": designation_id,
                                                 "lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
    q: dict = {"department_id": department_id, "designation_id": designation_id, "status": {"$in": list(REQ_ACTIVE)}}
    if exclude_req_id:
        q["_id"] = {"$ne": exclude_req_id}
    open_pipeline = sum(max(r["headcount"] - r.get("hired_count", 0), 0) for r in await db.requisitions.find(q).to_list(None))
    sanctioned = budget["sanctioned"] if budget else None
    if sanctioned is None:
        over = bool(cfg.get("require_budget", True))
        available = None
    else:
        available = sanctioned - active - open_pipeline
        over = requested > available
    return {"sanctioned": sanctioned, "active_employees": active, "open_requisitions": open_pipeline,
            "requested": requested, "available": available, "over_budget": over,
            "budget_configured": budget is not None}


@router.get("/recruitment/headcount-budgets", summary="Sanctioned headcount per department + designation")
async def list_budgets(department_id: str | None = None, _p: Principal = Depends(require("requisition.create"))):
    filt: dict = {"active": True}
    if department_id:
        filt["department_id"] = department_id
    items = await db.headcount_budgets.find(filt).to_list(None)
    res = []
    for b in items:
        chk = await budget_check(b["department_id"], b["designation_id"], 0)
        res.append({**out(b), **{k: chk[k] for k in ("active_employees", "open_requisitions", "available")}})
    return res


@router.put("/recruitment/headcount-budgets", summary="Set sanctioned headcount (HR / finance)")
async def set_budget(body: BudgetIn, request: Request, p: Principal = Depends(require("requisition.approve"))):
    dept = await get_or_404(db.departments, body.department_id, "Department", {"active": True})
    await get_or_404(db.designations, body.designation_id, "Designation", {"active": True})
    before = await db.headcount_budgets.find_one({"department_id": body.department_id, "designation_id": body.designation_id})
    sets = {"sanctioned": body.sanctioned, "remarks": body.remarks, "facility_id": dept.get("facility_id"), "active": True,
            "updated_at": utcnow(), "updated_by": p.user_id}
    await db.headcount_budgets.update_one({"department_id": body.department_id, "designation_id": body.designation_id},
                                          {"$set": sets, "$setOnInsert": {"_id": new_id(), "created_at": utcnow(),
                                                                          "created_by": p.user_id},
                                           "$inc": {"version": 1}}, upsert=True)
    doc = await db.headcount_budgets.find_one({"department_id": body.department_id, "designation_id": body.designation_id})
    await audit("headcount_budget.set", "headcount_budget", doc["_id"], actor_id=p.user_id,
                before={"sanctioned": (before or {}).get("sanctioned")}, after={"sanctioned": body.sanctioned}, ip=client_ip(request))
    return out(doc)


# ---- requisitions -------------------------------------------------------------------------
class RequisitionIn(BaseModel):
    title: str = Field(..., min_length=2, max_length=200)
    department_id: str
    designation_id: str
    grade_id: str | None = None
    facility_id: str | None = None
    headcount: int = Field(..., ge=1, le=500)
    employment_type: str = "permanent"
    target_date: dt.date | None = None
    justification: str | None = Field(None, max_length=4000)
    required_credentials: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    reporting_manager_id: str | None = None
    override_justification: str | None = Field(None, max_length=2000, description="Documented reason if over budget")


class RequisitionPatch(BaseModel):
    title: str | None = Field(None, min_length=2, max_length=200)
    grade_id: str | None = None
    headcount: int | None = Field(None, ge=1, le=500)
    employment_type: str | None = None
    target_date: dt.date | None = None
    justification: str | None = None
    required_credentials: list[str] | None = None
    skills: list[str] | None = None
    reporting_manager_id: str | None = None
    override_justification: str | None = Field(None, max_length=2000)
    version: int | None = None


class SubmitIn(BaseModel):
    override_justification: str | None = Field(None, description="Documented reason to proceed although over budget")


class DecisionIn(BaseModel):
    approve: bool = True
    comment: str | None = None
    override_reason: str | None = Field(None, max_length=2000, description="Approver's documented over-budget override")


class CloseIn(BaseModel):
    reason: str = Field(..., min_length=3)


async def _validate_refs(data: dict) -> dict:
    dept = await get_or_404(db.departments, data["department_id"], "Department", {"active": True})
    des = await get_or_404(db.designations, data["designation_id"], "Designation", {"active": True})
    if data.get("facility_id") and data["facility_id"] != dept.get("facility_id"):
        raise BusinessRuleError("Department does not belong to the selected facility", code="VALIDATION_ERROR")
    if data.get("grade_id"):
        await get_or_404(db.grades, data["grade_id"], "Grade", {"active": True})
    if data.get("employment_type"):
        from app.modules.core_hr.service import employment_types
        allowed = await employment_types()
        if data["employment_type"].lower() not in allowed:
            raise BusinessRuleError(f"employment_type must be one of {allowed}", code="VALIDATION_ERROR")
    if data.get("reporting_manager_id"):
        m = await db.employees.find_one({"_id": data["reporting_manager_id"], "lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
        if not m:
            raise BusinessRuleError("Reporting manager must be an active employee", code="VALIDATION_ERROR")
    if data.get("target_date") and str(data["target_date"]) < today_local().isoformat():
        raise BusinessRuleError("target_date cannot be in the past", code="VALIDATION_ERROR")
    return {"facility_id": dept.get("facility_id"), "clinical": bool(des.get("is_clinical"))}


@router.post("/requisitions", status_code=201, summary="Raise a manpower requisition (draft)")
async def create_requisition(body: RequisitionIn, request: Request, p: Principal = Depends(require("requisition.create"))):
    data = body.model_dump(mode="json")
    derived = await _validate_refs(data)
    data.update(derived)
    p.ensure_access("requisition.create", department_id=data["department_id"], facility_id=data["facility_id"])
    doc = stamp_new({"_id": new_id(), **data, "status": "draft", "hired_count": 0, "requested_by": p.user_id,
                     "requested_by_employee_id": p.employee_id, "approvals": [], "over_budget": False,
                     "override_justification": data.get("override_justification"), "workflow_instance_id": None, "status_history": [
                         {"status": "draft", "at": utcnow(), "by": p.user_id}]}, p.user_id)
    await db.requisitions.insert_one(doc)
    await audit("requisition.create", "requisition", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.get("/requisitions")
async def list_requisitions(status: str | None = None, department_id: str | None = None, facility_id: str | None = None,
                            q: str | None = None,
                            params: PageParams = Depends(page_params),
                            p: Principal = Depends(require("requisition.create", "job.publish", any_of=True))):
    # Recruiters who publish jobs must be able to pick the approved requisition, even if they cannot raise one.
    filt: dict = p.filter("requisition.create" if p.has("requisition.create") else "job.publish", **_SCOPE)
    if status:
        filt["status"] = {"$in": status.split(",")}
    if department_id:
        filt["department_id"] = department_id
    if facility_id:
        filt["facility_id"] = facility_id
    if q:
        import re
        filt = {"$and": [filt, {"title": {"$regex": re.escape(q[:100]), "$options": "i"}}]} if filt else \
            {"title": {"$regex": re.escape(q[:100]), "$options": "i"}}
    from app.modules.recruitment.views import enrich_requisitions  # local import (cycle)
    page = await paginate(db.requisitions, filt, params)
    await enrich_requisitions(page["items"], p)
    return page


@router.get("/requisitions/budget-check", summary="Sanctioned headcount check for a department + designation (form helper)")
async def requisition_budget_check(department_id: str, designation_id: str, headcount: int = 1, exclude_id: str | None = None,
                                   _p: Principal = Depends(require("requisition.create", "requisition.approve", any_of=True))):
    chk = await budget_check(department_id, designation_id, max(headcount, 0), exclude_req_id=exclude_id)
    return {**chk, "current": chk["active_employees"], "in_pipeline": chk["open_requisitions"],
            "sanctioned": chk["sanctioned"] or 0}


async def _get_req(req_id: str, p: Principal, perm: str = "requisition.create") -> dict:
    req = await get_or_404(db.requisitions, req_id, "Requisition")
    if p.has(perm):
        ensure(p, perm, req)
    return req


@router.get("/requisitions/{req_id}")
async def get_requisition(req_id: str, p: Principal = Depends(require("requisition.create", "requisition.approve", any_of=True))):
    req = await _get_req(req_id, p, "requisition.create" if p.has("requisition.create") else "requisition.approve")
    res = out(req)
    res["budget"] = await budget_check(req["department_id"], req["designation_id"],
                                       max(req["headcount"] - req.get("hired_count", 0), 0), exclude_req_id=req["_id"])
    res["postings"] = outs(await db.job_postings.find({"requisition_id": req_id}).to_list(None))
    from app.modules.recruitment.views import enrich_requisitions  # local import (cycle)
    return (await enrich_requisitions([res], p))[0]


@router.patch("/requisitions/{req_id}", summary="Edit a draft/rejected requisition; raising headcount on an approved one needs re-approval")
async def patch_requisition(req_id: str, body: RequisitionPatch, request: Request, p: Principal = Depends(require("requisition.create"))):
    req = await _get_req(req_id, p)
    data = body.model_dump(mode="json", exclude_none=True, exclude={"version"})
    if not data:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    reapproval = False
    if req["status"] in REQ_ACTIVE:
        if set(data) - {"headcount", "justification", "target_date"}:
            raise BusinessRuleError("Only headcount/justification/target_date can change after approval", code="INVALID_TRANSITION")
        if data.get("headcount", req["headcount"]) < req.get("hired_count", 0):
            raise BusinessRuleError("Headcount cannot be below the number already hired", code="VALIDATION_ERROR")
        reapproval = data.get("headcount", req["headcount"]) > req["headcount"]
    elif req["status"] not in ("draft", "rejected"):
        raise BusinessRuleError(f"Requisition in status {req['status']} cannot be edited", code="INVALID_TRANSITION")
    if {"grade_id", "employment_type", "reporting_manager_id", "target_date"} & set(data):
        await _validate_refs({**req, **data})
    filt: dict = {"_id": req_id}
    if body.version is not None:
        filt["version"] = body.version
    sets = {**data, "updated_at": utcnow(), "updated_by": p.user_id}
    if req["status"] == "rejected":
        sets["status"] = "draft"
    res = await db.requisitions.find_one_and_update(filt, {"$set": sets, "$inc": {"version": 1}}, return_document=True)
    if not res:
        raise Conflict("Requisition was modified by someone else; reload", code="VERSION_CONFLICT")
    await audit("requisition.update", "requisition", req_id, actor_id=p.user_id,
                before={k: req.get(k) for k in data}, after=data, ip=client_ip(request))
    if reapproval:  # hires cannot exceed approved headcount without re-approval
        res = await _submit(res, p, None, client_ip(request), reapproval=True)
    return out(res)


async def _submit(req: dict, p: Principal, override: str | None, ip: str | None, *, reapproval: bool = False) -> dict:
    remaining = max(req["headcount"] - req.get("hired_count", 0), 0)
    chk = await budget_check(req["department_id"], req["designation_id"], remaining, exclude_req_id=req["_id"])
    override = override or req.get("override_justification")
    if chk["over_budget"] and not override:
        raise BusinessRuleError("Requested headcount exceeds the sanctioned budget; a documented override is required",
                                code="OVER_BUDGET", details=chk)
    prev_status = req["status"]
    sets = {"status": "submitted", "submitted_at": utcnow(), "over_budget": chk["over_budget"],
            "override_justification": override if chk["over_budget"] else None, "budget_snapshot": chk,
            "reapproval": reapproval, "status_before_reapproval": prev_status if reapproval else None,
            "updated_at": utcnow(), "updated_by": p.user_id}
    res = await db.requisitions.find_one_and_update(
        {"_id": req["_id"], "status": prev_status},
        {"$set": sets, "$push": {"status_history": {"status": "submitted", "at": utcnow(), "by": p.user_id}},
         "$inc": {"version": 1}}, return_document=True)
    if not res:
        raise Conflict("Requisition changed concurrently; reload", code="VERSION_CONFLICT")
    await wf.cancel_for_record(WF_KEY, req["_id"], p.user_id, "resubmitted")
    inst = await wf.start(WF_KEY, record_id=req["_id"], requester_user_id=req.get("requested_by") or p.user_id,
                          requester_employee_id=req.get("requested_by_employee_id"),
                          context={"department_id": req["department_id"], "facility_id": req.get("facility_id"),
                                   "headcount": req["headcount"], "over_budget": chk["over_budget"],
                                   "clinical": req.get("clinical", False)},
                          summary=f"Requisition: {req['headcount']} x {req['title']}" + (" (OVER BUDGET)" if chk["over_budget"] else ""),
                          default_steps=[{"order": 1, "name": "HR / budget approval", "approver": {"type": "hr"}}])
    await db.requisitions.update_one({"_id": req["_id"]}, {"$set": {"workflow_instance_id": inst["_id"]}})
    await audit("requisition.submit", "requisition", req["_id"], actor_id=p.user_id,
                after={"over_budget": chk["over_budget"], "override": bool(override), "reapproval": reapproval}, ip=ip)
    return await db.requisitions.find_one({"_id": req["_id"]})


@router.post("/requisitions/{req_id}/submit", summary="Submit for approval (checks sanctioned headcount)")
async def submit_requisition(req_id: str, request: Request, body: SubmitIn | None = None,
                             p: Principal = Depends(require("requisition.create"))):
    req = await _get_req(req_id, p)
    if req["status"] not in ("draft", "rejected"):
        raise BusinessRuleError(f"Cannot submit a requisition in status {req['status']}", code="INVALID_TRANSITION")
    return out(await _submit(req, p, (body or SubmitIn()).override_justification, client_ip(request)))


@router.post("/requisitions/{req_id}/approve", summary="Approve / reject the current step (shared workflow engine)")
async def approve_requisition(req_id: str, body: DecisionIn, request: Request, p: Principal = Depends(require("requisition.approve"))):
    req = await get_or_404(db.requisitions, req_id, "Requisition")
    ensure(p, "requisition.approve", req)
    if req["status"] not in REQ_PENDING or not req.get("workflow_instance_id"):
        raise BusinessRuleError(f"Requisition is {req['status']}, nothing to approve", code="INVALID_TRANSITION")
    if not body.approve and not (body.comment or "").strip():
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    if body.approve:
        chk = await budget_check(req["department_id"], req["designation_id"],
                                 max(req["headcount"] - req.get("hired_count", 0), 0), exclude_req_id=req_id)
        if chk["over_budget"] and body.override_reason and not req.get("override_justification"):
            await db.requisitions.update_one({"_id": req_id}, {"$set": {"override_justification": body.override_reason,
                                                                        "override_by": p.user_id}})
            req["override_justification"] = body.override_reason
        if chk["over_budget"] and not req.get("override_justification"):
            raise BusinessRuleError("Over the sanctioned headcount and no documented override", code="OVER_BUDGET", details=chk)
    inst = await wf.decide(req["workflow_instance_id"], p, "approve" if body.approve else "reject", body.comment,
                           ip=client_ip(request))
    if inst["status"] == "pending":
        await _mark_under_review(req_id, p.user_id)
    return out(await db.requisitions.find_one({"_id": req_id}))


async def _mark_under_review(req_id: str, actor: str | None) -> None:
    await db.requisitions.update_one({"_id": req_id, "status": "submitted"},
                                     {"$set": {"status": "under_review", "updated_at": utcnow()},
                                      "$push": {"status_history": {"status": "under_review", "at": utcnow(), "by": actor}}})


@subscribe("workflow.step.completed")
async def _on_step(evt: dict) -> None:
    """Multi-step routes: after an intermediate approval the requisition is Under review (idempotent)."""
    if evt.get("key") != WF_KEY or evt.get("decision") != "approve":
        return
    inst = await db.workflow_instances.find_one({"_id": evt.get("instance_id")}, {"status": 1})
    if inst and inst.get("status") == "pending":
        await _mark_under_review(evt["record_id"], None)


@wf.on_decision(WF_KEY)
async def _requisition_decided(inst: dict, status: str, actor: str | None) -> None:
    req = await db.requisitions.find_one({"_id": inst["record_id"]})
    if not req or req["status"] not in REQ_PENDING or req.get("workflow_instance_id") not in (None, inst["_id"]):
        return
    approvals = [{"step": s["order"], "name": s["name"], "decided_by": s.get("decided_by"), "decision": s.get("decision"),
                  "comment": s.get("comment"), "decided_at": s.get("decided_at")} for s in inst["steps"] if s.get("decision")]
    if status == "approved":
        has_posting = await db.job_postings.find_one({"requisition_id": req["_id"], "status": "published"}, {"_id": 1})
        new_status = "open" if (req.get("reapproval") and has_posting) else "approved"
        sets = {"status": new_status, "approved_at": utcnow(), "approved_by": actor, "approvals": approvals,
                "approved_headcount": req["headcount"], "reapproval": False}
    else:
        if req.get("reapproval"):  # rejected re-approval: revert to the last approved headcount
            sets = {"status": req.get("status_before_reapproval") or "approved",
                    "headcount": req.get("approved_headcount", req["headcount"]), "approvals": approvals,
                    "reapproval": False, "reapproval_rejected_at": utcnow()}
        else:
            last = next((s for s in reversed(inst["steps"]) if s.get("decision") == "reject"), {})
            sets = {"status": "rejected", "rejected_at": utcnow(), "rejected_by": actor,
                    "rejection_reason": last.get("comment"), "approvals": approvals}
    await db.requisitions.update_one({"_id": req["_id"]}, {
        "$set": {**sets, "updated_at": utcnow(), "updated_by": actor}, "$inc": {"version": 1},
        "$push": {"status_history": {"status": sets["status"], "at": utcnow(), "by": actor}}})
    await audit(f"requisition.{status}", "requisition", req["_id"], actor_id=actor,
                before={"status": req["status"]}, after={"status": sets["status"]})
    if status == "approved":
        await publish("requisition.approved", {"requisition_id": req["_id"], "department_id": req["department_id"],
                                               "designation_id": req["designation_id"], "headcount": req["headcount"]})


@router.post("/requisitions/{req_id}/close", summary="Close a requisition (HR, any time) and its postings")
async def close_requisition(req_id: str, body: CloseIn, request: Request,
                            p: Principal = Depends(require("requisition.approve", "job.publish", any_of=True))):
    req = await get_or_404(db.requisitions, req_id, "Requisition")
    if req["status"] in ("closed", "filled"):
        raise BusinessRuleError(f"Requisition already {req['status']}", code="INVALID_TRANSITION")
    await wf.cancel_for_record(WF_KEY, req_id, p.user_id, "requisition closed")
    await db.requisitions.update_one({"_id": req_id}, {
        "$set": {"status": "closed", "closed_at": utcnow(), "closed_by": p.user_id, "close_reason": body.reason},
        "$inc": {"version": 1}, "$push": {"status_history": {"status": "closed", "at": utcnow(), "by": p.user_id}}})
    await db.job_postings.update_many({"requisition_id": req_id, "status": {"$in": ["draft", "published"]}},
                                      {"$set": {"status": "closed", "closed_at": utcnow(), "close_reason": "requisition closed"}})
    await audit("requisition.close", "requisition", req_id, actor_id=p.user_id, before={"status": req["status"]},
                after={"status": "closed", "reason": body.reason}, ip=client_ip(request))
    return out(await db.requisitions.find_one({"_id": req_id}))


async def register_hire(req_id: str | None) -> None:
    """Called when an offer is accepted: increments hired count; Filled when hired = headcount."""
    if not req_id:
        return
    req = await db.requisitions.find_one_and_update({"_id": req_id}, {"$inc": {"hired_count": 1, "version": 1}},
                                                    return_document=True)
    if req and req["hired_count"] >= req["headcount"] and req["status"] in REQ_ACTIVE:
        await db.requisitions.update_one({"_id": req_id}, {
            "$set": {"status": "filled", "filled_at": utcnow()},
            "$push": {"status_history": {"status": "filled", "at": utcnow(), "by": None}}})
        await db.job_postings.update_many({"requisition_id": req_id, "status": "published"},
                                          {"$set": {"status": "closed", "closed_at": utcnow(), "close_reason": "requisition filled"}})
