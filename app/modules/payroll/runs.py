"""Payroll run lifecycle: create (freeze inputs) -> compute -> exceptions -> approve (maker-checker) -> lock
-> outputs (payslips, bank file, statutory registers) -> disburse."""
from __future__ import annotations

import csv
import datetime as dt
import io
import logging
from decimal import Decimal

from pymongo.errors import DuplicateKeyError

from app.core.database import db, transaction
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.rbac import Principal
from app.core.security import decrypt, mask
from app.core.utils import new_id, utcnow
from app.modules.attendance.service import period_summary
from app.modules.core_hr.service import full_name
from app.modules.payroll import bank as bank_svc
from app.modules.payroll import bonuses as bonus_svc
from app.modules.payroll import config as cfg_svc
from app.modules.payroll import emp_settings, engine
from app.modules.payroll.common import (ZERO, collection_exists, dec, fy_of, period_bounds, periods_between,
                                        rounding_quantum)
from app.modules.payroll.pdf import render_payslip
from app.shared import files, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

log = logging.getLogger("hrms.payroll")

RUN_TYPES = ("regular", "supplementary", "fnf")
EDITABLE = ("created", "computed", "compute_failed", "returned")
FROZEN = ("locked", "disbursed")


# ---- guards ------------------------------------------------------------------------------------
async def get_run(run_id: str) -> dict:
    run = await db.payroll_runs.find_one({"_id": run_id})
    if not run:
        raise NotFound("Payroll run not found", code="NOT_FOUND")
    return run


def ensure_not_locked(run: dict) -> None:
    if run["status"] in FROZEN:
        raise BusinessRuleError("Payroll run is locked and immutable; use a correction/supplementary run",
                                code="RUN_LOCKED", status_code=409)


def ensure_status(run: dict, allowed: tuple[str, ...], action: str) -> None:
    if run["status"] in FROZEN and run["status"] not in allowed:
        ensure_not_locked(run)
    if run["status"] not in allowed:
        raise BusinessRuleError(f"Cannot {action} a run in status '{run['status']}'", code="INVALID_STATE",
                                details={"status": run["status"], "allowed": list(allowed)})


def run_access(p: Principal, perm: str, run: dict) -> None:
    g = p.require(perm)
    if g.scope == "all" or p.is_super:
        return
    if g.scope == "facility" and run.get("facility_id") and run["facility_id"] in g.facility_ids:
        return
    raise Forbidden("Run is outside your payroll scope", code="FORBIDDEN")


def makers(run: dict) -> set[str]:
    return {x for x in (run.get("maker_id"), run.get("computed_by")) if x}


# ---- input freezing ------------------------------------------------------------------------------
async def _window_summary(emp_id: str, start: str, end: str) -> dict:
    rows = await db.attendance_daily.find({"employee_id": emp_id, "work_date": {"$gte": start, "$lte": end}}).to_list(None)
    s = {"present_days": 0.0, "paid_leave_days": 0.0, "unpaid_leave_days": 0.0, "holidays": 0, "weekly_offs": 0,
         "lop_days": 0.0, "ot_minutes": 0, "night_minutes": 0, "days_recorded": len(rows)}
    for r in rows:
        s["present_days"] += r.get("present_units", 0) or 0
        s["paid_leave_days"] += r.get("paid_leave_units", 0) or 0
        s["unpaid_leave_days"] += r.get("unpaid_leave_units", 0) or 0
        s["holidays"] += 1 if r.get("holiday") else 0
        s["weekly_offs"] += 1 if r.get("weekly_off") else 0
        s["lop_days"] += r.get("lop", 0) or 0
        s["night_minutes"] += r.get("night_minutes", 0) or 0
    s["payable_days"] = round(s["present_days"] + s["paid_leave_days"] + s["holidays"] + s["weekly_offs"], 2)
    return s


def _employment_window(emp: dict, start: str, end: str, run_type: str) -> tuple[str, str]:
    e = emp.get("employment", {})
    sep = emp.get("separation") or {}
    ws = max(start, e.get("doj") or start)
    last = sep.get("separation_date") or (sep.get("last_working_day") if emp.get("lifecycle_state") in ("on_notice", "separated") or run_type == "fnf" else None)
    we = min(end, last) if last else end
    return ws, we


async def _has_clinical_credential(emp_id: str, on_date: str) -> bool:
    return bool(await db.employee_credentials.find_one({
        "employee_id": emp_id, "type": {"$in": ["registration", "licence"]}, "verification_status": "verified",
        "superseded": {"$ne": True}, "$or": [{"expiry_date": None}, {"expiry_date": {"$gte": on_date}}, {"expiry_date": {"$exists": False}}]}))


async def _claimed_refs(emp_id: str, run_id: str) -> set[str]:
    """Items (claims, allowances, encashments, arrears, loans) already frozen into another open run — never paid twice.
    Locked runs have already marked their items paid / reduced loan outstanding, so only open runs matter."""
    refs: set[str] = set()
    async for doc in db.payroll_run_inputs.find({"employee_id": emp_id, "run_id": {"$ne": run_id}},
                                                {"run_id": 1, "inputs.allowances": 1, "inputs.encashments": 1,
                                                 "inputs.reimbursements": 1, "inputs.arrears": 1, "inputs.loans": 1}):
        other = await db.payroll_runs.find_one({"_id": doc["run_id"]}, {"status": 1})
        if not other or other["status"] in ("cancelled", "locked", "disbursed"):
            continue
        i = doc.get("inputs") or {}
        refs |= {a["calculation_id"] for a in i.get("allowances") or []}
        refs |= {e["id"] for e in i.get("encashments") or []}
        refs |= {c["claim_id"] for c in i.get("reimbursements") or []}
        refs |= {a["id"] for a in i.get("arrears") or []}
        refs |= {ln["loan_id"] for ln in i.get("loans") or []}
    return refs


