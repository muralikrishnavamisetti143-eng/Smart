"""Module 6 — Comp-off credits and leave encashment (year-end / exit).

Comp-off: requested for work on a holiday / weekly-off (verified against `attendance_daily`),
approved by `compoff.approve` (the manager may recommend), credited to the comp-off leave type
through the ledger, redeemed by applying that leave type, expired by a daily job.

Encashment: `leave_encashments` {employee_id, leave_type_code, days, source: year_end|exit,
status: pending|approved|rejected|paid, payroll_period, approved_by, rate_basis, payroll_component}.
Payroll reads approved records and marks them paid.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, parse_date, today_local, utcnow
from app.modules.core_hr.service import employee_brief, get_employee
from app.modules.leave import service as svc
from app.modules.leave.router import scope_check
from app.shared import calendar, policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish, subscribe
from app.shared.notifications import notify

router = APIRouter(prefix="/comp-offs", tags=["Leave — Comp-off"])
enc_router = APIRouter(prefix="/leave/encashments", tags=["Leave — Encashment"])


# ---- comp-off ------------------------------------------------------------------------------------------
class CompOffIn(BaseModel):
    employee_id: str | None = Field(None, description="On behalf (manager / HR); default self")
    work_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    days: Decimal | None = Field(None, description="0.5 or 1; default derived from worked minutes")
    reason: str | None = Field(None, max_length=500)


class CompOffDecisionIn(BaseModel):
    approve: bool
    comment: str | None = None


@router.get("", summary="Comp-off requests/credits (self, or scope)")
async def list_comp_offs(status: str | None = None, employee_id: str | None = None, mine: bool = False,
                         params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    if p.has("compoff.approve"):
        scope = p.filter("compoff.approve")
    elif p.has("leave.approve"):
        scope = p.filter("leave.approve")
    else:
        scope = {"employee_id": p.employee_id or "__none__"}
    filt: dict = clean({"employee_id": employee_id})
    if status:
        filt["status"] = {"$in": status.split(",")}
    if mine:
        filt["employee_id"] = p.employee_id or "__none__"
    res = await paginate(db.comp_offs, {"$and": [scope, filt]} if scope else filt, params, default_sort="-work_date")
    return await _with_employees(res)


async def _with_employees(res: dict) -> dict:
    names = await employee_brief([i["employee_id"] for i in res["items"]])
    for i in res["items"]:
        i["employee"] = names.get(i["employee_id"])
    return res


@router.post("", status_code=201, summary="Request comp-off for work on a holiday / weekly-off (verified vs attendance)")
async def request_comp_off(body: CompOffIn, request: Request, p: Principal = Depends(get_principal)):
    emp_id = body.employee_id or p.employee_id
    emp = await get_employee(emp_id or "")
    if emp_id != p.employee_id:
        if not p.has_any("compoff.approve", "leave.approve"):
            raise Forbidden("Cannot request comp-off for others", code="FORBIDDEN")
        scope_check(p, "compoff.approve" if p.has("compoff.approve") else "leave.approve", emp)
    if body.work_date > today_local().isoformat():
        raise BusinessRuleError("Comp-off can be requested only after the work is done", code="VALIDATION_ERROR")
    cfg = await policy.value("leave.compoff", employee=emp)
    type_code = cfg.get("type_code", "CO")
    t = await db.leave_types.find_one({"code": type_code, "active": True})
    if not t:
        raise BusinessRuleError(f"Comp-off leave type {type_code} is not configured", code="COMPOFF_TYPE_MISSING")
    expiry_days = int(cfg.get("expiry_days", 90))
    if (today_local() - parse_date(body.work_date)).days > expiry_days:
        raise BusinessRuleError("Work date is older than the comp-off window", code="NOT_ELIGIBLE")
    fac = emp["employment"].get("facility_id")
    holiday = await calendar.holiday_on(fac, body.work_date)
    if holiday and holiday.get("optional"):
        holiday = None
    weekly_off = await _was_weekly_off(emp, body.work_date)
    if not (holiday or weekly_off):
        raise BusinessRuleError("Comp-off is earned only for work on a holiday or weekly-off", code="NOT_ELIGIBLE")
    daily = await db.attendance_daily.find_one({"employee_id": emp["_id"], "work_date": body.work_date})
    worked = int((daily or {}).get("worked_minutes") or 0)
    if not daily or not (daily.get("first_in") or worked > 0):
        raise BusinessRuleError("No attendance recorded for that date", code="NOT_ELIGIBLE")
    if worked < int(cfg.get("min_worked_minutes", 240)):
        raise BusinessRuleError("Worked time is below the comp-off minimum", code="NOT_ELIGIBLE",
                                details={"worked_minutes": worked})
    derived = Decimal("1") if worked >= int(cfg.get("full_day_minutes", 420)) else Decimal("0.5")
    days = svc.to_dec(body.days) if body.days is not None else derived
    if days not in (Decimal("0.50"), Decimal("1.00")) or days > derived:
        raise BusinessRuleError(f"Comp-off days must be 0.5 or 1 and not exceed {derived}", code="VALIDATION_ERROR")
    if await db.comp_offs.find_one({"employee_id": emp["_id"], "work_date": body.work_date,
                                    "status": {"$nin": ["rejected"]}}):
        raise Conflict("Comp-off already requested for that date", code="DUPLICATE_COMPOFF")
    doc = {"_id": new_id(), "employee_id": emp["_id"], "department_id": emp["employment"].get("department_id"),
           "facility_id": fac, "type_code": type_code, "work_date": body.work_date, "earned_ref": (daily or {}).get("_id"),
           "earned_on": "holiday" if holiday else "weekly_off", "worked_minutes": worked, "days": days,
           "redeemed_days": svc.ZERO, "expiry": None, "status": "pending", "reason": body.reason,
           "requested_by": p.user_id, "recommended_by": None, "created_at": utcnow()}
    await db.comp_offs.insert_one(doc)
    await audit("compoff.request", "comp_off", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


async def _was_weekly_off(emp: dict, date: str) -> bool:
    """Roster 'off' on that date, or the policy weekly-off when the employee had no shift rostered."""
    a = await db.roster_assignments.find_one({"employee_id": emp["_id"], "date": date, "status": {"$in": ["assigned", "gap"]}},
                                             {"type": 1})
    if a is not None:
        return a.get("type") == "off"
    cfg = await policy.value("leave.general", employee=emp)
    return dt.date.fromisoformat(date).weekday() in cfg.get("weekly_offs", [6])


@router.post("/{co_id}/recommend", summary="Manager recommends a comp-off (does not credit)")
async def recommend(co_id: str, request: Request, p: Principal = Depends(require("leave.approve"))):
    co = await get_or_404(db.comp_offs, co_id, "Comp-off", {"status": "pending"})
    if co["employee_id"] == p.employee_id:
        raise Forbidden("You cannot recommend your own comp-off", code="SELF_APPROVAL_FORBIDDEN")
    p.ensure_access("leave.approve", employee_id=co["employee_id"], department_id=co.get("department_id"),
                    facility_id=co.get("facility_id"))
    await db.comp_offs.update_one({"_id": co_id}, {"$set": {"recommended_by": p.user_id, "recommended_at": utcnow()}})
    await audit("compoff.recommend", "comp_off", co_id, actor_id=p.user_id, ip=client_ip(request))
    return out(await db.comp_offs.find_one({"_id": co_id}))


@router.post("/{co_id}/decide", summary="Approve (credit) or reject a comp-off")
async def decide(co_id: str, body: CompOffDecisionIn, request: Request, p: Principal = Depends(require("compoff.approve"))):
    co = await get_or_404(db.comp_offs, co_id, "Comp-off", {"status": "pending"})
    if co["employee_id"] == p.employee_id:
        raise Forbidden("You cannot approve your own comp-off", code="SELF_APPROVAL_FORBIDDEN")
    p.ensure_access("compoff.approve", employee_id=co["employee_id"], department_id=co.get("department_id"),
                    facility_id=co.get("facility_id"))
    if not body.approve:
        if not body.comment:
            raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
        await db.comp_offs.update_one({"_id": co_id, "status": "pending"}, {"$set": {
            "status": "rejected", "decided_by": p.user_id, "decided_at": utcnow(), "comment": body.comment}})
        await audit("compoff.reject", "comp_off", co_id, actor_id=p.user_id, ip=client_ip(request))
        return out(await db.comp_offs.find_one({"_id": co_id}))
    emp = await get_employee(co["employee_id"])
    expiry_days = int((await policy.value("leave.compoff", employee=emp)).get("expiry_days", 90))
    expiry = (parse_date(co["work_date"]) + dt.timedelta(days=expiry_days)).isoformat()
    res = await db.comp_offs.update_one({"_id": co_id, "status": "pending"}, {"$set": {
        "status": "credited", "expiry": expiry, "decided_by": p.user_id, "decided_at": utcnow(), "comment": body.comment}})
    if res.modified_count == 0:
        raise BusinessRuleError("Comp-off is no longer pending", code="ALREADY_DECIDED")
    await svc.post_ledger(co["employee_id"], co["type_code"], svc.to_dec(co["days"]), "accrual", ref=co_id, ref_type="comp_off",
                          actor=p.user_id, idem_key=f"compoff:{co_id}", note=f"Comp-off for {co['work_date']}")
    await publish("compoff.earned", {"comp_off_id": co_id, "employee_id": co["employee_id"], "work_date": co["work_date"],
                                     "days": float(svc.to_dec(co["days"])), "expiry": expiry})
    await audit("compoff.approve", "comp_off", co_id, actor_id=p.user_id, after={"days": co["days"], "expiry": expiry},
                ip=client_ip(request))
    await notify("compoff.earned", employee_ids=[co["employee_id"]], title="Comp-off credited",
                 body=f"{co['days']} day(s) for {co['work_date']}, use by {expiry}", dedupe_key=f"co-{co_id}")
    return out(await db.comp_offs.find_one({"_id": co_id}))


# ---- encashment ---------------------------------------------------------------------------------------------
class EncashIn(BaseModel):
    employee_id: str | None = None
    leave_type_code: str
    days: Decimal = Field(..., gt=0)


class EncashDecisionIn(BaseModel):
    payroll_period: str | None = Field(None, pattern=r"^\d{4}-\d{2}$")
    comment: str | None = None


@enc_router.get("", summary="Encashment records (Payroll reads status=approved)")
async def list_encashments(status: str | None = None, source: str | None = None, payroll_period: str | None = None,
                           employee_id: str | None = None, params: PageParams = Depends(page_params),
                           p: Principal = Depends(get_principal)):
    if p.has("encashment.approve"):
        scope = p.filter("encashment.approve")
    elif p.has("leave.view") and p.scope_of("leave.view") != "self":
        scope = p.filter("leave.view")
    else:
        scope = {"employee_id": p.employee_id or "__none__"}
    filt = clean({"status": status, "source": source, "payroll_period": payroll_period, "employee_id": employee_id})
    return await _with_employees(await paginate(db.leave_encashments, {"$and": [scope, filt]} if scope else filt, params))


@enc_router.post("", status_code=201, summary="Request year-end encashment (self, or HR on behalf)")
async def request_encashment(body: EncashIn, _request: Request, p: Principal = Depends(get_principal)):
    emp_id = body.employee_id or p.employee_id
    emp = await get_employee(emp_id or "")
    if emp_id != p.employee_id:
        p.require("encashment.approve")
        scope_check(p, "encashment.approve", emp)
    t = await svc.get_type(body.leave_type_code)
    pol = await svc.effective_policy(t["code"], emp["employment"].get("facility_id"))
    enc = pol.get("encashment") or {}
    if not (t.get("encashable") and enc.get("enabled")):
        raise BusinessRuleError(f"{t['name']} is not encashable", code="NOT_ELIGIBLE")
    days = svc.to_dec(body.days)
    if enc.get("max_days_year_end") is not None and days > svc.to_dec(enc["max_days_year_end"]):
        raise BusinessRuleError(f"Maximum {enc['max_days_year_end']} day(s) can be encashed", code="NOT_ELIGIBLE")
    available = await svc.balance_of(emp["_id"], t["code"]) - await svc.pending_days(emp["_id"], t["code"]) \
        - await svc.pending_encash_days(emp["_id"], t["code"])
    if days > available:
        raise BusinessRuleError("Insufficient balance to encash", code="INSUFFICIENT_BALANCE",
                                details={"available": float(available), "requested": float(days)})
    doc = await svc.create_encashment(emp, t["code"], days, "year_end", pol, actor=p.user_id, requested_by=p.user_id)
    return out(doc)


@enc_router.post("/{enc_id}/approve", summary="Approve encashment: ledger debit + leave.encashed (Payroll pays)")
async def approve_encashment(enc_id: str, body: EncashDecisionIn, p: Principal = Depends(require("encashment.approve"))):
    enc = await get_or_404(db.leave_encashments, enc_id, "Encashment")
    if enc["employee_id"] == p.employee_id:
        raise Forbidden("You cannot approve your own encashment", code="SELF_APPROVAL_FORBIDDEN")
    p.ensure_access("encashment.approve", employee_id=enc["employee_id"], department_id=enc.get("department_id"),
                    facility_id=enc.get("facility_id"))
    if enc["status"] != "pending":
        raise BusinessRuleError(f"Encashment is {enc['status']}", code="ALREADY_DECIDED")
    return out(await svc.approve_encashment(enc, p.user_id, body.payroll_period))


@enc_router.post("/{enc_id}/reject")
async def reject_encashment(enc_id: str, body: EncashDecisionIn, request: Request, p: Principal = Depends(require("encashment.approve"))):
    enc = await get_or_404(db.leave_encashments, enc_id, "Encashment", {"status": "pending"})
    if enc["employee_id"] == p.employee_id:
        raise Forbidden("You cannot decide your own encashment", code="SELF_APPROVAL_FORBIDDEN")
    if not body.comment:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    await db.leave_encashments.update_one({"_id": enc_id, "status": "pending"}, {"$set": {
        "status": "rejected", "decided_by": p.user_id, "decided_at": utcnow(), "comment": body.comment}})
    await audit("leave.encashment.reject", "leave_encashment", enc_id, actor_id=p.user_id, ip=client_ip(request))
    return out(await db.leave_encashments.find_one({"_id": enc_id}))


# ---- event consumers ----------------------------------------------------------------------------------------
@subscribe("employee.separated")
async def _on_separated(evt: dict) -> None:
    """Exit encashment (idempotent via dedupe_key) + withdraw pending leave after the separation date."""
    eff = evt.get("effective_date") or today_local().isoformat()
    created = await svc.create_exit_encashments(evt["employee_id"], eff)
    async for r in db.leave_requests.find({"employee_id": evt["employee_id"], "status": "pending", "from_date": {"$gt": eff}}):
        await db.leave_requests.update_one({"_id": r["_id"], "status": "pending"}, {"$set": {
            "status": "cancelled", "cancel_reason": "employee separated", "cancelled_at": utcnow()}})
        await wf.cancel_for_record("leave.approval", r["_id"], None, "employee separated")
    if created:
        hr = await wf.users_with_role("hr_manager")
        names = await employee_brief([evt["employee_id"]])
        await notify("leave.exit_encashment", user_ids=hr, channels=("in_app", "email"),
                     title="Exit leave encashment awaiting approval",
                     body=f"{(names.get(evt['employee_id']) or {}).get('name')}: "
                          + ", ".join(f"{c['leave_type_code']} {c['days']}" for c in created),
                     dedupe_key=f"exit-enc-{evt['employee_id']}-{eff}")
