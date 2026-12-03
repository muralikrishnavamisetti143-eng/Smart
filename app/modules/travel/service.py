"""Travel & travel allowance (31.2) — domain helpers.

Amounts are kept separate on every request:
  estimated_cost (employee) -> approved_amount (approver) -> actual_amount (sum of expenses)
  -> settled_amount (Finance).  Allowance estimates come only from effective-dated rules that
HR/Finance configure — nothing is hard-coded.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.utils import money, org_tz
from app.shared import policy

register_indexes("travel_requests", [
    IndexModel([("request_no", ASCENDING)], unique=True),
    IndexModel([("employee_id", ASCENDING), ("status", ASCENDING), ("departure_at", ASCENDING)]),
    IndexModel([("status", ASCENDING), ("created_at", DESCENDING)]),
])
register_indexes("travel_expenses", [
    IndexModel([("travel_request_id", ASCENDING)]),
    IndexModel([("employee_id", ASCENDING), ("expense_date", ASCENDING), ("expense_type", ASCENDING)]),
])
register_indexes("travel_allowance_rules", [IndexModel([("active", ASCENDING), ("effective_from", DESCENDING)])])

# Placeholders pending HR/Finance confirmation (31.2 Confirm items) — override via /admin/policies.
policy.DEFAULTS.setdefault("travel.general", {
    "modes": ["air", "flight", "rail", "train", "road", "bus", "car", "taxi", "own_vehicle", "other"],
    "travel_types": ["domestic", "international"],
    "expense_types": ["airfare", "rail_fare", "bus_fare", "taxi", "local_conveyance", "fuel", "lodging", "meals", "per_diem",
                      "registration", "visa", "other"],
    "receipt_required_above": "0",          # receipts required for every expense above this amount
    "receipt_exempt_types": ["per_diem"],
    "finance_approval_above": "50000",      # estimated cost above which Finance approves after the manager
    "max_backdated_days": 30,               # how far in the past a trip may start when requested
    "expense_date_tolerance_days": 1,       # expenses may fall this many days outside the trip dates
    "currency": "INR",
})


def plain(v: Any) -> Any:
    """Decimal -> str for JSON (keeps exact money values)."""
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, list):
        return [plain(x) for x in v]
    return v


def local_date(ts: dt.datetime) -> dt.date:
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=dt.timezone.utc)
    return ts.astimezone(org_tz()).date()


def _matches(rule: dict, *, grade_id: str | None, destination: str | None, mode: str | None, travel_type: str | None) -> int | None:
    """Return a specificity score if the rule applies, else None."""
    score = 0
    for field, val in (("grade_ids", grade_id), ("locations", (destination or "").strip().lower() or None),
                       ("modes", mode)):
        allowed = rule.get(field) or []
        if field == "locations":
            allowed = [a.lower() for a in allowed]
        if allowed:
            if val not in allowed:
                return None
            score += 1
    if rule.get("travel_type") and rule["travel_type"] != travel_type:
        return None
    return score


async def find_rule(*, grade_id: str | None, destination: str | None, mode: str | None, travel_type: str | None,
                    on_date: dt.date) -> dict | None:
    d = on_date.isoformat()
    rules = await db.travel_allowance_rules.find({"active": True, "effective_from": {"$lte": d},
                                                  "$or": [{"effective_to": None}, {"effective_to": {"$gte": d}}]}).to_list(None)
    best, best_score = None, -1
    for r in rules:
        s = _matches(r, grade_id=grade_id, destination=destination, mode=mode, travel_type=travel_type)
        if s is not None and (s > best_score or (s == best_score and best and r["effective_from"] > best["effective_from"])):
            best, best_score = r, s
    return best


async def estimate(emp: dict, *, destination: str | None, mode: str | None, travel_type: str | None,
                   departure: dt.date, return_: dt.date) -> dict:
    days = (return_ - departure).days + 1
    rule = await find_rule(grade_id=emp.get("employment", {}).get("grade_id"), destination=destination, mode=mode,
                           travel_type=travel_type, on_date=departure)
    if not rule:
        return {"rule_id": None, "days": days, "per_diem": None, "lodging_cap_per_night": None, "per_diem_total": None,
                "lodging_cap_total": None, "estimated_allowance": None,
                "note": "No approved allowance rule matches — HR/Finance must configure one (no rates are hard-coded)"}
    per_diem = money(rule.get("per_diem") or 0)
    lodging = money(rule.get("lodging_cap_per_night") or 0)
    nights = max(days - 1, 0)
    pd_total = money(per_diem * days)
    lodging_total = money(lodging * nights)
    return {"rule_id": rule["_id"], "rule_version": rule.get("version"), "rule_name": rule.get("name"), "days": days,
            "nights": nights, "currency": rule.get("currency", "INR"), "per_diem": per_diem,
            "lodging_cap_per_night": lodging, "per_diem_total": pd_total, "lodging_cap_total": lodging_total,
            "estimated_allowance": money(pd_total + lodging_total)}