async def freeze_inputs(run: dict, emp: dict, summary_row: dict | None, cfg: dict, gen: dict) -> tuple[dict, list[dict]]:
    """Snapshot everything the engine needs so compute is deterministic and later changes become arrears."""
    emp_id, period = emp["_id"], run["period"]
    claimed = await _claimed_refs(emp_id, run["_id"])
    start, end, period_days = period_bounds(period)
    ex: list[dict] = []
    ws, we = _employment_window(emp, start, end, run["run_type"])
    if we < ws:
        return {}, [{"code": "OUTSIDE_EMPLOYMENT", "blocking": False, "message": "No employment days in this period"}]
    window_days = (dt.date.fromisoformat(we) - dt.date.fromisoformat(ws)).days + 1
    s = summary_row if (ws == start and we == end and summary_row) else await _window_summary(emp_id, ws, we)
    s = s or await _window_summary(emp_id, ws, we)
    recorded = int(s.get("days_recorded") or 0)
    unrecorded = max(0, window_days - recorded)
    payable, lop = dec(s.get("payable_days")), dec(s.get("lop_days"))
    if unrecorded:
        if cfg.get("unrecorded_days", "lop") == "payable":
            payable += unrecorded
        else:
            lop += unrecorded
        ex.append({"code": "ATTENDANCE_INCOMPLETE", "blocking": False,
                   "message": f"{unrecorded} day(s) without attendance treated as {cfg.get('unrecorded_days', 'lop')}"})
    method = gen.get("proration", "calendar_days")
    if method == "fixed_days":
        divisor = dec(cfg.get("proration_fixed_days", 30))
        payable = min(payable, divisor)
    elif method == "working_days":
        divisor = dec(period_days) - dec(s.get("weekly_offs")) - dec(s.get("holidays"))
        payable = dec(s.get("present_days")) + dec(s.get("paid_leave_days"))
    else:
        divisor = dec(period_days)
    # Monthly Attendance "Calculate LOP" (with any HR override) replaces the day-by-day LOP sum; a run-level
    # lop_override (set later on the run) still wins over this.
    monthly = await db.attendance_monthly.find_one({"employee_id": emp_id, "month": period}, {"lop": 1})
    if monthly and monthly.get("lop") is not None:
        m_lop = dec(monthly["lop"])
        payable = min(max(ZERO, payable + lop - m_lop), divisor)
        lop = m_lop

    ot = await (await db.overtime_requests.aggregate([
        {"$match": {"employee_id": emp_id, "status": "approved", "work_date": {"$gte": ws, "$lte": we}}},
        {"$group": {"_id": None, "m": {"$sum": "$approved_minutes"}}}])).to_list(None)
    roster = await db.roster_assignments.find({"employee_id": emp_id, "date": {"$gte": ws, "$lte": we}, "status": "assigned",
                                               "type": "shift"}).to_list(None)
    diffs: dict[str, dict] = {}
    night_shifts = oncall_shifts = oncall_minutes = 0
    for a in roster:
        night_shifts += 1 if a.get("is_night") else 0
        if a.get("oncall"):
            oncall_shifts += 1
            oncall_minutes += a.get("minutes", 0) or 0
        for d in a.get("differentials") or []:
            code = (d.get("payroll_component") or "").upper()
            if code:
                x = diffs.setdefault(code, {"shifts": 0, "minutes": 0, "kind": d.get("kind")})
                x["shifts"] += 1
                x["minutes"] += (a.get("night_minutes") if d.get("kind") == "night" and a.get("night_minutes") else a.get("minutes", 0)) or 0
    standby = await db.oncall_schedules.count_documents({"employee_id": emp_id, "date": {"$gte": ws, "$lte": we},
                                                         "status": {"$in": ["scheduled", "called_in", "completed"]}})

    encashments = [{"id": r["_id"], "days": dec(r.get("days")), "rate_basis": r.get("rate_basis"),
                    "amount": r.get("amount"), "leave_type_code": r.get("leave_type_code"), "source": r.get("source")}
                   for r in await db.leave_encashments.find({
                       "employee_id": emp_id, "status": "approved", "payroll_run_id": None,
                       "$or": [{"payroll_period": None}, {"payroll_period": {"$lte": period}}]}).to_list(None)
                   if r["_id"] not in claimed]

    reimbursements = []
    if await collection_exists("reimbursement_claims"):
        for c in await db.reimbursement_claims.find({"employee_id": emp_id, "status": "approved", "payout_via": "payroll",
                                                     "deleted": {"$ne": True}}).to_list(None):
            if c["_id"] in claimed or await db.reimbursement_payouts.find_one({"claim_id": c["_id"], "status": {"$in": ["paid", "pending"]}}):
                continue  # duplicate payout guard
            amt = c.get("approved_amount")
            if amt is None:
                ex.append({"code": "REIMBURSEMENT_NO_APPROVED_AMOUNT", "blocking": False, "message": f"Claim {c['_id']} skipped"})
                continue
            reimbursements.append({"claim_id": c["_id"], "amount": dec(amt), "taxable": bool(c.get("taxable")),
                                   "label": f"Reimbursement {c.get('category') or ''}".strip()})

    allowances = [{"calculation_id": a["_id"], "code": f"ALW_{a['allowance_type']}"[:31],
                   "name": a.get("allowance_name") or a["allowance_type"], "amount": dec(a.get("approved_amount", a.get("calculated_amount"))),
                   "taxable": a.get("taxable", True)}
                  for a in await db.allowance_calculations.find({"employee_id": emp_id, "status": {"$in": ["approved", "locked"]},
                                                                 "period": {"$lte": period}, "payroll_run_id": None}).to_list(None)
                  if a["_id"] not in claimed]

    loans = []
    for ln in await db.loans.find({"employee_id": emp_id, "status": "active", "start_period": {"$lte": period}}).to_list(None):
        outstanding = dec(ln.get("outstanding"))
        if outstanding <= 0 or ln["_id"] in claimed or run["run_type"] == "supplementary":
            continue
        if run["run_type"] != "fnf" and any(x.get("period") == period for x in ln.get("recoveries") or []):
            continue  # this period's EMI already recovered
        emi = outstanding if run["run_type"] == "fnf" else min(dec(ln["emi"]), outstanding)
        loans.append({"loan_id": ln["_id"], "emi": emi, "label": f"{ln.get('type', 'loan').title()} EMI"})

    arrears = []
    # a supplementary (correction) run settles arrears of its own period too; regular runs pay earlier periods
    arrears_upto = {"$lte": period} if run["run_type"] == "supplementary" else {"$lt": period}
    for a in await db.payroll_arrears.find({"employee_id": emp_id, "status": "pending", "period": arrears_upto}).to_list(None):
        if a["_id"] in claimed:
            continue
        amt = await arrears_amount(a, emp)
        if amt is not None:
            arrears.append({"id": a["_id"], "period": a["period"], "amount": amt})

    fy_start = int(cfg.get("fy_start_month", 4))
    fy_label, fy_first, fy_last = fy_of(period, fy_start)
    ytd = await (await db.payslips.aggregate([
        {"$match": {"employee_id": emp_id, "status": "published", "period": {"$gte": fy_first, "$lt": period}}},
        {"$group": {"_id": None, "taxable": {"$sum": "$taxable"}, "tds": {"$sum": "$tds"}}}])).to_list(None)
    decl = await db.tax_declarations.find_one({"employee_id": emp_id, "fy": fy_label})
    months_remaining = len(periods_between(period, fy_last))

    doj = emp.get("employment", {}).get("doj")
    yos = ZERO
    if doj:
        yos = (dec((dt.date.fromisoformat(end) - dt.date.fromisoformat(doj)).days) / Decimal("365.25")).quantize(Decimal("0.01"))

    inputs = {"period_days": period_days, "window": [ws, we], "window_days": window_days, "days_recorded": recorded,
              "payable_days": payable, "lop_days": lop, "divisor": divisor, "proration": method,
              "present_days": dec(s.get("present_days")), "paid_leave_days": dec(s.get("paid_leave_days")),
              "holidays": int(s.get("holidays") or 0), "weekly_offs": int(s.get("weekly_offs") or 0),
              "ot_minutes": int((ot[0]["m"] if ot else 0) or 0), "night_minutes": int(s.get("night_minutes") or 0),
              "night_shifts": night_shifts, "oncall_shifts": oncall_shifts, "oncall_minutes": oncall_minutes,
              "standby_days": standby, "differentials": diffs, "encashments": encashments,
              "reimbursements": reimbursements, "allowances": allowances, "loans": loans, "arrears": arrears,
              "years_of_service": yos, "clinical_credential": await _has_clinical_credential(emp_id, end),
              "tds": {"fy": fy_label, "ytd_taxable": dec((ytd[0] if ytd else {}).get("taxable")),
                      "ytd_tds": dec((ytd[0] if ytd else {}).get("tds")), "months_remaining": months_remaining,
                      "regime": (decl or {}).get("regime"), "exemptions": dec((decl or {}).get("exemptions_total"))},
              "employment_type": emp.get("employment", {}).get("type")}
    # salary snapshot (structure + components as of period end)
    include_salary = True
    if run["run_type"] == "fnf":
        include_salary = not await db.payroll_run_employees.find_one({"employee_id": emp_id, "period": period, "run_type": "regular",
                                                                     "run_status": {"$nin": ["cancelled"]}})
    if run["run_type"] == "supplementary":
        include_salary = False
    if include_salary:
        resolved = await cfg_svc.resolve_salary(emp, we)
        if not resolved:
            ex.append({"code": "NO_SALARY", "blocking": False, "message": "No salary assignment; employee excluded"})
            return {}, ex
        sal, struct, comps = resolved
        if not inputs["clinical_credential"]:
            dropped = [c["code"] for c in comps if c.get("requires_clinical_credential")]
            comps = [c for c in comps if not c.get("requires_clinical_credential")]
            if dropped:
                ex.append({"code": "CLINICAL_CREDENTIAL_MISSING", "blocking": False,
                           "message": f"Clinical allowances withheld (no valid credential): {dropped}"})
        inputs.update(salary_id=sal["_id"], ctc_annual=dec(sal["ctc"]), structure_code=struct["code"],
                      structure_version=struct.get("version"), components=comps)
    else:
        inputs.update(salary_id=None, ctc_annual=ZERO, structure_code=None, components=[])
    return inputs, ex


