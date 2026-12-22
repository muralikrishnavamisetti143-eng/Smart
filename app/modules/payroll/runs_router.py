"""Payroll run, payslip self-service, tax statement and report endpoints."""
from __future__ import annotations

from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import clean
from app.modules.core_hr.service import employee_brief
from app.modules.payroll import runs as svc
from app.modules.payroll.common import (ZERO, audit_history, check_period, dec, emp_refs, fy_of, jsonable, o, period_bounds, user_refs)
from app.shared import files, idempotency, policy
from app.shared.audit import audit

router = APIRouter(tags=["Payroll — Runs"])
ANY_RUN_VIEW = ("payroll.view", "payroll.run.compute", "payroll.run.approve", "payroll.disburse")


class RunIn(BaseModel):
    period: str = Field(..., examples=["2026-11"])
    facility_id: str | None = Field(None, description="null = group-wide run")
    run_type: Literal["regular", "supplementary", "fnf"] = "regular"
    label: str | None = Field(None, description="Distinguishes several supplementary runs in one period")
    employee_ids: list[str] | None = None
    batch_id: str | None = Field(None, description="Pay everyone in this payroll batch")
    jurisdiction: str | None = Field(None, description="Statutory jurisdiction (state); defaults to the facility's state")
    notes: str | None = None


class AdjustmentIn(BaseModel):
    employee_id: str
    type: Literal["earning", "deduction"]
    label: str = Field(..., min_length=2, max_length=80)
    amount: Decimal = Field(..., gt=0)
    taxable: bool | None = None
    reason: str = Field(..., min_length=3)


class ExcludeIn(BaseModel):
    employee_id: str
    reason: str = Field(..., min_length=3)


class DecisionIn(BaseModel):
    comment: str | None = None


class ReturnIn(BaseModel):
    reason: str = Field(..., min_length=3)


class DisburseIn(BaseModel):
    utr_ref: str = Field(..., min_length=4, max_length=64)
    reference: str | None = None
    paid_on: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")


def _run_out(run: dict) -> dict:
    d = o(run)
    d.pop("active_key", None)
    d["exception_count"] = len(run.get("exceptions") or [])
    d.pop("exceptions", None)
    d.pop("input_exceptions", None)
    return d


MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
STAT_TOTALS = {"PF_EE": "pf_employee", "PF_ER": "pf_employer", "ESI_EE": "esi_employee", "ESI_ER": "esi_employer", "PT": "pt", "TDS": "tds"}


def period_label(period: str) -> str:
    return f"{MONTHS[int(period[5:7]) - 1]} {period[:4]}"


def run_no(run: dict, fac_codes: dict[str, str]) -> str:
    base = f"PR-{run['period']}" + (f"-{run.get('batch_code') or 'BATCH'}" if run.get("batch_id") else
                                   f"-{fac_codes.get(run.get('facility_id'), 'FAC')}" if run.get("facility_id") else "")
    if run.get("run_type") == "supplementary":
        return f"{base}-COR-{run['_id'][-4:].upper()}"
    if run.get("run_type") == "fnf":
        return f"{base}-FNF-{run['_id'][-4:].upper()}"
    return base


def approval_hint(run: dict, p: Principal) -> tuple[bool, str | None]:
    """Server-side maker-checker hint: maker/computer = payroll.run.compute; checker = payroll.run.approve (Finance Approver)."""
    if run["status"] != "computed":
        return False, None
    if not p.has("payroll.run.approve"):
        return False, "Approval needs the Finance Approver role (payroll.run.approve); payroll officers prepare runs only."
    if run.get("wizard") and not run.get("submitted_at"):
        return False, "The payroll officer has not submitted this run yet."
    if p.user_id in svc.makers(run):
        return False, "Maker-checker: you created or computed this run — another Finance Approver must approve it."
    if run.get("blocking_exceptions"):
        return False, f"{run['blocking_exceptions']} blocking exception(s) must be fixed and the run recomputed."
    return True, None


async def present_runs(runs: list[dict], p: Principal, *, detail: bool = False) -> list[dict]:
    if not runs:
        return []
    ids = [r["_id"] for r in runs]
    names = await user_refs([r.get(k) for r in runs for k in ("maker_id", "computed_by", "checker_id", "locked_by", "disbursed_by")])
    facs = {f["_id"]: f for f in await db.facilities.find({}, {"name": 1, "code": 1}).to_list(None)}
    codes = {k: v.get("code") for k, v in facs.items()}
    bank = {}
    for b in await db.bank_files.find({"run_id": {"$in": ids}, "status": {"$ne": "superseded"}}).sort("generated_at", 1).to_list(None):
        bank[b["run_id"]] = b
    regs = {}
    for g in await db.statutory_registers.find({"run_id": {"$in": ids}}, {"run_id": 1, "generated_at": 1}).sort("generated_at", 1).to_list(None):
        regs.setdefault(g["run_id"], g["generated_at"])
    src_ids = [r["corrects_run_id"] for r in runs if r.get("corrects_run_id")]
    srcs = {s["_id"]: s for s in await db.payroll_runs.find({"_id": {"$in": src_ids}}, {"period": 1, "facility_id": 1, "run_type": 1}).to_list(None)}
    stat_totals: dict[str, dict] = {}
    if ids:  # list screens also show income tax / PF totals
        for row in await (await db.payroll_line_items.aggregate([
                {"$match": {"run_id": {"$in": ids}, "component_code": {"$in": list(STAT_TOTALS)}}},
                {"$group": {"_id": {"r": "$run_id", "c": "$component_code"}, "s": {"$sum": "$amount"}}}])).to_list(None):
            stat_totals.setdefault(row["_id"]["r"], {})[STAT_TOTALS[row["_id"]["c"]]] = dec(row["s"])
    out_ = []
    for r in runs:
        d = _run_out(r)
        exc = r.get("exceptions") or []
        can_approve, why = approval_hint(r, p)
        bf = bank.get(r["_id"])
        t = r.get("totals") or {}
        totals = None
        if t:
            totals = {"headcount": t.get("headcount", 0), "gross": t.get("gross"), "deductions": t.get("deductions"), "net": t.get("net"),
                      "employer_cost": dec(t.get("gross")) + dec(t.get("employer")), "employer": t.get("employer"),
                      "held_count": len(r.get("excluded") or []), "lop": t.get("lop", ZERO),
                      **dict.fromkeys(STAT_TOTALS.values(), ZERO), **stat_totals.get(r["_id"], {})}
        src = srcs.get(r.get("corrects_run_id"))
        d.update({
            "run_no": run_no(r, codes), "period_label": period_label(r["period"]),
            "facility_scope_name": (facs.get(r.get("facility_id")) or {}).get("name") or "All facilities",
            "people": {k: names.get(r.get(f)) for k, f in (("maker", "maker_id"), ("computed_by", "computed_by"), ("checker", "checker_id"),
                                                           ("locked_by", "locked_by"), ("disbursed_by", "disbursed_by"))},
            "is_maker": p.user_id in svc.makers(r), "can_approve": can_approve, "approve_block_reason": why,
            "exceptions_open": len(exc), "exceptions_blocking_open": sum(1 for x in exc if x.get("blocking")),
            "outputs": {"payslips_generated_at": r.get("payslips_generated_at"), "bank_file_generated_at": (bf or {}).get("generated_at"),
                        "registers_generated_at": regs.get(r["_id"]), "bank_excluded": len((bf or {}).get("blocked") or [])},
            "corrects_run_no": run_no(src, codes) if src else None, "totals_ui": jsonable(totals),
            "compute_error_message": (r.get("compute_error") or {}).get("message") if isinstance(r.get("compute_error"), dict) else r.get("compute_error"),
        })
        if detail:
            d["timeline"] = await audit_history([r["_id"]], names=None)
            d["adjustments"] = jsonable(r.get("adjustments") or [])
        out_.append(jsonable(d))
    return out_


