"""Payroll configuration: salary components, structures, employee salary assignment, statutory configs,
tax declarations.  Everything is effective-dated; runs snapshot what they used, so new versions never
change past runs."""
from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator
from pymongo import DESCENDING

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.rbac import Principal
from app.core.utils import clean, new_id, today_local, utcnow
from app.modules.payroll import emp_settings, formula
from app.modules.payroll.common import (CODE_RE, EMPLOYED_STATES, RESERVED_CODES, STATUTORY_TYPES, ZERO, dec,
                                        emp_ids_matching, emp_refs, employee_or_404, ensure_emp_access, fy_of,
                                        jsonable, o, os_, period_bounds, user_refs)
from app.modules.payroll.engine import is_input_var
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(tags=["Payroll — Configuration"])
DATE = r"^\d{4}-\d{2}-\d{2}$"
COMPONENT_TYPES = ("earning", "deduction", "employer_contribution")
PARAM_FIELDS = ("amount", "percent", "of_component", "formula", "rate", "rate_formula", "input", "cap")


async def last_locked_payroll_end() -> str | None:
    doc = await db.period_locks.find_one({"module": "payroll"}, sort=[("period_end", DESCENDING)])
    return doc["period_end"] if doc else None


async def _guard_locked(effective_from: str) -> None:
    locked = await last_locked_payroll_end()
    if locked and effective_from <= locked:
        raise BusinessRuleError(f"effective_from falls in a locked payroll period (locked through {locked})",
                                code="RUN_LOCKED")


# =========================================================================================
# Components
# =========================================================================================
class ComponentIn(BaseModel):
    code: str
    name: str
    type: Literal["earning", "deduction", "employer_contribution"]
    method: Literal["fixed", "percent", "formula", "rate", "balance"] = "fixed"
    amount: Decimal | None = None
    percent: Decimal | None = None
    of_component: str | None = None
    formula: str | None = None
    rate: Decimal | None = None
    rate_formula: str | None = None
    input: str | None = Field(None, description="rate method: input quantity, e.g. ot_hours, night_shifts, diff_NIGHT_shifts")
    cap: Decimal | None = None
    basis: Literal["full", "prorated"] | None = None
    flags: dict[str, bool] = Field(default_factory=dict, description="taxable, pf_applicable, esi_applicable ...")
    order: int = Field(..., ge=0)
    category: str | None = Field(None, description="basic | hra | night | on_call | shift_differential | overtime | risk | locum ...")
    requires_clinical_credential: bool = False
    needs_confirmation: bool = Field(False, description="Rate/eligibility is a placeholder pending HR/Finance confirmation")
    effective_from: str = Field(..., pattern=DATE)
    description: str | None = None

    @field_validator("code")
    @classmethod
    def _code(cls, v: str) -> str:
        v = v.strip().upper()
        if not CODE_RE.match(v):
            raise ValueError("code must be UPPER_SNAKE (2-31 chars)")
        return v


class ComponentPatch(BaseModel):
    name: str | None = None
    method: Literal["fixed", "percent", "formula", "rate", "balance"] | None = None
    amount: Decimal | None = None
    percent: Decimal | None = None
    of_component: str | None = None
    formula: str | None = None
    rate: Decimal | None = None
    rate_formula: str | None = None
    input: str | None = None
    cap: Decimal | None = None
    basis: Literal["full", "prorated"] | None = None
    flags: dict[str, bool] | None = None
    order: int | None = None
    category: str | None = None
    requires_clinical_credential: bool | None = None
    needs_confirmation: bool | None = None
    description: str | None = None
    active: bool | None = None
    effective_from: str = Field(..., pattern=DATE, description="New version effective date (same date = edit that version)")


async def components_as_of(on_date: str) -> dict[str, dict]:
    pipeline = [{"$match": {"effective_from": {"$lte": on_date}}}, {"$sort": {"effective_from": -1}},
                {"$group": {"_id": "$code", "doc": {"$first": "$$ROOT"}}}]
    rows = await (await db.salary_components.aggregate(pipeline)).to_list(None)
    return {r["_id"]: r["doc"] for r in rows if r["doc"].get("active", True)}


def check_references(c: dict, order_of: dict[str, int], scope_label: str = "configured components") -> None:
    """Percent/formula may reference only *earlier* components (no forward refs, no cycles)."""
    my_order = c.get("order", 0)
    refs: set[str] = set()
    if c.get("method") == "percent":
        refs.add(c.get("of_component") or "")
    for key in ("formula", "rate_formula"):
        if c.get(key):
            for n in formula.names(c[key]):
                if is_input_var(n):
                    continue
                refs.add(n)
    if c.get("method") == "rate" and c.get("input") and not is_input_var(c["input"]):
        raise BusinessRuleError(f"{c['code']}: unknown input '{c['input']}'", code="VALIDATION_ERROR")
    for r in refs:
        if r == c["code"]:
            raise BusinessRuleError(f"{c['code']} cannot reference itself", code="FORWARD_REFERENCE")
        if r not in order_of:
            raise BusinessRuleError(f"{c['code']} references '{r}', which is not an input or one of the {scope_label}",
                                    code="VALIDATION_ERROR")
        if order_of[r] >= my_order:
            raise BusinessRuleError(f"{c['code']} references {r}, which is not evaluated earlier (order {order_of[r]} >= {my_order})",
                                    code="FORWARD_REFERENCE")


def validate_component(c: dict) -> None:
    if c["code"] in RESERVED_CODES:
        raise BusinessRuleError(f"{c['code']} is reserved for engine-generated lines", code="VALIDATION_ERROR")
    m = c.get("method")
    need = {"fixed": ["amount"], "percent": ["percent", "of_component"], "formula": ["formula"], "rate": ["input"], "balance": []}[m]
    missing = [f for f in need if c.get(f) in (None, "")]
    if missing:
        raise BusinessRuleError(f"method '{m}' requires {missing}", code="VALIDATION_ERROR")
    if m == "balance" and c["type"] != "earning":
        raise BusinessRuleError("balance method is only valid for earnings", code="VALIDATION_ERROR")
    if (c.get("flags") or {}).get("pf_applicable") and c["type"] != "earning":
        raise BusinessRuleError("A PF-applicable component must be an earning", code="VALIDATION_ERROR")
    for key in ("formula", "rate_formula"):
        if c.get(key):
            formula.parse(c[key])
    if not c.get("basis"):
        c["basis"] = "full" if m == "rate" else "prorated"