async def arrears_amount(a: dict, emp: dict) -> Decimal | None:
    src = await db.payroll_run_inputs.find_one({"run_id": a["source_run_id"], "employee_id": emp["_id"]})
    if not src:
        return None
    _, end, _ = period_bounds(a["period"])
    resolved = await cfg_svc.resolve_salary(emp, end)
    if not resolved:
        return None
    sal, _, comps = resolved
    inputs = src["inputs"]
    quantum = await rounding_quantum(emp)
    divisor = dec(inputs.get("divisor"))
    factor = min(Decimal("1"), dec(inputs.get("payable_days")) / divisor) if divisor > 0 else ZERO
    v = engine.variables_from_inputs(inputs, dec(sal["ctc"]), factor)
    lines, _ = engine.structure_lines(engine.apply_settings(comps, emp_settings.stored(emp)), v, factor, quantum, [])
    should = sum((pline["amount"] for pline in lines if pline["type"] == "earning"), ZERO)
    paid_rows = await (await db.payroll_line_items.aggregate([
        {"$match": {"run_id": a["source_run_id"], "employee_id": emp["_id"], "source": "structure", "type": "earning"}},
        {"$group": {"_id": None, "s": {"$sum": "$amount"}}}])).to_list(None)
    paid = dec(paid_rows[0]["s"]) if paid_rows else ZERO
    prior = await db.payroll_arrears.find({"employee_id": emp["_id"], "period": a["period"], "status": "paid"}).to_list(None)
    paid += sum((dec(x.get("amount")) for x in prior), ZERO)
    return should - paid


# ---- create ----------------------------------------------------------------------------------------
def _not_included_ex(employee_id: str) -> dict:
    return {"code": "NOT_IN_PAYROLL", "blocking": False, "employee_id": employee_id, "stage": "inputs",
            "message": "Payroll is switched off for this employee (payroll settings)"}


async def create_run(body: dict, p: Principal, ip: str | None) -> dict:
    period = body["period"]
    start, end, _ = period_bounds(period)
    run_type = body.get("run_type", "regular")
    if run_type not in RUN_TYPES:
        raise BusinessRuleError(f"run_type must be one of {RUN_TYPES}", code="VALIDATION_ERROR")
    facility_id = body.get("facility_id")
    if facility_id and not await db.facilities.find_one({"_id": facility_id}):
        raise BusinessRuleError("Facility not found", code="VALIDATION_ERROR")
    emp_ids = body.get("employee_ids") or None
    if run_type == "fnf" and (not emp_ids or len(emp_ids) != 1):
        raise BusinessRuleError("An F&F run is for exactly one employee", code="VALIDATION_ERROR")
    batch = None
    if body.get("batch_id"):
        if run_type != "regular" or facility_id:
            raise BusinessRuleError("A batch run is a regular run for the whole batch", code="VALIDATION_ERROR")
        batch = await db.payroll_batches.find_one({"_id": body["batch_id"]})
        if not batch:
            raise NotFound("Payroll batch not found", code="NOT_FOUND")
        if not batch.get("active", True):
            raise BusinessRuleError("This batch is switched off; switch it on to run payroll", code="BATCH_INACTIVE")
        emp_ids = [m["employee_id"] for m in await db.payroll_batch_members.find({"batch_id": batch["_id"]}, {"employee_id": 1}).to_list(None)]
        if not emp_ids:
            raise BusinessRuleError("This batch has no employees. Add employees to the batch first.", code="BATCH_EMPTY")
    scope_key = emp_ids[0] if run_type == "fnf" else batch["_id"] if batch else (body.get("label") or "default")
    fac_scope = "BATCH" if batch else facility_id or "ALL"
    active_key = f"{period}|{fac_scope}|{run_type}|{scope_key}"
    if await db.payroll_runs.find_one({"active_key": active_key}):
        raise Conflict("A run already exists for this period, scope and type", code="DUPLICATE_RUN")
    if batch:  # batch runs share a period with each other, never with a company-wide or facility run
        if await db.payroll_runs.find_one({"period": period, "run_type": "regular", "active_key": {"$type": "string"},
                                           "batch_id": None}):
            raise Conflict("A company-wide or facility run already exists for this period", code="DUPLICATE_RUN")
    elif run_type == "regular" and await db.payroll_runs.find_one(
            {"period": period, "run_type": "regular", "active_key": {"$type": "string"}, "batch_id": {"$type": "string"}}):
        raise Conflict("This period is being paid by payroll batches; run it from Run payroll", code="DUPLICATE_RUN")
    elif run_type == "regular" and facility_id is None and await db.payroll_runs.find_one(
            {"period": period, "run_type": "regular", "active_key": {"$type": "string"}}):
        raise Conflict("A facility-level regular run already exists for this period", code="DUPLICATE_RUN")
    elif run_type == "regular" and facility_id and await db.payroll_runs.find_one(
            {"period": period, "run_type": "regular", "facility_scope": "ALL", "active_key": {"$type": "string"}}):
        raise Conflict("A group-wide regular run already exists for this period", code="DUPLICATE_RUN")
    jurisdiction = body.get("jurisdiction")
    if not jurisdiction and facility_id:
        fac = await db.facilities.find_one({"_id": facility_id}, {"address": 1, "state": 1})
        jurisdiction = (fac or {}).get("state") or ((fac or {}).get("address") or {}).get("state")
    elif not jurisdiction:  # group-wide run: use the common state when every active facility is in one state
        states = {(f.get("state") or ((f.get("address") or {}) if isinstance(f.get("address"), dict) else {}).get("state"))
                  async for f in db.facilities.find({"active": {"$ne": False}}, {"address": 1, "state": 1})}
        if len(states) == 1:
            jurisdiction = states.pop()

    run = {"_id": new_id(), "period": period, "period_start": start, "period_end": end, "facility_id": facility_id,
           "facility_scope": fac_scope, "run_type": run_type, "label": body.get("label"), "scope_key": scope_key,
           "active_key": active_key, "jurisdiction": jurisdiction, "employee_ids": emp_ids, "status": "creating",
           "maker_id": p.user_id, "computed_by": None, "checker_id": None, "totals": {}, "exceptions": [],
           "fnf_settlement_id": body.get("fnf_settlement_id"), "notes": body.get("notes"),
           "batch_id": batch["_id"] if batch else None, "batch_name": batch["name"] if batch else None,
           "batch_code": batch.get("code") if batch else None, "wizard": bool(batch), "submitted_at": None,
           "created_at": utcnow(), "created_by": p.user_id, "updated_at": utcnow(), "version": 1}
    try:
        await db.payroll_runs.insert_one(run)
    except DuplicateKeyError as exc:
        raise Conflict("A run already exists for this period, scope and type", code="DUPLICATE_RUN") from exc

    try:
        employees = await cfg_svc.employees_in_scope(facility_id, period, emp_ids, include_separated=run_type == "fnf")
        if run_type == "regular":  # leavers before the period start go to F&F only
            employees = [e for e in employees if not ((e.get("separation") or {}).get("separation_date") or "9999") < start]
        exceptions: list[dict] = []
        if run_type != "fnf":  # per-employee setting "include in payroll" switched off
            for e in employees:
                if not emp_settings.included(e):
                    exceptions.append(_not_included_ex(e["_id"]))
            employees = [e for e in employees if emp_settings.included(e)]
        if batch:  # someone moved between batches: never paid twice for one month
            other = [r["_id"] for r in await db.payroll_runs.find(
                {"period": period, "run_type": "regular", "status": {"$ne": "cancelled"}, "_id": {"$ne": run["_id"]}}, {"_id": 1}).to_list(None)]
            paid = {x["employee_id"] for x in await db.payroll_run_inputs.find({"run_id": {"$in": other}}, {"employee_id": 1}).to_list(None)}
            for e in employees:
                if e["_id"] in paid:
                    exceptions.append({"code": "ALREADY_IN_RUN", "blocking": False, "employee_id": e["_id"], "stage": "inputs",
                                       "message": "Already paid for this month in another batch run"})
            employees = [e for e in employees if e["_id"] not in paid]
        cfg = await policy.value("payroll.run", facility_id=facility_id)
        gen = await policy.value("payroll.general", facility_id=facility_id)
        summaries = {r["employee_id"]: r for r in await period_summary(period, [e["_id"] for e in employees])} if employees else {}
        included = 0
        async with transaction() as s:
            for emp in employees:
                inputs, ex = await freeze_inputs(run, emp, summaries.get(emp["_id"]), cfg, gen)
                for x in ex:
                    exceptions.append({**x, "employee_id": emp["_id"], "stage": "inputs"})
                if not inputs:
                    continue
                await db.payroll_run_inputs.insert_one({"_id": new_id(), "run_id": run["_id"], "employee_id": emp["_id"],
                                                        "department_id": emp.get("employment", {}).get("department_id"),
                                                        "facility_id": emp.get("employment", {}).get("facility_id"),
                                                        "inputs": inputs, "frozen_at": utcnow()}, session=s)
                included += 1
            await db.payroll_runs.update_one({"_id": run["_id"]}, {"$set": {
                "status": "created", "inputs_frozen_at": utcnow(), "employee_count": included,
                "input_exceptions": exceptions, "exceptions": exceptions}}, session=s)
    except Exception:
        await db.payroll_runs.delete_one({"_id": run["_id"]})
        await db.payroll_run_inputs.delete_many({"run_id": run["_id"]})
        raise
    await audit("payroll.run.create", "payroll_run", run["_id"], actor_id=p.user_id,
                after={"period": period, "facility_id": facility_id, "run_type": run_type, "employees": included}, ip=ip)
    await publish("payroll.run.created", {"run_id": run["_id"], "period": period, "facility_id": facility_id, "run_type": run_type})
    return await get_run(run["_id"])


