"""Loans & salary advances: request / create -> approve (checker != maker) -> EMI schedule -> recovery in
payroll (on run lock) -> close; pause / resume / foreclose.  Outstanding = total repayable (principal + interest)."""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden, NotFound
from app.core.rbac import Principal
from app.core.utils import clean, new_id, utcnow
from app.modules.payroll.common import (HUNDRED, ZERO, audit_history, check_period, dec, emp_ids_matching, emp_refs,
                                        emp_scope_fields, employee_or_404, ensure_emp_access, jsonable, o, periods_between, user_refs)
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(tags=["Payroll — Loans & advances"])
Q = Decimal("0.01")


class LoanIn(BaseModel):
    employee_id: str
    type: Literal["loan", "advance"] = "loan"
    principal: Decimal = Field(..., gt=0)
    interest_rate: Decimal = Field(Decimal("0"), ge=0, description="Annual % (reducing balance)")
    tenure_months: int = Field(..., ge=1, le=120)
    start_period: str
    purpose: str | None = None


class LoanRequestIn(BaseModel):
    type: Literal["loan", "advance"] = "loan"
    principal: Decimal = Field(..., gt=0)
    tenure_months: int = Field(..., ge=1, le=120)
    start_period: str
    purpose: str = Field(..., min_length=3)


class DecideIn(BaseModel):
    approve: bool = True
    reason: str | None = None
    interest_rate: Decimal | None = Field(None, ge=0)


class ForecloseIn(BaseModel):
    amount: Decimal | None = Field(None, gt=0, description="Settlement received; defaults to the outstanding")
    reference: str | None = None
    reason: str = Field(..., min_length=3)


def schedule_for(principal: Decimal, annual_rate: Decimal, months: int, start_period: str) -> tuple[Decimal, list[dict], Decimal]:
    r = annual_rate / HUNDRED / 12
    if r == 0:
        emi = (principal / months).quantize(Q, rounding=ROUND_HALF_UP)
    else:
        f = (1 + r) ** months
        emi = (principal * r * f / (f - 1)).quantize(Q, rounding=ROUND_HALF_UP)
    sched, bal, total = [], principal, ZERO
    y, m = map(int, start_period.split("-"))
    end_idx = y * 12 + (m - 1) + months - 1
    last = periods_between(start_period, f"{end_idx // 12}-{end_idx % 12 + 1:02d}")
    for i, per in enumerate(last):
        interest = (bal * r).quantize(Q, rounding=ROUND_HALF_UP)
        pay = emi if i < months - 1 else (bal + interest)
        prin = pay - interest
        bal = bal - prin
        total += pay
        sched.append({"period": per, "emi": pay.quantize(Q), "principal": prin.quantize(Q), "interest": interest,
                      "balance": max(ZERO, bal).quantize(Q)})
    return emi, sched, total.quantize(Q)


def _activate_fields(loan: dict, rate: Decimal) -> dict:
    emi, sched, total = schedule_for(dec(loan["principal"]), rate, int(loan["tenure_months"]), loan["start_period"])
    return {"interest_rate": rate, "emi": emi, "schedule": sched, "total_repayable": total, "outstanding": total, "status": "active"}


def loan_no(loan: dict) -> str:
    return f"LN-{loan['created_at']:%Y}-{loan['_id'][-5:].upper()}" if loan.get("created_at") else f"LN-{loan['_id'][-5:].upper()}"


async def present_loans(loans: list[dict], *, history: bool = False) -> list[dict]:
    refs = await emp_refs([ln["employee_id"] for ln in loans])
    users = await user_refs([ln.get(k) for ln in loans for k in ("requested_by", "approved_by", "rejected_by")])
    run_ids = {r.get("run_id") for ln in loans for r in ln.get("recoveries") or []}
    runs = {r["_id"]: r for r in await db.payroll_runs.find({"_id": {"$in": list(run_ids)}}, {"period": 1, "facility_id": 1, "run_type": 1}).to_list(None)}
    out_ = []
    for ln in loans:
        rec = {r["period"]: r for r in ln.get("recoveries") or []}
        sched = []
        for i, row in enumerate(ln.get("schedule") or [], start=1):
            r = rec.get(row["period"])
            st = "recovered" if r else "waived" if ln["status"] == "foreclosed" else "paused" if ln["status"] == "paused" else "due"
            run = runs.get((r or {}).get("run_id"))
            sched.append({**row, "no": i, "status": st, "run_no": f"PR-{run['period']}" if run else None})
        d = {**o({k: v for k, v in ln.items() if k != "schedule"}), "schedule": jsonable(sched), "loan_no": loan_no(ln),
             "employee": refs.get(ln["employee_id"]), "recovered": jsonable(sum((dec(r.get("amount")) for r in ln.get("recoveries") or []), ZERO)),
             "requested_by_ref": users.get(ln.get("requested_by")), "approved_by_ref": users.get(ln.get("approved_by"))}
        if history:
            d["history"] = jsonable(await audit_history([ln["_id"]]))
        out_.append(d)
    return out_


