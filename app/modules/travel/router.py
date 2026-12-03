"""Travel requests, expenses, settlement and allowance rules (31.2)."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from fastapi import APIRouter, Depends, File, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db, transaction
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import clean, money, new_id, out, today_local, utcnow
from app.modules.core_hr import service as core
from app.modules.travel import service as svc
from app.shared import files, policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.sequences import next_code

router = APIRouter(tags=["Travel & Travel Allowance"])
WF_KEY = "travel.approval"
ACTIVE = ("submitted", "approved", "claim_submitted", "settled")


# ---- schemas ----------------------------------------------------------------------------
class TravelIn(BaseModel):
    purpose: str = Field(..., min_length=3, max_length=500)
    origin: str = Field(..., min_length=2, max_length=120)
    destination: str = Field(..., min_length=2, max_length=120)
    departure_at: dt.datetime
    return_at: dt.datetime
    mode: str
    travel_type: str = "domestic"
    estimated_cost: Decimal = Field(..., ge=0)
    currency: str | None = None
    cost_center: str | None = None
    advance_requested: Decimal = Field(Decimal("0"), ge=0)
    custom_fields: dict = Field(default_factory=dict)


class ApproveIn(BaseModel):
    approve: bool = True
    comment: str | None = None
    approved_amount: Decimal | None = Field(None, ge=0)


class ExpenseIn(BaseModel):
    expense_type: str
    amount: Decimal = Field(..., gt=0)
    currency: str | None = None
    expense_date: dt.date
    description: str | None = Field(None, max_length=500)
    receipt_file_id: str | None = None


class ExpenseAdjustment(BaseModel):
    expense_id: str
    eligible_amount: Decimal = Field(..., ge=0)
    remark: str | None = None


class SettleIn(BaseModel):
    payment_reference: str = Field(..., min_length=2, max_length=80)
    payment_date: dt.date | None = None
    settled_amount: Decimal | None = Field(None, ge=0)
    expense_adjustments: list[ExpenseAdjustment] = Field(default_factory=list)
    remarks: str | None = None


class RuleIn(BaseModel):
    name: str
    grade_ids: list[str] = Field(default_factory=list, description="Empty = all grades")
    locations: list[str] = Field(default_factory=list, description="Destination cities/classes; empty = any")
    modes: list[str] = Field(default_factory=list, description="Empty = any mode")
    travel_type: str | None = None
    eligibility: str | None = None
    per_diem: Decimal = Field(..., ge=0)
    lodging_cap_per_night: Decimal = Field(Decimal("0"), ge=0)
    currency: str = "INR"
    effective_from: dt.date
    effective_to: dt.date | None = None


class RulePatch(BaseModel):
    name: str | None = None
    effective_to: dt.date | None = None
    active: bool | None = None
    version: int | None = None


# ---- helpers ----------------------------------------------------------------------------
def _present(doc: dict) -> dict:
    return svc.plain(out(doc))


class ReturnIn(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


async def present(trips: list[dict], p: Principal, *, detail: bool = False) -> list[dict]:
    """Trips + UI context: employee/approver refs, expenses and their total, whether the caller decides the
    current approval step, and (detail) history."""
    from app.modules.payroll.common import audit_history, emp_refs, user_refs
    if not trips:
        return []
    ids = [t["_id"] for t in trips]
    insts = {i["_id"]: i for i in await db.workflow_instances.find(
        {"_id": {"$in": [t.get("workflow_instance_id") for t in trips if t.get("workflow_instance_id")]}}).to_list(None)}
    exps: dict[str, list] = {}
    for e in await db.travel_expenses.find({"travel_request_id": {"$in": ids}, "deleted": {"$ne": True}}).sort("expense_date", 1).to_list(None):
        exps.setdefault(e["travel_request_id"], []).append(e)
    files_ = {f["_id"]: f for f in await db.files.find({"_id": {"$in": [e["receipt_file_id"] for es in exps.values() for e in es
                                                                        if e.get("receipt_file_id")]}}, {"filename": 1, "size": 1}).to_list(None)}
    approver_uids = {}
    for t in trips:
        inst = insts.get(t.get("workflow_instance_id")) or {}
        decided = [s for s in inst.get("steps", []) if s.get("decided_by")]
        cur = next((s for s in inst.get("steps", []) if s["order"] == inst.get("current_step")), None) if inst.get("status") == "pending" else None
        approver_uids[t["_id"]] = (decided[-1]["decided_by"] if decided else (cur or {}).get("approver_user_ids", [None])[0] if cur else None)
    users = await user_refs(list(approver_uids.values()) + [t.get("settled_by") for t in trips])
    refs = await emp_refs([t["employee_id"] for t in trips])
    out_ = []
    for t in trips:
        inst = insts.get(t.get("workflow_instance_id")) or {}
        step = next((s for s in inst.get("steps", []) if s["order"] == inst.get("current_step")), None) if inst.get("status") == "pending" else None
        es = exps.get(t["_id"], [])
        d = {**_present(t), "employee": refs.get(t["employee_id"]), "approver": users.get(approver_uids.get(t["_id"])),
             "settled_by_name": (users.get(t.get("settled_by")) or {}).get("name"),
             "can_decide": bool(step and (p.user_id in step.get("approver_user_ids", []) or p.is_super) and t["employee_id"] != p.employee_id),
             "expenses": [{**_present(e), "receipt": {"name": files_[e["receipt_file_id"]].get("filename"),
                                                      "size": files_[e["receipt_file_id"]].get("size") or 0}
                           if e.get("receipt_file_id") in files_ else None} for e in es],
             "actual_total": svc.plain(money(sum((e["amount"] for e in es), Decimal("0"))))}
        if detail:
            d["history"] = svc.plain(await audit_history([t["_id"], t.get("workflow_instance_id")]))
        out_.append(d)
    return out_


async def _view(tr_id: str, p: Principal) -> dict:
    return (await present([await db.travel_requests.find_one({"_id": tr_id})], p, detail=True))[0]


async def _page(filt: dict, params: PageParams, p: Principal) -> dict:
    total = await db.travel_requests.count_documents(filt)
    docs = await db.travel_requests.find(filt).sort(params.sort_spec("-created_at")).skip(params.skip).limit(params.page_size).to_list(params.page_size)
    return {"items": await present(docs, p), "total": total, "page": params.page, "page_size": params.page_size}


async def _is_approver(p: Principal, tr: dict) -> bool:
    if not tr.get("workflow_instance_id"):
        return False
    inst = await db.workflow_instances.find_one({"_id": tr["workflow_instance_id"]}, {"steps": 1})
    return p.user_id in {u for s in (inst or {}).get("steps", []) for u in s.get("approver_user_ids", [])}


async def _load(p: Principal, tr_id: str) -> dict:
    tr = await get_or_404(db.travel_requests, tr_id, "Travel request")
    if tr["employee_id"] == p.employee_id:
        return tr
    for perm in ("travel.settle", "travel.approve"):
        if p.can_access(perm, employee_id=tr["employee_id"], department_id=tr.get("department_id"),
                        facility_id=tr.get("facility_id")):
            return tr
    if await _is_approver(p, tr):
        return tr
    raise Forbidden("You do not have access to this travel request", code="FORBIDDEN")


async def _own(p: Principal, tr_id: str) -> dict:
    tr = await get_or_404(db.travel_requests, tr_id, "Travel request")
    if tr["employee_id"] != p.employee_id:
        raise Forbidden("Only the traveller can do this", code="FORBIDDEN")
    return tr


# ---- requests -----------------------------------------------------------------------------
@router.post("/travel-requests", status_code=201, summary="Submit a travel request (routes to travel.approval)")
async def create_request(body: TravelIn, request: Request, p: Principal = Depends(require("travel.request"))):
    if not p.employee_id:
        raise BusinessRuleError("Only employees can raise travel requests", code="VALIDATION_ERROR")
    emp = await core.get_employee(p.employee_id)
    cfg = await policy.value("travel.general", employee=emp)
    if body.mode not in cfg["modes"]:
        raise BusinessRuleError(f"mode must be one of {cfg['modes']}", code="VALIDATION_ERROR")
    if body.travel_type not in cfg["travel_types"]:
        raise BusinessRuleError(f"travel_type must be one of {cfg['travel_types']}", code="VALIDATION_ERROR")
    dep = body.departure_at if body.departure_at.tzinfo else body.departure_at.replace(tzinfo=dt.timezone.utc)
    ret = body.return_at if body.return_at.tzinfo else body.return_at.replace(tzinfo=dt.timezone.utc)
    if ret <= dep:
        raise BusinessRuleError("return_at must be after departure_at", code="INVALID_DATES")
    if svc.local_date(dep) < today_local() - dt.timedelta(days=int(cfg.get("max_backdated_days", 30))):
        raise BusinessRuleError("Departure is too far in the past", code="INVALID_DATES")
    if body.origin.strip().lower() == body.destination.strip().lower():
        raise BusinessRuleError("origin and destination must differ", code="VALIDATION_ERROR")
    overlap = await db.travel_requests.find_one({"employee_id": p.employee_id, "status": {"$in": list(ACTIVE)},
                                                 "departure_at": {"$lt": ret}, "return_at": {"$gt": dep}},
                                                {"request_no": 1})
    if overlap:
        raise Conflict(f"Overlaps travel request {overlap['request_no']}", code="DUPLICATE_TRAVEL_REQUEST",
                       details={"travel_request_id": overlap["_id"]})
    custom = {}
    if body.custom_fields:
        from app.modules.customfields.service import validate_custom_fields
        custom = await validate_custom_fields("travel_request", body.custom_fields)
    est = await svc.estimate(emp, destination=body.destination, mode=body.mode, travel_type=body.travel_type,
                             departure=svc.local_date(dep), return_=svc.local_date(ret))
    employment = emp.get("employment", {})
    tr = stamp_new({
        "_id": new_id(), "request_no": await next_code("travel_request", "TR-", 6), "employee_id": p.employee_id,
        "department_id": employment.get("department_id"), "facility_id": employment.get("facility_id"),
        "purpose": body.purpose, "origin": body.origin, "destination": body.destination, "departure_at": dep,
        "return_at": ret, "mode": body.mode, "travel_type": body.travel_type,
        "currency": body.currency or cfg.get("currency", "INR"),
        "cost_center": body.cost_center or employment.get("cost_center"),
        "estimated_cost": money(body.estimated_cost), "advance_requested": money(body.advance_requested),
        "allowance_estimate": est, "approved_amount": None, "approved_amount_proposed": None,
        "actual_amount": None, "eligible_amount": None, "settled_amount": None, "status": "submitted",
        "custom_fields": custom}, p.user_id)
    await db.travel_requests.insert_one(tr)
    await audit("travel.request", "travel_request", tr["_id"], actor_id=p.user_id, after=svc.plain(tr), ip=client_ip(request))
    inst = await wf.start(WF_KEY, record_id=tr["_id"], requester_user_id=p.user_id, requester_employee_id=p.employee_id,
                          context={"estimated_cost": str(tr["estimated_cost"]), "travel_type": body.travel_type,
                                   "mode": body.mode},
                          summary=f"Travel {tr['request_no']}: {body.origin} → {body.destination} ({tr['estimated_cost']} {tr['currency']})",
                          default_steps=[
                              {"order": 1, "name": "Reporting manager", "approver": {"type": "reporting_manager"}},
                              {"order": 2, "name": "Finance", "approver": {"type": "role", "role_code": "payroll_officer"},
                               "condition": {"field": "estimated_cost", "op": "gt",
                                             "value": str(cfg.get("finance_approval_above", "50000"))}}])
    await db.travel_requests.update_one({"_id": tr["_id"]}, {"$set": {"workflow_instance_id": inst["_id"]}})
    await publish("travel.requested", {"travel_request_id": tr["_id"], "employee_id": p.employee_id})
    return await _view(tr["_id"], p)


@router.get("/travel-requests/mine")
async def my_requests(status: str | None = None, params: PageParams = Depends(page_params),
                      p: Principal = Depends(get_principal)):
    filt: dict = {"employee_id": p.employee_id or "__none__"}
    if status:
        filt["status"] = {"$in": status.split(",")}
    return await _page(filt, params, p)


@router.get("/travel-requests", summary="Travel requests in scope; queue = approval | settlement | active | settled | all")
async def list_requests(status: str | None = None, employee_id: str | None = None, queue: str | None = None, q: str | None = None,
                        params: PageParams = Depends(page_params),
                        p: Principal = Depends(require("travel.approve", "travel.settle", any_of=True))):
    from app.modules.payroll.common import and_, emp_ids_matching
    perm = "travel.settle" if p.has("travel.settle") else "travel.approve"
    scope, filt = p.filter(perm), {}
    if queue == "approval":   # requests whose current step waits on me
        filt["_id"] = {"$in": [i["record_id"] for i in await db.workflow_instances.find(
            {"key": WF_KEY, "status": "pending", "pending_approver_ids": p.user_id}, {"record_id": 1}).to_list(None)]}
        scope = {}
    elif queue == "settlement":
        filt["status"] = "claim_submitted"
    elif queue == "active":
        filt["status"] = {"$in": ["submitted", "approved"]}
    elif queue == "settled":
        filt["status"] = "settled"
    if status:
        filt["status"] = {"$in": status.split(",")}
    if employee_id:
        filt["employee_id"] = employee_id
    text = {}
    if q:
        import re as _re
        rx = {"$regex": _re.escape(q.strip()), "$options": "i"}
        text = {"$or": [{"request_no": rx}, {"destination": rx}, {"purpose": rx}, {"employee_id": {"$in": await emp_ids_matching(q) or []}}]}
    return await _page(and_(filt, scope, text), params, p)


@router.get("/travel-requests/{tr_id}")
async def get_request(tr_id: str, p: Principal = Depends(get_principal)):
    tr = await _load(p, tr_id)
    return (await present([tr], p, detail=True))[0]


@router.post("/travel-requests/{tr_id}/return", summary="Finance returns submitted expenses to the traveller for correction")
async def return_claim(tr_id: str, body: ReturnIn, request: Request, p: Principal = Depends(require("travel.settle"))):
    tr = await get_or_404(db.travel_requests, tr_id, "Travel request")
    p.ensure_access("travel.settle", employee_id=tr["employee_id"], department_id=tr.get("department_id"), facility_id=tr.get("facility_id"))
    if tr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot review your own travel claim", code="SELF_APPROVAL_FORBIDDEN")
    if tr["status"] != "claim_submitted":
        raise BusinessRuleError(f"Only a submitted claim can be returned (status: {tr['status']})", code="INVALID_STATE")
    await db.travel_requests.update_one({"_id": tr_id, "status": "claim_submitted"}, {"$set": {
        "status": "approved", "actual_amount": None, "returned_at": utcnow(), "returned_by": p.user_id, "return_reason": body.reason},
        "$inc": {"version": 1}})
    await audit("travel.claim.return", "travel_request", tr_id, actor_id=p.user_id, after={"reason": body.reason}, ip=client_ip(request))
    await notify("travel.claim_returned", employee_ids=[tr["employee_id"]], title=f"Travel claim {tr['request_no']} returned for correction",
                 body=body.reason, dedupe_key=f"travel-return-{tr_id}-{utcnow():%Y%m%d%H%M%S}")
    return await _view(tr_id, p)


@router.post("/travel-requests/{tr_id}/approve", summary="Approve / reject (approve=false); may set approved_amount")
async def approve(tr_id: str, body: ApproveIn, request: Request, p: Principal = Depends(get_principal)):
    tr = await get_or_404(db.travel_requests, tr_id, "Travel request")
    if tr["status"] != "submitted":
        raise BusinessRuleError(f"Travel request is {tr['status']}", code="INVALID_STATE")
    if tr["employee_id"] == p.employee_id:
        raise Forbidden("Self-approval is not allowed", code="SELF_APPROVAL_FORBIDDEN")
    if body.approved_amount is not None:
        await db.travel_requests.update_one({"_id": tr_id}, {"$set": {"approved_amount_proposed": money(body.approved_amount)}})
    try:
        await wf.decide(tr["workflow_instance_id"], p, "approve" if body.approve else "reject", body.comment,
                        ip=client_ip(request))
    except Exception:
        if body.approved_amount is not None:  # roll back the proposal when the decision was refused
            await db.travel_requests.update_one({"_id": tr_id}, {"$set": {"approved_amount_proposed": tr.get("approved_amount_proposed")}})
        raise
    return await _view(tr_id, p)


@wf.on_decision(WF_KEY)
async def _decided(inst: dict, status: str, actor: str | None) -> None:
    tr = await db.travel_requests.find_one({"_id": inst["record_id"]})
    if not tr or tr["status"] != "submitted":
        return
    if status == "approved":
        amount = tr.get("approved_amount_proposed") if tr.get("approved_amount_proposed") is not None else tr["estimated_cost"]
        await db.travel_requests.update_one({"_id": tr["_id"]}, {"$set": {
            "status": "approved", "approved_amount": money(amount), "approved_at": utcnow(), "approved_by": actor}})
        await publish("travel.approved", {"travel_request_id": tr["_id"], "employee_id": tr["employee_id"],
                                          "approved_amount": str(money(amount))})
    else:
        await db.travel_requests.update_one({"_id": tr["_id"]}, {"$set": {"status": "rejected", "decided_by": actor,
                                                                          "decided_at": utcnow()}})
    await audit(f"travel.{status}", "travel_request", tr["_id"], actor_id=actor)


@router.post("/travel-requests/{tr_id}/cancel")
async def cancel(tr_id: str, request: Request, p: Principal = Depends(get_principal)):
    tr = await _own(p, tr_id)
    if tr["status"] not in ("submitted", "approved"):
        raise BusinessRuleError(f"Cannot cancel a {tr['status']} request", code="INVALID_STATE")
    if await db.travel_expenses.count_documents({"travel_request_id": tr_id, "deleted": {"$ne": True}}):
        raise BusinessRuleError("Remove recorded expenses before cancelling", code="INVALID_STATE")
    await wf.cancel_for_record(WF_KEY, tr_id, p.user_id, "cancelled by traveller")
    await db.travel_requests.update_one({"_id": tr_id}, {"$set": {"status": "cancelled", "cancelled_at": utcnow()}})
    await audit("travel.cancel", "travel_request", tr_id, actor_id=p.user_id, ip=client_ip(request))
    return await _view(tr_id, p)


# ---- expenses (actuals) ---------------------------------------------------------------------
@router.post("/travel-requests/{tr_id}/receipts", status_code=201, summary="Upload a receipt; returns receipt_file_id")
async def upload_receipt(tr_id: str, file: UploadFile = File(...), p: Principal = Depends(get_principal)):
    await _own(p, tr_id)
    f = await files.save_upload(file, owner_type="travel_request", owner_id=tr_id, uploaded_by=p.user_id)
    return {"receipt_file_id": f["_id"], "filename": f["filename"], "sha256": f["sha256"]}


@router.post("/travel-requests/{tr_id}/expenses", status_code=201, summary="Record an actual expense on an approved trip")
async def add_expense(tr_id: str, body: ExpenseIn, request: Request, p: Principal = Depends(get_principal)):
    tr = await _own(p, tr_id)
    if tr["status"] != "approved":
        raise BusinessRuleError("Expenses are recorded on an approved trip before the claim is submitted", code="INVALID_STATE")
    emp = await core.get_employee(tr["employee_id"])
    cfg = await policy.value("travel.general", employee=emp)
    if body.expense_type not in cfg["expense_types"]:
        raise BusinessRuleError(f"expense_type must be one of {cfg['expense_types']}", code="VALIDATION_ERROR")
    tol = dt.timedelta(days=int(cfg.get("expense_date_tolerance_days", 1)))
    start, end = svc.local_date(tr["departure_at"]) - tol, svc.local_date(tr["return_at"]) + tol
    if not (start <= body.expense_date <= end) or body.expense_date > today_local():
        raise BusinessRuleError(f"expense_date must fall within the trip ({start} – {end}) and not in the future",
                                code="INVALID_DATES")
    amount = money(body.amount)
    if amount > money(cfg.get("receipt_required_above", "0")) and body.expense_type not in cfg.get("receipt_exempt_types", []) \
            and not body.receipt_file_id:
        raise BusinessRuleError("A receipt is required for this expense", code="RECEIPT_REQUIRED")
    if body.receipt_file_id:
        fdoc = await db.files.find_one({"_id": body.receipt_file_id, "owner_type": "travel_request", "owner_id": tr_id})
        if not fdoc:
            raise BusinessRuleError("receipt_file_id is not a receipt uploaded for this trip", code="VALIDATION_ERROR")
        if await db.travel_expenses.find_one({"receipt_sha256": fdoc["sha256"], "employee_id": tr["employee_id"],
                                              "deleted": {"$ne": True}}, {"_id": 1}):
            raise Conflict("This receipt was already claimed", code="DUPLICATE_CLAIM")
    dup = await db.travel_expenses.find_one({"employee_id": tr["employee_id"], "expense_type": body.expense_type,
                                             "expense_date": body.expense_date.isoformat(), "amount": amount,
                                             "deleted": {"$ne": True}}, {"travel_request_id": 1})
    if not dup:
        dup = await db.reimbursement_claims.find_one({"employee_id": tr["employee_id"], "expense_date": body.expense_date.isoformat(),
                                                      "claimed_amount": amount, "status": {"$ne": "rejected"}}, {"claim_no": 1})
    if dup:
        raise Conflict("A claim with the same date, type and amount already exists", code="DUPLICATE_CLAIM",
                       details={"existing_id": dup["_id"]})
    exp = {"_id": new_id(), "travel_request_id": tr_id, "employee_id": tr["employee_id"], "expense_type": body.expense_type,
           "amount": amount, "currency": body.currency or tr["currency"], "expense_date": body.expense_date.isoformat(),
           "description": body.description, "receipt_file_id": body.receipt_file_id,
           "receipt_sha256": fdoc["sha256"] if body.receipt_file_id else None, "eligible_amount": None,
           "deleted": False, "created_at": utcnow(), "created_by": p.user_id}
    await db.travel_expenses.insert_one(exp)
    await audit("travel.expense.add", "travel_request", tr_id, actor_id=p.user_id, after=svc.plain(exp), ip=client_ip(request))
    return _present(exp)


@router.delete("/travel-requests/{tr_id}/expenses/{expense_id}", summary="Withdraw an expense (soft delete) before claim submission")
async def remove_expense(tr_id: str, expense_id: str, request: Request, p: Principal = Depends(get_principal)):
    tr = await _own(p, tr_id)
    if tr["status"] != "approved":
        raise BusinessRuleError("Expenses can only be withdrawn before the claim is submitted", code="INVALID_STATE")
    exp = await get_or_404(db.travel_expenses, expense_id, "Expense", {"travel_request_id": tr_id, "deleted": {"$ne": True}})
    await db.travel_expenses.update_one({"_id": expense_id}, {"$set": {"deleted": True, "deleted_at": utcnow()}})
    await audit("travel.expense.withdraw", "travel_request", tr_id, actor_id=p.user_id, before=svc.plain(exp), ip=client_ip(request))
    return {"ok": True}


@router.post("/travel-requests/{tr_id}/submit-claim", summary="Submit actual expenses to Finance for settlement")
async def submit_claim(tr_id: str, request: Request, p: Principal = Depends(get_principal)):
    tr = await _own(p, tr_id)
    if tr["status"] != "approved":
        raise BusinessRuleError(f"Travel request is {tr['status']}", code="INVALID_STATE")
    exps = await db.travel_expenses.find({"travel_request_id": tr_id, "deleted": {"$ne": True}}).to_list(None)
    if not exps:
        raise BusinessRuleError("Record at least one expense before submitting the claim", code="VALIDATION_ERROR")
    actual = money(sum((e["amount"] for e in exps), Decimal("0")))
    await db.travel_requests.update_one({"_id": tr_id, "status": "approved"}, {"$set": {
        "status": "claim_submitted", "actual_amount": actual, "claim_submitted_at": utcnow()}, "$inc": {"version": 1}})
    await audit("travel.claim.submit", "travel_request", tr_id, actor_id=p.user_id, after={"actual_amount": str(actual)},
                ip=client_ip(request))
    finance = await wf.users_with_role("payroll_officer", tr.get("facility_id"))
    await notify("travel.claim_submitted", user_ids=finance, channels=("in_app", "email"),
                 title=f"Travel claim {tr['request_no']} awaiting settlement", body=f"Actual: {actual} {tr['currency']}",
                 data={"travel_request_id": tr_id}, dedupe_key=f"travel-claim-{tr_id}")
    return await _view(tr_id, p)


@router.post("/travel-requests/{tr_id}/settle", summary="Finance reviews and settles the eligible amount")
async def settle(tr_id: str, body: SettleIn, request: Request, p: Principal = Depends(require("travel.settle"))):
    tr = await get_or_404(db.travel_requests, tr_id, "Travel request")
    p.ensure_access("travel.settle", employee_id=tr["employee_id"], department_id=tr.get("department_id"),
                    facility_id=tr.get("facility_id"))
    if tr["employee_id"] == p.employee_id:
        raise Forbidden("You cannot settle your own travel claim", code="SELF_APPROVAL_FORBIDDEN")
    if tr["status"] != "claim_submitted":
        raise BusinessRuleError(f"Only a submitted claim can be settled (status: {tr['status']})", code="INVALID_STATE")
    exps = {e["_id"]: e for e in await db.travel_expenses.find({"travel_request_id": tr_id, "deleted": {"$ne": True}}).to_list(None)}
    adj = {a.expense_id: a for a in body.expense_adjustments}
    unknown = set(adj) - set(exps)
    if unknown:
        raise BusinessRuleError(f"Unknown expense ids {sorted(unknown)}", code="VALIDATION_ERROR")
    per_expense: dict[str, Decimal] = {}
    for eid, e in exps.items():
        amt = money(adj[eid].eligible_amount) if eid in adj else e["amount"]
        if amt > e["amount"]:
            raise BusinessRuleError("eligible_amount cannot exceed the expense amount", code="VALIDATION_ERROR",
                                    details={"expense_id": eid})
        per_expense[eid] = amt
    eligible = money(sum(per_expense.values(), Decimal("0")))
    settled = money(body.settled_amount) if body.settled_amount is not None else eligible
    if settled > eligible:
        raise BusinessRuleError("settled_amount cannot exceed the eligible amount", code="VALIDATION_ERROR",
                                details={"eligible_amount": str(eligible)})
    async with transaction() as s:
        for eid, amt in per_expense.items():
            await db.travel_expenses.update_one({"_id": eid}, {"$set": {
                "eligible_amount": amt, "finance_remark": adj[eid].remark if eid in adj else None}}, session=s)
        res = await db.travel_requests.update_one({"_id": tr_id, "status": "claim_submitted"}, {"$set": {
            "status": "settled", "eligible_amount": eligible, "settled_amount": settled,
            "payment_reference": body.payment_reference,
            "payment_date": (body.payment_date or today_local()).isoformat(), "settlement_remarks": body.remarks,
            "settled_at": utcnow(), "settled_by": p.user_id}, "$inc": {"version": 1}}, session=s)
        if res.modified_count == 0:
            raise Conflict("Travel request changed concurrently; reload", code="VERSION_CONFLICT")
        await publish("travel.settled", {"travel_request_id": tr_id, "employee_id": tr["employee_id"],
                                         "settled_amount": str(settled)}, session=s)
    await audit("travel.settle", "travel_request", tr_id, actor_id=p.user_id,
                after={"eligible_amount": str(eligible), "settled_amount": str(settled),
                       "payment_reference": body.payment_reference}, ip=client_ip(request))
    await notify("travel.settled", employee_ids=[tr["employee_id"]], title=f"Travel claim {tr['request_no']} settled",
                 body=f"Settled amount: {settled} {tr['currency']}", dedupe_key=f"travel-settled-{tr_id}")
    return await _view(tr_id, p)


# ---- allowance rules & estimate ----------------------------------------------------------------
_RULE_PERMS = require("travel.settle", "allowance.configure", any_of=True)


@router.get("/travel-allowance/rules")
async def list_rules(active: bool | None = None, _: Principal = Depends(get_principal)):
    q = {} if active is None else {"active": active}
    return [svc.plain(out(r)) for r in await db.travel_allowance_rules.find(q).sort("effective_from", -1).to_list(None)]


@router.post("/travel-allowance/rules", status_code=201, summary="Create an effective-dated allowance rule (HR/Finance approved)")
async def create_rule(body: RuleIn, request: Request, p: Principal = Depends(_RULE_PERMS)):
    if body.effective_to and body.effective_to < body.effective_from:
        raise BusinessRuleError("effective_to must be on/after effective_from", code="INVALID_DATES")
    data = body.model_dump(mode="json")
    data.update(per_diem=money(body.per_diem), lodging_cap_per_night=money(body.lodging_cap_per_night))
    doc = stamp_new({"_id": new_id(), **data, "active": True}, p.user_id)
    await db.travel_allowance_rules.insert_one(doc)
    await audit("travel.rule.create", "travel_allowance_rule", doc["_id"], actor_id=p.user_id, after=svc.plain(doc),
                ip=client_ip(request))
    return svc.plain(out(doc))


@router.patch("/travel-allowance/rules/{rule_id}", summary="End-date / deactivate a rule (rates are never edited in place)")
async def update_rule(rule_id: str, body: RulePatch, request: Request, p: Principal = Depends(_RULE_PERMS)):
    before = await get_or_404(db.travel_allowance_rules, rule_id, "Allowance rule")
    changes = clean(body.model_dump(mode="json", exclude={"version"}))
    if changes.get("effective_to") and changes["effective_to"] < before["effective_from"]:
        raise BusinessRuleError("effective_to must be on/after effective_from", code="INVALID_DATES")
    doc = await update_versioned(db.travel_allowance_rules, rule_id, changes, p.user_id, body.version)
    await audit("travel.rule.update", "travel_allowance_rule", rule_id, actor_id=p.user_id, before=svc.plain(before),
                after=svc.plain(doc), ip=client_ip(request))
    return svc.plain(out(doc))


@router.get("/travel-allowance/estimate", summary="Estimate allowance from the rule effective on the departure date")
async def allowance_estimate(departure_date: dt.date, return_date: dt.date, destination: str | None = None, mode: str | None = None,
                             travel_type: str = "domestic", employee_id: str | None = None,
                             p: Principal = Depends(get_principal)):
    if return_date < departure_date:
        raise BusinessRuleError("return_date must be on/after departure_date", code="INVALID_DATES")
    eid = employee_id or p.employee_id
    if not eid:
        raise BusinessRuleError("employee_id is required", code="VALIDATION_ERROR")
    emp = await core.get_employee(eid)
    if eid != p.employee_id and not any(
            p.can_access(perm, employee_id=eid, department_id=emp.get("employment", {}).get("department_id"),
                         facility_id=emp.get("employment", {}).get("facility_id"))
            for perm in ("travel.approve", "travel.settle")):
        raise Forbidden("You cannot estimate for this employee", code="FORBIDDEN")
    return svc.plain(await svc.estimate(emp, destination=destination, mode=mode, travel_type=travel_type,
                                        departure=departure_date, return_=return_date))