# ---- adjustments / exclusions (before approval) -------------------------------------------------------
async def add_adjustment(run_id: str, body: dict, p: Principal, ip: str | None) -> dict:
    run = await get_run(run_id)
    ensure_status(run, EDITABLE, "adjust")
    if not await db.payroll_run_inputs.find_one({"run_id": run_id, "employee_id": body["employee_id"]}):
        raise BusinessRuleError("Employee is not part of this run", code="VALIDATION_ERROR")
    adj = {"id": new_id(), "employee_id": body["employee_id"], "type": body["type"], "label": body["label"],
           "amount": dec(body["amount"]), "taxable": body.get("taxable"), "reason": body.get("reason"),
           "added_by": p.user_id, "added_at": utcnow()}
    await db.payroll_runs.update_one({"_id": run_id}, {"$push": {"adjustments": adj}, "$set": {"status": "created"}})
    await audit("payroll.run.adjust", "payroll_run", run_id, actor_id=p.user_id, after={k: v for k, v in adj.items() if k != "amount"} | {"amount": str(adj["amount"])}, ip=ip)
    return await get_run(run_id)


async def exclude_employee(run_id: str, employee_id: str, reason: str, p: Principal, ip: str | None) -> dict:
    run = await get_run(run_id)
    ensure_status(run, EDITABLE, "exclude from")
    res = await db.payroll_run_inputs.delete_one({"run_id": run_id, "employee_id": employee_id})
    if not res.deleted_count:
        raise BusinessRuleError("Employee is not part of this run", code="VALIDATION_ERROR")
    await db.payroll_line_items.delete_many({"run_id": run_id, "employee_id": employee_id})
    await db.payroll_run_employees.delete_many({"run_id": run_id, "employee_id": employee_id})
    await bonus_svc.release_run(run_id, employee_id)
    await db.payroll_runs.update_one({"_id": run_id}, {"$push": {"excluded": {"employee_id": employee_id, "reason": reason,
                                                                              "by": p.user_id, "at": utcnow()}},
                                                      "$inc": {"employee_count": -1}, "$set": {"status": "created"}})
    await audit("payroll.run.exclude", "payroll_run", run_id, actor_id=p.user_id, after={"employee_id": employee_id, "reason": reason}, ip=ip)
    return await get_run(run_id)


