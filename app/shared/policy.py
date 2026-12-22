"""PolicyResolver — effective-dated, scoped configuration lookup.

Precedence (most specific wins): employee > grade > employment_type > facility > group.
Within a scope, the version with the latest `effective_from` <= the requested date applies.
If nothing is configured, the built-in DEFAULTS apply.  DEFAULTS are placeholders pending
written HR/Finance confirmation — admins override them via /admin/policies.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.utils import today_local

register_indexes("policies", [
    IndexModel([("key", ASCENDING), ("scope", ASCENDING), ("scope_ref", ASCENDING), ("effective_from", DESCENDING)]),
])

SCOPE_ORDER = ["employee", "grade", "employment_type", "facility", "group"]

DEFAULTS: dict[str, dict[str, Any]] = {
    # Core HR
    "employee.code_pattern": {"pattern": "{FACILITY}-{SEQ}", "width": 4, "sequence": "facility"},
    "employee.probation": {"months": 6},
    "employee.notice": {"days": 30},
    "document.expiry_lead_days": {"days": [90, 60, 30]},
    # Attendance
    "attendance.rules": {"grace_minutes": 10, "half_day_minutes": 240, "full_day_minutes": 480,
                         "early_out_grace_minutes": 10, "dedupe_window_seconds": 120, "max_gps_accuracy_m": 100,
                         "out_of_fence_action": "flag", "mock_location_action": "reject",
                         "overtime_requires_approval": True, "night_window": {"start": "22:00", "end": "06:00"},
                         "coordinate_retention_days": 90, "regularization_monthly_cap": 5,
                         # Attendance Timings screen: company default shift (used when an employee has no roster
                         # entry and no own shift) and the hours-based day rules (off = legacy behaviour:
                         # anything below half_day_minutes is a half day)
                         "default_shift_code": None, "hour_rules": False, "absent_below_minutes": 180,
                         "mark_late": True, "mark_early_out": True},
    # Monthly Attendance: unplanned / unpaid-planned leave days allowed per month before they become loss of pay
    "attendance.monthly_leaves": {"count": 1},
    # Shifts / fatigue
    "roster.fatigue": {"min_rest_hours": 11, "max_consecutive_nights": 3, "max_weekly_hours": 60,
                       "max_consecutive_days": 6},
    # Leave
    "leave.general": {"count_holidays": False, "count_weekly_offs": False, "weekly_offs": [6],
                      "allow_backdated_days": 7},
    # Payroll
    "payroll.general": {"proration": "calendar_days", "rounding": "nearest_rupee", "pay_day": 1},
    # Compliance
    "compliance.expiry_lead_days": {"days": [90, 60, 30, 7]},
}


async def resolve(key: str, *, employee: dict | None = None, facility_id: str | None = None,
                  on_date: dt.date | str | None = None) -> tuple[dict, str | None]:
    """Return (value, version_id).  version_id is None when the built-in default was used."""
    date_s = (on_date if isinstance(on_date, str) else (on_date or today_local()).isoformat())
    emp = (employee or {}).get("employment", {})
    refs = {
        "employee": (employee or {}).get("_id"),
        "grade": emp.get("grade_id"),
        "employment_type": emp.get("type"),
        "facility": facility_id or emp.get("facility_id"),
        "group": None,
    }
    for scope in SCOPE_ORDER:
        ref = refs[scope]
        if scope != "group" and not ref:
            continue
        doc = await db.policies.find_one(
            {"key": key, "scope": scope, "scope_ref": ref, "active": True, "effective_from": {"$lte": date_s}},
            sort=[("effective_from", DESCENDING), ("version", DESCENDING)])
        if doc:
            merged = {**DEFAULTS.get(key, {}), **doc.get("value", {})}
            return merged, doc["_id"]
    return dict(DEFAULTS.get(key, {})), None


async def value(key: str, **kw) -> dict:
    return (await resolve(key, **kw))[0]