async def _run_scoped(run_id: str, p: Principal, perm: str) -> dict:
    run = await svc.get_run(run_id)
    svc.run_access(p, perm, run)
    return run


def _first_perm(p: Principal, perms=ANY_RUN_VIEW) -> str:
    return next(x for x in perms if p.has(x))


# ---- runs ----------------------------------------------------------------------------------------
@router.post("/payroll/runs", status_code=201, summary="Create a run; freezes attendance/leave/roster/loan/claim inputs")
async def create_run(body: RunIn, request: Request, p: Principal = Depends(require("payroll.run.compute")),
                     idempotency_key: str | None = Header(None)):
    if cached := await idempotency.get_cached(idempotency_key, p.user_id, "payroll.runs.create"):
        return cached
    check_period(body.period)
    if body.facility_id and p.scope_of("payroll.run.compute") == "facility" and body.facility_id not in p.grant("payroll.run.compute").facility_ids:
        raise Forbidden("Facility is outside your payroll scope", code="FORBIDDEN")
    res = _run_out(await svc.create_run(body.model_dump(), p, client_ip(request)))
    await idempotency.store(idempotency_key, p.user_id, "payroll.runs.create", res)
    return res


@router.get("/payroll/runs")
async def list_runs(period: str | None = None, status: str | None = None, run_type: str | None = None,
                    facility_id: str | None = None, batch_id: str | None = None, q: str | None = None, params: PageParams = Depends(page_params),
                    p: Principal = Depends(require(*ANY_RUN_VIEW, any_of=True))):
    perm = _first_perm(p)
    filt = clean({"period": period, "run_type": run_type, "facility_id": facility_id, "batch_id": batch_id})
    if status:
        filt["status"] = {"$in": status.split(",")}
    if q:
        filt["period"] = {"$regex": q.strip().replace("PR-", "")[:7]}
    g = p.grant(perm)
    if g.scope != "all":
        filt["facility_id"] = {"$in": sorted(g.facility_ids)}
    total = await db.payroll_runs.count_documents(filt)
    docs = await db.payroll_runs.find(filt, {"input_exceptions": 0}).sort(params.sort_spec("-period,-created_at")) \
        .skip(params.skip).limit(params.page_size).to_list(params.page_size)
    return {"items": await present_runs(docs, p), "total": total, "page": params.page, "page_size": params.page_size}


@router.get("/payroll/runs/{run_id}")
async def get_run(run_id: str, p: Principal = Depends(require(*ANY_RUN_VIEW, any_of=True))):
    run = await _run_scoped(run_id, p, _first_perm(p))
    return (await present_runs([run], p, detail=True))[0]


def _scalar_inputs(inputs: dict) -> dict:
    keys = ("structure_code", "ctc_annual", "period_days", "payable_days", "lop_days", "present_days", "paid_leave_days", "holidays",
            "weekly_offs", "days_recorded", "ot_minutes", "night_minutes", "night_shifts", "oncall_shifts", "standby_days",
            "years_of_service", "proration", "employment_type")
    return {k: str(inputs.get(k)) for k in keys if inputs.get(k) not in (None, "")}


async def _bank_status(employee_ids: list[str]) -> dict[str, str]:
    res: dict[str, str] = {}
    async for b in db.employee_bank_details.find({"employee_id": {"$in": employee_ids}, "verification_status": {"$in": ["verified", "pending"]}},
                                                 {"employee_id": 1, "verification_status": 1, "active": 1}):
        if b["verification_status"] == "verified" and b.get("active"):
            res[b["employee_id"]] = "verified"
        else:
            res.setdefault(b["employee_id"], "pending_verification")
    return res