# ---- compute -------------------------------------------------------------------------------------------
async def compute_run(run_id: str, p: Principal, ip: str | None) -> dict:
    run = await get_run(run_id)
    ensure_not_locked(run)
    ensure_status(run, EDITABLE, "compute")
    cfg = await policy.value("payroll.run", facility_id=run.get("facility_id"))
    statutory = await cfg_svc.statutory_for(run.get("jurisdiction"), run["period_end"])
    missing = [t for t in cfg.get("required_statutory", []) if t not in statutory]
    if missing:
        err = {"code": "MISSING_STATUTORY_CONFIG", "message": f"No statutory config active for {missing}", "types": missing}
        await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"status": "compute_failed", "compute_error": err,
                                                                   "computed_by": p.user_id, "updated_at": utcnow()}})
        await audit("payroll.run.compute_failed", "payroll_run", run_id, actor_id=p.user_id, after=err, ip=ip)
        raise BusinessRuleError(err["message"], code="MISSING_STATUTORY_CONFIG", details={"missing": missing,
                                                                                          "jurisdiction": run.get("jurisdiction")})
    quantum = await rounding_quantum(facility_id=run.get("facility_id"))
    month = int(run["period"][5:7])
    adjustments = run.get("adjustments") or []
    exceptions = list(run.get("input_exceptions") or [])
    totals = {"gross": ZERO, "deductions": ZERO, "net": ZERO, "employer": ZERO, "headcount": 0}
    rows = await db.payroll_run_inputs.find({"run_id": run_id}).to_list(None)
    emp_docs = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": [r["employee_id"] for r in rows]}},
                                                              {"payroll_settings": 1}).to_list(None)}
    stat_snapshot = {k: dict(v.items()) for k, v in statutory.items()}
    new_input_ex: list[dict] = []
    try:
        async with transaction() as s:
            await db.payroll_line_items.delete_many({"run_id": run_id}, session=s)
            await db.payroll_run_employees.delete_many({"run_id": run_id}, session=s)
            await bonus_svc.release_run(run_id, session=s)   # recompute-safe: re-claimed below
            for row in rows:
                emp_doc = emp_docs.get(row["employee_id"]) or {}
                if run["run_type"] != "fnf" and not emp_settings.included(emp_doc):
                    # payroll switched off after the run was created: leave them out of this run
                    await db.payroll_run_inputs.delete_one({"_id": row["_id"]}, session=s)
                    x = _not_included_ex(row["employee_id"])
                    new_input_ex.append(x)
                    exceptions.append(x)
                    continue
                inputs = dict(row["inputs"])
                inputs["adjustments"] = [a for a in adjustments if a["employee_id"] == row["employee_id"]]
                inputs["bonuses"] = await bonus_svc.claim_for_run(run_id, row["employee_id"], run["period"], session=s)
                res = engine.compute(components=inputs.get("components") or [], ctc_annual=dec(inputs.get("ctc_annual")),
                                     inputs=inputs, statutory=statutory, tds_ctx=inputs.get("tds") or {}, quantum=quantum,
                                     month=month, employment_type=inputs.get("employment_type"), divisor=dec(inputs.get("divisor")),
                                     defer_emi=bool(cfg.get("defer_emi_on_negative_net", True)),
                                     settings=emp_settings.stored(emp_doc))
                if not await bank_svc.verified_detail(row["employee_id"]) and res["net"] > 0:
                    res["exceptions"].append({"code": "MISSING_BANK_DETAILS", "blocking": False,
                                              "message": "No verified bank details: excluded from the bank file, disbursement blocked"})
                if any(pline["component_code"] == "ARREARS" for pline in res["lines"]):
                    res["exceptions"].append({"code": "ARREARS_INCLUDED", "blocking": False, "message": "Arrears from a back-dated salary change"})
                for ex in res["exceptions"]:
                    exceptions.append({**ex, "employee_id": row["employee_id"], "stage": "compute"})
                # Loss of pay = what the prorated salary components lost against a full month
                lop_amount = sum((dec(pl.get("full_amount")) - dec(pl["amount"]) for pl in res["lines"]
                                  if pl["type"] == "earning" and pl.get("source") == "structure" and pl.get("basis") == "prorated"), ZERO)
                if res["lines"]:
                    await db.payroll_line_items.insert_many([
                        {"_id": new_id(), "run_id": run_id, "employee_id": row["employee_id"], "period": run["period"],
                         "department_id": row.get("department_id"), "facility_id": row.get("facility_id"), **pline}
                        for pline in res["lines"]], session=s)
                await db.payroll_run_employees.insert_one({
                    "_id": new_id(), "run_id": run_id, "employee_id": row["employee_id"], "period": run["period"],
                    "run_type": run["run_type"], "run_status": "computed", "department_id": row.get("department_id"),
                    "facility_id": row.get("facility_id"), "gross": res["gross"], "deductions_total": res["deductions_total"],
                    "employer_total": res["employer_total"], "net": res["net"], "taxable": res["taxable"], "tds": res["tds"],
                    "payable_days": inputs.get("payable_days"), "lop_days": inputs.get("lop_days"), "lop_amount": lop_amount,
                    "proration_factor": res["proration_factor"], "statutory_info": res["statutory_info"],
                    "deferred_emis": res["deferred_emis"],
                    "exceptions": [{k: v for k, v in x.items() if k != "employee_id"} for x in run.get("input_exceptions") or []
                                   if x.get("employee_id") == row["employee_id"]] + res["exceptions"],
                    "lines": res["lines"], "computed_at": utcnow()}, session=s)
                totals["gross"] += res["gross"]
                totals["deductions"] += res["deductions_total"]
                totals["net"] += res["net"]
                totals["employer"] += res["employer_total"]
                totals["lop"] = totals.get("lop", ZERO) + lop_amount
                totals["tds"] = totals.get("tds", ZERO) + res["tds"]
                totals["headcount"] += 1
            totals["cost"] = totals["gross"] + totals["employer"]
            blocking = sum(1 for x in exceptions if x.get("blocking"))
            extra = {"input_exceptions": list(run.get("input_exceptions") or []) + new_input_ex,
                     "employee_count": len(rows) - len(new_input_ex)} if new_input_ex else {}
            await db.payroll_runs.update_one({"_id": run_id}, {"$set": {
                **extra, "status": "computed", "computed_by": p.user_id, "computed_at": utcnow(), "totals": totals,
                "exceptions": exceptions, "blocking_exceptions": blocking, "statutory_snapshot": stat_snapshot,
                "rounding_quantum": str(quantum), "compute_error": None, "updated_at": utcnow()}, "$inc": {"version": 1}}, session=s)
    except Exception as exc:
        await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"status": "compute_failed",
                                                                   "compute_error": {"message": str(exc)[:300]}}})
        raise
    await audit("payroll.run.compute", "payroll_run", run_id, actor_id=p.user_id,
                after={"headcount": totals["headcount"], "blocking_exceptions": blocking}, ip=ip)
    await publish("payroll.run.computed", {"run_id": run_id, "period": run["period"], "facility_id": run.get("facility_id"),
                                           "headcount": totals["headcount"], "blocking_exceptions": blocking})
    if run.get("wizard"):  # step-by-step runs tell Finance only when the payroll officer submits
        return await get_run(run_id)
    await notify_checkers(run, p)
    if blocking:
        await notify("payroll.run.exceptions", user_ids=[run["maker_id"]], channels=("in_app", "email"),
                     title="Payroll exceptions need fixing", body=f"{blocking} blocking exception(s) in {run['period']}",
                     data={"run_id": run_id}, dedupe_key=f"payroll-exc-{run_id}-{utcnow():%Y%m%d%H%M%S}")
    return await get_run(run_id)


async def notify_checkers(run: dict, p: Principal) -> None:
    run_id = run["_id"]
    checkers = [u for u in await users_with_role("finance_approver", run.get("facility_id")) if u not in makers(run) | {p.user_id}]
    await notify("payroll.run.awaiting_approval", user_ids=checkers, channels=("in_app", "email"),
                 title="Payroll run awaiting approval", body=f"{run['period']} ({run['run_type']})",
                 data={"run_id": run_id}, dedupe_key=f"payroll-await-{run_id}-{utcnow():%Y%m%d%H%M%S}")


