"""Section 31.12 — Allowance calculation: versioned rules, preview (input snapshot + rule version), run per
period, approve (approver != runner), lock.  Approved/locked calculations feed the payroll run."""
from __future__ import annotations

import datetime as dt
import re
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.rbac import Principal
from app.core.utils import clean, money, new_id, utcnow
from app.modules.attendance.service import period_summary
from app.modules.payroll import formula
from app.modules.payroll.common import (HUNDRED, ZERO, check_period, dec, emp_scope_fields, jsonable, o, period_bounds)
from app.modules.payroll import config as cfg_svc
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(tags=["Payroll — Allowance calculation"])
TYPE_RE = re.compile(r"^[A-Z][A-Z0-9_]{1,20}$")
VAR_RE = re.compile(r"^[a-z][a-z0-9_]{0,40}$")


class Eligibility(BaseModel):
    grade_ids: list[str] = Field(default_factory=list)
    facility_ids: list[str] = Field(default_factory=list)
    department_ids: list[str] = Field(default_factory=list)
    designation_ids: list[str] = Field(default_factory=list)
    employment_types: list[str] = Field(default_factory=list)
    department_types: list[str] = Field(default_factory=list, description="Department types (icu, ot, ward ...); case-insensitive")
    min_years_of_service: Decimal | None = None


METHODS = Literal["fixed", "per_unit", "percent_of_ctc", "percent_of_basic", "formula"]
FREQS = Literal["monthly", "quarterly", "annual", "one_time", "per_event"]


class RuleIn(BaseModel):
    allowance_type: str
    name: str
    rule_code: str | None = Field(None, description="Display code (e.g. ALW-NIGHT); defaults to allowance_type")
    category: str | None = Field(None, description="night_shift | on_call | risk_duty | travel_per_diem | uniform | other")
    eligibility: Eligibility = Field(default_factory=Eligibility)
    calculation_method: METHODS
    rate: Decimal | None = None
    unit_input: str | None = Field(None, description="per_unit: input variable, e.g. travel_days, night_shifts")
    formula: str | None = None
    cap: Decimal | None = None
    frequency: FREQS = "monthly"
    frequency_months: list[int] = Field(default_factory=list)
    taxable: bool = True
    placeholder: bool = Field(False, description="Rate pending HR/Finance confirmation")
    status: Literal["draft", "active"] = Field("active", description="draft versions apply only after /activate")
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    effective_to: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    description: str | None = None

    @field_validator("allowance_type")
    @classmethod
    def _t(cls, v: str) -> str:
        v = v.strip().upper()
        if not TYPE_RE.match(v):
            raise ValueError("allowance_type must be UPPER_SNAKE")
        return v


class RulePatch(BaseModel):
    name: str | None = None
    rule_code: str | None = None
    category: str | None = None
    eligibility: Eligibility | None = None
    calculation_method: METHODS | None = None
    rate: Decimal | None = None
    unit_input: str | None = None
    formula: str | None = None
    cap: Decimal | None = None
    frequency: FREQS | None = None
    taxable: bool | None = None
    placeholder: bool | None = None
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    effective_to: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    description: str | None = None


class PreviewIn(BaseModel):
    period: str
    allowance_type: str | None = None
    facility_id: str | None = None
    employee_ids: list[str] | None = None
    rule_id: str | None = Field(None, description="Preview a specific rule version (draft or active)")
    units: Decimal | None = Field(None, ge=0, description="Override the per-unit input quantity")


class InputsIn(BaseModel):
    employee_id: str
    period: str
    values: dict[str, Decimal]


class ApproveIn(BaseModel):
    approved_amount: Decimal | None = Field(None, ge=0)
    comment: str | None = None


class BulkIn(BaseModel):
    period: str
    allowance_type: str | None = None


