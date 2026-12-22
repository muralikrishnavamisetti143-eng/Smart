"""Bonus / incentive payments. A pending bonus is picked up by the first payroll run computed for its period (or a
later one): an earning line (label = bonus type, outside the regular TDS projection) plus a flat "Bonus tax"
deduction. Computing marks it paid with that run's id; recomputing / cancelling / excluding releases it again, so it
is never paid twice."""
from __future__ import annotations

import re
from decimal import ROUND_HALF_UP, Decimal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, NotFound
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.modules.payroll.common import PERIOD_RE, dec, emp_refs, employee_or_404, ensure_emp_access
from app.shared.audit import audit

router = APIRouter(tags=["Payroll — Bonus / incentive"])

BONUS_TYPES = ["Performance Bonus", "Festival Bonus", "Joining Bonus", "Retention Bonus", "Referral Bonus", "Sales Incentive", "Other"]
WRITE = ("payroll.structure.manage", "payroll.run.compute")
READ = (*WRITE, "payroll.view")

register_indexes("payroll_bonuses", [IndexModel([("employee_id", ASCENDING), ("status", ASCENDING), ("period", ASCENDING)]),
                                     IndexModel([("payroll_run_id", ASCENDING)]), IndexModel([("created_at", DESCENDING)])])


class BonusIn(BaseModel):
    employee_id: str
    bonus_type: str = Field(..., min_length=1, max_length=60)
    amount: Decimal = Field(..., gt=0, le=Decimal("100000000"))
    period: str = Field(..., pattern=PERIOD_RE.pattern, examples=["2026-11"])
    tax_enabled: bool = True
    tax_rate: Decimal = Field(Decimal("10"), ge=0, le=50)
    notes: str | None = Field(None, max_length=500)


class BonusPatch(BaseModel):
    employee_id: str | None = None
    bonus_type: str | None = Field(None, min_length=1, max_length=60)
    amount: Decimal | None = Field(None, gt=0, le=Decimal("100000000"))
    period: str | None = Field(None, pattern=PERIOD_RE.pattern)
    tax_enabled: bool | None = None
    tax_rate: Decimal | None = Field(None, ge=0, le=50)
    notes: str | None = Field(None, max_length=500)


def amounts(amount: Decimal, tax_enabled: bool, tax_rate: Decimal) -> tuple[Decimal, Decimal]:
    """(tax_amount, net_amount): tax rounded to the rupee."""
    tax = (dec(amount) * dec(tax_rate) / 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP) if tax_enabled else Decimal("0")
    return tax, dec(amount) - tax


def _n(v) -> float | int:
    d = dec(v)
    return int(d) if d == d.to_integral_value() else float(d.quantize(Decimal("0.01")))


def _perm(p: Principal, perms: tuple[str, ...]) -> str:
    return next(x for x in perms if p.has(x))


async def _present(docs: list[dict]) -> list[dict]:
    refs = await emp_refs([d["employee_id"] for d in docs])
    return [{"id": d["_id"], "employee_id": d["employee_id"], "employee_name": (refs.get(d["employee_id"]) or {}).get("name"),
             "employee_code": (refs.get(d["employee_id"]) or {}).get("employee_code"), "bonus_type": d["bonus_type"],
             "amount": _n(d["amount"]), "period": d["period"], "tax_enabled": d["tax_enabled"], "tax_rate": _n(d["tax_rate"]),
             "tax_amount": _n(d["tax_amount"]), "net_amount": _n(d["net_amount"]), "notes": d.get("notes"),
             "status": d["status"], "payroll_run_id": d.get("payroll_run_id"), "created_at": d.get("created_at")} for d in docs]


async def _bonus_or_404(bonus_id: str) -> dict:
    b = await db.payroll_bonuses.find_one({"_id": bonus_id})
    if not b:
        raise NotFound("Bonus not found", code="NOT_FOUND")
    return b


async def _check_emp(p: Principal, employee_id: str) -> None:
    emp = await employee_or_404(employee_id)
    await ensure_emp_access(p, _perm(p, WRITE), emp)


@router.get("/payroll/bonus-types")
async def bonus_types(_: Principal = Depends(require(*READ, any_of=True))):
    return BONUS_TYPES


@router.get("/payroll/bonuses", summary="Bonus / incentive entries")
async def list_bonuses(employee_id: str | None = None, period: str | None = None, status: str | None = None, q: str | None = None,
                       page: int = 1, page_size: int = 25, p: Principal = Depends(require(*READ, any_of=True))):
    filt: dict = {}
    if employee_id:
        filt["employee_id"] = employee_id
    if period:
        filt["period"] = period
    if status:
        filt["status"] = status
    perm = _perm(p, READ)
    scope = p.filter(perm, emp="_id", dept="employment.department_id", fac="employment.facility_id")
    emp_q: dict = dict(scope)
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        emp_q = {"$and": [scope, {"$or": [{"employee_code": rx}, {"identity.first_name": rx}, {"identity.last_name": rx}]}]} if scope else \
            {"$or": [{"employee_code": rx}, {"identity.first_name": rx}, {"identity.last_name": rx}]}
    if emp_q:
        ids = [e["_id"] for e in await db.employees.find(emp_q, {"_id": 1}).to_list(None)]
        filt["employee_id"] = {"$in": [employee_id] if employee_id in ids else []} if employee_id else {"$in": ids}
    page, page_size = max(page, 1), min(max(page_size, 1), 200)
    total = await db.payroll_bonuses.count_documents(filt)
    docs = await db.payroll_bonuses.find(filt).sort([("period", -1), ("created_at", -1)]).skip((page - 1) * page_size).to_list(page_size)
    return {"items": await _present(docs), "total": total, "page": page, "page_size": page_size}


