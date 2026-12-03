"""Module 6 — Leave: types, policies, balances, ledger, adjustments, accrual / year-end runs, reports."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, outs, today_local, utcnow
from app.modules.core_hr.schemas import EMPLOYMENT_TYPES
from app.modules.core_hr.service import employee_brief, get_employee
from app.modules.leave import service as svc
from app.shared.audit import audit

router = APIRouter(prefix="/leave", tags=["Leave"])

DATE = r"^\d{4}-\d{2}-\d{2}$"


def scope_check(p: Principal, perm: str, emp: dict) -> None:
    p.ensure_access(perm, employee_id=emp["_id"], department_id=emp.get("employment", {}).get("department_id"),
                    facility_id=emp.get("employment", {}).get("facility_id"))


async def scoped_employee_ids(p: Principal, perm: str, department_id: str | None = None) -> list[str]:
    filt = p.filter(perm, emp="_id", dept="employment.department_id", fac="employment.facility_id")
    if department_id:
        filt = {"$and": [filt, {"employment.department_id": department_id}]} if filt else {"employment.department_id": department_id}
    filt = {"$and": [filt, {"lifecycle_state": {"$ne": "pre_boarding"}}]} if filt else {"lifecycle_state": {"$ne": "pre_boarding"}}
    return await db.employees.distinct("_id", filt)


# ---- leave types -------------------------------------------------------------------------------------
class LeaveTypeIn(BaseModel):
    code: str = Field(..., pattern=r"^[A-Z0-9_]{1,12}$")
    name: str = Field(..., min_length=2)
    paid: bool = True
    encashable: bool = False
    half_day_allowed: bool = True
    sensitive: bool = Field(False, description="Medical/sensitive: reason hidden from non-HR approvers per policy")
    is_comp_off: bool = False
    facility_scope: list[str] = Field(default_factory=list, description="Facilities where offered (empty = all)")
    description: str | None = None
    color: str | None = Field(None, max_length=20, description="UI colour token (display only)")


class LeaveTypePatch(BaseModel):
    name: str | None = None
    paid: bool | None = None
    encashable: bool | None = None
    half_day_allowed: bool | None = None
    sensitive: bool | None = None
    facility_scope: list[str] | None = None
    description: str | None = None
    color: str | None = Field(None, max_length=20)
    active: bool | None = None
    version: int | None = None


@router.get("/types", summary="Leave types (any authenticated user)")
async def list_types(include_inactive: bool = False, _: Principal = Depends(get_principal)):
    q = {} if include_inactive else {"active": True}
    return outs(await db.leave_types.find(q).sort("code", 1).to_list(None))


@router.post("/types", status_code=201)
async def create_type(body: LeaveTypeIn, request: Request, p: Principal = Depends(require("leave.policy.configure"))):
    if await db.leave_types.find_one({"code": body.code}):
        raise Conflict(f"Leave type {body.code} already exists", code="DUPLICATE_CODE")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "active": True}, p.user_id)
    await db.leave_types.insert_one(doc)
    await audit("leave.type.create", "leave_type", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/types/{type_id}")
async def update_type(type_id: str, body: LeaveTypePatch, request: Request, p: Principal = Depends(require("leave.policy.configure"))):
    before = await get_or_404(db.leave_types, type_id, "Leave type")
    changes = clean(body.model_dump(exclude={"version"}))
    doc = await update_versioned(db.leave_types, type_id, changes, p.user_id, body.version)
    await audit("leave.type.update", "leave_type", type_id, actor_id=p.user_id, before=before, after=changes, ip=client_ip(request))
    return out(doc)


@router.post("/types/seed-defaults", summary="Create the typical leave types + group policies if missing (placeholders)")
async def seed_default_types(request: Request, p: Principal = Depends(require("leave.policy.configure"))):
    created = []
    for t in svc.DEFAULT_TYPES:
        if await db.leave_types.find_one({"code": t["code"]}):
            continue
        tdoc = stamp_new({"_id": new_id(), **{k: v for k, v in t.items() if k != "policy"}, "is_comp_off": t.get("is_comp_off", False),
                          "facility_scope": [], "active": True}, p.user_id)
        await db.leave_types.insert_one(tdoc)
        pdoc = stamp_new({"_id": new_id(), "type_code": t["code"], "facility_id": None, "effective_from": "2000-01-01",
                          **svc.deep_merge(svc.POLICY_DEFAULTS, t["policy"]), "active": True,
                          "note": "Placeholder pending HR confirmation"}, p.user_id)
        await db.leave_policies.insert_one(pdoc)
        created.append(t["code"])
    await audit("leave.type.seed", "leave_type", None, actor_id=p.user_id, after={"created": created}, ip=client_ip(request))
    return {"created": created}


# ---- leave policies (effective-dated) -------------------------------------------------------------------
class AccrualIn(BaseModel):
    method: str = Field("none", pattern="^(monthly|annual|upfront|none)$")
    start: str = Field("doj", pattern="^(doj|confirmation)$")
    prorate: bool = True
    probation_gate: bool = False


class EncashmentIn(BaseModel):
    enabled: bool = False
    on_exit: bool = False
    on_year_end: bool = False
    max_days_exit: Decimal | None = Field(None, ge=0)
    max_days_year_end: Decimal | None = Field(None, ge=0)
    rate_basis: str = "basic_per_day"
    payroll_component: str | None = None


class EligibilityIn(BaseModel):
    grades: list[str] = Field(default_factory=list)
    employment_types: list[str] = Field(default_factory=list)
    genders: list[str] = Field(default_factory=list)
    min_tenure_days: int = Field(0, ge=0)
    exclude_probation: bool = False


class PolicyIn(BaseModel):
    type_code: str
    facility_id: str | None = Field(None, description="None = group-wide")
    effective_from: str = Field(..., pattern=DATE)
    entitlement: Decimal = Field(Decimal("0"), ge=0, description="Days per leave year")
    entitlement_overrides: dict[str, dict[str, Decimal]] = Field(default_factory=lambda: {"grade": {}, "employment_type": {}})
    accrual: AccrualIn = Field(default_factory=AccrualIn)
    carry_forward_cap: Decimal | None = Field(None, ge=0)
    lapse_excess: bool = True
    max_balance: Decimal | None = Field(None, ge=0)
    encashment: EncashmentIn = Field(default_factory=EncashmentIn)
    eligibility: EligibilityIn = Field(default_factory=EligibilityIn)
    min_notice_days: int = Field(0, ge=0)
    max_consecutive_days: Decimal | None = Field(None, gt=0)
    half_day_allowed: bool | None = None
    negative_balance_allowed: bool = False
    negative_limit: Decimal = Field(Decimal("0"), ge=0)
    docs_required_after_days: Decimal | None = Field(None, ge=0)
    count_holidays: bool | None = None
    count_weekly_offs: bool | None = None
    blackout_dates: list[dict[str, str]] = Field(default_factory=list)
    hide_reason_from_approvers: bool | None = None


async def _validate_policy(body: PolicyIn) -> None:
    t = await svc.get_type(body.type_code)
    errs = []
    ent = body.entitlement
    if body.carry_forward_cap is not None and body.max_balance is not None and body.carry_forward_cap > body.max_balance:
        errs.append("carry_forward_cap cannot exceed max_balance")
    if body.max_balance is not None and ent > body.max_balance and body.accrual.method in ("annual", "upfront"):
        errs.append("Annual entitlement exceeds max_balance")
    for g in body.eligibility.grades + list(body.entitlement_overrides.get("grade", {}).keys()):
        if not await db.grades.find_one({"_id": g}):
            errs.append(f"Unknown grade {g}")
    for et in body.eligibility.employment_types + list(body.entitlement_overrides.get("employment_type", {}).keys()):
        if et not in EMPLOYMENT_TYPES:
            errs.append(f"Unknown employment type {et}")
    if body.encashment.enabled:
        if not t.get("encashable"):
            errs.append("Leave type is not encashable")
        if not body.encashment.payroll_component:
            errs.append("An encashable policy must map to a payroll component")
    if body.facility_id and not await db.facilities.find_one({"_id": body.facility_id}):
        errs.append("Unknown facility")
    for b in body.blackout_dates:
        if not (b.get("from") and b.get("to") and b["from"] <= b["to"]):
            errs.append("blackout_dates entries need from <= to")
    if errs:
        raise BusinessRuleError("; ".join(errs), code="VALIDATION_ERROR", details=errs)


@router.get("/policies")
async def list_policies(type_code: str | None = None, facility_id: str | None = None, include_inactive: bool = False,
                        _: Principal = Depends(require("leave.policy.configure"))):
    q: dict[str, Any] = clean({"type_code": type_code, "facility_id": facility_id})
    if not include_inactive:
        q["active"] = True
    return outs(await db.leave_policies.find(q).sort([("type_code", 1), ("effective_from", -1)]).to_list(None))


@router.get("/policies/effective", summary="Resolved policy for an employee + type on a date")
async def effective(type_code: str, employee_id: str | None = None, on_date: str | None = None,
                    p: Principal = Depends(get_principal)):
    emp_id = employee_id or p.employee_id
    emp = await get_employee(emp_id or "")
    if emp_id != p.employee_id:
        scope_check(p, "leave.view", emp)
    return await svc.effective_policy(type_code, emp["employment"].get("facility_id"), on_date)


@router.post("/policies", status_code=201, summary="New effective-dated policy version (history is never edited)")
async def create_policy(body: PolicyIn, request: Request, p: Principal = Depends(require("leave.policy.configure"))):
    await _validate_policy(body)
    data = body.model_dump()
    prev = await db.leave_policies.find_one({"type_code": body.type_code, "facility_id": body.facility_id, "active": True},
                                            sort=[("version", -1), ("effective_from", -1)])
    doc = stamp_new({"_id": new_id(), **data, "active": True,
                     "version": ((prev or {}).get("version") or 0) + 1}, p.user_id)
    await db.leave_policies.insert_one(doc)
    await audit("leave.policy.create", "leave_policy", doc["_id"], actor_id=p.user_id, before=prev, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/policies/{policy_id}", summary="Edit a future-dated version, or deactivate (body: {active: false})")
async def patch_policy(policy_id: str, body: dict, request: Request, p: Principal = Depends(require("leave.policy.configure"))):
    before = await get_or_404(db.leave_policies, policy_id, "Leave policy")
    if set(body) - {"active"} and before["effective_from"] <= today_local().isoformat():
        raise BusinessRuleError("A policy already in effect cannot be edited; create a new version", code="POLICY_IN_EFFECT")
    merged = {**{k: before[k] for k in PolicyIn.model_fields if before.get(k) is not None},
              **{k: v for k, v in body.items() if k in PolicyIn.model_fields}}
    changes: dict = {}
    if set(body) - {"active"}:
        model = PolicyIn(**merged)
        await _validate_policy(model)
        changes.update(model.model_dump())
    if "active" in body:
        changes["active"] = bool(body["active"])
    doc = await db.leave_policies.find_one_and_update({"_id": policy_id}, {"$set": {**changes, "updated_at": utcnow(),
                                                                                    "updated_by": p.user_id}}, return_document=True)
    await audit("leave.policy.update", "leave_policy", policy_id, actor_id=p.user_id, before=before, after=changes, ip=client_ip(request))
    return out(doc)


# ---- balances & ledger -----------------------------------------------------------------------------------
async def enriched_balances(emp: dict) -> list[dict]:
    """balances_for + per-type policy context for the UI (entitlement, eligibility, half-day, negative limit)."""
    rows = await svc.balances_for(emp["_id"])
    types = await svc.types_map()
    fac = emp.get("employment", {}).get("facility_id")
    for r in rows:
        t = types.get(r["type_code"]) or {}
        pol = await svc.effective_policy(r["type_code"], fac)
        problem = svc.eligibility_problem(emp, pol)
        if not problem and t.get("facility_scope") and fac not in t["facility_scope"]:
            problem = "Not offered at this facility"
        r.update(entitlement=svc.entitlement_for(emp, pol), eligible=problem is None and bool(t.get("active", True)),
                 ineligible_reason=problem, color=t.get("color"), is_comp_off=bool(t.get("is_comp_off")),
                 half_day_allowed=t.get("half_day_allowed", True) if pol.get("half_day_allowed") is None else pol["half_day_allowed"],
                 allow_negative=bool(pol.get("negative_balance_allowed")), negative_limit=svc.to_dec(pol.get("negative_limit")))
    return rows


@router.get("/balances/me")
async def my_balances(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise Forbidden("No employee record", code="FORBIDDEN")
    return {"employee_id": p.employee_id, "balances": await enriched_balances(await get_employee(p.employee_id))}


@router.get("/balances/team", summary="Balances of employees in my scope")
async def team_balances(department_id: str | None = None, type_code: str | None = None,
                        p: Principal = Depends(require("leave.view"))):
    ids = await scoped_employee_ids(p, "leave.view", department_id)
    q: dict = {"employee_id": {"$in": ids}}
    if type_code:
        q["type_code"] = type_code
    rows = await db.leave_balances.find(q).to_list(None)
    names = await employee_brief(ids)
    grouped: dict[str, dict] = {i: {"employee_id": i, "employee": names.get(i), "balances": {}} for i in ids}
    for r in rows:
        grouped[r["employee_id"]]["balances"][r["type_code"]] = r["balance"]
    return list(grouped.values())


@router.get("/balances/{employee_id}")
async def employee_balances(employee_id: str, p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id)
    if employee_id != p.employee_id:
        scope_check(p, "leave.view", emp)
    return {"employee_id": employee_id, "balances": await enriched_balances(emp)}


async def user_names(user_ids: list[str]) -> dict[str, str]:
    """user id -> display name (linked employee's name, else the user's name / email)."""
    ids = [u for u in set(user_ids) if u]
    users = await db.users.find({"_id": {"$in": ids}}, {"employee_id": 1, "name": 1, "full_name": 1, "email": 1}).to_list(None)
    briefs = await employee_brief([u["employee_id"] for u in users if u.get("employee_id")])
    return {u["_id"]: (briefs.get(u.get("employee_id")) or {}).get("name") or u.get("full_name") or u.get("name")
            or u.get("email") or "System" for u in users}


@router.get("/ledger", summary="Ledger entries (self, or permitted scope)")
async def ledger(employee_id: str | None = None, type_code: str | None = None, params: PageParams = Depends(page_params),
                 p: Principal = Depends(get_principal)):
    emp_id = employee_id or p.employee_id
    emp = await get_employee(emp_id or "")
    if emp_id != p.employee_id:
        scope_check(p, "leave.view", emp)
    res = await paginate(db.leave_ledger, clean({"employee_id": emp_id, "type_code": type_code}), params, default_sort="-timestamp")
    names = await user_names([e.get("actor") for e in res["items"]])
    for e in res["items"]:
        e["actor_name"] = names.get(e.get("actor")) or ("System" if not e.get("actor") else None)
    return res


class AdjustIn(BaseModel):
    employee_id: str
    leave_type_code: str
    delta: Decimal = Field(..., description="Signed days (+ credit / - debit)")
    reason: str = Field(..., min_length=3)
    opening_balance: bool = Field(False, description="Migration opening balance (recorded as an adjust entry)")


@router.post("/balance-adjust", status_code=201, summary="HR balance correction (ledger entry, audited)")
async def balance_adjust(body: AdjustIn, request: Request, p: Principal = Depends(require("balance.adjust"))):
    emp = await get_employee(body.employee_id)
    scope_check(p, "balance.adjust", emp)
    if body.employee_id == p.employee_id:
        raise Forbidden("You cannot adjust your own balance", code="SELF_APPROVAL_FORBIDDEN")
    if body.delta == 0:
        raise BusinessRuleError("delta must be non-zero", code="VALIDATION_ERROR")
    await svc.get_type(body.leave_type_code)
    before = await svc.balance_of(body.employee_id, body.leave_type_code)
    entry = await svc.post_ledger(body.employee_id, body.leave_type_code, body.delta, "adjust", ref=None, ref_type="manual",
                                  actor=p.user_id, note=("Opening balance: " if body.opening_balance else "") + body.reason)
    after = await svc.balance_of(body.employee_id, body.leave_type_code)
    await audit("leave.balance.adjust", "leave_balance", f"{body.employee_id}:{body.leave_type_code}", actor_id=p.user_id,
                before={"balance": before}, after={"balance": after, "delta": body.delta, "reason": body.reason,
                                                   "ledger_id": entry["_id"]}, ip=client_ip(request))
    return {"entry": out(entry), "balance_before": before, "balance_after": after}


@router.post("/balances/rebuild", summary="Rebuild the balance cache from the ledger (all, or one employee)")
async def rebuild(request: Request, employee_id: str | None = None, p: Principal = Depends(require("balance.adjust"))):
    n = await svc.rebuild_balances(employee_id)
    await audit("leave.balance.rebuild", "leave_balance", employee_id, actor_id=p.user_id, after={"pairs": n}, ip=client_ip(request))
    return {"rebuilt": n}


# ---- accrual / year-end ------------------------------------------------------------------------------------
class AccrualRunIn(BaseModel):
    period: str = Field(..., pattern=r"^\d{4}-\d{2}$")


class YearEndIn(BaseModel):
    year: int = Field(..., ge=2000, le=2100)


@router.post("/accruals/run", summary="Run monthly accrual for a period (idempotent)")
async def run_accrual(body: AccrualRunIn, p: Principal = Depends(require("leave.policy.configure"))):
    return await svc.run_accrual(body.period, actor=p.user_id)


@router.get("/accruals")
async def list_runs(_: Principal = Depends(require("leave.policy.configure"))):
    return outs(await db.accrual_runs.find({}).sort("started_at", -1).to_list(200))


@router.post("/year-end/run", summary="Year-end carry-forward (capped) + lapse + year-end encashment proposals (idempotent)")
async def run_year_end(body: YearEndIn, p: Principal = Depends(require("leave.policy.configure"))):
    if body.year >= today_local().year and today_local() < dt.date(body.year, 12, 31):
        raise BusinessRuleError("Year-end can run only on/after 31 December of that year", code="PERIOD_NOT_ENDED")
    return await svc.run_year_end(body.year, actor=p.user_id)


@router.get("/corrections", summary="Locked-period corrections queued for the next payroll cycle")
async def corrections(status: str | None = None, params: PageParams = Depends(page_params),
                      _: Principal = Depends(require("balance.adjust"))):
    return await paginate(db.leave_corrections, clean({"status": status}), params)


# ---- reports -------------------------------------------------------------------------------------------------
@router.get("/reports/{key}", summary="balance | availed | liability | encashment | pending | comp-off | carry-forward")
async def reports(key: str, request: Request, date_from: str | None = None, date_to: str | None = None,
                  department_id: str | None = None, type_code: str | None = None, p: Principal = Depends(require("leave.view"))):
    ids = await scoped_employee_ids(p, "leave.view", department_id)
    names = await employee_brief(ids)
    year = today_local().year
    start = date_from or f"{year}-01-01"
    end = date_to or f"{year}-12-31"
    rows: list[dict]
    if key == "balance":
        q: dict = {"employee_id": {"$in": ids}, **clean({"type_code": type_code})}
        pend: dict[tuple, Decimal] = {}
        for r in await db.leave_requests.find({"employee_id": {"$in": ids}, "status": "pending", "unpaid": False,
                                               **clean({"leave_type_code": type_code})}, {"employee_id": 1, "leave_type_code": 1, "days": 1}).to_list(None):
            k = (r["employee_id"], r["leave_type_code"])
            pend[k] = pend.get(k, svc.ZERO) + svc.to_dec(r["days"])
        rows = [{"employee_id": b["employee_id"], "employee": names.get(b["employee_id"]), "type_code": b["type_code"],
                 "balance": b["balance"], "by_reason": b.get("by_reason", {}),
                 "pending": pend.get((b["employee_id"], b["type_code"]), svc.ZERO)}
                for b in await db.leave_balances.find(q).to_list(None)]
    elif key == "availed":
        q = {"employee_id": {"$in": ids}, "status": "approved", "from_date": {"$lte": end}, "to_date": {"$gte": start},
             **clean({"leave_type_code": type_code})}
        agg: dict[tuple, dict] = {}
        for r in await db.leave_requests.find(q).to_list(None):
            k = (r["employee_id"], r["leave_type_code"])
            a = agg.setdefault(k, {"employee_id": k[0], "employee": names.get(k[0]), "type_code": k[1], "days": svc.ZERO,
                                   "requests": 0, "unpaid_days": svc.ZERO})
            a["days"] += svc.to_dec(r["days"])
            a["requests"] += 1
            if r.get("unpaid"):
                a["unpaid_days"] += svc.to_dec(r["days"])
        rows = list(agg.values())
    elif key == "liability":
        types = await svc.types_map()
        rows = []
        for b in await db.leave_balances.find({"employee_id": {"$in": ids}, **clean({"type_code": type_code})}).to_list(None):
            t = types.get(b["type_code"]) or {}
            if not t.get("encashable") or svc.to_dec(b["balance"]) <= 0:
                continue
            emp = await db.employees.find_one({"_id": b["employee_id"]}, {"employment.facility_id": 1})
            pol = await svc.effective_policy(b["type_code"], (emp or {}).get("employment", {}).get("facility_id"))
            rows.append({"employee_id": b["employee_id"], "employee": names.get(b["employee_id"]), "type_code": b["type_code"],
                         "days": svc.to_dec(b["balance"]), "rate_basis": (pol.get("encashment") or {}).get("rate_basis"),
                         "payroll_component": (pol.get("encashment") or {}).get("payroll_component"),
                         "value": None})  # money computed by Payroll (rate basis is a Payroll input) — Confirm
    elif key == "encashment":
        q = {"employee_id": {"$in": ids}, **clean({"leave_type_code": type_code})}
        rows = [{**out(e), "employee": names.get(e["employee_id"])} for e in await db.leave_encashments.find(q).to_list(None)]
    elif key == "pending":
        now = utcnow()
        rows = [{"id": r["_id"], "employee_id": r["employee_id"], "employee": names.get(r["employee_id"]),
                 "type_code": r["leave_type_code"], "from_date": r["from_date"], "to_date": r["to_date"], "days": r["days"],
                 "age_hours": round((now - r["created_at"]).total_seconds() / 3600, 1)}
                for r in await db.leave_requests.find({"employee_id": {"$in": ids}, "status": "pending"}).to_list(None)]
    elif key == "comp-off":
        rows = [{**out(c), "employee": names.get(c["employee_id"])}
                for c in await db.comp_offs.find({"employee_id": {"$in": ids}}).sort("work_date", -1).to_list(None)]
    elif key == "carry-forward":
        q = {"employee_id": {"$in": ids}, "reason": {"$in": ["carryforward", "lapse"]}, **clean({"type_code": type_code})}
        rows = [{**out(e), "employee": names.get(e["employee_id"])} for e in await db.leave_ledger.find(q).sort("timestamp", -1).to_list(5000)]
    else:
        raise BusinessRuleError("Unknown report", code="NOT_FOUND", status_code=404)
    await audit("leave.report.view", "leave_report", key, actor_id=p.user_id, meta={"rows": len(rows)}, ip=client_ip(request))
    return rows
