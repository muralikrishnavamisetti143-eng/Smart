"""Module 6 — Holiday calendars (per facility + group-wide) and optional-holiday selections.

`holiday_calendars` shape is a cross-module contract:
  {facility_id (None = group-wide), year, name, holidays: [{date, name, type, optional}], active}
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, today_local, utcnow
from app.modules.core_hr.service import get_employee
from app.shared import policy
from app.shared.audit import audit

router = APIRouter(prefix="/holidays", tags=["Leave — Holiday calendar"])


class HolidayItem(BaseModel):
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    name: str = Field(..., min_length=2)
    type: str = Field("public", pattern="^(public|optional|restricted)$")
    optional: bool = False


class CalendarIn(BaseModel):
    facility_id: str | None = Field(None, description="None = group-wide")
    year: int = Field(..., ge=2000, le=2100)
    name: str = Field(..., min_length=2)
    holidays: list[HolidayItem] = Field(default_factory=list)


class CalendarPatch(BaseModel):
    name: str | None = None
    holidays: list[HolidayItem] | None = None
    version: int | None = None


def _normalise(year: int, items: list[HolidayItem]) -> list[dict]:
    seen: set[str] = set()
    out_items = []
    for h in sorted(items, key=lambda x: x.date):
        if not h.date.startswith(f"{year}-"):
            raise BusinessRuleError(f"{h.date} is not in {year}", code="VALIDATION_ERROR")
        if h.date in seen:
            raise BusinessRuleError(f"Duplicate holiday date {h.date}", code="VALIDATION_ERROR")
        seen.add(h.date)
        optional = h.optional or h.type in ("optional", "restricted")
        out_items.append({"date": h.date, "name": h.name, "type": h.type, "optional": optional})
    return out_items


@router.get("", summary="Holiday calendars (filter by facility / year)")
async def list_calendars(facility_id: str | None = None, year: int | None = None, include_group: bool = True,
                         include_inactive: bool = False, _: Principal = Depends(get_principal)):
    q: dict = {}
    if facility_id:
        q["facility_id"] = {"$in": [facility_id, None]} if include_group else facility_id
    if year:
        q["year"] = year
    if not include_inactive:
        q["active"] = True
    return outs(await db.holiday_calendars.find(q).sort([("year", -1), ("facility_id", 1)]).to_list(None))


@router.get("/effective", summary="Merged holidays an employee observes in a year (own facility + group)")
async def effective_holidays(year: int | None = None, employee_id: str | None = None, p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id or p.employee_id or "")
    fac = emp["employment"].get("facility_id")
    y = year or today_local().year
    merged: dict[str, dict] = {}
    for cal in await db.holiday_calendars.find({"facility_id": {"$in": [None, fac]}, "year": y, "active": True}).sort("facility_id", 1).to_list(None):
        for h in cal.get("holidays", []):
            merged[h["date"]] = {**h, "calendar_id": cal["_id"], "facility_specific": cal.get("facility_id") is not None}
    selected = {s["date"] for s in await db.optional_holiday_selections.find({"employee_id": emp["_id"], "status": "active",
                                                                              "year": y}).to_list(None)}
    for d, h in merged.items():
        h["selected"] = d in selected if h.get("optional") else None
    return {"year": y, "facility_id": fac, "holidays": [merged[d] for d in sorted(merged)]}


@router.get("/{calendar_id}")
async def get_calendar(calendar_id: str, _: Principal = Depends(get_principal)):
    return out(await get_or_404(db.holiday_calendars, calendar_id, "Holiday calendar"))


@router.post("", status_code=201)
async def create_calendar(body: CalendarIn, request: Request, p: Principal = Depends(require("holiday.configure"))):
    if body.facility_id and not await db.facilities.find_one({"_id": body.facility_id}, {"_id": 1}):
        raise BusinessRuleError("Unknown facility", code="VALIDATION_ERROR")
    if await db.holiday_calendars.find_one({"facility_id": body.facility_id, "year": body.year, "active": True}):
        raise Conflict("An active calendar already exists for this facility and year; edit it instead",
                       code="DUPLICATE_CALENDAR")
    doc = stamp_new({"_id": new_id(), "facility_id": body.facility_id, "year": body.year, "name": body.name,
                     "holidays": _normalise(body.year, body.holidays), "active": True}, p.user_id)
    await db.holiday_calendars.insert_one(doc)
    await audit("holiday.calendar.create", "holiday_calendar", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/{calendar_id}", summary="Edit name / holidays (already-approved leave is not re-counted)")
async def update_calendar(calendar_id: str, body: CalendarPatch, request: Request, p: Principal = Depends(require("holiday.configure"))):
    before = await get_or_404(db.holiday_calendars, calendar_id, "Holiday calendar")
    changes: dict = {}
    if body.name is not None:
        changes["name"] = body.name
    if body.holidays is not None:
        changes["holidays"] = _normalise(before["year"], body.holidays)
    doc = await update_versioned(db.holiday_calendars, calendar_id, changes, p.user_id, body.version)
    await audit("holiday.calendar.update", "holiday_calendar", calendar_id, actor_id=p.user_id, before=before, after=changes,
                ip=client_ip(request))
    return out(doc)


@router.post("/{calendar_id}/deactivate")
async def deactivate_calendar(calendar_id: str, request: Request, p: Principal = Depends(require("holiday.configure"))):
    await get_or_404(db.holiday_calendars, calendar_id, "Holiday calendar")
    await db.holiday_calendars.update_one({"_id": calendar_id}, {"$set": {"active": False, "updated_at": utcnow(),
                                                                          "updated_by": p.user_id}, "$inc": {"version": 1}})
    await audit("holiday.calendar.deactivate", "holiday_calendar", calendar_id, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}


# ---- optional-holiday selections (per employee, capped per year) --------------------------------------------
class SelectionIn(BaseModel):
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")


@router.post("/optional-selections", status_code=201, summary="Pick an optional / restricted holiday (self)")
async def select_optional(body: SelectionIn, request: Request, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise Forbidden("No employee record", code="FORBIDDEN")
    emp = await get_employee(p.employee_id)
    if body.date <= today_local().isoformat():
        raise BusinessRuleError("Optional holidays must be selected in advance", code="MIN_NOTICE")
    fac = emp["employment"].get("facility_id")
    cal = await db.holiday_calendars.find_one({"facility_id": {"$in": [fac, None]}, "active": True,
                                               "holidays": {"$elemMatch": {"date": body.date, "optional": True}}})
    if not cal:
        raise BusinessRuleError("Not an optional holiday in your calendar", code="VALIDATION_ERROR")
    year = int(body.date[:4])
    cap = int((await policy.value("leave.optional_holidays", employee=emp)).get("max_per_year", 2))
    if await db.optional_holiday_selections.find_one({"employee_id": emp["_id"], "date": body.date, "status": "active"}):
        raise Conflict("Already selected", code="DUPLICATE")
    used = await db.optional_holiday_selections.count_documents({"employee_id": emp["_id"], "year": year, "status": "active"})
    if used >= cap:
        raise BusinessRuleError(f"Optional-holiday limit ({cap}) reached for {year}", code="OPTIONAL_HOLIDAY_LIMIT")
    if await db.leave_requests.find_one({"employee_id": emp["_id"], "status": {"$in": ["pending", "approved"]},
                                         "from_date": {"$lte": body.date}, "to_date": {"$gte": body.date}}):
        raise BusinessRuleError("You already have leave on that date", code="OVERLAPPING_LEAVE")
    name = next(h["name"] for h in cal["holidays"] if h["date"] == body.date)
    doc = {"_id": new_id(), "employee_id": emp["_id"], "year": year, "date": body.date, "name": name, "calendar_id": cal["_id"],
           "status": "active", "created_at": utcnow()}
    await db.optional_holiday_selections.insert_one(doc)
    await audit("holiday.optional.select", "optional_holiday_selection", doc["_id"], actor_id=p.user_id, after=doc,
                ip=client_ip(request))
    return out(doc)


@router.get("/optional-selections/mine")
async def my_selections(year: int | None = None, p: Principal = Depends(get_principal)):
    q: dict = {"employee_id": p.employee_id or "__none__", "status": "active"}
    if year:
        q["year"] = year
    return outs(await db.optional_holiday_selections.find(q).sort("date", 1).to_list(None))


@router.post("/optional-selections/{selection_id}/withdraw")
async def withdraw_selection(selection_id: str, request: Request, p: Principal = Depends(get_principal)):
    sel = await get_or_404(db.optional_holiday_selections, selection_id, "Selection", {"status": "active"})
    if sel["employee_id"] != p.employee_id:
        raise Forbidden("Not your selection", code="FORBIDDEN")
    if sel["date"] <= today_local().isoformat():
        raise BusinessRuleError("The date has passed", code="VALIDATION_ERROR")
    await db.optional_holiday_selections.update_one({"_id": selection_id}, {"$set": {"status": "withdrawn", "withdrawn_at": utcnow()}})
    await audit("holiday.optional.withdraw", "optional_holiday_selection", selection_id, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}