@router.get("/payroll/loans")
async def list_loans(employee_id: str | None = None, status: str | None = None, q: str | None = None,
                     p: Principal = Depends(require("loan.manage", "payroll.run.approve", any_of=True))):
    perm = "loan.manage" if p.has("loan.manage") else "payroll.run.approve"
    filt = {**clean({"employee_id": employee_id}), **p.filter(perm)}
    if status:
        filt["status"] = {"$in": status.split(",")}
    ids = await emp_ids_matching(q)
    if ids is not None:
        filt = {"$and": [filt, {"employee_id": {"$in": ids}}]}
    return await present_loans(await db.loans.find(filt).sort("created_at", -1).to_list(500), history=True)


@router.get("/payroll/loans/me")
async def my_loans(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        return []
    return await present_loans(await db.loans.find({"employee_id": p.employee_id}).sort("created_at", -1).to_list(100))


@router.get("/payroll/loans/{loan_id}")
async def get_loan(loan_id: str, p: Principal = Depends(get_principal)):
    loan = await get_or_404(db.loans, loan_id, "Loan")
    if loan["employee_id"] != p.employee_id:
        p.ensure_access("loan.manage", employee_id=loan["employee_id"], department_id=loan.get("department_id"),
                        facility_id=loan.get("facility_id"))
    return (await present_loans([loan], history=True))[0]


@router.post("/payroll/loans", status_code=201, summary="Maker records a loan/advance (pending checker approval)")
async def create_loan(body: LoanIn, request: Request, p: Principal = Depends(require("loan.manage"))):
    emp = await employee_or_404(body.employee_id)
    await ensure_emp_access(p, "loan.manage", emp)
    check_period(body.start_period)
    loan = {"_id": new_id(), "employee_id": body.employee_id, **emp_scope_fields(emp), "type": body.type,
            "principal": body.principal, "interest_rate": body.interest_rate, "tenure_months": body.tenure_months,
            "start_period": body.start_period, "purpose": body.purpose, "status": "pending_approval", "emi": None,
            "outstanding": ZERO, "schedule": [], "recoveries": [], "deferrals": [], "requested_by": p.user_id,
            "created_at": utcnow(), "updated_at": utcnow()}
    await db.loans.insert_one(loan)
    await audit("loan.create", "loan", loan["_id"], actor_id=p.user_id, after={"employee_id": body.employee_id,
                                                                               "principal": str(body.principal)}, ip=client_ip(request))
    return (await present_loans([loan], history=True))[0]


@router.post("/payroll/loans/request", status_code=201, summary="Employee requests a loan/advance")
async def request_loan(body: LoanRequestIn, request: Request, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile", code="NOT_FOUND")
    emp = await employee_or_404(p.employee_id)
    check_period(body.start_period)
    loan = {"_id": new_id(), "employee_id": p.employee_id, **emp_scope_fields(emp), "type": body.type, "principal": body.principal,
            "interest_rate": ZERO, "tenure_months": body.tenure_months, "start_period": body.start_period, "purpose": body.purpose,
            "status": "pending_approval", "emi": None, "outstanding": ZERO, "schedule": [], "recoveries": [], "deferrals": [],
            "requested_by": p.user_id, "self_requested": True, "created_at": utcnow(), "updated_at": utcnow()}
    await db.loans.insert_one(loan)
    await audit("loan.request", "loan", loan["_id"], actor_id=p.user_id, after={"principal": str(body.principal)}, ip=client_ip(request))
    return o(loan)


@router.post("/payroll/loans/{loan_id}/decide", summary="Checker approves (activates EMI schedule) or rejects")
async def decide_loan(loan_id: str, body: DecideIn, request: Request,
                      p: Principal = Depends(require("loan.manage", "payroll.run.approve", any_of=True))):
    loan = await get_or_404(db.loans, loan_id, "Loan")
    perm = "loan.manage" if p.has("loan.manage") else "payroll.run.approve"
    p.ensure_access(perm, employee_id=loan["employee_id"], department_id=loan.get("department_id"), facility_id=loan.get("facility_id"))
    if loan["status"] != "pending_approval":
        raise BusinessRuleError(f"Loan is {loan['status']}", code="INVALID_STATE")
    if p.user_id == loan["requested_by"] or p.employee_id == loan["employee_id"]:
        raise Forbidden("Requester / borrower cannot approve the loan", code="SELF_APPROVAL_FORBIDDEN")
    if body.approve:
        changes = _activate_fields(loan, body.interest_rate if body.interest_rate is not None else dec(loan["interest_rate"]))
        changes.update(approved_by=p.user_id, approved_at=utcnow())
    else:
        if not body.reason:
            raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
        changes = {"status": "rejected", "rejected_by": p.user_id, "reason": body.reason}
    await db.loans.update_one({"_id": loan_id}, {"$set": {**changes, "updated_at": utcnow()}})
    await audit("loan.approve" if body.approve else "loan.reject", "loan", loan_id, actor_id=p.user_id,
                after={"status": changes["status"]}, ip=client_ip(request))
    await notify("loan.decided", employee_ids=[loan["employee_id"]], title=f"Your {loan['type']} was {changes['status']}",
                 dedupe_key=f"loan-{loan_id}-{changes['status']}")
    return (await present_loans([await db.loans.find_one({"_id": loan_id})], history=True))[0]


class ReviseIn(BaseModel):
    tenure_months: int = Field(..., ge=1, le=120, description="Remaining instalments")
    reason: str | None = None


@router.post("/payroll/loans/{loan_id}/revise", summary="Re-spread the outstanding principal over N instalments from the next open period")
async def revise_loan(loan_id: str, body: ReviseIn, request: Request, p: Principal = Depends(require("loan.manage"))):
    loan = await get_or_404(db.loans, loan_id, "Loan")
    p.ensure_access("loan.manage", employee_id=loan["employee_id"], department_id=loan.get("department_id"), facility_id=loan.get("facility_id"))
    if loan["status"] not in ("pending_approval", "active", "paused"):
        raise BusinessRuleError(f"Cannot revise a {loan['status']} loan", code="INVALID_STATE")
    if loan["status"] == "pending_approval":
        changes = {"tenure_months": body.tenure_months}
    else:
        recovered = {r["period"] for r in loan.get("recoveries") or []}
        kept = [row for row in loan.get("schedule") or [] if row["period"] in recovered]
        remaining_principal = dec(kept[-1]["balance"]) if kept else dec(loan["principal"])
        last = max(recovered) if recovered else None
        if last:
            y, m = map(int, last.split("-"))
            nxt = f"{y + (m == 12)}-{m % 12 + 1:02d}"
        else:
            nxt = loan["start_period"]
        _, sched, total = schedule_for(remaining_principal, dec(loan["interest_rate"]), body.tenure_months, nxt)
        changes = {"schedule": kept + sched, "emi": sched[0]["emi"] if sched else ZERO, "outstanding": total,
                   "tenure_months": len(kept) + body.tenure_months}
    await db.loans.update_one({"_id": loan_id}, {"$set": {**changes, "updated_at": utcnow()}})
    await audit("loan.revise", "loan", loan_id, actor_id=p.user_id, before={"tenure_months": loan.get("tenure_months")},
                after={"tenure_months": changes["tenure_months"], "reason": body.reason}, ip=client_ip(request))
    return (await present_loans([await db.loans.find_one({"_id": loan_id})], history=True))[0]


async def _transition(loan_id: str, p: Principal, frm: tuple[str, ...], to: str, ip: str | None, extra: dict | None = None) -> dict:
    loan = await get_or_404(db.loans, loan_id, "Loan")
    p.ensure_access("loan.manage", employee_id=loan["employee_id"], department_id=loan.get("department_id"), facility_id=loan.get("facility_id"))
    if loan["status"] not in frm:
        raise BusinessRuleError(f"Cannot move a {loan['status']} loan to {to}", code="INVALID_STATE")
    await db.loans.update_one({"_id": loan_id}, {"$set": {"status": to, "updated_at": utcnow(), **(extra or {})}})
    await audit(f"loan.{to}", "loan", loan_id, actor_id=p.user_id, before={"status": loan["status"]}, after={"status": to, **(extra or {})}, ip=ip)
    return await db.loans.find_one({"_id": loan_id})


class ReasonIn(BaseModel):
    reason: str | None = None


@router.post("/payroll/loans/{loan_id}/pause")
async def pause_loan(loan_id: str, request: Request, body: ReasonIn | None = None, p: Principal = Depends(require("loan.manage"))):
    doc = await _transition(loan_id, p, ("active",), "paused", client_ip(request), {"pause_reason": (body or ReasonIn()).reason})
    return (await present_loans([doc], history=True))[0]


@router.post("/payroll/loans/{loan_id}/resume")
async def resume_loan(loan_id: str, request: Request, p: Principal = Depends(require("loan.manage"))):
    return (await present_loans([await _transition(loan_id, p, ("paused",), "active", client_ip(request))], history=True))[0]


@router.post("/payroll/loans/{loan_id}/foreclose", summary="One-time settlement outside payroll")
@router.post("/loans/{loan_id}/foreclose", summary="(spec path) Foreclose a loan", include_in_schema=False)
async def foreclose_loan(loan_id: str, body: ForecloseIn, request: Request, p: Principal = Depends(require("loan.manage"))):
    loan = await get_or_404(db.loans, loan_id, "Loan")
    amount = body.amount if body.amount is not None else dec(loan["outstanding"])
    if amount < dec(loan["outstanding"]):
        raise BusinessRuleError("Settlement is less than the outstanding amount", code="VALIDATION_ERROR",
                                details={"outstanding": str(loan["outstanding"])})
    res = await _transition(loan_id, p, ("active", "paused"), "foreclosed", client_ip(request),
                            {"outstanding": ZERO, "foreclosure": {"amount": amount, "reference": body.reference,
                                                                   "reason": body.reason, "by": p.user_id, "at": utcnow()}})
    await publish("loan.foreclosed", {"loan_id": loan_id, "employee_id": loan["employee_id"], "amount": str(amount)})
    return (await present_loans([res], history=True))[0]