@router.get("/payroll/components")
async def list_components(on_date: str | None = None, include_history: bool = False,
                          _: Principal = Depends(require("payroll.structure.manage", "payroll.view", any_of=True))):
    if include_history:
        return os_(await db.salary_components.find({}).sort([("order", 1), ("effective_from", -1)]).to_list(None))
    comps = await components_as_of(on_date or "9999-12-31")
    return os_(sorted(comps.values(), key=lambda x: (x.get("order", 0), x["code"])))


@router.post("/payroll/components", status_code=201)
async def create_component(body: ComponentIn, request: Request, p: Principal = Depends(require("payroll.structure.manage"))):
    await _guard_locked(body.effective_from)
    if await db.salary_components.find_one({"code": body.code}):
        raise Conflict(f"Component {body.code} exists; PATCH it to add a version", code="DUPLICATE_CODE")
    doc = {"_id": new_id(), **body.model_dump(), "active": True}
    validate_component(doc)
    others = await components_as_of(body.effective_from)
    check_references(doc, {k: v.get("order", 0) for k, v in others.items()})
    stamp_new(doc, p.user_id)
    await db.salary_components.insert_one(doc)
    await audit("payroll.component.create", "salary_component", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return o(doc)


@router.patch("/payroll/components/{component_id}")
async def patch_component(component_id: str, body: ComponentPatch, request: Request,
                          p: Principal = Depends(require("payroll.structure.manage"))):
    cur = await get_or_404(db.salary_components, component_id, "Component")
    await _guard_locked(body.effective_from)
    changes = dict(body.model_dump(exclude_unset=True).items())
    new = {**cur, **changes}
    validate_component(new)
    others = await components_as_of(body.effective_from)
    others.pop(cur["code"], None)
    order_of = {k: v.get("order", 0) for k, v in others.items()}
    check_references(new, order_of)
    # a dependent component must still come after this one
    for other in others.values():
        if new["code"] in _refs_of(other) and other.get("order", 0) <= new.get("order", 0):
            raise BusinessRuleError(f"{other['code']} depends on {new['code']} and would no longer come after it",
                                    code="FORWARD_REFERENCE")
    if body.effective_from == cur["effective_from"]:
        new["version"] = cur.get("version", 1) + 1
        new["updated_at"], new["updated_by"] = utcnow(), p.user_id
        await db.salary_components.replace_one({"_id": component_id}, new)
    else:
        existing = await db.salary_components.find_one({"code": cur["code"], "effective_from": body.effective_from})
        if existing:
            raise Conflict("A version with this effective date exists; patch that one", code="DUPLICATE_CODE")
        new = stamp_new({**new, "_id": new_id(), "version": 1, "created_at": utcnow()}, p.user_id)
        new["previous_id"] = cur["_id"]
        await db.salary_components.insert_one(new)
    await audit("payroll.component.update", "salary_component", new["_id"], actor_id=p.user_id, before=cur, after=new,
                ip=client_ip(request))
    return o(new)


def _refs_of(c: dict) -> set[str]:
    refs = {c.get("of_component")} if c.get("method") == "percent" else set()
    for key in ("formula", "rate_formula"):
        if c.get(key):
            refs |= {n for n in formula.names(c[key]) if not is_input_var(n)}
    return refs


INPUT_LABELS = {
    "ctc_monthly": "Monthly CTC", "ctc_annual": "Annual CTC", "payable_days": "Payable days", "period_days": "Days in period",
    "lop_days": "Loss-of-pay days", "present_days": "Present days", "paid_leave_days": "Paid leave days",
    "proration_factor": "Proration factor", "ot_hours": "Approved overtime hours", "night_hours": "Night hours worked",
    "night_shifts": "Night shifts (roster)", "oncall_hours": "On-call hours", "oncall_shifts": "On-call duties (roster)",
    "standby_days": "Standby days", "years_of_service": "Years of service",
}
# sample quantities for the live component preview (shown in the UI)
SAMPLE_INPUTS = {"payable_days": 30, "period_days": 30, "night_shifts": 6, "night_minutes": 6 * 480, "ot_minutes": 8 * 60,
                 "oncall_shifts": 3, "oncall_minutes": 3 * 720, "standby_days": 2, "years_of_service": 5}


@router.get("/payroll/components/inputs", summary="Input variables formulas / rate components may reference")
async def component_inputs(_: Principal = Depends(require("payroll.structure.manage", "payroll.view", any_of=True))):
    return [{"code": k, "label": v} for k, v in INPUT_LABELS.items()] + [
        {"code": "diff_<CODE>_shifts", "label": "Shift-differential shifts from the roster (e.g. diff_NIGHT_shifts)"}]


class ComponentPreviewIn(BaseModel):
    component: dict[str, Any]
    sample_ctc_annual: Decimal = Field(Decimal("600000"), gt=0)
    structure_code: str | None = None


def breakup_line(ln: dict) -> dict:
    t = ln["type"]
    return {"code": ln["component_code"], "name": ln["name"], "type": "employer" if t == "employer_contribution" else t,
            "amount": ln["amount"], "basis": ln.get("basis")}


@router.post("/payroll/components/preview", summary="Evaluate a draft component on a sample salary (nothing is saved)")
async def preview_component(body: ComponentPreviewIn, _: Principal = Depends(require("payroll.structure.manage", "payroll.view", any_of=True))):
    from app.modules.payroll.engine import structure_lines, variables_from_inputs
    draft = {k: v for k, v in body.component.items() if v not in (None, "")}
    code = str(draft.get("code") or "DRAFT").strip().upper() or "DRAFT"
    draft.update(code=code, method=draft.get("method") or "fixed", type=draft.get("type") or "earning",
                 order=int(draft.get("order") or 0), name=draft.get("name") or code)
    res = {"ok": False, "error": None, "references": [], "sample_ctc_annual": str(body.sample_ctc_annual), "lines": [], "result": None}
    try:
        validate_component(draft)
        on = draft.get("effective_from") or today_local().isoformat()
        if body.structure_code:
            st = (await structures_as_of(on)).get(body.structure_code)
            if not st:
                raise BusinessRuleError(f"Structure {body.structure_code} is not active on {on}", code="VALIDATION_ERROR")
            base = await build_component_set([c for c in st["components"] if c["code"] != code], on)
        else:
            base = [c for c in (await components_as_of(on)).values() if c["code"] != code]
        base = [c for c in base if c.get("order", 0) < draft["order"]]
        check_references(draft, {c["code"]: c.get("order", 0) for c in base})
        ex: list[dict] = []
        v = variables_from_inputs(SAMPLE_INPUTS, body.sample_ctc_annual, Decimal("1"))
        lines, full = structure_lines([*base, draft], v, Decimal("1"), Decimal("0.01"), ex)
        refs = sorted(_refs_of(draft) | ({draft["input"]} if draft.get("method") == "rate" and draft.get("input") else set()))
        res.update(references=refs, lines=[breakup_line(ln) for ln in lines])
        if ex:
            res["error"] = ex[0]["message"]
            return jsonable(res)
        res.update(ok=True, result=full.get(code, ZERO))
    except BusinessRuleError as exc:
        res["error"] = exc.message
    return jsonable(res)


# =========================================================================================
# Structures
# =========================================================================================
class StructureComponentRef(BaseModel):
    code: str
    amount: Decimal | None = None
    percent: Decimal | None = None
    of_component: str | None = None
    formula: str | None = None
    rate: Decimal | None = None
    rate_formula: str | None = None
    cap: Decimal | None = None


class StructureScope(BaseModel):
    grade_ids: list[str] = Field(default_factory=list)
    facility_ids: list[str] = Field(default_factory=list)
    employment_types: list[str] = Field(default_factory=list)


class StructureIn(BaseModel):
    code: str
    name: str
    scope: StructureScope = Field(default_factory=StructureScope)
    components: list[StructureComponentRef]
    effective_from: str = Field(..., pattern=DATE)
    description: str | None = None
    statutory_profile: Literal["employee", "professional", "stipend"] = "employee"


class StructurePatch(BaseModel):
    name: str | None = None
    scope: StructureScope | None = None
    components: list[StructureComponentRef] | None = None
    active: bool | None = None
    statutory_profile: Literal["employee", "professional", "stipend"] | None = None
    effective_from: str = Field(..., pattern=DATE)


def merge_component(base: dict, override: dict | None) -> dict:
    merged = dict(base)
    for k in PARAM_FIELDS:
        if override and override.get(k) is not None:
            merged[k] = override[k]
    if override and override.get("formula") is not None:
        merged["method"] = "formula"
    elif override and override.get("percent") is not None:
        merged["method"] = "percent"
    elif override and override.get("amount") is not None and base.get("method") in ("fixed", "balance", "percent", "formula"):
        merged["method"] = "fixed"
    return merged


async def build_component_set(refs: list[dict], on_date: str, overrides: list[dict] | None = None) -> list[dict]:
    comps = await components_as_of(on_date)
    out: list[dict] = []
    ov = {x["code"]: x for x in (overrides or [])}
    for r in refs:
        base = comps.get(r["code"])
        if not base:
            raise BusinessRuleError(f"Component {r['code']} is not defined/active on {on_date}", code="VALIDATION_ERROR")
        m = merge_component(base, r)
        m = merge_component(m, ov.get(r["code"]))
        m.pop("_id", None)
        for k in ("created_at", "updated_at", "created_by", "updated_by"):
            m.pop(k, None)
        out.append(m)
    unknown = set(ov) - {c["code"] for c in out}
    if unknown:
        raise BusinessRuleError(f"Overrides reference components not in the structure: {sorted(unknown)}", code="VALIDATION_ERROR")
    order_of = {c["code"]: c.get("order", 0) for c in out}
    for c in out:
        validate_component(c)
        check_references(c, order_of, "components in this structure")
    return sorted(out, key=lambda x: (x.get("order", 0), x["code"]))


async def _validate_structure(doc: dict) -> None:
    codes = [c["code"] for c in doc["components"]]
    if len(set(codes)) != len(codes):
        raise BusinessRuleError("A component appears twice in the structure", code="VALIDATION_ERROR")
    cfg = await policy.value("payroll.run")
    missing = [m for m in cfg.get("mandatory_components", []) if m not in codes]
    if missing:
        raise BusinessRuleError(f"Structure is missing mandatory components {missing}", code="VALIDATION_ERROR")
    await build_component_set(doc["components"], doc["effective_from"])


@router.get("/payroll/structures")
async def list_structures(on_date: str | None = None, _: Principal = Depends(require("payroll.structure.manage", "payroll.view", any_of=True))):
    counts: dict[str, int] = {}
    for s in (await latest_salaries()).values():
        counts[s.get("structure_code")] = counts.get(s.get("structure_code"), 0) + 1
    rows = sorted((await structures_as_of(on_date or "9999-12-31")).values(), key=lambda s: s["code"])
    return [{**o(s), "employee_count": counts.get(s["code"], 0)} for s in rows]


async def latest_salaries(on_date: str | None = None) -> dict[str, dict]:
    """employee id -> salary assignment in force on `on_date` (default today)."""
    d = on_date or today_local().isoformat()
    rows = await (await db.employee_salary.aggregate([
        {"$match": {"effective_from": {"$lte": d}, "status": {"$ne": "cancelled"}}},
        {"$sort": {"effective_from": -1, "created_at": -1}},
        {"$group": {"_id": "$employee_id", "doc": {"$first": "$$ROOT"}}}])).to_list(None)
    return {r["_id"]: r["doc"] for r in rows}


@router.get("/payroll/structures/{structure_id}")
async def get_structure(structure_id: str, _: Principal = Depends(require("payroll.structure.manage", "payroll.view", any_of=True))):
    return o(await get_or_404(db.salary_structures, structure_id, "Structure"))


@router.post("/payroll/structures", status_code=201)
async def create_structure(body: StructureIn, request: Request, p: Principal = Depends(require("payroll.structure.manage"))):
    await _guard_locked(body.effective_from)
    code = body.code.strip().upper()
    if await db.salary_structures.find_one({"code": code}):
        raise Conflict(f"Structure {code} exists; PATCH it to add a version", code="DUPLICATE_CODE")
    doc = {"_id": new_id(), **body.model_dump(mode="python"), "code": code, "active": True}
    doc["components"] = [clean(c) for c in doc["components"]]
    await _validate_structure(doc)
    stamp_new(doc, p.user_id)
    await db.salary_structures.insert_one(doc)
    await audit("payroll.structure.create", "salary_structure", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return o(doc)


@router.patch("/payroll/structures/{structure_id}")
async def patch_structure(structure_id: str, body: StructurePatch, request: Request,
                          p: Principal = Depends(require("payroll.structure.manage"))):
    cur = await get_or_404(db.salary_structures, structure_id, "Structure")
    await _guard_locked(body.effective_from)
    changes = body.model_dump(exclude_unset=True, mode="python")
    if "components" in changes:
        changes["components"] = [clean(c) for c in changes["components"]]
    new = {**cur, **changes}
    await _validate_structure(new)
    if body.effective_from == cur["effective_from"]:
        new.update(version=cur.get("version", 1) + 1, updated_at=utcnow(), updated_by=p.user_id)
        await db.salary_structures.replace_one({"_id": structure_id}, new)
    else:
        if await db.salary_structures.find_one({"code": cur["code"], "effective_from": body.effective_from}):
            raise Conflict("A version with this effective date exists", code="DUPLICATE_CODE")
        new = stamp_new({**new, "_id": new_id(), "version": 1, "created_at": utcnow(), "previous_id": cur["_id"]}, p.user_id)
        await db.salary_structures.insert_one(new)
    await audit("payroll.structure.update", "salary_structure", new["_id"], actor_id=p.user_id, before=cur, after=new, ip=client_ip(request))
    return o(new)


async def structures_as_of(on_date: str) -> dict[str, dict]:
    pipeline = [{"$match": {"effective_from": {"$lte": on_date}}}, {"$sort": {"effective_from": -1}},
                {"$group": {"_id": "$code", "doc": {"$first": "$$ROOT"}}}]
    rows = await (await db.salary_structures.aggregate(pipeline)).to_list(None)
    return {r["_id"]: r["doc"] for r in rows if r["doc"].get("active", True)}


async def structure_for(employee: dict, structure_code: str | None, on_date: str) -> dict:
    structs = await structures_as_of(on_date)
    if structure_code:
        s = structs.get(structure_code)
        if not s:
            raise BusinessRuleError(f"Structure {structure_code} is not active on {on_date}", code="VALIDATION_ERROR")
        return s
    e = employee.get("employment", {})
    best, best_score, tie = None, -1, False
    for s in structs.values():
        sc = s.get("scope") or {}
        score = 0
        ok = True
        for key, val in (("grade_ids", e.get("grade_id")), ("facility_ids", e.get("facility_id")), ("employment_types", e.get("type"))):
            if sc.get(key):
                if val in sc[key]:
                    score += 1
                else:
                    ok = False
        if not ok:
            continue
        if score > best_score:
            best, best_score, tie = s, score, False
        elif score == best_score:
            tie = True
    if not best:
        raise BusinessRuleError("No salary structure matches this employee's grade/facility", code="NO_STRUCTURE")
    if tie:
        raise BusinessRuleError("Several structures match equally; pass structure_code", code="AMBIGUOUS_STRUCTURE")
    return best


# =========================================================================================
# Employee salary (effective-dated; back-dated changes create arrears)
# =========================================================================================
class SalaryOverride(BaseModel):
    code: str
    amount: Decimal | None = None
    percent: Decimal | None = None
    formula: str | None = None
    rate: Decimal | None = None


class SalaryIn(BaseModel):
    structure_code: str | None = None
    ctc: Decimal = Field(..., gt=0, description="Annual CTC")
    overrides: list[SalaryOverride] = Field(default_factory=list)
    effective_from: str = Field(..., pattern=DATE)
    reason: str | None = None


async def salary_as_of(employee_id: str, on_date: str) -> dict | None:
    return await db.employee_salary.find_one({"employee_id": employee_id, "effective_from": {"$lte": on_date}, "status": {"$ne": "cancelled"}},
                                             sort=[("effective_from", -1), ("created_at", -1)])


async def resolve_salary(employee: dict, on_date: str) -> tuple[dict, dict, list[dict]] | None:
    sal = await salary_as_of(employee["_id"], on_date)
    if not sal:
        return None
    struct = await structure_for(employee, sal.get("structure_code"), on_date)
    comps = await build_component_set(struct["components"], on_date, sal.get("overrides"))
    return sal, struct, comps


@router.put("/employees/{employee_id}/salary", summary="Assign / revise salary (new effective-dated version; back-dated -> arrears)")
async def assign_salary(employee_id: str, body: SalaryIn, request: Request,
                        p: Principal = Depends(require("payroll.structure.manage"))):
    emp = await employee_or_404(employee_id)
    await ensure_emp_access(p, "payroll.structure.manage", emp)
    struct = await structure_for(emp, body.structure_code, body.effective_from)
    overrides = [clean(x) for x in body.model_dump(mode="python")["overrides"]]
    await build_component_set(struct["components"], body.effective_from, overrides)  # validates
    prev = await salary_as_of(employee_id, "9999-12-31")
    doc = stamp_new({"_id": new_id(), "employee_id": employee_id, "structure_code": struct["code"], "ctc": body.ctc,
                     "overrides": overrides, "effective_from": body.effective_from, "reason": body.reason,
                     "status": "active", "previous_id": (prev or {}).get("_id"),
                     "bank_ref": None}, p.user_id)
    await db.employee_salary.insert_one(doc)
    arrears = await _create_arrears(employee_id, doc)
    await audit("payroll.salary.assign", "employee_salary", doc["_id"], actor_id=p.user_id,
                before={"ctc": (prev or {}).get("ctc"), "structure_code": (prev or {}).get("structure_code")},
                after={"ctc": body.ctc, "structure_code": struct["code"], "effective_from": body.effective_from},
                ip=client_ip(request), meta={"employee_id": employee_id, "arrears_periods": [a["period"] for a in arrears]})
    await publish("payroll.salary.assigned", {"employee_id": employee_id, "salary_id": doc["_id"], "effective_from": body.effective_from})
    res = o(doc)
    res["arrears_periods"] = [a["period"] for a in arrears]
    return res


async def _create_arrears(employee_id: str, sal: dict) -> list[dict]:
    """Locked periods on/after the new effective date get a pending arrears record (amount computed at the
    next run from that period's frozen inputs: should-have-been-paid minus paid)."""
    first_period = sal["effective_from"][:7]
    rows = await db.payroll_run_employees.find({"employee_id": employee_id, "period": {"$gte": first_period},
                                                "run_status": {"$in": ["locked", "disbursed"]},
                                                "run_type": {"$in": ["regular"]}}).to_list(None)
    created = []
    for r in rows:
        await db.payroll_arrears.update_many({"employee_id": employee_id, "period": r["period"], "status": "pending"},
                                             {"$set": {"status": "superseded", "superseded_by_salary": sal["_id"]}})
        a = {"_id": new_id(), "employee_id": employee_id, "period": r["period"], "source_run_id": r["run_id"],
             "salary_id": sal["_id"], "status": "pending", "created_at": utcnow()}
        await db.payroll_arrears.insert_one(a)
        created.append(a)
    return created


@router.get("/employees/{employee_id}/salary", summary="Current salary + monthly component breakup + history")
async def get_salary(employee_id: str, on_date: str | None = None, p: Principal = Depends(get_principal)):
    emp = await employee_or_404(employee_id)
    if p.employee_id != employee_id:
        if not p.has_any("payroll.view", "payroll.structure.manage"):
            raise Forbidden("Missing permission", code="FORBIDDEN")
        await ensure_emp_access(p, "payroll.view" if p.has("payroll.view") else "payroll.structure.manage", emp)
    d = on_date or today_local().isoformat()
    resolved = await resolve_salary(emp, d)
    history = await db.employee_salary.find({"employee_id": employee_id}).sort([("effective_from", -1), ("created_at", -1)]).to_list(None)
    see_history = p.employee_id != employee_id or p.has("payroll.view")
    locked_end = await last_locked_payroll_end()
    meta = {"employee": (await emp_refs([employee_id])).get(employee_id),
            "last_locked_period": locked_end[:7] if locked_end else None,
            "min_effective_from": _next_day(locked_end) if locked_end else None,
            "history": await _history_rows(history) if see_history else []}
    if not resolved:
        return jsonable({"current": None, "breakup": [], "summary": None, **meta})
    sal, struct, comps = resolved
    from app.modules.payroll.engine import apply_settings, structure_lines, variables_from_inputs
    ex: list[dict] = []
    v = variables_from_inputs({"payable_days": 30, "period_days": 30}, dec(sal["ctc"]), Decimal("1"))
    lines, _ = structure_lines(apply_settings(comps, emp_settings.stored(emp)), v, Decimal("1"), Decimal("0.01"), ex)
    names = await user_refs([sal.get("updated_by") or sal.get("created_by")])
    cur = {**o(sal), "structure_id": struct["_id"], "structure_name": struct["name"],
           "updated_by_name": (names.get(sal.get("updated_by") or sal.get("created_by")) or {}).get("name")}
    return jsonable({"current": cur, "structure": {"id": struct["_id"], "code": struct["code"], "name": struct["name"], "version": struct.get("version")},
                     "monthly_ctc": (dec(sal["ctc"]) / 12).quantize(Decimal("0.01")),
                     "breakup": [{"code": ln["component_code"], "name": ln["name"], "type": ln["type"], "monthly": ln["amount"]} for ln in lines],
                     "summary": await salary_summary(emp, comps, dec(sal["ctc"]), d), "warnings": ex, **meta})


def _next_day(d: str) -> str:
    import datetime as _dt
    return (_dt.date.fromisoformat(d) + _dt.timedelta(days=1)).isoformat()


async def _history_rows(history: list[dict]) -> list[dict]:
    import datetime as _dt
    names = await user_refs([h.get("updated_by") or h.get("created_by") for h in history])
    structs = {s["code"]: s.get("name") for s in await db.salary_structures.find({}, {"code": 1, "name": 1}).to_list(None)}
    rows, nxt = [], None
    for h in history:  # newest first: the next-newer version ends the day before it starts
        end = (_dt.date.fromisoformat(nxt) - _dt.timedelta(days=1)).isoformat() if nxt else None
        rows.append({**o(h), "structure_name": structs.get(h.get("structure_code"), h.get("structure_code")), "ctc_annual": h.get("ctc"),
                     "effective_to": end, "updated_by_name": (names.get(h.get("updated_by") or h.get("created_by")) or {}).get("name")})
        nxt = h["effective_from"]
    return jsonable(rows)


async def facility_state(facility_id: str | None) -> str | None:
    if not facility_id:
        return None
    fac = await db.facilities.find_one({"_id": facility_id}, {"address": 1, "state": 1})
    return (fac or {}).get("state") or (((fac or {}).get("address") or {}) if isinstance((fac or {}).get("address"), dict) else {}).get("state")


async def salary_summary(emp: dict | None, comps: list[dict], ctc: Decimal, on_date: str,
                         settings: dict | None = None) -> dict:
    """Monthly breakup at full attendance incl. estimated statutory deductions (UI: earnings / deductions / employer),
    the same ×12 (`annual`) and the year's income-tax estimate (`tax`). `settings` = stored per-employee payroll
    settings (default: the employee's own)."""
    from app.modules.payroll.engine import apply_settings, statutory_lines, structure_lines, variables_from_inputs
    st = emp_settings.stored(emp) if settings is None else settings
    ex: list[dict] = []
    v = variables_from_inputs({"payable_days": 30, "period_days": 30}, ctc, Decimal("1"))
    lines, _ = structure_lines(apply_settings(comps, st), v, Decimal("1"), Decimal("0.01"), ex)
    e = (emp or {}).get("employment", {})
    statutory = await statutory_for(await facility_state(e.get("facility_id")), on_date)
    run_cfg = await policy.value("payroll.run")
    fy_label, _first, _last = fy_of(on_date[:7], int(run_cfg.get("fy_start_month", 4)))
    decl = await db.tax_declarations.find_one({"employee_id": emp["_id"], "fy": fy_label}) if emp else None
    tds_ctx = {"months_remaining": 12, "regime": (decl or {}).get("regime"), "exemptions": (decl or {}).get("exemptions_total")}
    stat, info = statutory_lines(lines, statutory, month=int(on_date[5:7]), employment_type=e.get("type"), quantum=Decimal("0.01"),
                                 tds_ctx=tds_ctx, exceptions=ex, settings=st)
    all_ = [breakup_line(ln) for ln in lines + stat]
    pick = lambda t: [x for x in all_ if x["type"] == t]  # noqa: E731
    total = lambda t: sum((x["amount"] for x in all_ if x["type"] == t), ZERO)  # noqa: E731
    gross, ded = total("earning"), total("deduction")
    twelve = lambda rows: [{**x, "amount": x["amount"] * 12} for x in rows]  # noqa: E731
    employer_pf = sum((x["amount"] for x in all_ if x["code"] == "PF_ER"), ZERO)
    monthly_tds = sum((x["amount"] for x in all_ if x["code"] == "TDS"), ZERO)
    tds_cfg = statutory.get("TDS") or {}
    return {"ctc_annual": ctc, "ctc_monthly": (ctc / 12).quantize(Decimal("0.01")), "earnings": pick("earning"),
            "deductions": pick("deduction"), "employer": pick("employer"),
            "variable": [{"code": c["code"], "name": c.get("name") or c["code"],
                          "note": f"{'₹' + str(c['rate']) if c.get('rate') is not None else 'rate pending'} × {c.get('input')}"}
                         for c in comps if c.get("method") == "rate"],
            "gross_monthly": gross, "deductions_monthly": ded, "net_monthly": gross - ded, "employer_monthly": total("employer"),
            "annual": {"earnings": twelve(pick("earning")), "deductions": twelve(pick("deduction")), "gross": gross * 12,
                       "total_deductions": ded * 12, "net": (gross - ded) * 12, "employer_pf": employer_pf * 12},
            "tax": {"fy": f"FY{fy_label}", "regime": info.get("tds_regime") or tds_ctx["regime"] or tds_cfg.get("default_regime"),
                    "taxable_income": info.get("tds_projected_income", max(ZERO, dec(info.get("taxable")) * 12)),
                    "annual_tax": info.get("tds_annual", ZERO), "monthly_tds": monthly_tds,
                    "enabled": st.get("tds_enabled", True) is not False},
            "payroll_settings": emp_settings.effective(st, raw=True),
            "warnings": ex}


class SalaryPreviewIn(BaseModel):
    structure_code: str | None = Field(None, description="Omit with employee_id to auto-pick the employee's structure")
    ctc: Decimal = Field(..., gt=0)
    overrides: list[SalaryOverride] = Field(default_factory=list)
    employee_id: str | None = None
    on_date: str | None = Field(None, pattern=DATE)
    payroll_settings: emp_settings.PreviewSettings | None = Field(
        None, description="Try per-employee payroll settings (merged over the employee's saved ones); nothing is saved")


@router.post("/payroll/salary-preview", summary="Monthly breakup for a structure + CTC (+ overrides); nothing is saved")
async def salary_preview(body: SalaryPreviewIn, _p: Principal = Depends(require("payroll.structure.manage", "payroll.view", any_of=True))):
    d = body.on_date or today_local().isoformat()
    emp = await db.employees.find_one({"_id": body.employee_id}) if body.employee_id else None
    if body.employee_id and not emp:
        raise NotFound("Employee not found", code="NOT_FOUND")
    if body.structure_code:
        st = (await structures_as_of(d)).get(body.structure_code)
        if not st:
            raise BusinessRuleError(f"Structure {body.structure_code} is not active on {d}", code="VALIDATION_ERROR")
    elif emp:  # same auto-pick as PUT /employees/{id}/salary (grade / facility / employment type)
        st = await structure_for(emp, None, d)
    else:
        raise BusinessRuleError("Give structure_code or employee_id", code="VALIDATION_ERROR",
                                details={"field_errors": {"structure_code": "Required without employee_id"}})
    comps = await build_component_set(st["components"], d, [clean(x) for x in body.model_dump(mode="python")["overrides"]])
    settings = emp_settings.stored(emp)
    if body.payroll_settings is not None:
        settings = {**settings, **emp_settings.to_store(body.payroll_settings.model_dump(exclude_unset=True))}
    res = await salary_summary(emp, comps, body.ctc, d, settings=settings)
    res["structure"] = {"id": st["_id"], "code": st["code"], "name": st.get("name")}
    return jsonable(res)


@router.get("/payroll/employee-salaries", summary="Employees with their current salary assignment (paginated)")
async def employee_salaries(q: str | None = None, structure_id: str | None = None, structure_code: str | None = None,
                            facility_id: str | None = None, page: int = 1, page_size: int = 25,
                            p: Principal = Depends(require("payroll.structure.manage", "payroll.view", any_of=True))):
    perm = "payroll.structure.manage" if p.has("payroll.structure.manage") else "payroll.view"
    filt: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}, **p.filter(perm, emp="_id", dept="employment.department_id",
                                                                                fac="employment.facility_id")}
    if facility_id:
        filt["employment.facility_id"] = facility_id
    ids = await emp_ids_matching(q)
    if ids is not None:
        filt["_id"] = {"$in": ids}
    emps = await db.employees.find(filt, {"_id": 1, "employee_code": 1, "employment": 1}).sort("employee_code", 1).to_list(None)
    sals = await latest_salaries()
    if structure_id and not structure_code:
        s = await db.salary_structures.find_one({"_id": structure_id}, {"code": 1})
        structure_code = (s or {}).get("code") or "__none__"
    if structure_code:
        emps = [e for e in emps if (sals.get(e["_id"]) or {}).get("structure_code") == structure_code]
    total = len(emps)
    page_rows = emps[(max(page, 1) - 1) * page_size: max(page, 1) * page_size]
    refs = await emp_refs([e["_id"] for e in page_rows])
    structs = await structures_as_of(today_local().isoformat())
    banks = {}
    async for b in db.employee_bank_details.find({"employee_id": {"$in": [e["_id"] for e in page_rows]},
                                                  "verification_status": {"$in": ["verified", "pending"]}}, {"employee_id": 1, "verification_status": 1, "active": 1}):
        if b["verification_status"] == "verified" and b.get("active"):
            banks[b["employee_id"]] = "verified"
        else:
            banks.setdefault(b["employee_id"], "pending_verification")
    items = []
    for e in page_rows:
        sal = sals.get(e["_id"])
        gross = None
        if sal:
            try:
                full = await db.employees.find_one({"_id": e["_id"]})
                res = await resolve_salary(full, today_local().isoformat())
                if res:
                    summ = await salary_summary(full, res[2], dec(sal["ctc"]), today_local().isoformat())
                    gross = summ["gross_monthly"]
            except BusinessRuleError:
                gross = None
        st = structs.get((sal or {}).get("structure_code"))
        items.append({"id": e["_id"], "employee": refs.get(e["_id"]), "structure_id": (st or {}).get("_id"),
                      "structure_code": (sal or {}).get("structure_code"), "structure_name": (st or {}).get("name"),
                      "ctc_annual": (sal or {}).get("ctc"), "gross_monthly": gross, "effective_from": (sal or {}).get("effective_from"),
                      "bank_status": banks.get(e["_id"], "missing")})
    return jsonable({"items": items, "total": total, "page": page, "page_size": page_size})