# ---- approve / reject / lock -------------------------------------------------------------------------------
async def approve_run(run_id: str, p: Principal, comment: str | None, ip: str | None) -> dict:
    run = await get_run(run_id)
    ensure_not_locked(run)
    ensure_status(run, ("computed",), "approve")
    if p.user_id in makers(run):
        raise BusinessRuleError("The maker of a run cannot approve it", code="SELF_APPROVAL_FORBIDDEN", status_code=403)
    if run.get("wizard") and not run.get("submitted_at"):
        raise BusinessRuleError("The payroll officer has not submitted this run yet", code="NOT_SUBMITTED")
    if run.get("blocking_exceptions"):
        raise BusinessRuleError(f"{run['blocking_exceptions']} blocking exception(s) must be fixed and the run recomputed",
                                code="BLOCKING_EXCEPTIONS", details=[x for x in run["exceptions"] if x.get("blocking")][:50])
    res = await db.payroll_runs.update_one({"_id": run_id, "status": "computed", "version": run["version"]}, {"$set": {
        "status": "approved", "checker_id": p.user_id, "approved_at": utcnow(), "approval_comment": comment}, "$inc": {"version": 1}})
    if not res.modified_count:
        raise Conflict("Run changed concurrently; reload", code="VERSION_CONFLICT")
    await audit("payroll.run.approve", "payroll_run", run_id, actor_id=p.user_id, after={"comment": comment}, ip=ip)
    await publish("payroll.run.approved", {"run_id": run_id, "period": run["period"]})
    await notify("payroll.run.approved", user_ids=list(makers(run)), title="Payroll run approved", body=run["period"],
                 data={"run_id": run_id}, dedupe_key=f"payroll-approved-{run_id}")
    cfg = await policy.value("payroll.run", facility_id=run.get("facility_id"))
    if cfg.get("auto_lock_on_approve"):
        return await lock_run(run_id, p, ip)
    return await get_run(run_id)


async def reject_run(run_id: str, p: Principal, reason: str, ip: str | None) -> dict:
    run = await get_run(run_id)
    ensure_not_locked(run)
    ensure_status(run, ("computed", "approved"), "return")
    if p.user_id in makers(run):
        raise BusinessRuleError("The maker of a run cannot review it", code="SELF_APPROVAL_FORBIDDEN", status_code=403)
    await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"status": "returned", "return_reason": reason, "checker_id": None,
                                                               "submitted_at": None, "submitted_by": None,
                                                               "returned_by": p.user_id, "returned_at": utcnow()}, "$inc": {"version": 1}})
    await audit("payroll.run.return", "payroll_run", run_id, actor_id=p.user_id, after={"reason": reason}, ip=ip)
    await notify("payroll.run.returned", user_ids=list(makers(run)), title="Payroll run returned for correction", body=reason,
                 data={"run_id": run_id}, dedupe_key=f"payroll-returned-{run_id}-{utcnow():%Y%m%d%H%M%S}")
    return await get_run(run_id)


async def cancel_run(run_id: str, p: Principal, reason: str, ip: str | None) -> dict:
    run = await get_run(run_id)
    ensure_not_locked(run)
    ensure_status(run, EDITABLE, "cancel")
    await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"status": "cancelled", "active_key": None, "cancel_reason": reason,
                                                               "cancelled_by": p.user_id, "cancelled_at": utcnow()}})
    await db.payroll_run_employees.update_many({"run_id": run_id}, {"$set": {"run_status": "cancelled"}})
    await bonus_svc.release_run(run_id)
    await audit("payroll.run.cancel", "payroll_run", run_id, actor_id=p.user_id, after={"reason": reason}, ip=ip)
    return await get_run(run_id)


async def lock_run(run_id: str, p: Principal, ip: str | None) -> dict:
    run = await get_run(run_id)
    ensure_not_locked(run)
    ensure_status(run, ("approved",), "lock")
    if p.user_id in makers(run):
        raise BusinessRuleError("The maker of a run cannot lock it", code="SELF_APPROVAL_FORBIDDEN", status_code=403)
    now = utcnow()
    results = await db.payroll_run_employees.find({"run_id": run_id}).to_list(None)
    async with transaction() as s:
        res = await db.payroll_runs.update_one({"_id": run_id, "status": "approved"}, {"$set": {
            "status": "locked", "locked_at": now, "locked_by": p.user_id}, "$inc": {"version": 1}}, session=s)
        if not res.modified_count:
            raise Conflict("Run changed concurrently; reload", code="VERSION_CONFLICT")
        await db.payroll_run_employees.update_many({"run_id": run_id}, {"$set": {"run_status": "locked"}}, session=s)
        if run["run_type"] == "regular" and (not run.get("batch_id") or await _all_batches_paid(run, s)):
            await db.period_locks.insert_one({"_id": new_id(), "module": "payroll", "period": run["period"],
                                              "period_end": run["period_end"], "facility_id": run.get("facility_id"),
                                              "run_id": run_id, "locked_by": p.user_id, "locked_at": now}, session=s)
        for r in results:
            emp_doc = await db.employees.find_one({"_id": r["employee_id"]}, {"employment": 1})
            slip = {"_id": new_id(), "employee_id": r["employee_id"], "run_id": run_id, "period": run["period"],
                    "run_type": run["run_type"], "department_id": r.get("department_id"), "facility_id": r.get("facility_id"),
                    "gross": r["gross"], "deductions_total": r["deductions_total"], "net": r["net"],
                    "employer_total": r["employer_total"], "taxable": r["taxable"], "tds": r["tds"],
                    "payable_days": r.get("payable_days"), "lop_days": r.get("lop_days"), "lines": r["lines"],
                    "designation_id": ((emp_doc or {}).get("employment") or {}).get("designation_id"),
                    "pdf_file_id": None, "status": "published", "published_at": now, "created_at": now}
            await db.payslips.update_one({"employee_id": r["employee_id"], "run_id": run_id}, {"$setOnInsert": slip},
                                         upsert=True, session=s)
        await _post_lock_effects(run, results, p, session=s)
    await audit("payroll.run.lock", "payroll_run", run_id, actor_id=p.user_id, after={"period": run["period"]}, ip=ip)
    payload = {"run_id": run_id, "period": run["period"], "facility_id": run.get("facility_id"), "run_type": run["run_type"],
               "totals": {k: str(v) for k, v in (run.get("totals") or {}).items()}}
    await publish("payroll.locked", payload)
    await publish("payroll.run.locked", payload)
    try:
        await generate_payslip_pdfs(run_id, p.user_id)
    except Exception:
        log.exception("payslip PDF generation failed for run %s", run_id)
    try:
        await generate_registers(run_id, p.user_id)
    except Exception:
        log.exception("register generation failed for run %s", run_id)
    return await get_run(run_id)


async def _all_batches_paid(run: dict, session=None) -> bool:
    """A month is closed for everyone only when every active batch with employees has a locked run for it."""
    active = {b["_id"] for b in await db.payroll_batches.find({"active": {"$ne": False}}, {"_id": 1}).to_list(None)}
    used = set(await db.payroll_batch_members.distinct("batch_id", {"batch_id": {"$in": list(active)}}))
    done = {r["batch_id"] for r in await db.payroll_runs.find(
        {"period": run["period"], "run_type": "regular", "batch_id": {"$in": list(used)},
         "$or": [{"status": {"$in": list(FROZEN)}}, {"_id": run["_id"]}]}, {"batch_id": 1}, session=session).to_list(None)}
    return used <= done


