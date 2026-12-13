"""Module 6 — Leave Management: domain logic other modules (and the leave routers/jobs) import.

* Leave types + effective-dated leave policies (`leave_types`, `leave_policies`).
* BalanceLedgerService: `leave_ledger` is append-only and the source of truth; `leave_balances`
  is a rebuildable cache.  `post_ledger()` is the ONLY writer of either collection.
* Day counting (holidays / weekly-offs / optional holidays / sandwich rule) via `app.shared.calendar`.
* Eligibility, roster impact (Shifts coverage), period-lock detection, accrual, year-end
  carry-forward / lapse, comp-off redemption + expiry, encashment.

All policy values marked "placeholder" are pending written HR confirmation.
"""
from __future__ import annotations

import calendar as pycal
import copy
import datetime as dt
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.crud import stamp_new
from app.core.database import db, register_indexes, transaction
from app.core.errors import BusinessRuleError, NotFound
from app.core.utils import daterange, new_id, parse_date, today_local, utcnow
from app.shared import calendar, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

# ---- indexes ---------------------------------------------------------------------------------
register_indexes("leave_types", [IndexModel([("code", ASCENDING)], unique=True)])
register_indexes("leave_policies", [IndexModel([("type_code", ASCENDING), ("facility_id", ASCENDING),
                                                ("effective_from", DESCENDING)])])
register_indexes("leave_ledger", [
    IndexModel([("employee_id", ASCENDING), ("type_code", ASCENDING), ("timestamp", ASCENDING)]),
    IndexModel([("idem_key", ASCENDING)], unique=True, partialFilterExpression={"idem_key": {"$type": "string"}}),
    IndexModel([("ref", ASCENDING), ("reason", ASCENDING)]),
])
register_indexes("leave_balances", [IndexModel([("employee_id", ASCENDING), ("type_code", ASCENDING)], unique=True)])
register_indexes("leave_requests", [
    IndexModel([("employee_id", ASCENDING), ("from_date", ASCENDING)]),
    IndexModel([("status", ASCENDING)]),
    IndexModel([("department_id", ASCENDING), ("from_date", ASCENDING)]),
    IndexModel([("employee_id", ASCENDING), ("client_request_id", ASCENDING)], unique=True,
               partialFilterExpression={"client_request_id": {"$type": "string"}}),
])
register_indexes("holiday_calendars", [IndexModel([("facility_id", ASCENDING), ("year", ASCENDING)])])
register_indexes("optional_holiday_selections", [IndexModel([("employee_id", ASCENDING), ("date", ASCENDING)])])
register_indexes("comp_offs", [IndexModel([("employee_id", ASCENDING), ("work_date", ASCENDING)]),
                               IndexModel([("status", ASCENDING), ("expiry", ASCENDING)])])
register_indexes("accrual_runs", [IndexModel([("period", ASCENDING), ("policy_scope", ASCENDING)], unique=True)])
register_indexes("leave_encashments", [
    IndexModel([("employee_id", ASCENDING), ("leave_type_code", ASCENDING), ("status", ASCENDING)]),
    IndexModel([("status", ASCENDING), ("payroll_period", ASCENDING)]),
    IndexModel([("dedupe_key", ASCENDING)], unique=True, partialFilterExpression={"dedupe_key": {"$type": "string"}}),
])
register_indexes("leave_corrections", [IndexModel([("status", ASCENDING), ("created_at", ASCENDING)]),
                                       IndexModel([("employee_id", ASCENDING)])])

# ---- policy placeholders (pending HR confirmation) -------------------------------------------
policy.DEFAULTS.setdefault("leave.approval", {"default_steps": [
    {"order": 1, "name": "Reporting manager", "approver": {"type": "reporting_manager"}},
    {"order": 2, "name": "Department head", "approver": {"type": "department_head"},
     "condition": {"field": "days", "op": "gt", "value": 3}},
]})
policy.DEFAULTS.setdefault("leave.privacy", {"hide_sensitive_reason": True})
policy.DEFAULTS.setdefault("leave.compoff", {"type_code": "CO", "expiry_days": 90, "min_worked_minutes": 240,
                                             "full_day_minutes": 420})
policy.DEFAULTS.setdefault("leave.optional_holidays", {"max_per_year": 2})
policy.DEFAULTS.setdefault("leave.concurrency", {"max_off_per_department": None, "action": "warn"})
policy.DEFAULTS.setdefault("leave.reminders", {"pending_after_hours": 24})
policy.DEFAULTS.setdefault("leave.general", {})
policy.DEFAULTS["leave.general"].setdefault("sandwich", False)

LEDGER_REASONS = ("accrual", "leave", "cancel", "adjust", "carryforward", "lapse", "encash")
EMPLOYED = ("probation", "confirmed", "on_notice", "suspended")
ZERO = Decimal("0")

