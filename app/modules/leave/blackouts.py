"""Leave Disable (Company Settings > Leave & Holidays > Leave Disable).

A blackout period stops new leave requests that touch its dates, e.g. year-end audit week or an
accreditation inspection. It can be limited to some leave types, departments or a work location; empty
lists mean "all". Requests already submitted are not changed. Holidays/weekly-offs do not matter: any
overlap with the blackout dates is refused.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, model_validator
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs
from app.shared.audit import audit

router = APIRouter(prefix="/leave/blackouts", tags=["Leave — Leave disable"])
MANAGE = "leave.policy.configure"
DATE = r"^\d{4}-\d{2}-\d{2}$"

register_indexes("leave_blackouts", [IndexModel([("active", ASCENDING), ("from_date", ASCENDING), ("to_date", ASCENDING)])])


class BlackoutIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    from_date: str = Field(..., pattern=DATE)
    to_date: str = Field(..., pattern=DATE)
    leave_type_codes: list[str] = Field(default_factory=list, description="Empty = every leave type")
    department_ids: list[str] = Field(default_factory=list, description="Empty = every department")
    facility_id: str | None = None
    reason: str | None = Field(None, max_length=300)

    @model_validator(mode="after")
    def _range(self):
        if self.to_date < self.from_date:
            raise ValueError("The end date must be on or after the start date")
        return self


class BlackoutPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=80)
    from_date: str | None = Field(None, pattern=DATE)
    to_date: str | None = Field(None, pattern=DATE)
    leave_type_codes: list[str] | None = None
    department_ids: list[str] | None = None
    facility_id: str | None = None
    reason: str | None = Field(None, max_length=300)
    active: bool | None = None


async def check_blackout(emp: dict, leave_type_code: str, from_date: str, to_date: str) -> None:
    e = emp.get("employment", {})
    async for b in db.leave_blackouts.find({"active": True, "from_date": {"$lte": to_date}, "to_date": {"$gte": from_date}}):
        if b.get("leave_type_codes") and leave_type_code not in b["leave_type_codes"]:
            continue
        if b.get("department_ids") and e.get("department_id") not in b["department_ids"]:
            continue
        if b.get("facility_id") and e.get("facility_id") != b["facility_id"]:
            continue
        raise BusinessRuleError(f"Leave cannot be applied between {b['from_date']} and {b['to_date']}: {b['name']}"
                                + (f" ({b['reason']})" if b.get("reason") else ""), code="LEAVE_DISABLED",
                                details={"blackout_id": b["_id"], "from_date": b["from_date"], "to_date": b["to_date"]})


@router.get("", summary="Leave-disable periods")
async def list_blackouts(_: Principal = Depends(get_principal)):
    return outs(await db.leave_blackouts.find({}).sort("from_date", -1).to_list(None))


@router.post("", status_code=201)
async def create_blackout(body: BlackoutIn, request: Request, p: Principal = Depends(require(MANAGE))):
    known = set(await db.leave_types.distinct("code"))
    if bad := [c for c in body.leave_type_codes if c not in known]:
        raise BusinessRuleError(f"Unknown leave types: {bad}", code="VALIDATION_ERROR")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "active": True}, p.user_id)
    await db.leave_blackouts.insert_one(doc)
    await audit("leave.blackout.create", "leave_blackout", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/{blackout_id}", summary="Edit, or switch off with {active: false}")
async def update_blackout(blackout_id: str, body: BlackoutPatch, request: Request, p: Principal = Depends(require(MANAGE))):
    before = await get_or_404(db.leave_blackouts, blackout_id, "Leave-disable period")
    changes = body.model_dump(exclude_unset=True)
    if (changes.get("to_date") or before["to_date"]) < (changes.get("from_date") or before["from_date"]):
        raise BusinessRuleError("The end date must be on or after the start date", code="VALIDATION_ERROR")
    doc = await update_versioned(db.leave_blackouts, blackout_id, changes, p.user_id)
    await audit("leave.blackout.update", "leave_blackout", blackout_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return out(doc)