# =========================================================================================
# Statutory configs (fully parameterised; no built-in rates)
# =========================================================================================
REQUIRED_PARAMS = {"PF": ["employee_rate", "employer_rate"], "ESI": ["employee_rate", "employer_rate", "wage_threshold"],
                   "PT": ["slabs"], "TDS": ["regimes", "default_regime"], "LWF": ["employee_amount"]}


class StatutoryIn(BaseModel):
    type: Literal["PF", "ESI", "PT", "TDS", "LWF"]
    jurisdiction: str | None = Field(None, description="State/region code; null = applies everywhere (national)")
    params: dict[str, Any]
    effective_from: str = Field(..., pattern=DATE)
    description: str | None = None


class StatutoryPatch(BaseModel):
    params: dict[str, Any] | None = None
    active: bool | None = None
    effective_from: str = Field(..., pattern=DATE)
    description: str | None = None


def _validate_params(typ: str, params: dict) -> None:
    missing = [k for k in REQUIRED_PARAMS[typ] if params.get(k) in (None, "", [], {})]
    if missing:
        raise BusinessRuleError(f"{typ}: fill in {', '.join(k.replace('_', ' ') for k in missing)}", code="VALIDATION_ERROR",
                                details={"field_errors": {f"params.{k}": "Required" for k in missing}})
    try:
        if typ == "PT":
            for s in params["slabs"]:
                dec(s.get("min")), dec(s.get("amount"))
        if typ == "TDS":
            if params["default_regime"] not in params["regimes"]:
                raise BusinessRuleError("default_regime must be one of regimes", code="VALIDATION_ERROR")
            for name, r in params["regimes"].items():
                if not r.get("slabs"):
                    raise BusinessRuleError(f"TDS regime {name} needs slabs", code="VALIDATION_ERROR")
                for s in r["slabs"]:
                    dec(s.get("min")), dec(s.get("rate"))
        for k in ("employee_rate", "employer_rate", "wage_ceiling", "wage_threshold", "employee_amount", "employer_amount"):
            if params.get(k) is not None:
                dec(params[k])
    except (TypeError, AttributeError) as exc:
        raise BusinessRuleError(f"Malformed {typ} params: {exc}", code="VALIDATION_ERROR") from exc


