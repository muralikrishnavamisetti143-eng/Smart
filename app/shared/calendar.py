"""Shared day-classification helpers (holidays, weekly-offs, approved leave).

Holiday calendars are owned by Leave (Module 6); weekly-offs come from the roster ("off"
assignments) when one exists, otherwise from the `leave.general.weekly_offs` policy
(0=Mon .. 6=Sun).  Every module counts days through these helpers so figures reconcile.
"""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.shared import policy


async def holiday_on(facility_id: str | None, date: str, employee_id: str | None = None) -> dict | None:
    """Holiday on `date`. Optional holidays count only for an employee who selected them."""
    async for cal in db.holiday_calendars.find({"facility_id": {"$in": [facility_id, None]}, "active": True, "holidays.date": date}):
        for h in cal.get("holidays", []):
            if h["date"] != date:
                continue
            if not h.get("optional"):
                return h
            if employee_id and await db.optional_holiday_selections.find_one(
                    {"employee_id": employee_id, "date": date, "status": {"$in": ["active", "approved", "selected"]}}):
                return h
    return None


async def holidays_between(facility_id: str | None, start: str, end: str) -> set[str]:
    out: set[str] = set()
    async for cal in db.holiday_calendars.find({"facility_id": {"$in": [facility_id, None]}, "active": True}):
        out |= {h["date"] for h in cal.get("holidays", []) if start <= h["date"] <= end and not h.get("optional")}
    return out


async def is_weekly_off(employee: dict, date: str) -> bool:
    a = await db.roster_assignments.find_one({"employee_id": employee["_id"], "date": date, "status": "assigned"},
                                             {"type": 1})
    if a is not None:
        return a.get("type") == "off"
    return await schedule_day(employee, date) == "off"


async def schedule_day(employee: dict, date: str) -> str:
    """'full' / 'half' / 'off' from the company work schedule (ignores the roster).

    With a Work Schedule grid (`leave.general.weekly_off_grid`, 5 weeks-of-month x Sun..Sat) the cell
    decides — e.g. 2nd and 4th Saturday off; otherwise the plain weekday list does."""
    cfg = await policy.value("leave.general", employee=employee)
    d = dt.date.fromisoformat(date)
    grid = cfg.get("weekly_off_grid")
    if grid:
        return grid[min((d.day - 1) // 7, 4)][(d.weekday() + 1) % 7]
    return "off" if d.weekday() in cfg.get("weekly_offs", [6]) else "full"


async def approved_leave_on(employee_id: str, date: str) -> dict | None:
    return await db.leave_requests.find_one({"employee_id": employee_id, "status": "approved",
                                             "from_date": {"$lte": date}, "to_date": {"$gte": date}})


def day_type(date: str, holiday: bool) -> str:
    if holiday:
        return "holiday"
    return "weekend" if dt.date.fromisoformat(date).weekday() >= 5 else "weekday"
