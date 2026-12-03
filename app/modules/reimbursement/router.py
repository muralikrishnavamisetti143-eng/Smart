"""Reimbursement claims API (31.9)."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from fastapi import APIRouter, Depends, File, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new
from app.core.database import db, transaction
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import money, new_id, out, today_local, utcnow
from app.modules.core_hr import service as core
from app.modules.reimbursement import service as svc
from app.shared import files, policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.sequences import next_code

router = APIRouter(tags=["Reimbursement"])
WF_KEY = "reimbursement.approval"


class ClaimIn(BaseModel):
    expense_date: dt.date
    category: str
    amount: Decimal = Field(..., gt=0)
    currency: str | None = None
    purpose: str = Field(..., min_length=3, max_length=1000)
    cost_center: str | None = None
    receipt_file_id: str | None = None
    custom_fields: dict = Field(default_factory=dict)


class ClaimPatch(BaseModel):
    expense_date: dt.date | None = None
    category: str | None = None
    amount: Decimal | None = Field(None, gt=0)
    currency: str | None = None
    purpose: str | None = None
    cost_center: str | None = None
    receipt_file_id: str | None = None


class ApproveIn(BaseModel):
    approved_amount: Decimal | None = Field(None, ge=0, description="Defaults to the claimed amount")
    comment: str | None = None
    payout_via: str | None = Field(None, pattern="^(payroll|direct)$", description="Finance only")


class RejectIn(BaseModel):
    comment: str = Field(..., min_length=3)


class PaidIn(BaseModel):
    payment_reference: str = Field(..., min_length=2, max_length=80)
    payment_date: dt.date | None = None


class DupIn(BaseModel):
    expense_date: dt.date
    category: str
    amount: Decimal = Field(..., gt=0)


class ClarifyIn(BaseModel):
    question: str = Field(..., min_length=5, max_length=1000)


class RespondIn(BaseModel):
    response: str = Field(..., min_length=3, max_length=1000)
    receipt_file_id: str | None = None


class QueueIn(BaseModel):
    undo: bool = False


def _present(c: dict) -> dict:
    return svc.plain(out(c))


async def present(claims: list[dict], p: Principal, *, detail: bool = False) -> list[dict]:
    """Claims + UI context: employee/manager refs, workflow stage, whether the caller decides the current step,
    duplicate claim numbers, receipt name and (detail) history."""
    from app.modules.payroll.common import audit_history, emp_refs
    if not claims:
        return []
    insts = {i["_id"]: i for i in await db.workflow_instances.find(
        {"_id": {"$in": [c.get("workflow_instance_id") for c in claims if c.get("workflow_instance_id")]}}).to_list(None)}
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": [c["employee_id"] for c in claims]}}, {"employment.manager_id": 1}).to_list(None)}
    refs = await emp_refs([c["employee_id"] for c in claims] + [(e.get("employment") or {}).get("manager_id") for e in emps.values()])
    dups = {d["_id"]: d["claim_no"] for d in await db.reimbursement_claims.find(
        {"_id": {"$in": [c["duplicate_of"] for c in claims if c.get("duplicate_of")]}}, {"claim_no": 1}).to_list(None)}
    files_ = {f["_id"]: f for f in await db.files.find({"_id": {"$in": [c["receipt_file_id"] for c in claims if c.get("receipt_file_id")]}},
                                                        {"filename": 1, "size": 1, "content_type": 1}).to_list(None)}
    out_ = []
    for c in claims:
        inst = insts.get(c.get("workflow_instance_id")) or {}
        step = next((s for s in inst.get("steps", []) if s["order"] == inst.get("current_step")), None) if inst.get("status") == "pending" else None
        mgr = (emps.get(c["employee_id"], {}).get("employment") or {}).get("manager_id")
        f = files_.get(c.get("receipt_file_id"))
        d = {**_present(c), "employee": refs.get(c["employee_id"]), "manager": refs.get(mgr),
             "current_step": (step or {}).get("order"), "stage": "finance" if (step or {}).get("order", 1) > 1 else "manager" if step else None,
             "can_decide": bool(step and (p.user_id in step.get("approver_user_ids", []) or p.is_super) and c["employee_id"] != p.employee_id),
             "duplicate_of_nos": [dups[c["duplicate_of"]]] if c.get("duplicate_of") in dups else [],
             "receipt": {"name": f.get("filename"), "size": f.get("size") or 0, "type": f.get("content_type")} if f else None}
        if detail:
            d["history"] = svc.plain(await audit_history([c["_id"], c.get("workflow_instance_id")]))
        out_.append(d)
    return out_


async def _view(claim_id: str, p: Principal) -> dict:
    return (await present([await db.reimbursement_claims.find_one({"_id": claim_id})], p, detail=True))[0]


async def _validate(p_emp: dict, data: dict, claim_id: str | None = None) -> dict:
    cfg = await policy.value("reimbursement.general", employee=p_emp)
    cats = await svc.categories(cfg)
    cat = data["category"].strip().lower()
    if cat not in cats:
        raise BusinessRuleError(f"category must be one of {cats}", code="VALIDATION_ERROR")
    exp_date: dt.date = data["expense_date"]
    if exp_date > today_local():
        raise BusinessRuleError("expense_date cannot be in the future", code="INVALID_DATES")
    if exp_date < today_local() - dt.timedelta(days=int(cfg.get("max_backdated_days", 90))):
        raise BusinessRuleError("expense_date is older than the claim window", code="CLAIM_WINDOW_EXPIRED")
    amount = money(data["amount"])
    dup = await svc.find_duplicate(p_emp["_id"], exp_date.isoformat(), amount, cat, exclude_id=claim_id)
    if dup and cfg.get("block_duplicates", True):
        raise Conflict(f"Duplicate of claim {dup['claim_no']} (same date, amount and category)", code="DUPLICATE_CLAIM",
                       details={"claim_id": dup["_id"], "claim_no": dup["claim_no"]})
    if data.get("receipt_file_id"):
        f = await db.files.find_one({"_id": data["receipt_file_id"], "owner_type": "reimbursement", "uploaded_by": data["_user"]})
        if not f:
            raise BusinessRuleError("receipt_file_id is not a receipt you uploaded", code="VALIDATION_ERROR")
        other = await db.reimbursement_claims.find_one({"receipt_sha256": f["sha256"], "employee_id": p_emp["_id"],
                                                        "status": {"$ne": "rejected"}, "deleted": {"$ne": True},
                                                        **({"_id": {"$ne": claim_id}} if claim_id else {})}, {"claim_no": 1})
        if other:
            raise Conflict(f"Receipt already used on claim {other['claim_no']}", code="DUPLICATE_CLAIM")
        data["receipt_sha256"] = f["sha256"]
    return {"category": cat, "expense_date": exp_date.isoformat(), "claimed_amount": amount,
            "duplicate_of": dup["_id"] if dup else None, "cfg": cfg}


async def _own(p: Principal, claim_id: str) -> dict:
    c = await get_or_404(db.reimbursement_claims, claim_id, "Claim", {"deleted": {"$ne": True}})
    if c["employee_id"] != p.employee_id:
        raise Forbidden("Only the claimant can do this", code="FORBIDDEN")
    return c


# ---- employee -------------------------------------------------------------------------
@router.post("/reimbursements", status_code=201, summary="Create a draft claim")
async def create_claim(body: ClaimIn, request: Request, p: Principal = Depends(require("reimbursement.submit"))):
    if not p.employee_id:
        raise BusinessRuleError("Only employees can submit claims", code="VALIDATION_ERROR")
    emp = await core.get_employee(p.employee_id)
    data = {**body.model_dump(), "_user": p.user_id}
    v = await _validate(emp, data)
    custom = {}
    if body.custom_fields:
        from app.modules.customfields.service import validate_custom_fields
        custom = await validate_custom_fields("reimbursement", body.custom_fields)
    employment = emp.get("employment", {})
    claim = stamp_new({
        "_id": new_id(), "claim_no": await next_code("reimbursement", "RB-", 6), "employee_id": p.employee_id,
        "department_id": employment.get("department_id"), "facility_id": employment.get("facility_id"),
        "expense_date": v["expense_date"], "category": v["category"], "claimed_amount": v["claimed_amount"],
        "approved_amount": None, "approved_amount_proposed": None,
        "currency": body.currency or v["cfg"].get("currency", "INR"), "purpose": body.purpose,
        "cost_center": body.cost_center or employment.get("cost_center"), "receipt_file_id": body.receipt_file_id,
        "receipt_sha256": data.get("receipt_sha256"), "status": "draft", "payout_via": v["cfg"].get("payout_via", "direct"),
        "payroll_period": None, "paid_at": None, "payment_reference": None, "payment_date": None, "paid_by": None,
        "duplicate_of": v["duplicate_of"], "custom_fields": custom, "deleted": False}, p.user_id)
    await db.reimbursement_claims.insert_one(claim)
    await audit("reimbursement.create", "reimbursement_claim", claim["_id"], actor_id=p.user_id, after=svc.plain(claim),
                ip=client_ip(request))
    return _present(claim)


@router.post("/reimbursements/receipts", status_code=201, summary="Upload a receipt; returns receipt_file_id")
async def upload_receipt(file: UploadFile = File(...), p: Principal = Depends(require("reimbursement.submit"))):
    f = await files.save_upload(file, owner_type="reimbursement", owner_id=None, uploaded_by=p.user_id)
    return {"receipt_file_id": f["_id"], "filename": f["filename"], "sha256": f["sha256"]}


@router.patch("/reimbursements/{claim_id}", summary="Edit a draft claim")
async def update_claim(claim_id: str, body: ClaimPatch, request: Request, p: Principal = Depends(get_principal)):
    c = await _own(p, claim_id)
    if c["status"] != "draft":
        raise BusinessRuleError("Only draft claims can be edited", code="INVALID_STATE")
    emp = await core.get_employee(c["employee_id"])
    merged = {"expense_date": body.expense_date or dt.date.fromisoformat(c["expense_date"]),
              "category": body.category or c["category"],
              "amount": body.amount if body.amount is not None else c["claimed_amount"],
              "receipt_file_id": body.receipt_file_id if body.receipt_file_id is not None else None, "_user": p.user_id}
    v = await _validate(emp, merged, claim_id)
    sets = {"expense_date": v["expense_date"], "category": v["category"], "claimed_amount": v["claimed_amount"],
            "duplicate_of": v["duplicate_of"], "updated_at": utcnow(), "updated_by": p.user_id}
    for k in ("currency", "purpose", "cost_center"):
        if getattr(body, k) is not None:
            sets[k] = getattr(body, k)
    if body.receipt_file_id:
        sets.update(receipt_file_id=body.receipt_file_id, receipt_sha256=merged.get("receipt_sha256"))
    await db.reimbursement_claims.update_one({"_id": claim_id}, {"$set": sets, "$inc": {"version": 1}})
    await audit("reimbursement.update", "reimbursement_claim", claim_id, actor_id=p.user_id,
                before=svc.plain({k: c.get(k) for k in sets}), after=svc.plain(sets), ip=client_ip(request))
    return await _view(claim_id, p)


@router.delete("/reimbursements/{claim_id}", summary="Discard a draft (soft delete)")
async def discard(claim_id: str, request: Request, p: Principal = Depends(get_principal)):
    c = await _own(p, claim_id)
    if c["status"] != "draft":
        raise BusinessRuleError("Only drafts can be discarded", code="INVALID_STATE")
    await db.reimbursement_claims.update_one({"_id": claim_id}, {"$set": {"deleted": True, "deleted_at": utcnow()}})
    await audit("reimbursement.discard", "reimbursement_claim", claim_id, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}


@router.post("/reimbursements/{claim_id}/submit", summary="Submit for manager + Finance approval")
async def submit(claim_id: str, request: Request, p: Principal = Depends(get_principal)):
    c = await _own(p, claim_id)
    if c["status"] != "draft":
        raise BusinessRuleError(f"Claim is {c['status']}", code="INVALID_STATE")
    emp = await core.get_employee(c["employee_id"])
    cfg = await policy.value("reimbursement.general", employee=emp)
    if c["claimed_amount"] > money(cfg.get("receipt_required_above", "500")) and not c.get("receipt_file_id"):
        raise BusinessRuleError(f"A receipt is required for claims above {cfg.get('receipt_required_above')}",
                                code="RECEIPT_REQUIRED")
    dup = await svc.find_duplicate(c["employee_id"], c["expense_date"], c["claimed_amount"], c["category"], exclude_id=claim_id)
    if dup and cfg.get("block_duplicates", True):
        raise Conflict(f"Duplicate of claim {dup['claim_no']}", code="DUPLICATE_CLAIM", details={"claim_id": dup["_id"]})
    res = await db.reimbursement_claims.update_one({"_id": claim_id, "status": "draft"}, {"$set": {
        "status": "submitted", "submitted_at": utcnow()}, "$inc": {"version": 1}})
    if not res.modified_count:
        raise Conflict("Claim changed concurrently; reload", code="VERSION_CONFLICT")
    await audit("reimbursement.submit", "reimbursement_claim", claim_id, actor_id=p.user_id, ip=client_ip(request))
    await publish("reimbursement.submitted", {"claim_id": claim_id, "employee_id": c["employee_id"],
                                              "claimed_amount": str(c["claimed_amount"])})
    inst = await wf.start(WF_KEY, record_id=claim_id, requester_user_id=p.user_id, requester_employee_id=c["employee_id"],
                          context={"amount": str(c["claimed_amount"]), "category": c["category"]},
                          summary=f"Reimbursement {c['claim_no']}: {c['category']} {c['claimed_amount']} {c['currency']}",
                          default_steps=[
                              {"order": 1, "name": "Manager — business purpose", "approver": {"type": "reporting_manager"}},
                              {"order": 2, "name": "Finance — policy & duplicates",
                               "approver": {"type": "role", "role_code": "payroll_officer"},
                               "condition": {"field": "amount", "op": "gt",
                                             "value": str(cfg.get("finance_approval_above", "0"))}}])
    await db.reimbursement_claims.update_one({"_id": claim_id}, {"$set": {"workflow_instance_id": inst["_id"]}})
    return await _view(claim_id, p)


@router.get("/reimbursements/mine")
async def mine(status: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    filt: dict = {"employee_id": p.employee_id or "__none__", "deleted": {"$ne": True}}
    if status:
        filt["status"] = {"$in": status.split(",")}
    return await _page(filt, params, p)


async def _page(filt: dict, params: PageParams, p: Principal) -> dict:
    total = await db.reimbursement_claims.count_documents(filt)
    docs = await db.reimbursement_claims.find(filt).sort(params.sort_spec("-created_at")).skip(params.skip).limit(params.page_size).to_list(params.page_size)
    return {"items": await present(docs, p), "total": total, "page": params.page, "page_size": params.page_size}


@router.post("/reimbursements/check-duplicate", summary="My existing claims with the same date, category and amount (warning before submit)")
async def check_duplicate(body: DupIn, p: Principal = Depends(require("reimbursement.submit"))):
    q = {"employee_id": p.employee_id or "__none__", "expense_date": body.expense_date.isoformat(), "claimed_amount": money(body.amount),
         "category": body.category.strip().lower(), "status": {"$nin": ["rejected", "cancelled"]}, "deleted": {"$ne": True}}
    rows = await db.reimbursement_claims.find(q, {"claim_no": 1, "expense_date": 1, "claimed_amount": 1, "category": 1, "status": 1}).to_list(20)
    return {"duplicates": [svc.plain({"id": r["_id"], "claim_no": r["claim_no"], "expense_date": r["expense_date"],
                                      "amount": r["claimed_amount"], "category": r["category"], "status": r["status"]}) for r in rows]}


@router.get("/reimbursements", summary="Claims in scope (approvers / Finance); queue = manager | finance | payable | paid | all")
async def list_claims(status: str | None = None, employee_id: str | None = None, payout_via: str | None = None,
                      queue: str | None = None, q: str | None = None, category: str | None = None,
                      params: PageParams = Depends(page_params),
                      p: Principal = Depends(require("reimbursement.approve", "reimbursement.pay", any_of=True))):
    from app.modules.payroll.common import and_, emp_ids_matching
    perm = "reimbursement.pay" if p.has("reimbursement.pay") else "reimbursement.approve"
    scope = p.filter(perm)
    filt: dict = {"deleted": {"$ne": True}, "status": {"$ne": "draft"}}
    if queue == "manager":   # claims whose current (manager) step waits on me — even outside my data scope
        ids = [i["record_id"] for i in await db.workflow_instances.find(
            {"key": WF_KEY, "status": "pending", "current_step": 1, "pending_approver_ids": p.user_id}, {"record_id": 1}).to_list(None)]
        filt["_id"] = {"$in": ids}
        scope = {}
    elif queue == "finance":
        ids = [i["record_id"] for i in await db.workflow_instances.find(
            {"key": WF_KEY, "status": "pending", "current_step": {"$gte": 2}}, {"record_id": 1}).to_list(None)]
        filt["$or"] = [{"_id": {"$in": ids}, "status": "submitted"}, {"status": "clarification"}]
    elif queue == "payable":
        filt["status"] = "approved"
    elif queue == "paid":
        filt["status"] = "paid"
    if status:
        filt["status"] = {"$in": status.split(",")}
    if employee_id:
        filt["employee_id"] = employee_id
    if payout_via:
        filt["payout_via"] = payout_via
    if category:
        filt["category"] = category
    text = {}
    if q:
        import re as _re
        rx = {"$regex": _re.escape(q.strip()), "$options": "i"}
        text = {"$or": [{"claim_no": rx}, {"purpose": rx}, {"employee_id": {"$in": await emp_ids_matching(q) or []}}]}
    return await _page(and_(filt, scope, text), params, p)


@router.get("/reimbursements/{claim_id}")
async def get_claim(claim_id: str, p: Principal = Depends(get_principal)):
    c = await get_or_404(db.reimbursement_claims, claim_id, "Claim", {"deleted": {"$ne": True}})
    if c["employee_id"] != p.employee_id:
        allowed = any(p.can_access(perm, employee_id=c["employee_id"], department_id=c.get("department_id"),
                                   facility_id=c.get("facility_id")) for perm in ("reimbursement.approve", "reimbursement.pay"))
        if not allowed and c.get("workflow_instance_id"):
            inst = await db.workflow_instances.find_one({"_id": c["workflow_instance_id"]}, {"steps": 1})
            allowed = p.user_id in {u for s in (inst or {}).get("steps", []) for u in s.get("approver_user_ids", [])}
        if not allowed:
            raise Forbidden("You do not have access to this claim", code="FORBIDDEN")
    d = (await present([c], p, detail=True))[0]
    if c.get("receipt_file_id"):
        d["receipt_url"] = files.signed_url(c["receipt_file_id"])
    return d


# ---- approvers ------------------------------------------------------------------------
async def _decide(claim_id: str, p: Principal, decision: str, comment: str | None, ip: str | None,
                  approved_amount: Decimal | None = None, payout_via: str | None = None) -> dict:
    c = await get_or_404(db.reimbursement_claims, claim_id, "Claim", {"deleted": {"$ne": True}})
    if c["status"] != "submitted" and not (c["status"] == "clarification" and decision == "reject"):
        raise BusinessRuleError(f"Claim is {c['status']}", code="INVALID_STATE")
    if c["employee_id"] == p.employee_id:
        raise Forbidden("Self-approval is not allowed", code="SELF_APPROVAL_FORBIDDEN")
    inst = await get_or_404(db.workflow_instances, c["workflow_instance_id"], "Approval")
    step = next((s for s in inst["steps"] if s["order"] == inst.get("current_step")), None)
    if not step or (p.user_id not in step["approver_user_ids"] and not p.is_super):
        raise Forbidden("You are not an approver for this step", code="FORBIDDEN")
    sets: dict = {"finance_note": comment} if comment and step["order"] > 1 else {}
    if c["status"] == "clarification":  # rejecting while waiting on the employee: workflow is still pending
        sets["status"] = "submitted"
    if approved_amount is not None:
        amt = money(approved_amount)
        if amt > c["claimed_amount"]:
            raise BusinessRuleError("approved_amount cannot exceed the claimed amount", code="VALIDATION_ERROR")
        sets["approved_amount_proposed"] = amt
    if payout_via:
        if not p.has("reimbursement.pay"):
            raise Forbidden("Only Finance can choose the payout route", code="FORBIDDEN")
        sets["payout_via"] = payout_via
    if sets:
        await db.reimbursement_claims.update_one({"_id": claim_id}, {"$set": sets})
    await wf.decide(inst["_id"], p, decision, comment, ip=ip)
    return await _view(claim_id, p)


# ---- clarification / withdrawal / payout route ------------------------------------------------------------
@router.post("/reimbursements/{claim_id}/clarify", summary="Current approver asks the claimant for more information")
async def clarify(claim_id: str, body: ClarifyIn, request: Request, p: Principal = Depends(get_principal)):
    c = await get_or_404(db.reimbursement_claims, claim_id, "Claim", {"deleted": {"$ne": True}})
    if c["status"] != "submitted":
        raise BusinessRuleError(f"Claim is {c['status']}", code="INVALID_STATE")
    if c["employee_id"] == p.employee_id:
        raise Forbidden("You cannot review your own claim", code="SELF_APPROVAL_FORBIDDEN")
    inst = await get_or_404(db.workflow_instances, c["workflow_instance_id"], "Approval")
    step = next((s for s in inst["steps"] if s["order"] == inst.get("current_step")), None)
    if inst["status"] != "pending" or not step or (p.user_id not in step["approver_user_ids"] and not p.is_super):
        raise Forbidden("You are not an approver for this step", code="FORBIDDEN")
    await db.reimbursement_claims.update_one({"_id": claim_id, "status": "submitted"}, {"$set": {
        "status": "clarification", "clarification_question": body.question, "clarification_response": None,
        "clarified_by": p.user_id, "clarified_at": utcnow()}, "$inc": {"version": 1}})
    await audit("reimbursement.clarify", "reimbursement_claim", claim_id, actor_id=p.user_id, after={"comment": body.question},
                ip=client_ip(request))
    await notify("reimbursement.clarification", employee_ids=[c["employee_id"]], title=f"Claim {c['claim_no']}: more information needed",
                 body=body.question, dedupe_key=f"reimb-clarify-{claim_id}-{utcnow():%Y%m%d%H%M%S}")
    return await _view(claim_id, p)


@router.post("/reimbursements/{claim_id}/respond", summary="Claimant answers a clarification; the claim returns to the approver")
async def respond(claim_id: str, body: RespondIn, request: Request, p: Principal = Depends(get_principal)):
    c = await _own(p, claim_id)
    if c["status"] != "clarification":
        raise BusinessRuleError(f"Claim is {c['status']}", code="INVALID_STATE")
    sets = {"status": "submitted", "clarification_response": body.response, "responded_at": utcnow()}
    if body.receipt_file_id:
        f = await db.files.find_one({"_id": body.receipt_file_id, "owner_type": "reimbursement", "uploaded_by": p.user_id})
        if not f:
            raise BusinessRuleError("receipt_file_id is not a receipt you uploaded", code="VALIDATION_ERROR")
        sets.update(receipt_file_id=body.receipt_file_id, receipt_sha256=f["sha256"])
    await db.reimbursement_claims.update_one({"_id": claim_id, "status": "clarification"}, {"$set": sets, "$inc": {"version": 1}})
    await audit("reimbursement.respond", "reimbursement_claim", claim_id, actor_id=p.user_id, after={"comment": body.response},
                ip=client_ip(request))
    if c.get("clarified_by"):
        await notify("reimbursement.clarification_answered", user_ids=[c["clarified_by"]], title=f"Claim {c['claim_no']}: employee responded",
                     body=body.response, dedupe_key=f"reimb-respond-{claim_id}-{utcnow():%Y%m%d%H%M%S}")
    return await _view(claim_id, p)


@router.post("/reimbursements/{claim_id}/cancel", summary="Claimant withdraws a draft / pending claim")
async def cancel_claim(claim_id: str, request: Request, p: Principal = Depends(get_principal)):
    c = await _own(p, claim_id)
    if c["status"] not in ("draft", "submitted", "clarification"):
        raise BusinessRuleError(f"Cannot withdraw a {c['status']} claim", code="INVALID_STATE")
    if c.get("workflow_instance_id"):
        await wf.cancel_for_record(WF_KEY, claim_id, p.user_id, "withdrawn by claimant")
    await db.reimbursement_claims.update_one({"_id": claim_id}, {"$set": {"status": "cancelled", "cancelled_at": utcnow()},
                                                                "$inc": {"version": 1}})
    await audit("reimbursement.cancel", "reimbursement_claim", claim_id, actor_id=p.user_id, ip=client_ip(request))
    return await _view(claim_id, p)


@router.post("/reimbursements/{claim_id}/queue-payroll", summary="Finance routes an approved claim to the next payroll run (undo=true: pay separately)")
async def queue_payroll(claim_id: str, request: Request, body: QueueIn | None = None, p: Principal = Depends(require("reimbursement.pay"))):
    c = await get_or_404(db.reimbursement_claims, claim_id, "Claim", {"deleted": {"$ne": True}})
    p.ensure_access("reimbursement.pay", employee_id=c["employee_id"], department_id=c.get("department_id"), facility_id=c.get("facility_id"))
    if c["employee_id"] == p.employee_id:
        raise Forbidden("You cannot route your own claim", code="SELF_APPROVAL_FORBIDDEN")
    if c["status"] != "approved":
        raise BusinessRuleError(f"Only approved claims can be routed (status: {c['status']})", code="INVALID_STATE")
    undo = (body or QueueIn()).undo
    if undo and await db.reimbursement_payouts.find_one({"claim_id": claim_id, "status": {"$in": ["pending", "paid"]}}):
        raise BusinessRuleError("The claim is already in a locked payroll run", code="RUN_LOCKED", status_code=409)
    route = "direct" if undo else "payroll"
    await db.reimbursement_claims.update_one({"_id": claim_id}, {"$set": {"payout_via": route}, "$inc": {"version": 1}})
    await audit("reimbursement.route", "reimbursement_claim", claim_id, actor_id=p.user_id,
                before={"payout_via": c.get("payout_via")}, after={"payout_via": route}, ip=client_ip(request))
    return await _view(claim_id, p)


@router.post("/reimbursements/{claim_id}/approve")
async def approve(claim_id: str, body: ApproveIn, request: Request, p: Principal = Depends(get_principal)):
    return await _decide(claim_id, p, "approve", body.comment, client_ip(request), body.approved_amount, body.payout_via)


@router.post("/reimbursements/{claim_id}/reject")
async def reject(claim_id: str, body: RejectIn, request: Request, p: Principal = Depends(get_principal)):
    return await _decide(claim_id, p, "reject", body.comment, client_ip(request))


@wf.on_decision(WF_KEY)
async def _decided(inst: dict, status: str, actor: str | None) -> None:
    c = await db.reimbursement_claims.find_one({"_id": inst["record_id"]})
    if not c or c["status"] != "submitted":
        return
    if status == "approved":
        amt = c["approved_amount_proposed"] if c.get("approved_amount_proposed") is not None else c["claimed_amount"]
        await db.reimbursement_claims.update_one({"_id": c["_id"]}, {"$set": {
            "status": "approved", "approved_amount": money(amt), "approved_at": utcnow(), "approved_by": actor},
            "$inc": {"version": 1}})
        await publish("reimbursement.approved", {"claim_id": c["_id"], "employee_id": c["employee_id"],
                                                 "approved_amount": str(money(amt)), "payout_via": c["payout_via"]})
    else:
        await db.reimbursement_claims.update_one({"_id": c["_id"]}, {"$set": {
            "status": "rejected", "decided_by": actor, "decided_at": utcnow()}, "$inc": {"version": 1}})
        await publish("reimbursement.rejected", {"claim_id": c["_id"], "employee_id": c["employee_id"]})
    await audit(f"reimbursement.{status}", "reimbursement_claim", c["_id"], actor_id=actor)


# ---- Finance payment -------------------------------------------------------------------------
@router.post("/reimbursements/{claim_id}/mark-paid", summary="Finance records payment date/reference (direct payout)")
async def mark_paid(claim_id: str, body: PaidIn, request: Request, p: Principal = Depends(require("reimbursement.pay"))):
    c = await get_or_404(db.reimbursement_claims, claim_id, "Claim", {"deleted": {"$ne": True}})
    p.ensure_access("reimbursement.pay", employee_id=c["employee_id"], department_id=c.get("department_id"),
                    facility_id=c.get("facility_id"))
    if c["employee_id"] == p.employee_id:
        raise Forbidden("You cannot pay your own claim", code="SELF_APPROVAL_FORBIDDEN")
    if c["status"] != "approved":
        raise BusinessRuleError(f"Only approved claims can be paid (status: {c['status']})", code="INVALID_STATE")
    if c.get("payout_via") == "payroll":
        raise BusinessRuleError("This claim is paid through payroll", code="PAYOUT_VIA_PAYROLL")
    pay_date = body.payment_date or today_local()
    if pay_date > today_local():
        raise BusinessRuleError("payment_date cannot be in the future", code="INVALID_DATES")
    async with transaction() as s:
        res = await db.reimbursement_claims.update_one({"_id": claim_id, "status": "approved"}, {"$set": {
            "status": "paid", "paid_at": utcnow(), "paid_by": p.user_id, "payment_reference": body.payment_reference,
            "payment_date": pay_date.isoformat()}, "$inc": {"version": 1}}, session=s)
        if not res.modified_count:
            raise Conflict("Claim changed concurrently; reload", code="VERSION_CONFLICT")
        await publish("reimbursement.paid", {"claim_id": claim_id, "employee_id": c["employee_id"], "payout_via": "direct",
                                             "approved_amount": str(c["approved_amount"])}, session=s)
    await audit("reimbursement.mark_paid", "reimbursement_claim", claim_id, actor_id=p.user_id,
                before={"status": "approved"},
                after={"status": "paid", "payment_reference": body.payment_reference, "payment_date": pay_date.isoformat(),
                       "approved_amount": str(c["approved_amount"])}, ip=client_ip(request))
    await notify("reimbursement.paid", employee_ids=[c["employee_id"]], title=f"Claim {c['claim_no']} paid",
                 body=f"{c['approved_amount']} {c['currency']} — ref {body.payment_reference}",
                 dedupe_key=f"reimb-paid-{claim_id}")
    return await _view(claim_id, p)