def _stringify(v: Any) -> Any:
    """Store numeric params as decimal strings so no float ever enters the money path."""
    if isinstance(v, float):
        return str(Decimal(str(v)))
    if isinstance(v, dict):
        return {k: _stringify(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_stringify(x) for x in v]
    return v


@router.get("/payroll/statutory-configs")
async def list_statutory(type: str | None = None, jurisdiction: str | None = None,
                         _: Principal = Depends(require("payroll.statutory.manage", "payroll.view", any_of=True))):
    import datetime as _dt
    filt = clean({"type": type, "jurisdiction": jurisdiction})
    docs = await db.statutory_configs.find(filt).sort([("type", 1), ("effective_from", 1)]).to_list(None)
    names = await user_refs([d.get("updated_by") or d.get("created_by") for d in docs] + [d.get("confirmed_by") for d in docs])
    today = today_local().isoformat()
    groups: dict[tuple, list[dict]] = {}
    for d in docs:
        groups.setdefault((d["type"], d.get("jurisdiction")), []).append(d)
    out_ = []
    for rows in groups.values():
        live = [r for r in rows if r.get("active", True)]
        current = next((r for r in reversed(live) if r["effective_from"] <= today), None)
        for i, r in enumerate(rows):
            nxt = next((x for x in live[live.index(r) + 1:]), None) if r in live else None
            status = ("scheduled" if r["effective_from"] > today else "active" if r is current else "superseded") if r.get("active", True) else "superseded"
            out_.append({**o(r), "status": status, "seq": i + 1,
                         "effective_to": (_dt.date.fromisoformat(nxt["effective_from"]) - _dt.timedelta(days=1)).isoformat() if nxt else None,
                         "confirmed_by_finance": bool(r.get("confirmed_by")),
                         "confirmed_by_name": (names.get(r.get("confirmed_by")) or {}).get("name"),
                         "updated_by_name": (names.get(r.get("updated_by") or r.get("created_by")) or {}).get("name")})
    out_.sort(key=lambda x: x["effective_from"], reverse=True)
    out_.sort(key=lambda x: x["type"])
    return out_


@router.post("/payroll/statutory-configs/{config_id}/confirm",
             summary="Finance confirms the parameters match the written approval (confirmer != person who entered them)")
async def confirm_statutory(config_id: str, request: Request, p: Principal = Depends(require("payroll.run.approve"))):
    cur = await get_or_404(db.statutory_configs, config_id, "Statutory config")
    if p.user_id in {cur.get("created_by"), cur.get("updated_by")}:
        raise BusinessRuleError("The person who entered this configuration cannot confirm it", code="SELF_APPROVAL_FORBIDDEN",
                                status_code=403)
    if cur.get("confirmed_by"):
        raise BusinessRuleError("Already confirmed", code="ALREADY_DECIDED")
    await db.statutory_configs.update_one({"_id": config_id}, {"$set": {"confirmed_by": p.user_id, "confirmed_at": utcnow()}})
    await audit("payroll.statutory.confirm", "statutory_config", config_id, actor_id=p.user_id,
                after={"type": cur["type"], "jurisdiction": cur.get("jurisdiction")}, ip=client_ip(request))
    return o(await db.statutory_configs.find_one({"_id": config_id}))


@router.post("/payroll/statutory-configs", status_code=201)
async def create_statutory(body: StatutoryIn, request: Request, p: Principal = Depends(require("payroll.statutory.manage"))):
    await _guard_locked(body.effective_from)
    _validate_params(body.type, body.params)
    if await db.statutory_configs.find_one({"type": body.type, "jurisdiction": body.jurisdiction, "effective_from": body.effective_from}):
        raise Conflict("A config for this type/jurisdiction/date exists", code="DUPLICATE_CODE")
    doc = stamp_new({"_id": new_id(), "type": body.type, "jurisdiction": body.jurisdiction, "params": _stringify(body.params),
                     "effective_from": body.effective_from, "description": body.description, "active": True}, p.user_id)
    await db.statutory_configs.insert_one(doc)
    await audit("payroll.statutory.create", "statutory_config", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return o(doc)


@router.patch("/payroll/statutory-configs/{config_id}", summary="New effective-dated version (never alters a locked period)")
async def patch_statutory(config_id: str, body: StatutoryPatch, request: Request, p: Principal = Depends(require("payroll.statutory.manage"))):
    cur = await get_or_404(db.statutory_configs, config_id, "Statutory config")
    await _guard_locked(body.effective_from)
    params = _stringify(body.params) if body.params is not None else cur["params"]
    _validate_params(cur["type"], params)
    if body.effective_from == cur["effective_from"]:
        changes = clean({"params": params, "active": body.active, "description": body.description})
        await db.statutory_configs.update_one({"_id": config_id}, {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id,
                                                                            "confirmed_by": None, "confirmed_at": None},
                                                                  "$inc": {"version": 1}})
        new = await db.statutory_configs.find_one({"_id": config_id})
    else:
        new = stamp_new({"_id": new_id(), "type": cur["type"], "jurisdiction": cur.get("jurisdiction"), "params": params,
                         "effective_from": body.effective_from, "description": body.description or cur.get("description"),
                         "active": body.active if body.active is not None else True, "previous_id": cur["_id"]}, p.user_id)
        await db.statutory_configs.insert_one(new)
    await audit("payroll.statutory.update", "statutory_config", new["_id"], actor_id=p.user_id, before=cur, after=new, ip=client_ip(request))
    return o(new)


async def statutory_for(jurisdiction: str | None, on_date: str) -> dict[str, dict]:
    """type -> {params..., _config_id}; jurisdiction-specific beats national (null)."""
    res: dict[str, dict] = {}
    for typ in STATUTORY_TYPES:
        for j in ([jurisdiction, None] if jurisdiction else [None]):
            doc = await db.statutory_configs.find_one({"type": typ, "jurisdiction": j, "effective_from": {"$lte": on_date}},
                                                      sort=[("effective_from", -1)])
            if doc:
                if doc.get("active", True):
                    res[typ] = {**doc["params"], "_config_id": doc["_id"], "_effective_from": doc["effective_from"]}
                break
    return res


# =========================================================================================
# Tax declarations (self)
# =========================================================================================
class Exemption(BaseModel):
    section: str
    amount: Decimal = Field(..., ge=0)


class DeclarationIn(BaseModel):
    fy: str = Field(..., pattern=r"^\d{4}-\d{2}$", examples=["2026-27"])
    regime: str
    exemptions: list[Exemption] = Field(default_factory=list)


@router.get("/payroll/tax-declarations/me")
async def my_declarations(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile", code="NOT_FOUND")
    return os_(await db.tax_declarations.find({"employee_id": p.employee_id}).sort("fy", -1).to_list(None))


@router.put("/payroll/tax-declarations/me", summary="Declare regime + exemptions for a financial year")
async def put_declaration(body: DeclarationIn, request: Request, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile", code="NOT_FOUND")
    total = sum((e.amount for e in body.exemptions), ZERO)
    doc = {"employee_id": p.employee_id, "fy": body.fy, "regime": body.regime,
           "exemptions": [e.model_dump() for e in body.exemptions], "exemptions_total": total, "updated_at": utcnow()}
    await db.tax_declarations.update_one({"employee_id": p.employee_id, "fy": body.fy},
                                         {"$set": doc, "$setOnInsert": {"_id": new_id(), "created_at": utcnow()}}, upsert=True)
    await audit("payroll.tax_declaration.update", "tax_declaration", p.employee_id, actor_id=p.user_id,
                after={"fy": body.fy, "regime": body.regime}, ip=client_ip(request))
    return o(await db.tax_declarations.find_one({"employee_id": p.employee_id, "fy": body.fy}))


async def employees_in_scope(facility_id: str | None, period: str, employee_ids: list[str] | None, include_separated: bool) -> list[dict]:
    _start, end, _ = period_bounds(period)
    q: dict = {"employment.doj": {"$lte": end}}
    if employee_ids:
        q["_id"] = {"$in": employee_ids}
    if facility_id:
        q["employment.facility_id"] = facility_id
    states = list(EMPLOYED_STATES) + (["separated"] if include_separated else [])
    q["lifecycle_state"] = {"$in": states}
    return await db.employees.find(q).to_list(None)


_ = fy_of  # re-exported for other payroll files