async def _post_lock_effects(run: dict, results: list[dict], _p: Principal, session=None) -> None:
    run_id = run["_id"]
    for r in results:
        for pline in r["lines"]:
            src, ref = pline.get("source"), pline.get("ref")
            if src == "loan" and ref:
                ln = await db.loans.find_one({"_id": ref})
                if ln:
                    outstanding = dec(ln["outstanding"]) - dec(pline["amount"])
                    status = "closed" if outstanding <= 0 else ln["status"]
                    await db.loans.update_one({"_id": ref}, {"$set": {"outstanding": max(ZERO, outstanding), "status": status,
                                                                       "updated_at": utcnow()},
                                                             "$push": {"recoveries": {"run_id": run_id, "period": run["period"],
                                                                                      "amount": pline["amount"], "at": utcnow()}}}, session=session)
                    await publish("loan.recovered", {"loan_id": ref, "employee_id": r["employee_id"], "amount": str(pline["amount"]),
                                                     "outstanding": str(max(ZERO, outstanding)), "closed": status == "closed"})
            elif src == "reimbursement" and ref:
                await db.reimbursement_payouts.insert_one({"_id": new_id(), "claim_id": ref, "employee_id": r["employee_id"],
                                                           "approved_amount": pline["amount"], "run_id": run_id, "status": "pending",
                                                           "created_at": utcnow()}, session=session)
            elif src == "allowance" and ref:
                await db.allowance_calculations.update_one({"_id": ref}, {"$set": {"payroll_run_id": run_id, "status": "paid"}}, session=session)
            elif src == "arrears" and ref:
                amt = dec(pline["amount"]) if pline["type"] == "earning" else -dec(pline["amount"])
                await db.payroll_arrears.update_one({"_id": ref}, {"$set": {"status": "paid", "amount": amt, "paid_run_id": run_id,
                                                                             "paid_period": run["period"]}}, session=session)
            elif src == "leave" and ref:
                await db.leave_encashments.update_one({"_id": ref, "status": "approved"}, {"$set": {
                    "status": "paid", "payroll_run_id": run_id, "payroll_period": run["period"], "paid_at": utcnow()}}, session=session)
        for d in r.get("deferred_emis") or []:
            await db.loans.update_one({"_id": d["loan_id"]}, {"$push": {"deferrals": {"run_id": run_id, "period": run["period"],
                                                                                       "amount": d["deferred"]}}}, session=session)


# ---- outputs ----------------------------------------------------------------------------------------------
async def _payslip_header(slip: dict) -> dict:
    emp = await db.employees.find_one({"_id": slip["employee_id"]}) or {}
    e = emp.get("employment", {})
    fac = await db.facilities.find_one({"_id": e.get("facility_id")}, {"name": 1}) if e.get("facility_id") else None
    dept = await db.departments.find_one({"_id": e.get("department_id")}, {"name": 1}) if e.get("department_id") else None
    des = await db.designations.find_one({"_id": e.get("designation_id")}, {"name": 1}) if e.get("designation_id") else None
    bd = await bank_svc.verified_detail(slip["employee_id"])
    pan = decrypt((emp.get("statutory") or {}).get("pan_enc"))
    return {"facility_name": (fac or {}).get("name"), "name": full_name(emp), "employee_code": emp.get("employee_code"),
            "department": (dept or {}).get("name"), "designation": (des or {}).get("name"),
            "bank_masked": (bd or {}).get("account_masked"), "pan_masked": mask(pan)}


async def generate_payslip_pdfs(run_id: str, actor_id: str | None, *, force: bool = False) -> int:
    run = await get_run(run_id)
    if run["status"] not in FROZEN:
        raise BusinessRuleError("Payslips are generated from a locked run only", code="INVALID_STATE")
    q = {"run_id": run_id} if force else {"run_id": run_id, "pdf_file_id": None}
    n = 0
    emp_ids = []
    template = ((await db.system_settings.find_one({"key": "payslip_template"})) or {}).get("value", {}).get("template", "standard")
    async for slip in db.payslips.find(q):
        data = render_payslip(slip, await _payslip_header(slip), template)
        f = await files.save_bytes(data, filename=f"payslip-{slip['period']}-{slip['employee_id']}.pdf", content_type="application/pdf",
                                   owner_type="payslip", owner_id=slip["_id"], uploaded_by=actor_id)
        await db.payslips.update_one({"_id": slip["_id"]}, {"$set": {"pdf_file_id": f["_id"], "pdf_generated_at": utcnow()}})
        emp_ids.append(slip["employee_id"])
        n += 1
    if n:
        await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"payslips_generated_at": utcnow()}})
        await publish("payslip.generated", {"run_id": run_id, "period": run["period"], "employee_ids": emp_ids})
        await notify("payslip.generated", employee_ids=emp_ids, channels=("in_app", "push", "email"),
                     title=f"Your payslip for {run['period']} is available", body="Open the app to view or download it.",
                     data={"run_id": run_id, "period": run["period"]}, dedupe_key=f"payslip-{run_id}")
        await audit("payroll.payslips.generate", "payroll_run", run_id, actor_id=actor_id, after={"count": n})
    return n


def _csv(rows: list[list]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    for r in rows:
        w.writerow([str(x) if x is not None else "" for x in r])
    return buf.getvalue().encode()


async def generate_bank_file(run_id: str, p: Principal, ip: str | None) -> dict:
    run = await get_run(run_id)
    if run["status"] not in FROZEN:
        raise BusinessRuleError("The bank file is generated from a locked run only", code="INVALID_STATE")
    cfg = await policy.value("payroll.run", facility_id=run.get("facility_id"))
    results = await db.payroll_run_employees.find({"run_id": run_id}).to_list(None)
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": [r["employee_id"] for r in results]}},
                                                         {"employee_code": 1, "identity": 1}).to_list(None)}
    rows = [["sr_no", "beneficiary_name", "account_number", "ifsc", "amount", "employee_code", "narration", "debit_account"]]
    blocked, total, count = [], ZERO, 0
    for r in sorted(results, key=lambda x: (emps.get(x["employee_id"], {}).get("employee_code") or "")):
        emp = emps.get(r["employee_id"], {})
        if dec(r["net"]) <= 0:
            if dec(r["net"]) < 0:
                blocked.append({"employee_id": r["employee_id"], "employee_code": emp.get("employee_code"), "reason": "NEGATIVE_NET"})
            continue
        bd = await bank_svc.verified_detail(r["employee_id"])
        acct = bank_svc.full_account_number(bd) if bd else None
        if not bd or not acct:
            blocked.append({"employee_id": r["employee_id"], "employee_code": emp.get("employee_code"),
                            "name": full_name(emp), "reason": "MISSING_VERIFIED_BANK_DETAILS"})
            continue
        count += 1
        total += dec(r["net"])
        rows.append([count, bd["account_holder_name"], acct, bd["ifsc"], f"{dec(r['net']):.2f}", emp.get("employee_code"),
                     f"SALARY {run['period']}", cfg.get("debit_account_ref") or ""])
    f = await files.save_bytes(_csv(rows), filename=f"bank-transfer-{run['period']}-{run_id}.csv", content_type="text/csv",
                               owner_type="payroll_bank_file", owner_id=run_id, uploaded_by=p.user_id)
    doc = {"_id": new_id(), "run_id": run_id, "format": cfg.get("bank_file_format", "neft_csv"), "file_id": f["_id"],
           "storage_key": f["storage_key"], "generated_at": utcnow(), "generated_by": p.user_id, "count": count,
           "total_amount": total, "blocked": blocked, "utr_ref": None, "status": "generated"}
    await db.bank_files.update_many({"run_id": run_id, "status": "generated"}, {"$set": {"status": "superseded"}})
    await db.bank_files.insert_one(doc)
    await audit("payroll.bankfile.generate", "payroll_run", run_id, actor_id=p.user_id,
                after={"count": count, "total": str(total), "blocked": len(blocked)}, ip=ip)
    await publish("bankfile.generated", {"run_id": run_id, "bank_file_id": doc["_id"], "count": count, "total": str(total)})
    return doc