def _validate_rule(r: dict) -> None:
    m = r["calculation_method"]
    if m in ("fixed", "per_unit", "percent_of_ctc", "percent_of_basic") and r.get("rate") is None:
        raise BusinessRuleError(f"{m} needs rate", code="VALIDATION_ERROR")
    if m == "per_unit" and not (r.get("unit_input") and VAR_RE.match(r["unit_input"])):
        raise BusinessRuleError("per_unit needs a lower_snake unit_input", code="VALIDATION_ERROR")
    if m == "formula":
        if not r.get("formula"):
            raise BusinessRuleError("formula method needs formula", code="VALIDATION_ERROR")
        bad = [n for n in formula.names(r["formula"]) if not VAR_RE.match(n)]
        if bad:
            raise BusinessRuleError(f"Formula variables must be lower_snake inputs: {bad}", code="VALIDATION_ERROR")


@router.get("/allowance-rules")
async def list_rules(allowance_type: str | None = None, active_on: str | None = None,
                     _: Principal = Depends(require("allowance.configure", "allowance.run", any_of=True))):
    filt: dict[str, Any] = clean({"allowance_type": allowance_type.upper() if allowance_type else None})
    if active_on:
        filt["effective_from"] = {"$lte": active_on}
        filt["$or"] = [{"effective_to": None}, {"effective_to": {"$gte": active_on}}]
    return await present_rules(await db.allowance_rules.find(filt).sort([("allowance_type", 1), ("version", -1)]).to_list(None))


async def present_rules(rules: list[dict]) -> list[dict]:
    from app.core.utils import today_local
    from app.modules.payroll.common import user_refs
    users = await user_refs([r.get("created_by") for r in rules])
    today = today_local().isoformat()
    out_ = []
    for r in rules:
        st = r.get("status", "active")
        if st == "active" and r.get("effective_to") and r["effective_to"] < today:
            st = "superseded"
        out_.append({**o(r), "rule_code": r.get("rule_code") or r["allowance_type"], "display_status": st,
                     "created_by_name": (users.get(r.get("created_by")) or {}).get("name")})
    return out_


