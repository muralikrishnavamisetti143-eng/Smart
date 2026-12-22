"""Company Settings screens that are thin wrappers over existing policies / settings:

* Attendance Timings — company-wide `attendance.rules` (default shift, grace, half/full day, absent, overtime).
* Payslip template preview — a sample PDF in each layout before choosing one.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator

from app.core.crud import stamp_new
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal
from app.core.tenant_context import current_company
from app.core.utils import new_id, today_local, utcnow
from app.shared import policy
from app.shared.audit import audit

router = APIRouter(prefix="/settings", tags=["Company settings"])
RULES = "attendance.rules"
EDITORS = ("policy.configure", "settings.manage")


class TimingsIn(BaseModel):
    default_shift_code: str | None = Field(None, description="Used for people with no roster entry and no own shift")
    hour_rules: bool = Field(..., description="Mark full day / half day / absent from hours worked")
    full_day_minutes: int = Field(..., ge=30, le=24 * 60)
    absent_below_minutes: int = Field(..., ge=0, le=24 * 60)
    half_day_minutes: int = Field(240, ge=0, le=24 * 60, description="Used only when hour_rules is off")
    grace_minutes: int = Field(..., ge=0, le=240)
    early_out_grace_minutes: int = Field(..., ge=0, le=240)
    mark_late: bool = True
    mark_early_out: bool = True
    overtime_requires_approval: bool = True
    regularization_monthly_cap: int = Field(5, ge=0, le=31)

    @model_validator(mode="after")
    def _order(self):
        if self.hour_rules and self.absent_below_minutes >= self.full_day_minutes:
            raise ValueError("Half-day hours must be less than full-day hours")
        return self


async def _timings_out() -> dict:
    value, version_id = await policy.resolve(RULES)
    doc = await db.policies.find_one({"_id": version_id}) if version_id else None
    shifts = await db.shifts.find({"active": True}, {"code": 1, "name": 1, "blocks": 1, "break_minutes": 1, "type": 1,
                                                    "duration_minutes": 1, "ot_threshold_minutes": 1, "min_work_minutes": 1,
                                                    "flex_latest_start": 1}).sort("code", 1).to_list(None)
    seen, opts = set(), []
    for s in shifts:
        if s["code"] in seen:
            continue
        seen.add(s["code"])
        opts.append({"code": s["code"], "name": s["name"], "type": s.get("type"), "blocks": s.get("blocks"),
                     "break_minutes": s.get("break_minutes", 0), "duration_minutes": s.get("duration_minutes"),
                     "ot_threshold_minutes": s.get("ot_threshold_minutes"), "min_work_minutes": s.get("min_work_minutes"),
                     "flex_latest_start": s.get("flex_latest_start")})
    keys = TimingsIn.model_fields.keys()
    return {**{k: value.get(k) for k in keys}, "shifts": opts,
            "updated_at": (doc or {}).get("updated_at"), "updated_by": (doc or {}).get("updated_by")}


@router.get("/attendance-timings", summary="How attendance is worked out for the whole company")
async def get_timings(_: Principal = Depends(require(*EDITORS, any_of=True))):
    return await _timings_out()


@router.put("/attendance-timings", summary="Save (new company-wide policy version, effective today)")
async def put_timings(body: TimingsIn, request: Request, p: Principal = Depends(require(*EDITORS, any_of=True))):
    if body.default_shift_code and not await db.shifts.find_one({"code": body.default_shift_code, "active": True}):
        raise BusinessRuleError("Choose an active shift", code="VALIDATION_ERROR")
    current, _ = await policy.resolve(RULES)
    value = {**current, **body.model_dump()}
    today = today_local().isoformat()
    same = {"key": RULES, "scope": "group", "scope_ref": None}
    existing = await db.policies.find_one({**same, "effective_from": today, "active": True})
    if existing:
        await db.policies.update_one({"_id": existing["_id"]}, {"$set": {"value": value, "updated_at": utcnow(), "updated_by": p.user_id}})
        pid = existing["_id"]
    else:
        last = await db.policies.find_one(same, sort=[("version", -1)])
        doc = stamp_new({"_id": new_id(), **same, "effective_from": today, "value": value, "active": True,
                         "version": (last or {}).get("version", 0) + 1,
                         "note": "Saved from Company Settings > Attendance Timings"}, p.user_id)
        await db.policies.insert_one(doc)
        pid = doc["_id"]
    await audit("attendance.timings.update", "policy", pid, actor_id=p.user_id, before=current, after=value, ip=client_ip(request))
    return await _timings_out()


@router.get("/employment-types", summary="Employment types usable now (built-in + the company's own), for forms and filters")
async def employment_types_list(_: Principal = Depends(get_principal)):
    from app.modules.core_hr.service import employment_types
    labels = {m["code"].lower(): m.get("label") for m in await db.master_values.find(
        {"type": "employment_type", "deleted": {"$ne": True}}, {"code": 1, "label": 1}).to_list(None)}
    return [{"code": c, "label": labels.get(c) or c.replace("_", " ").title()} for c in await employment_types()]


SAMPLE_SLIP = {
    "period": "2026-06", "period_label": "June 2026", "gross": "45000.00", "deductions_total": "2000.00", "net": "43000.00",
    "payable_days": 30, "lop_days": 0,
    "lines": [{"type": "earning", "name": "Basic", "amount": "25000.00"}, {"type": "earning", "name": "House Rent Allowance", "amount": "12000.00"},
              {"type": "earning", "name": "Special Allowance", "amount": "5000.00"}, {"type": "earning", "name": "Medical Allowance", "amount": "3000.00"},
              {"type": "deduction", "name": "Provident Fund", "amount": "1800.00"}, {"type": "deduction", "name": "Profession Tax", "amount": "200.00"},
              {"type": "employer_contribution", "name": "PF (employer)", "amount": "1800.00"}],
}


@router.get("/payslip-templates/{template}/preview", summary="Sample payslip PDF in a layout")
async def payslip_preview(template: str, _: Principal = Depends(require("settings.manage", "payroll.structure.manage", any_of=True))):
    from app.modules.payroll.pdf import TEMPLATES, render_payslip
    if template not in TEMPLATES:
        raise BusinessRuleError(f"template must be one of {TEMPLATES}", code="VALIDATION_ERROR")
    header = {"name": "John Doe", "employee_code": "EMP001", "designation": "Staff Nurse", "department": "ICU",
              "pan_masked": "XXXXX1234X", "bank_masked": "XXXXXX9012", "facility_name": (current_company() or {}).get("name") or "Your company"}
    return Response(render_payslip(SAMPLE_SLIP, header, template), media_type="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="payslip-{template}.pdf"'})