@router.get("/payroll/bonuses/{bonus_id}")
async def get_bonus(bonus_id: str, p: Principal = Depends(require(*READ, any_of=True))):
    b = await _bonus_or_404(bonus_id)
    await ensure_emp_access(p, _perm(p, READ), await employee_or_404(b["employee_id"]))
    return (await _present([b]))[0]


@router.post("/payroll/bonuses", status_code=201, summary="Add a bonus / incentive (paid with that month's payroll)")
async def create_bonus(body: BonusIn, request: Request, p: Principal = Depends(require(*WRITE, any_of=True))):
    await _check_emp(p, body.employee_id)
    tax, net = amounts(body.amount, body.tax_enabled, body.tax_rate)
    doc = {"_id": new_id(), "employee_id": body.employee_id, "bonus_type": body.bonus_type.strip(), "amount": body.amount,
           "period": body.period, "tax_enabled": body.tax_enabled, "tax_rate": body.tax_rate, "tax_amount": tax, "net_amount": net,
           "notes": body.notes, "status": "pending", "payroll_run_id": None, "created_at": utcnow(), "created_by": p.user_id,
           "updated_at": utcnow(), "version": 1}
    await db.payroll_bonuses.insert_one(doc)
    await audit_bonus("payroll.bonus.create", doc, p, request)
    return (await _present([doc]))[0]


@router.patch("/payroll/bonuses/{bonus_id}", summary="Edit a bonus while it is pending")
async def patch_bonus(bonus_id: str, body: BonusPatch, request: Request, p: Principal = Depends(require(*WRITE, any_of=True))):
    cur = await _bonus_or_404(bonus_id)
    await _check_emp(p, cur["employee_id"])
    if cur["status"] != "pending":
        raise BusinessRuleError("This bonus has been paid through payroll and can no longer be changed", code="BONUS_PAID",
                                status_code=409)
    changes = body.model_dump(exclude_unset=True)
    changes = {k: v for k, v in changes.items() if v is not None or k == "notes"}
    if changes.get("employee_id") and changes["employee_id"] != cur["employee_id"]:
        await _check_emp(p, changes["employee_id"])
    if "bonus_type" in changes:
        changes["bonus_type"] = changes["bonus_type"].strip()
    new = {**cur, **changes}
    new["tax_amount"], new["net_amount"] = amounts(new["amount"], new["tax_enabled"], new["tax_rate"])
    upd = {k: new[k] for k in (*changes, "tax_amount", "net_amount")}
    res = await db.payroll_bonuses.update_one({"_id": bonus_id, "status": "pending"},
                                              {"$set": {**upd, "updated_at": utcnow(), "updated_by": p.user_id}, "$inc": {"version": 1}})
    if not res.matched_count:
        raise BusinessRuleError("This bonus has been paid through payroll and can no longer be changed", code="BONUS_PAID",
                                status_code=409)
    doc = await _bonus_or_404(bonus_id)
    await audit_bonus("payroll.bonus.update", doc, p, request, before=cur)
    return (await _present([doc]))[0]


@router.delete("/payroll/bonuses/{bonus_id}", summary="Delete a pending bonus")
async def delete_bonus(bonus_id: str, request: Request, p: Principal = Depends(require(*WRITE, any_of=True))):
    cur = await _bonus_or_404(bonus_id)
    await _check_emp(p, cur["employee_id"])
    res = await db.payroll_bonuses.delete_one({"_id": bonus_id, "status": "pending"})
    if not res.deleted_count:
        raise BusinessRuleError("This bonus has been paid through payroll and cannot be deleted", code="BONUS_PAID", status_code=409)
    await audit_bonus("payroll.bonus.delete", cur, p, request)
    return {"deleted": 1}


async def audit_bonus(action: str, doc: dict, p: Principal, request: Request, before: dict | None = None) -> None:
    keys = ("employee_id", "bonus_type", "amount", "period", "tax_enabled", "tax_rate", "tax_amount", "status")
    await audit(action, "payroll_bonus", doc["_id"], actor_id=p.user_id, after={k: str(doc.get(k)) for k in keys},
                before={k: str(before.get(k)) for k in keys} if before else None, ip=client_ip(request))


# ---- payroll integration -------------------------------------------------------------------------------------
async def claim_for_run(run_id: str, employee_id: str, period: str, session=None) -> list[dict]:
    """Bonuses this run pays the employee: pending ones up to the period, plus those it already claimed (recompute).
    Marks them paid with the run id. Call release_run first on a recompute."""
    docs = await db.payroll_bonuses.find({"employee_id": employee_id, "period": {"$lte": period},
                                          "$or": [{"status": "pending"}, {"payroll_run_id": run_id}]},
                                         session=session).sort([("period", 1), ("created_at", 1)]).to_list(None)
    out_ = []
    for d in docs:
        res = await db.payroll_bonuses.update_one(
            {"_id": d["_id"], "$or": [{"status": "pending"}, {"payroll_run_id": run_id}]},
            {"$set": {"status": "paid", "payroll_run_id": run_id, "paid_period": period, "paid_at": utcnow()}}, session=session)
        if res.matched_count:
            out_.append({"id": d["_id"], "bonus_type": d["bonus_type"], "amount": dec(d["amount"]), "tax_amount": dec(d["tax_amount"])})
    return out_


async def release_run(run_id: str, employee_id: str | None = None, session=None) -> None:
    """Hand a run's bonuses back to 'pending' (recompute, cancel, employee excluded)."""
    filt: dict = {"payroll_run_id": run_id, "status": "paid"}
    if employee_id:
        filt["employee_id"] = employee_id
    await db.payroll_bonuses.update_many(filt, {"$set": {"status": "pending", "payroll_run_id": None, "paid_period": None,
                                                         "paid_at": None}}, session=session)