@router.post("/allowance-rules", status_code=201, summary="Create a rule or a new version of an allowance type")
async def create_rule(body: RuleIn, request: Request, p: Principal = Depends(require("allowance.configure"))):
    doc = body.model_dump()
    _validate_rule(doc)
    last = await db.allowance_rules.find_one({"allowance_type": body.allowance_type}, sort=[("version", -1)])
    doc.update(_id=new_id(), version=(last or {}).get("version", 0) + 1, status=body.status, created_by=p.user_id,
               created_at=utcnow(), previous_id=(last or {}).get("_id"))
    await db.allowance_rules.insert_one(doc)
    await audit("allowance.rule.create", "allowance_rule", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return (await present_rules([doc]))[0]


@router.post("/allowance-rules/{rule_id}/versions", status_code=201, summary="New draft version of an allowance type (copy + changes)")
async def new_version(rule_id: str, body: RulePatch, request: Request, p: Principal = Depends(require("allowance.configure"))):
    base = await get_or_404(db.allowance_rules, rule_id, "Allowance rule")
    if await db.allowance_rules.find_one({"allowance_type": base["allowance_type"], "status": "draft"}):
        raise BusinessRuleError("A draft version already exists; edit or activate it", code="DRAFT_EXISTS")
    last = await db.allowance_rules.find_one({"allowance_type": base["allowance_type"]}, sort=[("version", -1)])
    changes = body.model_dump(exclude_unset=True, mode="python")
    if "eligibility" in changes and changes["eligibility"] is not None:
        changes["eligibility"] = Eligibility(**changes["eligibility"]).model_dump()
    doc = {**{k: v for k, v in base.items() if k not in ("_id", "created_at", "created_by", "activated_at", "activated_by")},
           **changes, "_id": new_id(), "version": last["version"] + 1, "status": "draft", "effective_to": changes.get("effective_to"),
           "created_by": p.user_id, "created_at": utcnow(), "previous_id": base["_id"]}
    _validate_rule(doc)
    await db.allowance_rules.insert_one(doc)
    await audit("allowance.rule.version", "allowance_rule", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return (await present_rules([doc]))[0]


@router.patch("/allowance-rules/{rule_id}", summary="Edit a draft version (active versions are immutable)")
async def patch_rule(rule_id: str, body: RulePatch, request: Request, p: Principal = Depends(require("allowance.configure"))):
    cur = await get_or_404(db.allowance_rules, rule_id, "Allowance rule")
    if cur.get("status") != "draft":
        raise BusinessRuleError("Only draft versions can be edited; create a new version instead", code="INVALID_STATE")
    changes = body.model_dump(exclude_unset=True, mode="python")
    if "eligibility" in changes and changes["eligibility"] is not None:
        changes["eligibility"] = Eligibility(**changes["eligibility"]).model_dump()
    new = {**cur, **changes}
    _validate_rule(new)
    await db.allowance_rules.replace_one({"_id": rule_id}, {**new, "updated_at": utcnow(), "updated_by": p.user_id})
    await audit("allowance.rule.update", "allowance_rule", rule_id, actor_id=p.user_id, before=cur, after=new, ip=client_ip(request))
    return (await present_rules([await db.allowance_rules.find_one({"_id": rule_id})]))[0]


@router.post("/allowance-rules/{rule_id}/activate", summary="Activate a draft from its effective date; earlier open versions are end-dated")
async def activate_rule(rule_id: str, request: Request, p: Principal = Depends(require("allowance.configure"))):
    rule = await get_or_404(db.allowance_rules, rule_id, "Allowance rule")
    if rule.get("status") != "draft":
        raise BusinessRuleError(f"Rule version is {rule.get('status')}", code="INVALID_STATE")
    await _ensure_unlocked(rule["effective_from"][:7])
    end = (dt.date.fromisoformat(rule["effective_from"]) - dt.timedelta(days=1)).isoformat()
    await db.allowance_rules.update_many({"allowance_type": rule["allowance_type"], "status": "active", "_id": {"$ne": rule_id},
                                          "effective_from": {"$lt": rule["effective_from"]},
                                          "$or": [{"effective_to": None}, {"effective_to": {"$gte": rule["effective_from"]}}]},
                                         {"$set": {"effective_to": end}})
    await db.allowance_rules.update_one({"_id": rule_id}, {"$set": {"status": "active", "activated_at": utcnow(), "activated_by": p.user_id}})
    await audit("allowance.rule.activate", "allowance_rule", rule_id, actor_id=p.user_id,
                after={"allowance_type": rule["allowance_type"], "version": rule["version"]}, ip=client_ip(request))
    return (await present_rules([await db.allowance_rules.find_one({"_id": rule_id})]))[0]


async def _rule_for(allowance_type: str, on_date: str) -> dict | None:
    return await db.allowance_rules.find_one({"allowance_type": allowance_type, "status": "active", "effective_from": {"$lte": on_date},
                                              "$or": [{"effective_to": None}, {"effective_to": {"$gte": on_date}}]},
                                             sort=[("version", -1)])


@router.put("/allowance-inputs", summary="Record per-period inputs (travel days, sessions ...) for an employee")
async def put_inputs(body: InputsIn, request: Request, p: Principal = Depends(require("allowance.run"))):
    check_period(body.period)
    await _ensure_unlocked(body.period)
    bad = [k for k in body.values if not VAR_RE.match(k)]
    if bad:
        raise BusinessRuleError(f"Input names must be lower_snake: {bad}", code="VALIDATION_ERROR")
    await db.allowance_inputs.update_one({"employee_id": body.employee_id, "period": body.period},
                                         {"$set": {"values": body.values, "updated_by": p.user_id, "updated_at": utcnow()},
                                          "$setOnInsert": {"_id": new_id()}}, upsert=True)
    await audit("allowance.inputs.update", "employee", body.employee_id, actor_id=p.user_id, after={"period": body.period}, ip=client_ip(request))
    return o(await db.allowance_inputs.find_one({"employee_id": body.employee_id, "period": body.period}))


async def _ensure_unlocked(period: str) -> None:
    if await db.period_locks.find_one({"module": "allowance", "period": period}):
        raise BusinessRuleError("Allowance period is locked; use a reversal", code="PERIOD_LOCKED")


def _eligible(rule: dict, emp: dict, yos: Decimal, dept_type: str | None = None) -> tuple[bool, str | None]:
    el, e = rule.get("eligibility") or {}, emp.get("employment", {})
    for key, val in (("grade_ids", e.get("grade_id")), ("facility_ids", e.get("facility_id")), ("department_ids", e.get("department_id")),
                     ("designation_ids", e.get("designation_id")), ("employment_types", e.get("type"))):
        if el.get(key) and val not in el[key]:
            return False, f"{key[:-1] if key.endswith('s') else key} not eligible"
    if el.get("department_types") and (dept_type or "").lower() not in {t.lower() for t in el["department_types"]}:
        return False, "department type not eligible"
    if el.get("min_years_of_service") is not None and yos < dec(el["min_years_of_service"]):
        return False, "years of service below minimum"
    return True, None


def _due_this_period(rule: dict, month: int) -> bool:
    f = rule.get("frequency", "monthly")
    if f in ("monthly", "one_time", "per_event"):
        return True
    months = rule.get("frequency_months") or ([3, 6, 9, 12] if f == "quarterly" else [3])
    return month in months


async def _basic_monthly(emp: dict, on_date: str) -> Decimal | None:
    """Full-month BASIC from the employee's salary structure (percent_of_basic rules)."""
    from app.modules.payroll.engine import structure_lines, variables_from_inputs
    try:
        res = await cfg_svc.resolve_salary(emp, on_date)
    except BusinessRuleError:
        return None
    if not res:
        return None
    sal, _, comps = res
    _, full = structure_lines(comps, variables_from_inputs({"payable_days": 30, "period_days": 30}, dec(sal["ctc"]), Decimal("1")),
                              Decimal("1"), Decimal("0.01"), [])
    return full.get("BASIC")


def _explain(rule: dict, snapshot: dict, amount: Decimal, ok: bool, why: str | None) -> str:
    if not ok:
        return f"Not eligible: {why}" if why else "Not eligible"
    m, rate = rule["calculation_method"], rule.get("rate")
    cap = f", capped at {rule['cap']}" if rule.get("cap") is not None else ""
    if m == "fixed":
        return f"Fixed {rate} per month{cap} = {amount}"
    if m == "per_unit":
        return f"{snapshot.get(rule['unit_input'], 0)} {rule['unit_input']} × {rate}{cap} = {amount}"
    if m == "percent_of_ctc":
        return f"{rate}% of monthly CTC {snapshot.get('ctc_monthly')}{cap} = {amount}"
    if m == "percent_of_basic":
        return f"{rate}% of BASIC {snapshot.get('basic_monthly')}{cap} = {amount}"
    return f"{rule.get('formula')}{cap} = {amount}"


async def calculate(period: str, allowance_type: str | None, facility_id: str | None, employee_ids: list[str] | None,
                    rule_id: str | None = None, units: Decimal | None = None) -> list[dict]:
    start, end, _ = period_bounds(period)
    month = int(period[5:7])
    if rule_id:
        r = await get_or_404(db.allowance_rules, rule_id, "Allowance rule")
        rules = {r["allowance_type"]: r}
    else:
        types = [allowance_type.upper()] if allowance_type else sorted(await db.allowance_rules.distinct("allowance_type", {"status": "active"}))
        rules = {t: r for t in types if (r := await _rule_for(t, end))}
    emps = await cfg_svc.employees_in_scope(facility_id, period, employee_ids, include_separated=False)
    summaries = {r["employee_id"]: r for r in await period_summary(period, [e["_id"] for e in emps])} if emps else {}
    dept_types = {d["_id"]: d.get("type") for d in await db.departments.find({}, {"type": 1}).to_list(None)}
    out: list[dict] = []
    for emp in emps:
        s = summaries.get(emp["_id"], {})
        doj = emp.get("employment", {}).get("doj")
        yos = (dec((dt.date.fromisoformat(end) - dt.date.fromisoformat(doj)).days) / Decimal("365.25")).quantize(Decimal("0.01")) if doj else ZERO
        roster = await db.roster_assignments.find({"employee_id": emp["_id"], "date": {"$gte": start, "$lte": end},
                                                   "status": "assigned", "type": "shift"}).to_list(None)
        extra = (await db.allowance_inputs.find_one({"employee_id": emp["_id"], "period": period}) or {}).get("values") or {}
        sal = await cfg_svc.salary_as_of(emp["_id"], end)
        e = emp.get("employment", {})
        snapshot = {"grade_id": e.get("grade_id"), "facility_id": e.get("facility_id"), "department_id": e.get("department_id"),
                    "designation_id": e.get("designation_id"), "employment_type": e.get("type"), "years_of_service": yos,
                    "payable_days": dec(s.get("payable_days")), "present_days": dec(s.get("present_days")),
                    "night_shifts": dec(sum(1 for a in roster if a.get("is_night"))),
                    "oncall_shifts": dec(sum(1 for a in roster if a.get("oncall"))),
                    "ctc_monthly": (dec(sal["ctc"]) / 12).quantize(Decimal("0.01")) if sal else ZERO,
                    **{k: dec(v) for k, v in extra.items()}}
        if any(r["calculation_method"] == "percent_of_basic" for r in rules.values()):
            basic = await _basic_monthly(emp, end)
            if basic is not None:
                snapshot["basic_monthly"] = basic.quantize(Decimal("0.01"))
        for t, rule in rules.items():
            snap = dict(snapshot)
            if units is not None and rule.get("unit_input"):
                snap[rule["unit_input"]] = dec(units)
            ok, why = _eligible(rule, emp, yos, dept_types.get(e.get("department_id")))
            if ok and not _due_this_period(rule, month):
                ok, why = False, "not due this period (frequency)"
            if ok and rule.get("frequency") == "one_time" and await db.allowance_calculations.find_one(
                    {"employee_id": emp["_id"], "allowance_type": t, "status": {"$in": ["approved", "locked", "paid"]}}):
                ok, why = False, "one-time allowance already granted"
            amount, err = ZERO, None
            if ok:
                vars_ = {k: v for k, v in snap.items() if isinstance(v, Decimal)}
                m = rule["calculation_method"]
                try:
                    if m == "fixed":
                        amount = dec(rule["rate"])
                    elif m == "per_unit":
                        if rule["unit_input"] not in vars_:
                            raise BusinessRuleError(f"Missing input '{rule['unit_input']}'", code="MISSING_INPUT")
                        amount = vars_[rule["unit_input"]] * dec(rule["rate"])
                    elif m == "percent_of_ctc":
                        if not sal:
                            raise BusinessRuleError("No salary assignment", code="MISSING_INPUT")
                        amount = snap["ctc_monthly"] * dec(rule["rate"]) / HUNDRED
                    elif m == "percent_of_basic":
                        if "basic_monthly" not in snap:
                            raise BusinessRuleError("No salary assignment with a BASIC component", code="MISSING_INPUT")
                        amount = snap["basic_monthly"] * dec(rule["rate"]) / HUNDRED
                    else:
                        amount = formula.evaluate(rule["formula"], vars_)
                except BusinessRuleError as exc:
                    ok, err = False, exc.message
                if rule.get("cap") is not None:
                    amount = min(amount, dec(rule["cap"]))
                amount = money(max(ZERO, amount))
            out.append({"employee_id": emp["_id"], **emp_scope_fields(emp), "period": period, "allowance_type": t,
                        "allowance_name": rule["name"], "rule_code": rule.get("rule_code") or t, "rule_id": rule["_id"],
                        "rule_version": rule["version"], "calculation_method": rule["calculation_method"],
                        "taxable": rule.get("taxable", True), "input_snapshot": snap, "eligible": ok, "reason": why or err,
                        "calculated_amount": amount, "explanation": _explain(rule, snap, amount, ok, why or err)})
    return out


@router.post("/allowance-calculations/preview", summary="Repeatable preview: inputs, rule version and result (not stored)")
async def preview(body: PreviewIn, _: Principal = Depends(require("allowance.run", "allowance.configure", any_of=True))):
    from app.modules.payroll.common import emp_refs
    check_period(body.period)
    rows = await calculate(body.period, body.allowance_type, body.facility_id, body.employee_ids, body.rule_id, body.units)
    refs = await emp_refs([r["employee_id"] for r in rows])
    return jsonable([{**r, "employee": refs.get(r["employee_id"])} for r in rows])


@router.post("/allowance-calculations/run", summary="Calculate and store results (replaces un-approved results for the period)")
async def run_calc(body: PreviewIn, request: Request, p: Principal = Depends(require("allowance.run"))):
    check_period(body.period)
    await _ensure_unlocked(body.period)
    rows = [r for r in await calculate(body.period, body.allowance_type, body.facility_id, body.employee_ids) if r["eligible"]]
    stored = skipped = 0
    for r in rows:
        key = {"employee_id": r["employee_id"], "period": r["period"], "allowance_type": r["allowance_type"]}
        if await db.allowance_calculations.find_one({**key, "status": {"$in": ["approved", "locked", "paid"]}}):
            skipped += 1
            continue
        await db.allowance_calculations.delete_many({**key, "status": "calculated"})
        await db.allowance_calculations.insert_one({"_id": new_id(), **r, "approved_amount": None, "status": "calculated",
                                                    "run_by": p.user_id, "run_at": utcnow(), "payroll_run_id": None})
        stored += 1
    await audit("allowance.run", "allowance_period", body.period, actor_id=p.user_id, after={"stored": stored, "skipped": skipped},
                ip=client_ip(request))
    return {"period": body.period, "stored": stored, "skipped_already_approved": skipped}


@router.get("/allowance-calculations")
async def list_calcs(period: str | None = None, status: str | None = None, employee_id: str | None = None, q: str | None = None,
                     p: Principal = Depends(require("allowance.run", "allowance.configure", any_of=True))):
    from app.modules.payroll.common import emp_ids_matching, emp_refs
    perm = "allowance.run" if p.has("allowance.run") else "allowance.configure"
    filt = {**clean({"period": period, "status": status, "employee_id": employee_id}), **p.filter(perm)}
    ids = await emp_ids_matching(q)
    if ids is not None:
        filt = {"$and": [filt, {"employee_id": {"$in": ids}}]}
    rows = await db.allowance_calculations.find(filt).sort([("period", -1), ("employee_id", 1)]).to_list(2000)
    refs = await emp_refs([r["employee_id"] for r in rows])
    return [{**o(r), "employee": refs.get(r["employee_id"]), "rule_code": r.get("rule_code") or r["allowance_type"]} for r in rows]


@router.get("/allowance-calculations/periods", summary="Per-period summary: status (open|calculated|approved|locked), totals, who ran/approved/locked")
async def calc_periods(_p: Principal = Depends(require("allowance.run", "allowance.configure", any_of=True))):
    from app.core.utils import today_local
    from app.modules.payroll.common import user_refs
    rows = await (await db.allowance_calculations.aggregate([
        {"$group": {"_id": "$period", "count": {"$sum": 1}, "statuses": {"$addToSet": "$status"},
                    "total": {"$sum": {"$ifNull": ["$approved_amount", "$calculated_amount"]}},
                    "run_by": {"$last": "$run_by"}, "run_at": {"$max": "$run_at"},
                    "approved_by": {"$last": "$approved_by"}, "approved_at": {"$max": "$approved_at"}}}])).to_list(None)
    locks = {ln["period"]: ln for ln in await db.period_locks.find({"module": "allowance"}).to_list(None)}
    users = await user_refs([r.get(k) for r in rows for k in ("run_by", "approved_by")] + [ln.get("locked_by") for ln in locks.values()])
    by = {r["_id"]: r for r in rows}
    today = today_local()
    cur = f"{today.year}-{today.month:02d}"
    prev = f"{today.year - (today.month == 1)}-{(today.month - 2) % 12 + 1:02d}"
    out_ = []
    for per in sorted(set(by) | set(locks) | {cur, prev}, reverse=True):
        r, lk = by.get(per) or {}, locks.get(per)
        sts = set(r.get("statuses") or [])
        status = "locked" if lk else "calculated" if "calculated" in sts else "approved" if sts & {"approved", "paid"} else "open"
        ru, au, lu = users.get(r.get("run_by")) or {}, users.get(r.get("approved_by")) or {}, users.get((lk or {}).get("locked_by")) or {}
        out_.append({"period": per, "status": status, "count": r.get("count", 0), "total": dec(r.get("total")),
                     "run_by_name": ru.get("name"), "run_by_id": ru.get("id"), "run_at": r.get("run_at"),
                     "approved_by_name": au.get("name") if status != "calculated" else None, "approved_at": r.get("approved_at") if status != "calculated" else None,
                     "locked_by_name": lu.get("name"), "locked_at": (lk or {}).get("locked_at")})
    return jsonable(out_)


async def _approve_one(calc: dict, p: Principal, amount: Decimal | None, comment: str | None) -> None:
    if calc["status"] != "calculated":
        raise BusinessRuleError(f"Calculation is {calc['status']}", code="INVALID_STATE")
    if calc.get("run_by") == p.user_id:
        raise Forbidden("The user who ran the calculation cannot approve it", code="SELF_APPROVAL_FORBIDDEN")
    if p.employee_id and p.employee_id == calc["employee_id"]:
        raise Forbidden("You cannot approve your own allowance", code="SELF_APPROVAL_FORBIDDEN")
    approved = money(amount) if amount is not None else calc["calculated_amount"]
    await db.allowance_calculations.update_one({"_id": calc["_id"], "status": "calculated"}, {"$set": {
        "status": "approved", "approved_amount": approved, "approved_by": p.user_id, "approved_at": utcnow(), "comment": comment}})


@router.post("/allowance-calculations/approve", summary="Approve all calculated results for a period")
async def approve_bulk(body: BulkIn, request: Request, p: Principal = Depends(require("allowance.run"))):
    await _ensure_unlocked(body.period)
    filt = {"period": body.period, "status": "calculated", **clean({"allowance_type": body.allowance_type})}
    n = 0
    for c in await db.allowance_calculations.find(filt).to_list(None):
        await _approve_one(c, p, None, None)
        n += 1
    await audit("allowance.approve_bulk", "allowance_period", body.period, actor_id=p.user_id, after={"approved": n}, ip=client_ip(request))
    return {"approved": n}


@router.post("/allowance-calculations/lock", summary="Lock the period's approved results (no edits without reversal)")
async def lock_period(body: BulkIn, request: Request, p: Principal = Depends(require("allowance.run"))):
    check_period(body.period)
    await _ensure_unlocked(body.period)
    pending = await db.allowance_calculations.count_documents({"period": body.period, "status": "calculated"})
    if pending:
        raise BusinessRuleError(f"{pending} calculation(s) are not yet approved", code="PENDING_CALCULATIONS")
    _, end, _ = period_bounds(body.period)
    res = await db.allowance_calculations.update_many({"period": body.period, "status": "approved"},
                                                      {"$set": {"status": "locked", "locked_at": utcnow(), "locked_by": p.user_id}})
    await db.period_locks.insert_one({"_id": new_id(), "module": "allowance", "period": body.period, "period_end": end,
                                      "locked_by": p.user_id, "locked_at": utcnow()})
    await audit("allowance.lock", "allowance_period", body.period, actor_id=p.user_id, after={"locked": res.modified_count}, ip=client_ip(request))
    await publish("allowance.period.locked", {"period": body.period, "count": res.modified_count})
    return {"period": body.period, "locked": res.modified_count}


@router.post("/allowance-calculations/{calc_id}/approve")
async def approve_one(calc_id: str, request: Request, body: ApproveIn | None = None, p: Principal = Depends(require("allowance.run"))):
    calc = await get_or_404(db.allowance_calculations, calc_id, "Allowance calculation")
    await _ensure_unlocked(calc["period"])
    p.ensure_access("allowance.run", employee_id=calc["employee_id"], department_id=calc.get("department_id"),
                    facility_id=calc.get("facility_id"))
    body = body or ApproveIn()
    await _approve_one(calc, p, body.approved_amount, body.comment)
    await audit("allowance.approve", "allowance_calculation", calc_id, actor_id=p.user_id,
                after={"approved_amount": str(body.approved_amount) if body.approved_amount is not None else "as calculated"},
                ip=client_ip(request))
    return o(await db.allowance_calculations.find_one({"_id": calc_id}))
