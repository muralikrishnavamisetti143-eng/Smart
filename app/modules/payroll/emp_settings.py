"""Per-employee payroll settings (stored at `employees.payroll_settings`): include in payroll, HRA mode, PT / PF / TDS
switches and overrides, and the employee's payroll batch.  The engine reads the *stored* dict (missing keys fall
back to the statutory configuration); the API always returns the full set with defaults filled in."""
from __future__ import annotations

from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, model_validator

from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden, NotFound
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.modules.payroll.common import employee_or_404, ensure_emp_access
from app.shared.audit import audit

router = APIRouter(tags=["Payroll — Employee settings"])

DEFAULTS: dict = {"include_in_payroll": True, "hra_mode": "structure", "hra_percent": None, "pt_enabled": True,
                  "pt_amount": None, "pf_enabled": True, "pf_rate": 12, "employee_pf": "capped", "employer_pf": "capped",
                  "tds_enabled": True}
FIELDS = tuple(DEFAULTS)


def _num(v):
    if v is None:
        return None
    d = Decimal(str(v))
    return int(d) if d == d.to_integral_value() else float(d)


def stored(emp: dict | None) -> dict:
    """The employee's stored settings (engine input). Numbers come back as plain numbers."""
    s = dict((emp or {}).get("payroll_settings") or {})
    return {k: s[k] for k in FIELDS if k in s}


def effective(emp_or_settings: dict | None, *, raw: bool = False) -> dict:
    s = (emp_or_settings or {}) if raw else stored(emp_or_settings)
    return {**DEFAULTS, **{k: v for k, v in s.items() if k in FIELDS}}


def included(emp: dict) -> bool:
    return stored(emp).get("include_in_payroll", True) is not False


class PayrollSettingsIn(BaseModel):
    include_in_payroll: bool = True
    hra_mode: Literal["structure", "metro", "non_metro", "custom"] = "structure"
    hra_percent: float | None = Field(None, ge=0, le=100)
    pt_enabled: bool = True
    pt_amount: float | None = Field(None, ge=0, le=100000)
    pf_enabled: bool = True
    pf_rate: float = Field(12, ge=0, le=100)
    employee_pf: Literal["actual", "capped"] = "capped"
    employer_pf: Literal["actual", "capped"] = "capped"
    tds_enabled: bool = True
    batch_id: str | None = None

    @model_validator(mode="after")
    def _custom(self):
        if self.hra_mode == "custom" and self.hra_percent is None:
            raise ValueError("hra_percent is required when hra_mode is 'custom'")
        return self


class PreviewSettings(BaseModel):
    """Same fields, all optional (used by POST /payroll/salary-preview to try settings without saving)."""
    include_in_payroll: bool | None = None
    hra_mode: Literal["structure", "metro", "non_metro", "custom"] | None = None
    hra_percent: float | None = Field(None, ge=0, le=100)
    pt_enabled: bool | None = None
    pt_amount: float | None = Field(None, ge=0, le=100000)
    pf_enabled: bool | None = None
    pf_rate: float | None = Field(None, ge=0, le=100)
    employee_pf: Literal["actual", "capped"] | None = None
    employer_pf: Literal["actual", "capped"] | None = None
    tds_enabled: bool | None = None


def to_store(values: dict) -> dict:
    out_ = {k: values[k] for k in FIELDS if k in values}
    for k in ("hra_percent", "pt_amount", "pf_rate"):
        if out_.get(k) is not None:
            out_[k] = _num(out_[k])
    if out_.get("hra_mode") not in (None, "custom"):
        out_["hra_percent"] = None
    return out_


async def _present(emp: dict) -> dict:
    m = await db.payroll_batch_members.find_one({"employee_id": emp["_id"]}, {"batch_id": 1})
    b = await db.payroll_batches.find_one({"_id": m["batch_id"]}, {"name": 1}) if m else None
    s = effective(emp)
    for k in ("hra_percent", "pt_amount", "pf_rate"):
        s[k] = _num(s[k])
    return {**s, "batch_id": (b or {}).get("_id"), "batch_name": (b or {}).get("name"),
            "updated_at": ((emp.get("payroll_settings") or {}).get("updated_at"))}


@router.get("/employees/{employee_id}/payroll-settings", summary="Per-employee payroll settings (defaults when not set)")
async def get_settings(employee_id: str, p: Principal = Depends(get_principal)):
    emp = await employee_or_404(employee_id)
    if p.employee_id != employee_id:
        perm = next((x for x in ("payroll.structure.manage", "payroll.view", "payroll.run.compute") if p.has(x)), None)
        if not perm:
            raise Forbidden("Missing permission", code="FORBIDDEN")
        await ensure_emp_access(p, perm, emp)
    return await _present(emp)


@router.put("/employees/{employee_id}/payroll-settings", summary="Save per-employee payroll settings (and batch)")
async def put_settings(employee_id: str, body: PayrollSettingsIn, request: Request,
                       p: Principal = Depends(require("payroll.structure.manage"))):
    emp = await employee_or_404(employee_id)
    await ensure_emp_access(p, "payroll.structure.manage", emp)
    before = await _present(emp)
    values = to_store(body.model_dump())
    values.update(updated_at=utcnow(), updated_by=p.user_id)
    if "batch_id" in body.model_fields_set:
        if body.batch_id:
            if not await db.payroll_batches.find_one({"_id": body.batch_id}):
                raise BusinessRuleError("Payroll batch not found", code="VALIDATION_ERROR",
                                        details={"field_errors": {"batch_id": "Unknown batch"}})
            await db.payroll_batch_members.update_one(
                {"employee_id": employee_id}, {"$set": {"batch_id": body.batch_id, "added_at": utcnow(), "added_by": p.user_id},
                                               "$setOnInsert": {"_id": new_id(), "employee_id": employee_id}}, upsert=True)
        else:
            await db.payroll_batch_members.delete_one({"employee_id": employee_id})
    res = await db.employees.update_one({"_id": employee_id}, {"$set": {"payroll_settings": values}})
    if not res.matched_count:
        raise NotFound("Employee not found", code="NOT_FOUND")
    after = await _present(await db.employees.find_one({"_id": employee_id}))
    await audit("payroll.employee_settings.update", "employee", employee_id, actor_id=p.user_id,
                before={k: v for k, v in before.items() if k != "updated_at"},
                after={k: v for k, v in after.items() if k != "updated_at"}, ip=client_ip(request))
    return after