REGISTERS = {
    "PF": (["PF_EE", "PF_ER"], ["employee_code", "name", "pf_wage", "employee_share", "employer_share"]),
    "ESI": (["ESI_EE", "ESI_ER"], ["employee_code", "name", "esi_wage", "employee_share", "employer_share"]),
    "PT": (["PT"], ["employee_code", "name", "gross", "pt"]),
    "TDS": (["TDS"], ["employee_code", "name", "taxable", "tds", "regime"]),
}


async def register_rows(run_id: str, typ: str) -> list[dict]:
    codes, _ = REGISTERS[typ]
    results = await db.payroll_run_employees.find({"run_id": run_id}).to_list(None)
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": [r["employee_id"] for r in results]}},
                                                         {"employee_code": 1, "identity": 1, "statutory": 1}).to_list(None)}
    out = []
    for r in results:
        amounts = {pline["component_code"]: dec(pline["amount"]) for pline in r["lines"] if pline["component_code"] in codes}
        if not amounts:
            continue
        emp = emps.get(r["employee_id"], {})
        info = r.get("statutory_info") or {}
        base = {"employee_id": r["employee_id"], "employee_code": emp.get("employee_code"), "name": full_name(emp)}
        if typ == "PF":
            out.append({**base, "pf_wage": dec(info.get("pf_wage")), "employee_share": amounts.get("PF_EE", ZERO),
                        "employer_share": amounts.get("PF_ER", ZERO), "uan": (emp.get("statutory") or {}).get("uan")})
        elif typ == "ESI":
            out.append({**base, "esi_wage": dec(info.get("esi_wage")), "employee_share": amounts.get("ESI_EE", ZERO),
                        "employer_share": amounts.get("ESI_ER", ZERO)})
        elif typ == "PT":
            out.append({**base, "gross": dec(r["gross"]), "pt": amounts.get("PT", ZERO)})
        else:
            out.append({**base, "taxable": dec(r["taxable"]), "tds": amounts.get("TDS", ZERO), "regime": info.get("tds_regime")})
    return sorted(out, key=lambda x: x.get("employee_code") or "")


async def generate_registers(run_id: str, actor_id: str | None) -> list[dict]:
    run = await get_run(run_id)
    if run["status"] not in FROZEN:
        raise BusinessRuleError("Registers are generated from a locked run only", code="INVALID_STATE")
    docs = []
    for typ, (_, cols) in REGISTERS.items():
        rows = await register_rows(run_id, typ)
        data = _csv([cols] + [[r.get(c) for c in cols] for r in rows])
        f = await files.save_bytes(data, filename=f"{typ.lower()}-register-{run['period']}.csv", content_type="text/csv",
                                   owner_type="statutory_register", owner_id=run_id, uploaded_by=actor_id)
        totals = {c: sum((dec(r.get(c)) for r in rows), ZERO) for c in cols if c not in ("employee_code", "name", "regime")}
        doc = {"_id": new_id(), "run_id": run_id, "period": run["period"], "type": typ, "file_id": f["_id"], "rows": len(rows),
               "totals": totals, "generated_at": utcnow(), "generated_by": actor_id}
        await db.statutory_registers.update_many({"run_id": run_id, "type": typ, "superseded": {"$ne": True}}, {"$set": {"superseded": True}})
        await db.statutory_registers.insert_one(doc)
        docs.append(doc)
    await publish("statutory.registers.ready", {"run_id": run_id, "period": run["period"],
                                                "registers": [{"type": d["type"], "id": d["_id"]} for d in docs]})
    await audit("payroll.registers.generate", "payroll_run", run_id, actor_id=actor_id, after={"types": list(REGISTERS)})
    return docs


async def disburse_run(run_id: str, body: dict, p: Principal, ip: str | None) -> dict:
    run = await get_run(run_id)
    if run["status"] == "disbursed":
        if run.get("utr_ref") == body["utr_ref"]:
            return run  # idempotent repeat
        raise BusinessRuleError("Run is already disbursed", code="ALREADY_DISBURSED")
    if run["status"] != "locked":
        raise BusinessRuleError("Only a locked (approved) run can be disbursed", code="INVALID_STATE")
    if p.user_id in makers(run):
        raise BusinessRuleError("The maker of a run cannot mark it disbursed", code="SELF_APPROVAL_FORBIDDEN", status_code=403)
    bf = await db.bank_files.find_one({"run_id": run_id, "status": "generated"}, sort=[("generated_at", -1)])
    if not bf:
        raise BusinessRuleError("Generate the bank file before disbursing", code="BANK_FILE_REQUIRED")
    now = utcnow()
    paid_on = body.get("paid_on") or now.date().isoformat()
    blocked_ids = {b["employee_id"] for b in bf.get("blocked") or []}
    await db.bank_files.update_one({"_id": bf["_id"]}, {"$set": {"utr_ref": body["utr_ref"], "status": "disbursed", "disbursed_at": now}})
    await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"status": "disbursed", "utr_ref": body["utr_ref"],
                                                               "disbursement_reference": body.get("reference"), "paid_on": paid_on,
                                                               "disbursed_by": p.user_id, "disbursed_at": now}, "$inc": {"version": 1}})
    await db.payroll_run_employees.update_many({"run_id": run_id}, {"$set": {"run_status": "disbursed"}})
    await db.payslips.update_many({"run_id": run_id, "employee_id": {"$nin": list(blocked_ids)}},
                                  {"$set": {"paid_on": paid_on, "payment_status": "paid"}})
    await db.payslips.update_many({"run_id": run_id, "employee_id": {"$in": list(blocked_ids)}},
                                  {"$set": {"payment_status": "blocked"}})
    await db.reimbursement_payouts.update_many({"run_id": run_id, "employee_id": {"$nin": list(blocked_ids)}},
                                               {"$set": {"status": "paid", "paid_on": paid_on}})
    paid_claims = [po["claim_id"] for po in await db.reimbursement_payouts.find({"run_id": run_id, "status": "paid"}).to_list(None)]
    if paid_claims:
        try:  # Reimbursement module contract: it marks the claims paid and publishes reimbursement.paid
            from app.modules.reimbursement.service import mark_paid_via_payroll
            await mark_paid_via_payroll(paid_claims, run["period"], p.user_id)
        except ImportError:
            for cid in paid_claims:
                await publish("reimbursement.paid", {"claim_id": cid, "payout_via": "payroll", "payroll_period": run["period"]})
    await audit("payroll.run.disburse", "payroll_run", run_id, actor_id=p.user_id, after={"utr_ref": body["utr_ref"],
                                                                                          "blocked": len(blocked_ids)}, ip=ip)
    await publish("payroll.disbursed", {"run_id": run_id, "period": run["period"], "utr_ref": body["utr_ref"]})
    paid_emps = [r["employee_id"] for r in await db.payroll_run_employees.find({"run_id": run_id}, {"employee_id": 1}).to_list(None)
                 if r["employee_id"] not in blocked_ids]
    await notify("payroll.salary_credited", employee_ids=paid_emps, channels=("in_app", "push"),
                 title="Salary credited", body=f"Your salary for {run['period']} has been credited.", dedupe_key=f"credited-{run_id}")
    if run["run_type"] == "fnf" and run.get("fnf_settlement_id"):
        from app.modules.payroll.fnf import mark_settled
        await mark_settled(run, p.user_id)
    return await get_run(run_id)
