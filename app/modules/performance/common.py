"""Module 9 — Performance Management: shared helpers, indexes and policy defaults.

Collections owned here: appraisal_cycles, goals, appraisals, feedback_360, probation_reviews,
trainings, training_records, performance_outcomes, pips, development_plans.
"""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.errors import BusinessRuleError, Forbidden, NotFound
from app.core.rbac import Principal
from app.shared import policy

# ---- indexes ---------------------------------------------------------------------------
register_indexes("appraisal_cycles", [IndexModel([("status", ASCENDING), ("period.start", DESCENDING)])])
register_indexes("goals", [IndexModel([("cycle_id", ASCENDING), ("employee_id", ASCENDING)]),
                           IndexModel([("cycle_id", ASCENDING), ("department_id", ASCENDING), ("scope", ASCENDING)]),
                           IndexModel([("aligned_to", ASCENDING)])])
register_indexes("appraisals", [IndexModel([("employee_id", ASCENDING), ("cycle_id", ASCENDING)], unique=True),
                                IndexModel([("cycle_id", ASCENDING), ("stage", ASCENDING)]),
                                IndexModel([("manager_id", ASCENDING), ("stage", ASCENDING)])])
register_indexes("feedback_360", [IndexModel([("appraisal_id", ASCENDING)]),
                                  IndexModel([("appraisal_id", ASCENDING), ("reviewer_id", ASCENDING)], unique=True)])
register_indexes("probation_reviews", [IndexModel([("probation_end", ASCENDING)]),
                                       IndexModel([("employee_id", ASCENDING), ("probation_end", ASCENDING)], unique=True),
                                       IndexModel([("status", ASCENDING)])])
register_indexes("trainings", [IndexModel([("code", ASCENDING)], unique=True)])
register_indexes("training_records", [IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)]),
                                      IndexModel([("expiry_date", ASCENDING)]),
                                      IndexModel([("training_id", ASCENDING), ("employee_id", ASCENDING)])])
register_indexes("performance_outcomes", [IndexModel([("idempotency_key", ASCENDING)], unique=True),
                                          IndexModel([("employee_id", ASCENDING), ("created_at", DESCENDING)])])
register_indexes("pips", [IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)])])
register_indexes("development_plans", [IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)])])

# ---- policy defaults (placeholders pending HR confirmation) -----------------------------
policy.DEFAULTS.setdefault("performance.general", {
    "self_assessment_required": True,
    "feedback_reveal_roles": ["super_admin", "hr_manager"],
    "manager_can_decide_probation": False,
    "appeal_window_days": 15,
    "training_expiry_lead_days": [90, 60, 30],
    "probation_review_lead_days": 30,
})
policy.DEFAULTS.setdefault("performance.increment_matrix", {"bands": [
    {"min_rating": "4.5", "increment_pct": "12"}, {"min_rating": "3.5", "increment_pct": "8"},
    {"min_rating": "2.5", "increment_pct": "5"}, {"min_rating": "0", "increment_pct": "0"}]})

STAGES = ["self_assessment", "manager_review", "feedback", "calibration", "signoff", "acknowledgement", "completed"]
SIGNED_STAGES = ("acknowledgement", "completed")
KPI_SOURCES = ("manual", "attendance_pct", "training_completion")


# ---- decimals ------------------------------------------------------------------------
def dec(v: Any) -> Decimal:
    return v if isinstance(v, Decimal) else Decimal(str(v))


def q2(v: Any) -> Decimal:
    return dec(v).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def check_weights(items: list[dict], what: str) -> None:
    total = sum((dec(i.get("weight") or 0) for i in items), Decimal(0))
    if total != Decimal(100):
        raise BusinessRuleError(f"{what} weights must total 100 (got {total})", code="WEIGHTS_NOT_100",
                                details={"total": str(total)})


# ---- lookups ---------------------------------------------------------------------------
async def get_cycle(cycle_id: str) -> dict:
    c = await db.appraisal_cycles.find_one({"_id": cycle_id})
    if not c:
        raise NotFound("Appraisal cycle not found", code="NOT_FOUND")
    return c


def ensure_unlocked(cycle: dict) -> None:
    if cycle.get("status") == "locked":
        raise BusinessRuleError("The appraisal cycle is locked; use a tracked adjustment", code="CYCLE_LOCKED",
                                status_code=409)


def emp_ctx(emp: dict) -> dict:
    e = emp.get("employment", {})
    return {"employee_id": emp["_id"], "department_id": e.get("department_id"), "facility_id": e.get("facility_id")}


def can(p: Principal, perm: str, *, employee_id=None, department_id=None, facility_id=None, allow_self: bool = True) -> bool:
    if not allow_self and employee_id and employee_id == p.employee_id:
        return False
    if not p.has(perm):
        return False
    g = p.grant(perm)
    if g.scope == "self":
        return allow_self and employee_id == p.employee_id
    return p.can_access(perm, employee_id=employee_id, department_id=department_id, facility_id=facility_id)


def ensure(p: Principal, perm: str, rec: dict, *, allow_self: bool = True, manager_ok: bool = False) -> None:
    """Record-level check; `rec` carries employee_id/department_id/facility_id (and manager_id)."""
    if manager_ok and rec.get("manager_id") and rec.get("manager_id") == p.employee_id:
        return
    if not can(p, perm, employee_id=rec.get("employee_id"), department_id=rec.get("department_id"),
               facility_id=rec.get("facility_id"), allow_self=allow_self):
        raise Forbidden("You do not have access to this record", code="FORBIDDEN")


async def reveal_allowed(p: Principal) -> bool:
    if p.is_super:
        return True
    roles = (await policy.value("performance.general")).get("feedback_reveal_roles", [])
    return any(r in roles for r in p.role_codes)
