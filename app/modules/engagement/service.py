"""Birthday notifications (31.6) and announcement audience helpers.

Birthday privacy: only day + month ever leave this module (never the year / full DOB).
Preferences live in `employee_preferences` (this module owns it; Core HR's employee record is untouched):
  {employee_id, birthday: {opt_out: bool, visibility: all|department|manager|none}}
Effective audience = the narrower of the org policy audience and the employee's visibility.
Dedupe: one notification per recipient per birthday-person per year (dedupe_key birthday-<emp>-<year>).
"""
from __future__ import annotations

import calendar
import datetime as dt
from zoneinfo import ZoneInfo

from pymongo import ASCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.utils import org_tz, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.core_hr.service import full_name
from app.shared import policy
from app.shared.notifications import notify

register_indexes("employee_preferences", [IndexModel([("employee_id", ASCENDING)], unique=True)])
register_indexes("birthday_runs", [IndexModel([("date", ASCENDING)], unique=True)])

# Placeholders pending confirmation (31.6 Confirm: audience, channels, opt-out policy).
policy.DEFAULTS.setdefault("engagement.birthday", {
    "enabled": True,
    "audience": "department",       # all | department | manager
    "channels": ["in_app"],         # add "email" when approved
    "timezone": None,               # None = organisation timezone
    "greet_employee": True,
})

AUDIENCE_RANK = {"none": 0, "manager": 1, "department": 2, "all": 3}
VISIBILITY = tuple(AUDIENCE_RANK)


def birthday_tz(cfg: dict) -> ZoneInfo:
    return ZoneInfo(cfg["timezone"]) if cfg.get("timezone") else org_tz()


def day_month(dob: str | None) -> tuple[int, int] | None:
    if not dob:
        return None
    try:
        d = dt.date.fromisoformat(str(dob)[:10])
    except ValueError:
        return None
    return d.day, d.month


def is_birthday(dob: str | None, on: dt.date) -> bool:
    dm = day_month(dob)
    if not dm:
        return False
    day, month = dm
    if (day, month) == (on.day, on.month):
        return True
    # 29 Feb birthdays are celebrated on 28 Feb in non-leap years
    return (day, month) == (29, 2) and on.month == 2 and on.day == 28 and not calendar.isleap(on.year)


async def preference(employee_id: str) -> dict:
    doc = await db.employee_preferences.find_one({"employee_id": employee_id}) or {}
    b = doc.get("birthday") or {}
    return {"opt_out": bool(b.get("opt_out", False)), "visibility": b.get("visibility", "all"),
            "notify_me": bool(b.get("notify_me", True))}


def effective_audience(policy_audience: str, pref: dict) -> str:
    if pref.get("opt_out"):
        return "none"
    vis = pref.get("visibility", "all")
    return policy_audience if AUDIENCE_RANK[policy_audience] <= AUDIENCE_RANK.get(vis, 3) else vis


async def audience_employee_ids(emp: dict, audience: str) -> list[str]:
    e = emp.get("employment", {})
    if audience == "manager":
        return [e["manager_id"]] if e.get("manager_id") else []
    q: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}, "_id": {"$ne": emp["_id"]}}
    if audience == "department":
        if not e.get("department_id"):
            return []
        q["employment.department_id"] = e["department_id"]
    elif audience != "all":
        return []
    return [d["_id"] for d in await db.employees.find(q, {"_id": 1}).to_list(None)]


async def run_birthdays(on_date: dt.date | None = None) -> dict:
    cfg = await policy.value("engagement.birthday")
    if not cfg.get("enabled", True):
        return {"skipped": "disabled"}
    today = on_date or utcnow().astimezone(birthday_tz(cfg)).date()
    stats = {"date": today.isoformat(), "birthdays": 0, "notifications": 0, "suppressed": 0}
    candidates = await db.employees.find({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}, "identity.dob": {"$ne": None}},
                                         {"identity": 1, "employment": 1}).to_list(None)
    for emp in candidates:
        if not is_birthday(emp.get("identity", {}).get("dob"), today):
            continue
        stats["birthdays"] += 1
        pref = await preference(emp["_id"])
        audience = effective_audience(cfg.get("audience", "department"), pref)
        if audience == "none":
            stats["suppressed"] += 1
            continue
        recipients = await audience_employee_ids(emp, audience)
        muted = {d["employee_id"] for d in await db.employee_preferences.find(
            {"employee_id": {"$in": recipients}, "birthday.notify_me": False}, {"employee_id": 1}).to_list(None)}
        recipients = [r for r in recipients if r not in muted]
        name = full_name(emp)
        data = {"employee_id": emp["_id"], "name": name, "day": today.day, "month": today.month}
        stats["notifications"] += await notify(
            "birthday.reminder", employee_ids=recipients, channels=tuple(cfg.get("channels", ["in_app"])),
            title=f"Today is {name}'s birthday", body=f"Wish {name} a happy birthday!", data=data,
            dedupe_key=f"birthday-{emp['_id']}-{today.year}")
        if cfg.get("greet_employee", True) and not pref.get("opt_out"):
            await notify("birthday.greeting", employee_ids=[emp["_id"]], channels=("in_app",), title="Happy birthday!",
                         body="Warm wishes from all of us.", data={"day": today.day, "month": today.month},
                         dedupe_key=f"birthday-greet-{emp['_id']}-{today.year}")
    await db.birthday_runs.update_one({"date": today.isoformat()}, {"$set": {**stats, "ran_at": utcnow()}}, upsert=True)
    return stats


def announcement_matches(a: dict, facility_id: str | None, department_id: str | None) -> bool:
    aud = a.get("audience") or {}
    t = aud.get("type", "all")
    if t == "all":
        return True
    if t == "facility":
        return facility_id in (aud.get("ids") or [])
    if t == "department":
        return department_id in (aud.get("ids") or [])
    return False


async def announcement_audience_employees(a: dict) -> list[str]:
    aud = a.get("audience") or {}
    q: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}
    if aud.get("type") == "facility":
        q["employment.facility_id"] = {"$in": aud.get("ids") or []}
    elif aud.get("type") == "department":
        q["employment.department_id"] = {"$in": aud.get("ids") or []}
    return [d["_id"] for d in await db.employees.find(q, {"_id": 1}).to_list(None)]