POLICY_DEFAULTS: dict[str, Any] = {
    "entitlement": 0,  # days per leave year
    "entitlement_overrides": {"grade": {}, "employment_type": {}},
    "accrual": {"method": "none", "start": "doj", "prorate": True, "probation_gate": False},  # monthly|annual|upfront|none
    "carry_forward_cap": None,  # None = carry everything
    "lapse_excess": True,
    "max_balance": None,
    "encashment": {"enabled": False, "on_exit": False, "on_year_end": False, "max_days_exit": None,
                   "max_days_year_end": None, "rate_basis": "basic_per_day", "payroll_component": None},
    "eligibility": {"grades": [], "employment_types": [], "genders": [], "min_tenure_days": 0, "exclude_probation": False},
    "min_notice_days": 0,
    "max_consecutive_days": None,
    "half_day_allowed": None,  # None -> leave type setting
    "negative_balance_allowed": False,
    "negative_limit": 0,
    "docs_required_after_days": None,
    "count_holidays": None,  # None -> leave.general
    "count_weekly_offs": None,
    "blackout_dates": [],  # [{"from": .., "to": ..}]
    "hide_reason_from_approvers": None,  # None -> leave type `sensitive` + leave.privacy
}

# Typical types (configurable). Placeholders until HR confirms entitlements per grade / employment type.
DEFAULT_TYPES: list[dict] = [
    {"code": "CL", "name": "Casual Leave", "paid": True, "half_day_allowed": True, "encashable": False, "sensitive": False,
     "policy": {"entitlement": 12, "accrual": {"method": "monthly"}, "carry_forward_cap": 0, "min_notice_days": 1,
                "max_consecutive_days": 3}},
    {"code": "SL", "name": "Sick Leave", "paid": True, "half_day_allowed": True, "encashable": False, "sensitive": True,
     "policy": {"entitlement": 12, "accrual": {"method": "monthly"}, "carry_forward_cap": 30, "docs_required_after_days": 2}},
    {"code": "EL", "name": "Earned / Privilege Leave", "paid": True, "half_day_allowed": False, "encashable": True,
     "sensitive": False,
     "policy": {"entitlement": 18, "accrual": {"method": "monthly"}, "carry_forward_cap": 45, "min_notice_days": 7,
                "encashment": {"enabled": True, "on_exit": True, "on_year_end": True, "max_days_exit": 45,
                               "max_days_year_end": 15, "payroll_component": "LEAVE_ENCASHMENT"}}},
    {"code": "ML", "name": "Maternity Leave", "paid": True, "half_day_allowed": False, "encashable": False, "sensitive": True,
     "policy": {"entitlement": 182, "accrual": {"method": "annual", "prorate": False}, "carry_forward_cap": 0,
                "count_holidays": True, "count_weekly_offs": True, "eligibility": {"genders": ["female"]}}},
    {"code": "PL", "name": "Paternity Leave", "paid": True, "half_day_allowed": False, "encashable": False, "sensitive": False,
     "policy": {"entitlement": 5, "accrual": {"method": "annual", "prorate": False}, "carry_forward_cap": 0,
                "eligibility": {"genders": ["male"]}}},
    {"code": "BL", "name": "Bereavement Leave", "paid": True, "half_day_allowed": False, "encashable": False, "sensitive": False,
     "policy": {"entitlement": 3, "accrual": {"method": "annual", "prorate": False}, "carry_forward_cap": 0}},
    {"code": "CO", "name": "Compensatory Off", "paid": True, "half_day_allowed": True, "encashable": False, "sensitive": False,
     "is_comp_off": True, "policy": {"entitlement": 0, "accrual": {"method": "none"}}},
    {"code": "LWP", "name": "Leave Without Pay", "paid": False, "half_day_allowed": True, "encashable": False,
     "sensitive": False, "policy": {"entitlement": 0, "accrual": {"method": "none"}}},
    {"code": "QL", "name": "Quarantine / Medical Isolation", "paid": True, "half_day_allowed": False, "encashable": False,
     "sensitive": True, "policy": {"entitlement": 14, "accrual": {"method": "annual", "prorate": False},
                                   "carry_forward_cap": 0, "docs_required_after_days": 0}},
    {"code": "AL", "name": "Academic / Conference Leave", "paid": True, "half_day_allowed": False, "encashable": False,
     "sensitive": False, "policy": {"entitlement": 5, "accrual": {"method": "annual"}, "carry_forward_cap": 0,
                                    "min_notice_days": 14}},
]