@router.get("/payroll/runs/{run_id}/register", summary="Paginated per-employee register (payable/LOP, gross/deductions/net, bank, flags)")
async def run_register(run_id: str, q: str | None = None, filter: Literal["exceptions", "held"] | None = None,
                       page: int = 1, page_size: int = 25,
                       p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", "payroll.disburse", "payroll.view", any_of=True))):
    run = await _run_scoped(run_id, p, _first_perm(p, ("payroll.run.compute", "payroll.run.approve", "payroll.disburse", "payroll.view")))
    rows = await db.payroll_run_employees.find({"run_id": run_id}, {"lines": 0}).to_list(None)
    held = {x["employee_id"]: x for x in run.get("excluded") or []}
    ids = [r["employee_id"] for r in rows] + list(held)
    refs, banks = await emp_refs(ids), await _bank_status(ids)
    exc_emps = {x.get("employee_id") for x in run.get("exceptions") or [] if x.get("employee_id")}
    prev = {}
    if run.get("corrects_run_id"):
        prev = {r["employee_id"]: r["net"] for r in await db.payroll_run_employees.find({"run_id": run["corrects_run_id"]}, {"employee_id": 1, "net": 1}).to_list(None)}
    items = [{"id": r["_id"], "employee": refs.get(r["employee_id"]), "payable_days": r.get("payable_days"), "lop_days": r.get("lop_days"),
              "gross": r["gross"], "deductions": r["deductions_total"], "net": r["net"],
              "previously_paid": prev.get(r["employee_id"]) if prev else None, "net_delta": r["net"] if prev else None,
              "bank_status": banks.get(r["employee_id"], "missing"), "held": False, "hold_reason": None,
              "has_exception": r["employee_id"] in exc_emps} for r in rows]
    items += [{"id": f"held-{eid}", "employee": refs.get(eid), "payable_days": "0", "lop_days": "0", "gross": ZERO, "deductions": ZERO,
               "net": ZERO, "previously_paid": None, "net_delta": None, "bank_status": banks.get(eid, "missing"), "held": True,
               "hold_reason": h.get("reason"), "has_exception": eid in exc_emps} for eid, h in held.items()]
    if q:
        ql = q.lower()
        items = [i for i in items if any(ql in str((i["employee"] or {}).get(k) or "").lower() for k in ("name", "employee_code", "department"))]
    if filter == "exceptions":
        items = [i for i in items if i["has_exception"]]
    elif filter == "held":
        items = [i for i in items if i["held"]]
    items.sort(key=lambda i: (i["employee"] or {}).get("employee_code") or "")
    page = max(page, 1)
    return jsonable({"items": items[(page - 1) * page_size: page * page_size], "total": len(items), "page": page, "page_size": page_size})


@router.get("/payroll/runs/{run_id}/lines/{employee_id}", summary="One employee's computed lines + frozen inputs")
async def run_line(run_id: str, employee_id: str,
                   p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", "payroll.disburse", any_of=True))):
    run = await _run_scoped(run_id, p, _first_perm(p, ("payroll.run.compute", "payroll.run.approve", "payroll.disburse")))
    res = await db.payroll_run_employees.find_one({"run_id": run_id, "employee_id": employee_id})
    inp = await db.payroll_run_inputs.find_one({"run_id": run_id, "employee_id": employee_id})
    held = next((x for x in run.get("excluded") or [] if x["employee_id"] == employee_id), None)
    if not res and not held:
        raise NotFound("Employee is not part of this run", code="NOT_FOUND")
    lines = (res or {}).get("lines") or []
    bl = lambda t: [{"code": ln["component_code"], "name": ln["name"], "type": "employer" if t == "employer_contribution" else t,  # noqa: E731
                     "amount": ln["amount"], "basis": ln.get("basis")} for ln in lines if ln["type"] == t]
    prev = None
    if run.get("corrects_run_id"):
        pr = await db.payroll_run_employees.find_one({"run_id": run["corrects_run_id"], "employee_id": employee_id}, {"net": 1})
        prev = (pr or {}).get("net")
    return jsonable({"id": (res or {}).get("_id") or f"held-{employee_id}", "employee": (await emp_refs([employee_id])).get(employee_id),
                     "inputs": _scalar_inputs((inp or {}).get("inputs") or {}), "earnings": bl("earning"), "deductions": bl("deduction"),
                     "employer": bl("employer_contribution"), "gross": (res or {}).get("gross", ZERO),
                     "deductions_total": (res or {}).get("deductions_total", ZERO), "net": (res or {}).get("net", ZERO),
                     "previously_paid": prev, "net_delta": (res or {}).get("net") if prev is not None else None,
                     "held": bool(held), "hold_reason": (held or {}).get("reason")})


class CorrectionAdj(BaseModel):
    employee_id: str
    type: Literal["earning", "deduction"]
    name: str = Field(..., min_length=2, max_length=80)
    amount: Decimal = Field(..., gt=0)
    reason: str | None = None


class CorrectionIn(BaseModel):
    run_type: Literal["arrears", "off_cycle"] = "arrears"
    employee_ids: list[str] = Field(..., min_length=1)
    reason: str = Field(..., min_length=3)
    adjustments: list[CorrectionAdj] = Field(default_factory=list)


@router.post("/payroll/runs/{run_id}/correction", status_code=201,
             summary="Correction run for a locked run: supplementary run (arrears of back-dated changes + adjustments); the locked run is untouched")
async def correction_run(run_id: str, body: CorrectionIn, request: Request, p: Principal = Depends(require("payroll.run.compute")),
                         idempotency_key: str | None = Header(None)):
    if cached := await idempotency.get_cached(idempotency_key, p.user_id, f"payroll.runs.correction.{run_id}"):
        return cached
    src = await _run_scoped(run_id, p, "payroll.run.compute")
    if src["status"] not in svc.FROZEN:
        raise BusinessRuleError("Corrections are raised against a locked run; edit the open run instead", code="INVALID_STATE")
    if body.run_type == "off_cycle" and not body.adjustments:
        raise BusinessRuleError("An off-cycle run needs at least one adjustment line", code="VALIDATION_ERROR")
    unknown = {a.employee_id for a in body.adjustments} - set(body.employee_ids)
    if unknown:
        raise BusinessRuleError("Adjustments reference employees outside the selection", code="VALIDATION_ERROR")
    n = await db.payroll_runs.count_documents({"corrects_run_id": run_id}) + 1
    run = await svc.create_run({"period": src["period"], "facility_id": src.get("facility_id"), "run_type": "supplementary",
                                "label": f"COR-{run_id[-6:]}-{n}", "employee_ids": body.employee_ids, "jurisdiction": src.get("jurisdiction"),
                                "notes": body.reason}, p, client_ip(request))
    await db.payroll_runs.update_one({"_id": run["_id"]}, {"$set": {"corrects_run_id": run_id, "correction_reason": body.reason,
                                                                   "correction_type": body.run_type}})
    for a in body.adjustments:
        await svc.add_adjustment(run["_id"], {"employee_id": a.employee_id, "type": a.type, "label": a.name, "amount": a.amount,
                                              "reason": a.reason or body.reason}, p, client_ip(request))
    await audit("payroll.run.correction", "payroll_run", run["_id"], actor_id=p.user_id,
                after={"corrects_run_id": run_id, "type": body.run_type, "employees": len(body.employee_ids), "reason": body.reason},
                ip=client_ip(request))
    res = (await present_runs([await svc.get_run(run["_id"])], p))[0]
    await idempotency.store(idempotency_key, p.user_id, f"payroll.runs.correction.{run_id}", res)
    return res


# ---- dashboard -----------------------------------------------------------------------------------
@router.get("/payroll/dashboard", summary="Current cycle, variance, pending work and cost for Payroll & Finance")
async def dashboard(p: Principal = Depends(require(*ANY_RUN_VIEW, "reimbursement.pay", "travel.settle", "bankdetail.verify", "loan.manage",
                                                   any_of=True))):
    from app.modules.payroll.config import list_statutory
    run_perm = next((x for x in ANY_RUN_VIEW if p.has(x)), None)
    cur = prev = None
    if run_perm:
        g = p.grant(run_perm)
        scope = {} if g.scope == "all" else {"facility_id": {"$in": sorted(g.facility_ids)}}
        cur = await db.payroll_runs.find_one({"run_type": "regular", "status": {"$ne": "cancelled"}, **scope}, sort=[("period", -1), ("created_at", -1)])
        if cur:
            prev = await db.payroll_runs.find_one({"run_type": "regular", "status": {"$in": list(svc.FROZEN)}, "period": {"$lt": cur["period"]},
                                                   "facility_scope": cur["facility_scope"]}, sort=[("period", -1)])
    cur_d = (await present_runs([cur], p, detail=True))[0] if cur else None
    prev_d = (await present_runs([prev], p, detail=True))[0] if prev else None
    variance = None
    if cur_d and prev_d and cur_d["totals_ui"] and prev_d["totals_ui"]:
        ct, pt = cur_d["totals_ui"], prev_d["totals_ui"]
        pct = lambda a, b: str((((dec(a) - dec(b)) / dec(b)) * 100).quantize(Decimal("0.1"))) if dec(b) else "0"  # noqa: E731
        variance = jsonable({"gross_delta": dec(ct["gross"]) - dec(pt["gross"]), "gross_pct": pct(ct["gross"], pt["gross"]),
                             "net_delta": dec(ct["net"]) - dec(pt["net"]), "net_pct": pct(ct["net"], pt["net"]),
                             "headcount_delta": int(ct["headcount"]) - int(pt["headcount"])})
    cost_run = cur if cur and cur.get("totals") else prev
    cost = []
    if cost_run:
        agg: dict[str, dict] = {}
        for r in await db.payroll_run_employees.find({"run_id": cost_run["_id"]}, {"department_id": 1, "gross": 1, "employer_total": 1}).to_list(None):
            x = agg.setdefault(r.get("department_id") or "-", {"gross": ZERO, "employer": ZERO, "headcount": 0})
            x["gross"] += dec(r["gross"])
            x["employer"] += dec(r["employer_total"])
            x["headcount"] += 1
        depts = {d["_id"]: d.get("name") for d in await db.departments.find({"_id": {"$in": list(agg)}}, {"name": 1}).to_list(None)}
        cost = sorted(({"department": depts.get(k) or "Unassigned", "gross": v["gross"], "employer_cost": v["gross"] + v["employer"],
                        "headcount": v["headcount"]} for k, v in agg.items()), key=lambda x: -x["employer_cost"])
    trend: dict[str, dict] = {}
    if run_perm:
        for r in await db.payroll_runs.find({"run_type": "regular", "status": {"$nin": ["cancelled", "creating", "created", "compute_failed"]}},
                                            {"period": 1, "totals": 1}).sort("period", -1).to_list(60):
            x = trend.setdefault(r["period"], {"gross": ZERO, "net": ZERO})
            x["gross"] += dec((r.get("totals") or {}).get("gross"))
            x["net"] += dec((r.get("totals") or {}).get("net"))
    payable = await (await db.reimbursement_claims.aggregate([
        {"$match": {"status": "approved", "payout_via": {"$ne": "payroll"}, "deleted": {"$ne": True}}},
        {"$group": {"_id": None, "n": {"$sum": 1}, "amt": {"$sum": "$approved_amount"}}}])).to_list(None)
    on_notice = await db.employees.count_documents({"lifecycle_state": "on_notice"})
    fnf_open = await db.fnf_settlements.count_documents({"status": {"$ne": "settled"}})
    fnf_emps = set(await db.fnf_settlements.distinct("employee_id"))
    notice_ids = await db.employees.distinct("_id", {"lifecycle_state": "on_notice"})
    statutory = await list_statutory(None, None, p) if p.has_any("payroll.statutory.manage", "payroll.view") else []
    return jsonable({
        "current_run": cur_d, "previous_run": {"id": prev_d["id"], "run_no": prev_d["run_no"], "period_label": prev_d["period_label"],
                                               "totals": prev_d["totals_ui"]} if prev_d else None,
        "variance": variance,
        "pending": {"exceptions": (cur_d or {}).get("exceptions_open", 0) if cur_d and cur_d["status"] not in svc.FROZEN else 0,
                    "reimbursements_review": await db.reimbursement_claims.count_documents({"status": {"$in": ["submitted", "clarification"]}, "deleted": {"$ne": True}}),
                    "reimbursements_payable": payable[0]["n"] if payable else 0,
                    "reimbursements_payable_amount": dec(payable[0]["amt"]) if payable else ZERO,
                    "travel_settlement": await db.travel_requests.count_documents({"status": "claim_submitted"}),
                    "bank_verifications": await db.employee_bank_details.count_documents({"verification_status": "pending"}),
                    "loan_requests": await db.loans.count_documents({"status": "pending_approval"}),
                    "fnf_pending": fnf_open + len([e for e in notice_ids if e not in fnf_emps]) if on_notice or fnf_open else 0},
        "cost_by_department": cost,
        "trend": [{"period": k, "period_label": period_label(k)[:3] + " " + k[:4], "gross": v["gross"], "net": v["net"]}
                  for k, v in sorted(trend.items())[-6:]],
        "statutory_unconfirmed": sum(1 for s in statutory if s["status"] != "superseded" and not s["confirmed_by_finance"]),
    })


@router.post("/payroll/runs/{run_id}/compute", summary="Compute line items + draft payslip data (idempotent re-run)")
async def compute_run(run_id: str, request: Request, p: Principal = Depends(require("payroll.run.compute")),
                      idempotency_key: str | None = Header(None)):
    if cached := await idempotency.get_cached(idempotency_key, p.user_id, f"payroll.runs.compute.{run_id}"):
        return cached
    await _run_scoped(run_id, p, "payroll.run.compute")
    res = _run_out(await svc.compute_run(run_id, p, client_ip(request)))
    await idempotency.store(idempotency_key, p.user_id, f"payroll.runs.compute.{run_id}", res)
    return res


@router.get("/payroll/runs/{run_id}/exceptions", summary="Exception report (blocking first)")
async def run_exceptions(run_id: str, blocking_only: bool = False, p: Principal = Depends(require(*ANY_RUN_VIEW, any_of=True))):
    run = await _run_scoped(run_id, p, _first_perm(p))
    rows = [{**x, "id": f"{x.get('employee_id') or 'run'}:{x.get('code')}:{i}", "status": "open"}
            for i, x in enumerate(run.get("exceptions") or []) if x.get("blocking") or not blocking_only]
    rows += [{"id": f"{h['employee_id']}:HELD:{i}", "employee_id": h["employee_id"], "code": "SALARY_HELD", "blocking": False,
              "message": "Salary held for this run", "status": "held", "resolution": h.get("reason"), "resolved_by": h.get("by"),
              "resolved_at": h.get("at")} for i, h in enumerate(run.get("excluded") or []) if not blocking_only]
    names = await emp_refs([x["employee_id"] for x in rows if x.get("employee_id")])
    users = await user_refs([x.get("resolved_by") for x in rows])
    rows = sorted(rows, key=lambda x: (x["status"] != "open", not x.get("blocking"), x.get("code", "")))
    return {"run_id": run_id, "status": run["status"], "blocking": sum(1 for x in rows if x.get("blocking")),
            "items": jsonable([{**x, "employee": names.get(x.get("employee_id")),
                                "resolved_by_name": (users.get(x.get("resolved_by")) or {}).get("name")} for x in rows])}


@router.get("/payroll/runs/{run_id}/employees", summary="Per-employee results (breakups visible to payroll roles only)")
async def run_employees(run_id: str, p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", "payroll.disburse", any_of=True))):
    await _run_scoped(run_id, p, _first_perm(p, ("payroll.run.compute", "payroll.run.approve", "payroll.disburse")))
    rows = await db.payroll_run_employees.find({"run_id": run_id}).to_list(None)
    names = await employee_brief([r["employee_id"] for r in rows])
    return [{**o(r), "employee": names.get(r["employee_id"])} for r in rows]


@router.get("/payroll/runs/{run_id}/inputs/{employee_id}", summary="Frozen input snapshot for one employee")
async def run_inputs(run_id: str, employee_id: str, p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", any_of=True))):
    await _run_scoped(run_id, p, _first_perm(p, ("payroll.run.compute", "payroll.run.approve")))
    doc = await db.payroll_run_inputs.find_one({"run_id": run_id, "employee_id": employee_id})
    if not doc:
        raise NotFound("Employee is not part of this run", code="NOT_FOUND")
    return o(doc)


@router.post("/payroll/runs/{run_id}/adjustments", summary="One-off earning/deduction (variable pay, recovery) before approval")
async def add_adjustment(run_id: str, body: AdjustmentIn, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    await _run_scoped(run_id, p, "payroll.run.compute")
    return _run_out(await svc.add_adjustment(run_id, body.model_dump(), p, client_ip(request)))


@router.post("/payroll/runs/{run_id}/exclude", summary="Hold an employee's salary (remove from this run)")
async def exclude(run_id: str, body: ExcludeIn, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    await _run_scoped(run_id, p, "payroll.run.compute")
    return _run_out(await svc.exclude_employee(run_id, body.employee_id, body.reason, p, client_ip(request)))


@router.post("/payroll/runs/{run_id}/approve", summary="Checker approves (maker cannot)")
async def approve(run_id: str, request: Request, body: DecisionIn | None = None, p: Principal = Depends(require("payroll.run.approve"))):
    await _run_scoped(run_id, p, "payroll.run.approve")
    return _run_out(await svc.approve_run(run_id, p, (body or DecisionIn()).comment, client_ip(request)))


@router.post("/payroll/runs/{run_id}/reject", summary="Checker returns the run to the maker for correction")
async def reject(run_id: str, body: ReturnIn, request: Request, p: Principal = Depends(require("payroll.run.approve"))):
    await _run_scoped(run_id, p, "payroll.run.approve")
    return _run_out(await svc.reject_run(run_id, p, body.reason, client_ip(request)))


@router.post("/payroll/runs/{run_id}/cancel", summary="Cancel an unapproved run (frees the period/scope)")
async def cancel(run_id: str, body: ReturnIn, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    await _run_scoped(run_id, p, "payroll.run.compute")
    return _run_out(await svc.cancel_run(run_id, p, body.reason, client_ip(request)))


@router.post("/payroll/runs/{run_id}/lock", summary="Lock the approved run (immutable); publishes payslips + registers")
async def lock(run_id: str, request: Request, p: Principal = Depends(require("payroll.run.approve"))):
    await _run_scoped(run_id, p, "payroll.run.approve")
    return _run_out(await svc.lock_run(run_id, p, client_ip(request)))


@router.post("/payroll/runs/{run_id}/payslips", summary="(Re)generate payslip PDFs from the locked run")
async def gen_payslips(run_id: str, force: bool = False,
                       p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", "payroll.disburse", any_of=True))):
    await _run_scoped(run_id, p, _first_perm(p, ("payroll.run.compute", "payroll.run.approve", "payroll.disburse")))
    n = await svc.generate_payslip_pdfs(run_id, p.user_id, force=force)
    return {"generated": n, "total": await db.payslips.count_documents({"run_id": run_id})}


@router.post("/payroll/runs/{run_id}/bank-file", summary="NEFT-style CSV from the locked run; unverified bank details listed as blocked")
async def bank_file(run_id: str, request: Request, p: Principal = Depends(require("payroll.disburse"))):
    await _run_scoped(run_id, p, "payroll.disburse")
    doc = await svc.generate_bank_file(run_id, p, client_ip(request))
    d = o(doc)
    d.pop("storage_key", None)
    d["download_url"] = files.signed_url(doc["file_id"])
    return d


@router.post("/payroll/runs/{run_id}/registers", summary="(Re)generate PF/ESI/PT/TDS registers")
async def registers(run_id: str, p: Principal = Depends(require("payroll.run.compute", "payroll.statutory.manage", "payroll.disburse", any_of=True))):
    await _run_scoped(run_id, p, _first_perm(p, ("payroll.run.compute", "payroll.statutory.manage", "payroll.disburse")))
    docs = await svc.generate_registers(run_id, p.user_id)
    return [{**o(d), "download_url": files.signed_url(d["file_id"])} for d in docs]


@router.get("/payroll/runs/{run_id}/registers")
async def list_registers(run_id: str, request: Request, p: Principal = Depends(require(*ANY_RUN_VIEW, any_of=True))):
    await _run_scoped(run_id, p, _first_perm(p))
    docs = await db.statutory_registers.find({"run_id": run_id, "superseded": {"$ne": True}}).to_list(None)
    await audit("payroll.registers.view", "payroll_run", run_id, actor_id=p.user_id, ip=client_ip(request))
    return [{**o(d), "download_url": files.signed_url(d["file_id"])} for d in docs]


@router.post("/payroll/runs/{run_id}/disburse", summary="Attach UTR / reference and mark disbursed (idempotent)")
async def disburse(run_id: str, body: DisburseIn, request: Request, p: Principal = Depends(require("payroll.disburse"))):
    await _run_scoped(run_id, p, "payroll.disburse")
    return _run_out(await svc.disburse_run(run_id, body.model_dump(), p, client_ip(request)))


# ---- payslips (self-service + scoped) ---------------------------------------------------------------
def _slip_out(s: dict, *, with_lines: bool) -> dict:
    d = o(s)
    if not with_lines:
        d.pop("lines", None)
    return d


async def _slip_access(slip: dict, p: Principal) -> None:
    if p.employee_id and slip["employee_id"] == p.employee_id:
        if slip.get("status") not in ("published", "superseded"):
            raise NotFound("Payslip not found", code="NOT_FOUND")
        return
    if not p.has("payslip.view") or p.scope_of("payslip.view") == "self":
        raise Forbidden("You can only view your own payslips", code="FORBIDDEN")
    p.ensure_access("payslip.view", employee_id=slip["employee_id"], department_id=slip.get("department_id"),
                    facility_id=slip.get("facility_id"))


@router.get("/payslips/me", summary="My published payslips")
async def my_payslips(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        return []
    rows = await db.payslips.find({"employee_id": p.employee_id, "status": {"$in": ["published", "superseded"]}}).sort("period", -1).to_list(120)
    ref = (await emp_refs([p.employee_id])).get(p.employee_id)
    return [{**_slip_out(r, with_lines=False), "employee": ref, "period_label": period_label(r["period"])} for r in rows]


@router.get("/payslips", summary="Payslips in scope (payroll / HR)")
async def list_payslips(period: str | None = None, run_id: str | None = None, employee_id: str | None = None,
                        params: PageParams = Depends(page_params), p: Principal = Depends(require("payslip.view"))):
    filt = {**clean({"period": period, "run_id": run_id, "employee_id": employee_id}), **p.filter("payslip.view")}
    res = await paginate(db.payslips, filt, params, default_sort="-period", projection={"lines": 0})
    refs = await emp_refs([i["employee_id"] for i in res["items"]])
    res["items"] = jsonable([{**i, "employee": refs.get(i["employee_id"]), "period_label": period_label(i["period"])} for i in res["items"]])
    return res


@router.get("/payslips/{payslip_id}")
async def get_payslip(payslip_id: str, request: Request, p: Principal = Depends(get_principal)):
    slip = await get_or_404(db.payslips, payslip_id, "Payslip")
    await _slip_access(slip, p)
    await audit("payslip.view", "payslip", payslip_id, actor_id=p.user_id, ip=client_ip(request))
    d = _slip_out(slip, with_lines=True)
    hdr = await svc._payslip_header(slip)
    emp = await db.employees.find_one({"_id": slip["employee_id"]}, {"statutory": 1}) or {}
    st = emp.get("statutory") or {}
    bd = await svc.bank_svc.verified_detail(slip["employee_id"])
    cfg = await policy.value("payroll.run")
    _, fy_first, _ = fy_of(slip["period"], int(cfg.get("fy_start_month", 4)))
    ytd = {"gross": ZERO, "deductions": ZERO, "net": ZERO, "tds": ZERO, "pf": ZERO}
    async for s in db.payslips.find({"employee_id": slip["employee_id"], "status": "published",
                                     "period": {"$gte": fy_first, "$lte": slip["period"]}}):
        ytd["gross"] += dec(s["gross"])
        ytd["deductions"] += dec(s["deductions_total"])
        ytd["net"] += dec(s["net"])
        ytd["tds"] += dec(s.get("tds"))
        ytd["pf"] += sum((dec(ln["amount"]) for ln in s.get("lines") or [] if ln["component_code"] == "PF_EE"), ZERO)
    from app.core.security import mask
    d.update({"employee": (await emp_refs([slip["employee_id"]])).get(slip["employee_id"]), "period_label": period_label(slip["period"]),
              "facility_name": hdr.get("facility_name"), "designation": hdr.get("designation"), "department": hdr.get("department"),
              "pan_masked": hdr.get("pan_masked"), "uan_masked": mask(st.get("uan")) if st.get("uan") else None,
              "esi_masked": mask(st.get("esi_number")) if st.get("esi_number") else None,
              "bank_masked": hdr.get("bank_masked"), "bank_name": (bd or {}).get("bank_name"),
              "days_in_month": period_bounds(slip["period"])[2], "ytd": jsonable(ytd)})
    return d


@router.get("/payslips/{payslip_id}/download", summary="Short-lived signed URL for the PDF (audited)")
async def download_payslip(payslip_id: str, request: Request, p: Principal = Depends(get_principal)):
    slip = await get_or_404(db.payslips, payslip_id, "Payslip")
    await _slip_access(slip, p)
    if not slip.get("pdf_file_id"):
        await svc.generate_payslip_pdfs(slip["run_id"], p.user_id)
        slip = await db.payslips.find_one({"_id": payslip_id})
    if not slip.get("pdf_file_id"):
        raise BusinessRuleError("Payslip PDF is not ready yet", code="NOT_READY")
    await audit("payslip.download", "payslip", payslip_id, actor_id=p.user_id, ip=client_ip(request))
    return {"url": files.signed_url(slip["pdf_file_id"]), "expires_in": None}


# ---- tax statement / annual summary ------------------------------------------------------------------
async def _tax_statement(employee_id: str, fy: str | None) -> dict:
    cfg = await policy.value("payroll.run")
    start_m = int(cfg.get("fy_start_month", 4))
    if fy:
        y = int(fy[:4])
        first = f"{y}-{start_m:02d}"
    else:
        latest = await db.payslips.find_one({"employee_id": employee_id, "status": "published"}, sort=[("period", -1)])
        if not latest:
            return {"employee_id": employee_id, "fy": None, "months": [], "totals": {}}
        first = fy_of(latest["period"], start_m)[1]
    label, first, last = fy_of(first, start_m)
    slips = await db.payslips.find({"employee_id": employee_id, "status": "published",
                                    "period": {"$gte": first, "$lte": last}}).sort("period", 1).to_list(None)
    by_comp: dict[str, dict] = {}
    totals = {"gross": ZERO, "deductions": ZERO, "net": ZERO, "taxable": ZERO, "tds": ZERO}
    for s in slips:
        for ln in s["lines"]:
            x = by_comp.setdefault(ln["component_code"], {"name": ln["name"], "type": ln["type"], "amount": ZERO})
            x["amount"] += dec(ln["amount"])
        totals["gross"] += dec(s["gross"])
        totals["deductions"] += dec(s["deductions_total"])
        totals["net"] += dec(s["net"])
        totals["taxable"] += dec(s.get("taxable"))
        totals["tds"] += dec(s.get("tds"))
    decl = await db.tax_declarations.find_one({"employee_id": employee_id, "fy": label})
    return jsonable({"employee_id": employee_id, "fy": label, "from_period": first, "to_period": last,
                     "months": [{"period": s["period"], "run_type": s.get("run_type"), "gross": s["gross"], "taxable": s.get("taxable"),
                                 "tds": s.get("tds"), "net": s["net"]} for s in slips],
                     "components": [{"code": k, **v} for k, v in sorted(by_comp.items())], "totals": totals,
                     "declaration": {"regime": decl.get("regime"), "exemptions_total": decl.get("exemptions_total")} if decl else None})


@router.get("/payroll/tax-statement/me", summary="My annual tax statement (Form 16 data) from locked runs")
async def my_tax_statement(fy: str | None = None, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile", code="NOT_FOUND")
    return await _tax_statement(p.employee_id, fy)


@router.get("/payroll/tax-statement/{employee_id}")
async def tax_statement(employee_id: str, request: Request, fy: str | None = None, p: Principal = Depends(require("payslip.view"))):
    emp = await db.employees.find_one({"_id": employee_id}, {"employment": 1})
    if not emp:
        raise NotFound("Employee not found", code="NOT_FOUND")
    if employee_id != p.employee_id:
        e = emp.get("employment", {})
        if p.scope_of("payslip.view") == "self":
            raise Forbidden("You can only view your own tax statement", code="FORBIDDEN")
        p.ensure_access("payslip.view", employee_id=employee_id, department_id=e.get("department_id"), facility_id=e.get("facility_id"))
    await audit("payroll.tax_statement.view", "employee", employee_id, actor_id=p.user_id, ip=client_ip(request))
    return await _tax_statement(employee_id, fy)


# ---- reports -----------------------------------------------------------------------------------------
async def _previous_run(run: dict) -> dict | None:
    return await db.payroll_runs.find_one({"facility_scope": run["facility_scope"], "run_type": "regular",
                                           "status": {"$in": list(svc.FROZEN)}, "period": {"$lt": run["period"]}},
                                          sort=[("period", -1)])


@router.get("/payroll/reports/{key}", summary="salary-register | variance | cost-by-department | pf-register | esi-register | "
                                              "pt-register | tds-register | loans | disbursement-register")
async def report(key: str, request: Request, run_id: str | None = None, format: Literal["json", "csv"] = "json",
                 p: Principal = Depends(require("payroll.view", "payroll.run.compute", "payroll.run.approve", any_of=True))):
    perm = _first_perm(p, ("payroll.view", "payroll.run.compute", "payroll.run.approve"))
    if key == "loans":
        filt = {"status": {"$in": ["active", "paused"]}, **p.filter(perm)}
        rows = [{"loan_id": ln["_id"], "employee_id": ln["employee_id"], "type": ln.get("type"), "principal": ln["principal"],
                 "emi": ln["emi"], "outstanding": ln["outstanding"], "status": ln["status"]} for ln in await db.loans.find(filt).to_list(None)]
        return _emit(key, rows, format)
    if not run_id:
        raise BusinessRuleError("run_id is required for this report", code="VALIDATION_ERROR")
    run = await _run_scoped(run_id, p, perm)
    results = await db.payroll_run_employees.find({"run_id": run_id}).to_list(None)
    names = await employee_brief([r["employee_id"] for r in results])
    await audit(f"payroll.report.{key}", "payroll_run", run_id, actor_id=p.user_id, meta={"format": format}, ip=client_ip(request))
    if key == "salary-register":
        codes: list[str] = []
        for r in results:
            for ln in r["lines"]:
                if ln["component_code"] not in codes:
                    codes.append(ln["component_code"])
        rows = []
        for r in results:
            amounts = {}
            for ln in r["lines"]:
                amounts[ln["component_code"]] = amounts.get(ln["component_code"], ZERO) + dec(ln["amount"])
            n = names.get(r["employee_id"], {})
            rows.append({"employee_code": n.get("employee_code"), "name": n.get("name"), "payable_days": r.get("payable_days"),
                         "lop_days": r.get("lop_days"), **{c: amounts.get(c, ZERO) for c in codes},
                         "gross": r["gross"], "deductions": r["deductions_total"], "net": r["net"]})
        rows.sort(key=lambda x: x.get("employee_code") or "")
        totals = {"gross": sum((dec(r["gross"]) for r in results), ZERO), "deductions": sum((dec(r["deductions_total"]) for r in results), ZERO),
                  "net": sum((dec(r["net"]) for r in results), ZERO)}
        return _emit(key, rows, format, totals=totals)
    if key == "variance":
        prev = await _previous_run(run)
        prev_rows = {r["employee_id"]: r for r in await db.payroll_run_employees.find({"run_id": prev["_id"]}).to_list(None)} if prev else {}
        rows = []
        for r in results:
            pr = prev_rows.get(r["employee_id"])
            n = names.get(r["employee_id"], {})
            rows.append({"employee_code": n.get("employee_code"), "name": n.get("name"), "previous_net": pr["net"] if pr else None,
                         "current_net": r["net"], "delta": dec(r["net"]) - (dec(pr["net"]) if pr else ZERO),
                         "status": "changed" if pr and dec(pr["net"]) != dec(r["net"]) else ("new" if not pr else "same")})
        for eid, pr in prev_rows.items():
            if eid not in {r["employee_id"] for r in results}:
                rows.append({"employee_id": eid, "previous_net": pr["net"], "current_net": None, "delta": -dec(pr["net"]), "status": "dropped"})
        cur_t, prev_t = run.get("totals") or {}, (prev or {}).get("totals") or {}
        totals = {k: {"current": dec(cur_t.get(k)), "previous": dec(prev_t.get(k)), "delta": dec(cur_t.get(k)) - dec(prev_t.get(k))}
                  for k in ("gross", "deductions", "net", "employer")}
        return _emit(key, rows, format, totals=totals, extra={"previous_run_id": (prev or {}).get("_id")})
    if key == "cost-by-department":
        agg: dict[str, dict] = {}
        for r in results:
            x = agg.setdefault(r.get("department_id") or "-", {"headcount": 0, "gross": ZERO, "employer": ZERO, "net": ZERO})
            x["headcount"] += 1
            x["gross"] += dec(r["gross"])
            x["employer"] += dec(r["employer_total"])
            x["net"] += dec(r["net"])
        depts = {d["_id"]: d.get("name") for d in await db.departments.find({"_id": {"$in": list(agg)}}, {"name": 1}).to_list(None)}
        rows = [{"department_id": k, "department": depts.get(k), **v, "cost": v["gross"] + v["employer"]} for k, v in sorted(agg.items())]
        return _emit(key, rows, format)
    reg = {"pf-register": "PF", "esi-register": "ESI", "pt-register": "PT", "tds-register": "TDS"}.get(key)
    if reg:
        return _emit(key, await svc.register_rows(run_id, reg), format)
    if key == "disbursement-register":
        bfs = await db.bank_files.find({"run_id": run_id}).sort("generated_at", -1).to_list(None)
        return _emit(key, [{"bank_file_id": b["_id"], "status": b["status"], "count": b["count"], "total_amount": b["total_amount"],
                            "utr_ref": b.get("utr_ref"), "blocked": len(b.get("blocked") or []), "generated_at": b["generated_at"]}
                           for b in bfs], format)
    raise NotFound("Unknown report", code="NOT_FOUND")


def _emit(key: str, rows: list[dict], fmt: str, totals: dict | None = None, extra: dict | None = None):
    if fmt == "csv":
        cols: list[str] = []
        for r in rows:
            for c in r:
                if c not in cols:
                    cols.append(c)
        data = svc._csv([cols] + [[r.get(c) for c in cols] for r in rows])
        return Response(data, media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{key}.csv"'})
    return jsonable({"report": key, "rows": rows, "totals": totals, **(extra or {})})