# ---- small helpers ---------------------------------------------------------------------------
def to_dec(x: Any) -> Decimal:
    """Days as Decimal, 2 dp (half-up). Never float in the ledger."""
    if x is None:
        return ZERO
    return Decimal(str(x)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def deep_merge(base: dict, over: dict | None) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def month_bounds(period: str) -> tuple[dt.date, dt.date]:
    y, m = map(int, period.split("-"))
    return dt.date(y, m, 1), dt.date(y, m, pycal.monthrange(y, m)[1])


def is_hr(p) -> bool:
    """HR / admin viewer (may see sensitive reasons). HR-only key: balance.adjust."""
    return bool(p.is_super or p.has("balance.adjust"))


# ---- types & policies ------------------------------------------------------------------------
async def seed_default_types(user_id: str | None) -> list[str]:
    """Typical leave types + group policies, if missing (placeholders until HR confirms them)."""
    created = []
    for t in DEFAULT_TYPES:
        if await db.leave_types.find_one({"code": t["code"]}):
            continue
        await db.leave_types.insert_one(stamp_new({
            "_id": new_id(), **{k: v for k, v in t.items() if k != "policy"}, "is_comp_off": t.get("is_comp_off", False),
            "facility_scope": [], "active": True}, user_id))
        await db.leave_policies.insert_one(stamp_new({
            "_id": new_id(), "type_code": t["code"], "facility_id": None, "effective_from": "2000-01-01",
            **deep_merge(POLICY_DEFAULTS, t["policy"]), "active": True, "note": "Placeholder pending HR confirmation"}, user_id))
        created.append(t["code"])
    return created


async def get_type(code: str, *, active_only: bool = True) -> dict:
    q: dict = {"code": code}
    if active_only:
        q["active"] = True
    t = await db.leave_types.find_one(q)
    if not t:
        raise NotFound(f"Leave type {code} not found", code="NOT_FOUND")
    return t


async def types_map() -> dict[str, dict]:
    return {t["code"]: t for t in await db.leave_types.find({}).to_list(None)}


async def effective_policy(type_code: str, facility_id: str | None, on_date: str | None = None) -> dict:
    """Facility-specific version effective on `on_date`, else group-wide, else built-in defaults."""
    on = on_date or today_local().isoformat()
    for fac in ([facility_id, None] if facility_id else [None]):
        doc = await db.leave_policies.find_one({"type_code": type_code, "facility_id": fac, "active": True,
                                                "effective_from": {"$lte": on}},
                                               sort=[("effective_from", DESCENDING), ("version", DESCENDING)])
        if doc:
            merged = deep_merge(POLICY_DEFAULTS, {k: v for k, v in doc.items() if k in POLICY_DEFAULTS})
            merged["policy_id"] = doc["_id"]
            return merged
    return {**copy.deepcopy(POLICY_DEFAULTS), "policy_id": None}


def entitlement_for(emp: dict, pol: dict) -> Decimal:
    e = emp.get("employment", {})
    ov = pol.get("entitlement_overrides") or {}
    if e.get("grade_id") in (ov.get("grade") or {}):
        return to_dec(ov["grade"][e["grade_id"]])
    if e.get("type") in (ov.get("employment_type") or {}):
        return to_dec(ov["employment_type"][e["type"]])
    return to_dec(pol.get("entitlement") or 0)


def eligibility_problem(emp: dict, pol: dict, on_date: str | None = None) -> str | None:
    el = pol.get("eligibility") or {}
    e = emp.get("employment", {})
    if el.get("grades") and e.get("grade_id") not in el["grades"]:
        return "Grade not eligible for this leave type"
    if el.get("employment_types") and e.get("type") not in el["employment_types"]:
        return "Employment type not eligible for this leave type"
    if el.get("genders") and (emp.get("identity") or {}).get("gender") not in el["genders"]:
        return "Not eligible for this leave type"
    if el.get("exclude_probation") and emp.get("lifecycle_state") == "probation":
        return "Not available during probation"
    tenure = int(el.get("min_tenure_days") or 0)
    if tenure and e.get("doj"):
        on = parse_date(on_date or today_local().isoformat())
        if (on - parse_date(e["doj"])).days < tenure:
            return f"Requires {tenure} days of service"
    return None


# ---- BalanceLedgerService (the only writer of leave_ledger / leave_balances) ------------------
async def refresh_balance(employee_id: str, type_code: str, session=None) -> dict:
    cur = await db.leave_ledger.aggregate([
        {"$match": {"employee_id": employee_id, "type_code": type_code}},
        {"$group": {"_id": "$reason", "sum": {"$sum": "$delta"}}}], session=session)
    rows = await cur.to_list(None)
    by_reason = {r["_id"]: to_dec(r["sum"]) for r in rows}
    bal = sum(by_reason.values(), ZERO)
    doc = {"employee_id": employee_id, "type_code": type_code, "balance": to_dec(bal), "by_reason": by_reason, "as_of": utcnow()}
    await db.leave_balances.update_one({"employee_id": employee_id, "type_code": type_code},
                                       {"$set": doc, "$setOnInsert": {"_id": new_id()}}, upsert=True, session=session)
    return doc


async def post_ledger(employee_id: str, type_code: str, delta: Any, reason: str, *, ref: str | None = None,
                      ref_type: str | None = None, actor: str | None = None, note: str | None = None,
                      idem_key: str | None = None, period: str | None = None, extra: dict | None = None,
                      session=None) -> dict | None:
    """Append one ledger entry and refresh the cache. Returns None when `idem_key` was already posted."""
    if reason not in LEDGER_REASONS:
        raise ValueError(f"invalid ledger reason {reason}")
    doc = {"_id": new_id(), "employee_id": employee_id, "type_code": type_code, "delta": to_dec(delta), "reason": reason,
           "ref": ref, "ref_type": ref_type, "note": note, "period": period, "idem_key": idem_key,
           "timestamp": utcnow(), "actor": actor, **(extra or {})}
    try:
        await db.leave_ledger.insert_one(doc, session=session)
    except DuplicateKeyError:
        return None
    await refresh_balance(employee_id, type_code, session=session)
    return doc


async def balance_of(employee_id: str, type_code: str) -> Decimal:
    b = await db.leave_balances.find_one({"employee_id": employee_id, "type_code": type_code})
    if b is None:
        b = await refresh_balance(employee_id, type_code)
    return to_dec(b["balance"])


async def pending_days(employee_id: str, type_code: str, exclude_id: str | None = None) -> Decimal:
    q: dict = {"employee_id": employee_id, "leave_type_code": type_code, "status": "pending", "unpaid": False}
    if exclude_id:
        q["_id"] = {"$ne": exclude_id}
    rows = await db.leave_requests.find(q, {"days": 1}).to_list(None)
    return sum((to_dec(r["days"]) for r in rows), ZERO)


async def pending_encash_days(employee_id: str, type_code: str) -> Decimal:
    rows = await db.leave_encashments.find({"employee_id": employee_id, "leave_type_code": type_code,
                                            "status": "pending"}, {"days": 1}).to_list(None)
    return sum((to_dec(r["days"]) for r in rows), ZERO)


async def balances_for(employee_id: str) -> list[dict]:
    types = await types_map()
    cached = {b["type_code"]: b for b in await db.leave_balances.find({"employee_id": employee_id}).to_list(None)}
    out = []
    for code, t in sorted(types.items()):
        if not t.get("active") and code not in cached:
            continue
        bal = to_dec((cached.get(code) or {}).get("balance"))
        pend = await pending_days(employee_id, code) if t.get("paid", True) else ZERO
        out.append({"type_code": code, "name": t["name"], "paid": t.get("paid", True), "balance": bal, "pending": pend,
                    "available": bal - pend if t.get("paid", True) else None,
                    "by_reason": (cached.get(code) or {}).get("by_reason", {}),
                    "as_of": (cached.get(code) or {}).get("as_of")})
    return out


async def rebuild_balances(employee_id: str | None = None) -> int:
    match: dict = {"employee_id": employee_id} if employee_id else {}
    cur = await db.leave_ledger.aggregate([{"$match": match},
                                           {"$group": {"_id": {"e": "$employee_id", "t": "$type_code"}}}])
    pairs = await cur.to_list(None)
    for p in pairs:
        await refresh_balance(p["_id"]["e"], p["_id"]["t"])
    return len(pairs)


# ---- day counting ------------------------------------------------------------------------------
async def count_days(emp: dict, pol: dict, from_date: str, to_date: str, half_day: bool = False) -> dict:
    """Charged days: holidays / weekly-offs excluded unless the policy counts them; optional
    holidays the employee selected are treated as holidays; sandwich rule per leave.general."""
    general = await policy.value("leave.general", employee=emp, on_date=from_date)
    count_hol = general.get("count_holidays", False) if pol.get("count_holidays") is None else pol["count_holidays"]
    count_wo = general.get("count_weekly_offs", False) if pol.get("count_weekly_offs") is None else pol["count_weekly_offs"]
    fac = emp.get("employment", {}).get("facility_id")
    holidays = await calendar.holidays_between(fac, from_date, to_date)
    selected = {s["date"] for s in await db.optional_holiday_selections.find(
        {"employee_id": emp["_id"], "status": "active", "date": {"$gte": from_date, "$lte": to_date}}).to_list(None)}
    holidays |= selected
    counted, excluded = [], []
    for d in daterange(parse_date(from_date), parse_date(to_date)):
        ds = d.isoformat()
        if ds in holidays and not count_hol:
            excluded.append({"date": ds, "reason": "holiday"})
        elif not count_wo and await calendar.is_weekly_off(emp, ds):
            excluded.append({"date": ds, "reason": "weekly_off"})
        else:
            counted.append(ds)
    if general.get("sandwich") and len(counted) >= 2:  # offs/holidays enclosed by leave days are charged
        lo, hi = counted[0], counted[-1]
        sandwiched = [x["date"] for x in excluded if lo < x["date"] < hi]
        counted = sorted(counted + sandwiched)
        excluded = [x for x in excluded if x["date"] not in sandwiched]
    days = to_dec(len(counted))
    if half_day and counted:
        days = to_dec("0.5")
    return {"days": days, "counted_dates": counted, "excluded_dates": excluded}


# ---- roster impact (Shifts) ----------------------------------------------------------------------
async def roster_impact(employee_id: str, from_date: str, to_date: str) -> dict:
    """Rostered shifts of the applicant in range + coverage effect (required vs assigned - 1)."""
    from app.modules.shifts.engine import coverage
    rows = await db.roster_assignments.find({"employee_id": employee_id, "status": "assigned", "type": "shift",
                                             "date": {"$gte": from_date, "$lte": to_date}}).sort("date", 1).to_list(None)
    shifts = [{"assignment_id": r["_id"], "date": r["date"], "shift_code": r.get("shift_code"),
               "department_id": r.get("department_id"), "start_at": r.get("start_at"), "end_at": r.get("end_at")}
              for r in rows]
    idx: dict[tuple, dict] = {}
    for dept in {r.get("department_id") for r in rows if r.get("department_id")}:
        for c in await coverage(dept, from_date, to_date):
            idx[(dept, c["date"], c["shift_code"])] = c
    cov = []
    for r in rows:
        c = idx.get((r.get("department_id"), r["date"], r.get("shift_code")))
        if not c:
            continue
        after = c["assigned"] - 1
        cov.append({"date": r["date"], "shift_code": r.get("shift_code"), "department_id": r.get("department_id"),
                    "required": c["required"], "assigned": c["assigned"], "after_leave": after,
                    "below_min": after < c["required"]})
    below = sum(1 for c in cov if c["below_min"])
    return {"has_roster": bool(rows), "shifts": shifts, "coverage": cov, "below_min_count": below,
            "informational": bool(rows) and not cov, "computed_at": utcnow()}


# ---- period locks --------------------------------------------------------------------------------
async def locked_dates(emp: dict, dates: list[str]) -> list[str]:
    """Dates inside a locked attendance / payroll period for the employee's facility."""
    if not dates:
        return []
    fac = emp.get("employment", {}).get("facility_id")
    lock = await db.period_locks.find_one(
        {"module": {"$in": ["attendance", "payroll", "leave"]},
         "$or": [{"facility_id": {"$in": [fac, None]}}, {"facility_id": {"$exists": False}}]},
        sort=[("period_end", DESCENDING)])
    max_end = (lock or {}).get("period_end") or ""
    months = {d[:7] for d in dates}
    locked_months = {p["period"] for p in await db.attendance_periods.find(
        {"period": {"$in": sorted(months)}, "facility_id": {"$in": [fac, None]}, "status": "locked"}).to_list(None)}
    return [d for d in dates if (max_end and d <= max_end) or d[:7] in locked_months]


async def next_open_period(emp: dict, after: str) -> str:
    d = parse_date(after).replace(day=1)
    for _ in range(36):
        _start, end = month_bounds(d.strftime("%Y-%m"))
        if not await locked_dates(emp, [end.isoformat()]):
            return d.strftime("%Y-%m")
        d = end + dt.timedelta(days=1)
    return d.strftime("%Y-%m")


async def record_correction(emp: dict, *, leave_request_id: str | None, action: str, dates: list[str],
                            days: Decimal, unpaid: bool, actor: str | None, reason: str | None = None) -> dict:
    doc = {"_id": new_id(), "employee_id": emp["_id"], "leave_request_id": leave_request_id, "action": action,
           "locked_dates": dates, "days": to_dec(days), "unpaid": unpaid,
           "apply_in_period": await next_open_period(emp, max(dates) if dates else today_local().isoformat()),
           "status": "pending_next_cycle", "reason": reason, "requested_by": actor, "created_at": utcnow()}
    await db.leave_corrections.insert_one(doc)
    await publish("leave.correction.recorded", {"correction_id": doc["_id"], "employee_id": emp["_id"],
                                                "leave_request_id": leave_request_id, "action": action,
                                                "dates": dates, "apply_in_period": doc["apply_in_period"]})
    return doc


# ---- comp-off redemption -------------------------------------------------------------------------
async def redeem_comp_offs(employee_id: str, days: Decimal, leave_request_id: str, session=None) -> list[dict]:
    """FIFO (earliest expiry first) consumption of credited comp-offs; returns allocations."""
    need = to_dec(days)
    allocs = []
    today = today_local().isoformat()
    cos = await db.comp_offs.find({"employee_id": employee_id, "status": {"$in": ["credited", "partially_redeemed"]},
                                   "expiry": {"$gte": today}}).sort("expiry", 1).to_list(None)
    for co in cos:
        if need <= 0:
            break
        remaining = to_dec(co["days"]) - to_dec(co.get("redeemed_days"))
        take = min(remaining, need)
        if take <= 0:
            continue
        used = to_dec(co.get("redeemed_days")) + take
        await db.comp_offs.update_one({"_id": co["_id"]}, {"$set": {
            "redeemed_days": used, "status": "redeemed" if used >= to_dec(co["days"]) else "partially_redeemed"},
            "$push": {"redemptions": {"leave_request_id": leave_request_id, "days": take, "at": utcnow()}}}, session=session)
        allocs.append({"comp_off_id": co["_id"], "days": take})
        need -= take
    return allocs


async def restore_comp_offs(allocations: list[dict], session=None) -> None:
    for a in allocations or []:
        co = await db.comp_offs.find_one({"_id": a["comp_off_id"]})
        if not co:
            continue
        used = max(ZERO, to_dec(co.get("redeemed_days")) - to_dec(a["days"]))
        status = co["status"] if co["status"] == "expired" else ("credited" if used == 0 else "partially_redeemed")
        await db.comp_offs.update_one({"_id": co["_id"]}, {"$set": {"redeemed_days": used, "status": status}}, session=session)


async def expire_comp_offs(on_date: str | None = None) -> int:
    today = on_date or today_local().isoformat()
    n = 0
    async for co in db.comp_offs.find({"status": {"$in": ["credited", "partially_redeemed"]}, "expiry": {"$lt": today}}):
        remaining = to_dec(co["days"]) - to_dec(co.get("redeemed_days"))
        if remaining > 0:
            bal = await balance_of(co["employee_id"], co["type_code"])
            lapse = min(remaining, max(bal, ZERO))
            if lapse > 0:
                await post_ledger(co["employee_id"], co["type_code"], -lapse, "lapse", ref=co["_id"], ref_type="comp_off",
                                  note=f"Comp-off for {co['work_date']} expired", idem_key=f"co-expire:{co['_id']}")
        await db.comp_offs.update_one({"_id": co["_id"], "status": co["status"]},
                                      {"$set": {"status": "expired", "expired_at": utcnow(), "lapsed_days": remaining}})
        await notify("compoff.expired", employee_ids=[co["employee_id"]], title="Comp-off expired",
                     body=f"Comp-off earned on {co['work_date']} has expired", dedupe_key=f"co-exp-{co['_id']}")
        n += 1
    return n


# ---- accrual ---------------------------------------------------------------------------------------
async def _employees_active_between(start: dt.date, end: dt.date) -> list[dict]:
    q = {"employment.doj": {"$lte": end.isoformat()},
         "$or": [{"lifecycle_state": {"$in": list(EMPLOYED)}},
                 {"lifecycle_state": "separated", "separation.separation_date": {"$gte": start.isoformat()}}]}
    return await db.employees.find(q).to_list(None)


async def accrual_amount(emp: dict, pol: dict, start: dt.date, end: dt.date) -> Decimal:
    acc = pol.get("accrual") or {}
    method = acc.get("method", "none")
    if method not in ("monthly", "annual", "upfront"):
        return ZERO
    if acc.get("probation_gate") and emp.get("lifecycle_state") == "probation":
        return ZERO
    if eligibility_problem(emp, {**pol, "eligibility": {**(pol.get("eligibility") or {}), "min_tenure_days": 0}},
                           end.isoformat()):
        return ZERO
    e = emp.get("employment", {})
    basis_s = e.get("confirmation_date") if acc.get("start") == "confirmation" else e.get("doj")
    if not basis_s:
        return ZERO
    basis = parse_date(basis_s)
    sep_s = (emp.get("separation") or {}).get("separation_date")
    active_from = max(start, basis)
    active_to = min(end, parse_date(sep_s)) if sep_s else end
    if active_from > active_to:
        return ZERO
    ent = entitlement_for(emp, pol)
    prorate = acc.get("prorate", True)
    if method == "monthly":
        per = ent / 12
        if prorate:
            per = per * Decimal((active_to - active_from).days + 1) / Decimal((end - start).days + 1)
        return to_dec(per)
    # annual / upfront: credited in January, or in the joining month for mid-year joiners (pro-rata months left)
    if start.month == 1 and basis <= end:
        return to_dec(ent)
    if start.year == basis.year and start.month == basis.month:
        return to_dec(ent * Decimal(13 - start.month) / 12) if prorate else to_dec(ent)
    return ZERO


async def _start_run(period: str, scope: str, actor: str | None) -> tuple[dict, bool]:
    run = await db.accrual_runs.find_one({"period": period, "policy_scope": scope})
    if run and run["status"] == "completed":
        return run, False
    if not run:
        run = {"_id": new_id(), "period": period, "policy_scope": scope, "status": "running", "entries_count": 0,
               "started_at": utcnow(), "started_by": actor}
        try:
            await db.accrual_runs.insert_one(run)
        except DuplicateKeyError:
            run = await db.accrual_runs.find_one({"period": period, "policy_scope": scope})
            if run["status"] == "completed":
                return run, False
    return run, True


async def run_accrual(period: str, actor: str | None = None) -> dict:
    """Idempotent per period: a completed run is a no-op; per-entry idem keys protect partial re-runs."""
    start, end = month_bounds(period)
    run, go = await _start_run(period, "monthly", actor)
    if not go:
        return {"period": period, "status": "completed", "noop": True, "entries_count": run.get("entries_count", 0)}
    types = await db.leave_types.find({"active": True}).to_list(None)
    count = 0
    credited: dict[str, list] = {}
    for emp in await _employees_active_between(start, end):
        fac = emp.get("employment", {}).get("facility_id")
        for t in types:
            if t.get("is_comp_off") or not t.get("paid", True):
                continue
            pol = await effective_policy(t["code"], fac, end.isoformat())
            amount = await accrual_amount(emp, pol, start, end)
            if amount <= 0:
                continue
            if pol.get("max_balance") is not None:
                room = to_dec(pol["max_balance"]) - await balance_of(emp["_id"], t["code"])
                amount = max(ZERO, min(amount, room))
                if amount <= 0:
                    continue
            r = await post_ledger(emp["_id"], t["code"], amount, "accrual", ref=run["_id"], ref_type="accrual_run",
                                  actor=actor, period=period, note=f"Accrual {period}",
                                  idem_key=f"accrual:{period}:{emp['_id']}:{t['code']}")
            if r:
                count += 1
                credited.setdefault(emp["_id"], []).append({"type_code": t["code"], "days": float(amount)})
    await db.accrual_runs.update_one({"_id": run["_id"]}, {"$set": {"status": "completed", "completed_at": utcnow()},
                                                           "$inc": {"entries_count": count}})
    for emp_id, items in credited.items():
        await publish("balance.accrued", {"employee_id": emp_id, "period": period, "credits": items})
        await notify("balance.accrued", employee_ids=[emp_id], title="Leave balance credited",
                     body=", ".join(f"{i['type_code']} +{i['days']}" for i in items),
                     dedupe_key=f"accrual-{period}-{emp_id}")
    await audit("leave.accrual.run", "accrual_run", run["_id"], actor_id=actor, after={"period": period, "entries": count})
    return {"period": period, "status": "completed", "noop": False, "entries_count": count, "run_id": run["_id"]}


# ---- year-end carry-forward / lapse / year-end encashment -----------------------------------------
async def run_year_end(year: int, actor: str | None = None) -> dict:
    period = str(year)
    run, go = await _start_run(period, "year_end", actor)
    if not go:
        return {"year": year, "status": "completed", "noop": True, "entries_count": run.get("entries_count", 0)}
    ystart, yend = dt.date(year, 1, 1), dt.date(year, 12, 31)
    types = await db.leave_types.find({"active": True, "paid": {"$ne": False}}).to_list(None)
    stats = {"lapsed": 0, "carried": 0, "encashments": 0}
    entries = 0
    for emp in await _employees_active_between(ystart, yend):
        if emp.get("lifecycle_state") == "separated":
            continue
        fac = emp.get("employment", {}).get("facility_id")
        for t in types:
            if t.get("is_comp_off"):
                continue  # comp-offs expire by their own window
            bal = await balance_of(emp["_id"], t["code"])
            if bal <= 0:
                continue
            pol = await effective_policy(t["code"], fac, yend.isoformat())
            cap = pol.get("carry_forward_cap")
            carried = bal if cap is None else min(bal, to_dec(cap))
            excess = bal - carried
            encash = ZERO
            enc = pol.get("encashment") or {}
            if excess > 0 and t.get("encashable") and enc.get("enabled") and enc.get("on_year_end"):
                encash = excess if enc.get("max_days_year_end") is None else min(excess, to_dec(enc["max_days_year_end"]))
                if encash > 0:
                    created = await create_encashment(emp, t["code"], encash, "year_end", pol, actor=actor,
                                                      dedupe_key=f"ye:{year}:{emp['_id']}:{t['code']}")
                    stats["encashments"] += 1 if created else 0
            lapse = excess - encash if pol.get("lapse_excess", True) else ZERO
            if lapse > 0 and await post_ledger(emp["_id"], t["code"], -lapse, "lapse", ref=run["_id"], ref_type="year_end",
                                               actor=actor, period=period, note=f"Year-end lapse {year} (cap {cap})",
                                               idem_key=f"lapse:{year}:{emp['_id']}:{t['code']}"):
                stats["lapsed"] += 1
                entries += 1
            if await post_ledger(emp["_id"], t["code"], 0, "carryforward", ref=run["_id"], ref_type="year_end",
                                 actor=actor, period=period, note=f"Carried forward {carried} into {year + 1}",
                                 idem_key=f"cf:{year}:{emp['_id']}:{t['code']}", extra={"carried": carried}):
                stats["carried"] += 1
                entries += 1
            if lapse > 0 or encash > 0:
                await notify("leave.carryforward", employee_ids=[emp["_id"]], channels=("in_app", "email"),
                             title=f"{t['name']}: year-end carry-forward",
                             body=f"Carried {carried}, lapsed {lapse}, proposed for encashment {encash}",
                             dedupe_key=f"ye-{year}-{emp['_id']}-{t['code']}")
    await db.accrual_runs.update_one({"_id": run["_id"]}, {"$set": {"status": "completed", "completed_at": utcnow(),
                                                                    "stats": stats}, "$inc": {"entries_count": entries}})
    await audit("leave.year_end.run", "accrual_run", run["_id"], actor_id=actor, after={"year": year, **stats})
    return {"year": year, "status": "completed", "noop": False, "entries_count": entries, **stats}


# ---- encashment --------------------------------------------------------------------------------------
async def create_encashment(emp: dict, type_code: str, days: Decimal, source: str, pol: dict, *,
                            actor: str | None = None, dedupe_key: str | None = None, requested_by: str | None = None) -> dict | None:
    enc = pol.get("encashment") or {}
    doc = {"_id": new_id(), "employee_id": emp["_id"], "leave_type_code": type_code, "days": to_dec(days), "source": source,
           "status": "pending", "payroll_period": None, "approved_by": None, "rate_basis": enc.get("rate_basis"),
           "payroll_component": enc.get("payroll_component"), "dedupe_key": dedupe_key,
           "department_id": emp.get("employment", {}).get("department_id"),
           "facility_id": emp.get("employment", {}).get("facility_id"),
           "requested_by": requested_by or actor, "created_at": utcnow()}
    try:
        await db.leave_encashments.insert_one(doc)
    except DuplicateKeyError:
        return None
    await audit("leave.encashment.create", "leave_encashment", doc["_id"], actor_id=actor,
                after={k: v for k, v in doc.items() if k != "_id"})
    return doc


async def create_exit_encashments(employee_id: str, effective_date: str | None, actor: str | None = None) -> list[dict]:
    emp = await db.employees.find_one({"_id": employee_id})
    if not emp:
        return []
    fac = emp.get("employment", {}).get("facility_id")
    on = effective_date or today_local().isoformat()
    created = []
    for t in await db.leave_types.find({"active": True, "encashable": True}).to_list(None):
        pol = await effective_policy(t["code"], fac, on)
        enc = pol.get("encashment") or {}
        if not (enc.get("enabled") and enc.get("on_exit")):
            continue
        bal = await balance_of(employee_id, t["code"]) - await pending_encash_days(employee_id, t["code"])
        if bal <= 0:
            continue
        days = bal if enc.get("max_days_exit") is None else min(bal, to_dec(enc["max_days_exit"]))
        doc = await create_encashment(emp, t["code"], days, "exit", pol, actor=actor,
                                      dedupe_key=f"exit:{employee_id}:{t['code']}:{on}")
        if doc:
            created.append(doc)
    return created


async def approve_encashment(enc: dict, actor_user_id: str, payroll_period: str | None) -> dict:
    t = await get_type(enc["leave_type_code"], active_only=False)
    emp = await db.employees.find_one({"_id": enc["employee_id"]})
    pol = await effective_policy(t["code"], (emp or {}).get("employment", {}).get("facility_id"))
    bal = await balance_of(enc["employee_id"], t["code"])
    if bal - to_dec(enc["days"]) < (-to_dec(pol.get("negative_limit")) if pol.get("negative_balance_allowed") else ZERO):
        raise BusinessRuleError("Balance is lower than the encashment days", code="INSUFFICIENT_BALANCE",
                                details={"balance": float(bal), "days": float(to_dec(enc["days"]))})
    period = payroll_period or today_local().strftime("%Y-%m")
    async with transaction() as s:
        res = await db.leave_encashments.update_one({"_id": enc["_id"], "status": "pending"}, {"$set": {
            "status": "approved", "approved_by": actor_user_id, "approved_at": utcnow(), "payroll_period": period}}, session=s)
        if res.modified_count == 0:
            raise BusinessRuleError("Encashment is no longer pending", code="ALREADY_DECIDED")
        await post_ledger(enc["employee_id"], t["code"], -to_dec(enc["days"]), "encash", ref=enc["_id"],
                          ref_type="leave_encashment", actor=actor_user_id, idem_key=f"encash:{enc['_id']}",
                          note=f"{enc['source']} encashment", session=s)
    await publish("leave.encashed", {"encashment_id": enc["_id"], "employee_id": enc["employee_id"],
                                     "leave_type_code": t["code"], "days": float(to_dec(enc["days"])), "source": enc["source"],
                                     "payroll_period": period, "rate_basis": enc.get("rate_basis"),
                                     "payroll_component": enc.get("payroll_component")})
    await audit("leave.encashment.approve", "leave_encashment", enc["_id"], actor_id=actor_user_id,
                before={"status": "pending"}, after={"status": "approved", "payroll_period": period})
    await notify("leave.encashed", employee_ids=[enc["employee_id"]], title="Leave encashment approved",
                 body=f"{enc['days']} day(s) of {t['name']} for payroll {period}", dedupe_key=f"enc-{enc['_id']}")
    return await db.leave_encashments.find_one({"_id": enc["_id"]})
