"""Payroll shared helpers: Decimal handling, periods, rounding, API serialisation, indexes, policy defaults."""
from __future__ import annotations

import datetime as dt
import re
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.errors import BusinessRuleError
from app.core.utils import out
from app.shared import policy

ZERO = Decimal("0")
HUNDRED = Decimal("100")
PERIOD_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
CODE_RE = re.compile(r"^[A-Z][A-Z0-9_]{1,30}$")

# Component codes the engine itself produces (statutory, loans, inputs); config may not reuse them.
RESERVED_CODES = {"PF_EE", "PF_ER", "ESI_EE", "ESI_ER", "PT", "TDS", "LWF_EE", "LWF_ER", "LOAN_EMI", "ENCASH",
                  "REIMB", "ARREARS", "ADJ_EARN", "ADJ_DED"}
STATUTORY_TYPES = ("PF", "ESI", "PT", "TDS", "LWF")
EMPLOYED_STATES = ("probation", "confirmed", "on_notice", "suspended")

# ---- policy defaults (placeholders pending Finance confirmation; overridable via /admin/policies) ----
policy.DEFAULTS.setdefault("payroll.run", {
    "required_statutory": ["PF", "ESI", "PT", "TDS"],   # LWF optional unless listed here
    "unrecorded_days": "lop",          # attendance days with no record inside the employment window: lop | payable
    "proration_fixed_days": 30,        # used when payroll.general.proration == "fixed_days"
    "mandatory_components": ["BASIC"],
    "defer_emi_on_negative_net": True,
    "auto_lock_on_approve": False,
    "fy_start_month": 4,
    "bank_file_format": "neft_csv",
    "debit_account_ref": None,
})

# ---- indexes ------------------------------------------------------------------------------------
register_indexes("salary_components", [IndexModel([("code", ASCENDING), ("effective_from", DESCENDING)], unique=True)])
register_indexes("salary_structures", [IndexModel([("code", ASCENDING), ("effective_from", DESCENDING)], unique=True)])
register_indexes("employee_salary", [IndexModel([("employee_id", ASCENDING), ("effective_from", DESCENDING)])])
register_indexes("statutory_configs", [IndexModel([("jurisdiction", ASCENDING), ("type", ASCENDING), ("effective_from", DESCENDING)])])
register_indexes("payroll_runs", [
    IndexModel([("active_key", ASCENDING)], unique=True, partialFilterExpression={"active_key": {"$type": "string"}}),
    IndexModel([("status", ASCENDING)]), IndexModel([("period", DESCENDING)])])
register_indexes("payroll_run_inputs", [IndexModel([("run_id", ASCENDING), ("employee_id", ASCENDING)], unique=True)])
register_indexes("payroll_run_employees", [IndexModel([("run_id", ASCENDING), ("employee_id", ASCENDING)], unique=True)])
register_indexes("payroll_line_items", [IndexModel([("run_id", ASCENDING), ("employee_id", ASCENDING)])])
register_indexes("payslips", [IndexModel([("employee_id", ASCENDING), ("run_id", ASCENDING)], unique=True),
                              IndexModel([("employee_id", ASCENDING), ("period", DESCENDING)])])
register_indexes("loans", [IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)])])
register_indexes("bank_files", [IndexModel([("run_id", ASCENDING)])])
register_indexes("statutory_registers", [IndexModel([("run_id", ASCENDING), ("type", ASCENDING)])])
register_indexes("employee_bank_details", [IndexModel([("employee_id", ASCENDING), ("verification_status", ASCENDING)])])
register_indexes("payroll_arrears", [IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)])])
register_indexes("allowance_rules", [IndexModel([("allowance_type", ASCENDING), ("version", DESCENDING)], unique=True)])
register_indexes("allowance_calculations", [IndexModel([("employee_id", ASCENDING), ("period", ASCENDING), ("allowance_type", ASCENDING)])])
register_indexes("allowance_inputs", [IndexModel([("employee_id", ASCENDING), ("period", ASCENDING)], unique=True)])
register_indexes("fnf_settlements", [IndexModel([("employee_id", ASCENDING), ("separation_date", ASCENDING)], unique=True)])
register_indexes("tax_declarations", [IndexModel([("employee_id", ASCENDING), ("fy", ASCENDING)], unique=True)])


# ---- Decimal ----------------------------------------------------------------------------------
def dec(v: Any) -> Decimal:
    if v is None or v == "":
        return ZERO
    if isinstance(v, Decimal):
        return v
    try:
        return Decimal(str(v))
    except (InvalidOperation, ValueError) as exc:
        raise BusinessRuleError(f"Invalid decimal value: {v!r}", code="VALIDATION_ERROR") from exc


def opt_dec(v: Any) -> Decimal | None:
    return None if v is None or v == "" else dec(v)


def rnd(v: Decimal, quantum: Decimal, up: bool = False) -> Decimal:
    return dec(v).quantize(quantum, rounding=ROUND_CEILING if up else ROUND_HALF_UP)


async def rounding_quantum(employee: dict | None = None, facility_id: str | None = None) -> Decimal:
    cfg = await policy.value("payroll.general", employee=employee, facility_id=facility_id)
    return {"nearest_rupee": Decimal("1"), "paise": Decimal("0.01"), "nearest_ten": Decimal("1E1")}.get(
        cfg.get("rounding", "paise"), Decimal("0.01"))


# ---- periods ----------------------------------------------------------------------------------
def check_period(period: str) -> str:
    if not PERIOD_RE.match(period or ""):
        raise BusinessRuleError("period must be YYYY-MM", code="VALIDATION_ERROR")
    return period


def period_bounds(period: str) -> tuple[str, str, int]:
    y, m = map(int, check_period(period).split("-"))
    start = dt.date(y, m, 1)
    end = dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)
    return start.isoformat(), end.isoformat(), (end - start).days + 1


def prev_period(period: str) -> str:
    y, m = map(int, period.split("-"))
    return f"{y - (m == 1)}-{(m - 2) % 12 + 1:02d}"


def periods_between(first: str, last: str) -> list[str]:
    out_, cur = [], first
    while cur <= last:
        out_.append(cur)
        y, m = map(int, cur.split("-"))
        cur = f"{y + (m == 12)}-{m % 12 + 1:02d}"
    return out_


def fy_of(period: str, start_month: int = 4) -> tuple[str, str, str]:
    """(fy_label, first_period, last_period) for the financial year containing `period`."""
    y, m = map(int, period.split("-"))
    fy_start_year = y if m >= start_month else y - 1
    first = f"{fy_start_year}-{start_month:02d}"
    end_m = (start_month - 2) % 12 + 1
    last = f"{fy_start_year + (start_month != 1)}-{end_m:02d}" if start_month != 1 else f"{fy_start_year}-12"
    label = f"{fy_start_year}-{str(fy_start_year + 1)[-2:]}" if start_month != 1 else str(fy_start_year)
    return label, first, last


# ---- serialisation ----------------------------------------------------------------------------
def jsonable(v: Any) -> Any:
    """Money leaves the API as decimal strings (never float)."""
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, dict):
        return {k: jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [jsonable(x) for x in v]
    return v


def o(doc: dict | None) -> dict | None:
    return jsonable(out(doc))


def os_(docs: list[dict]) -> list[dict]:
    return [o(d) for d in docs]


async def collection_exists(name: str) -> bool:
    from app.core.database import get_db
    return name in await get_db().list_collection_names(filter={"name": name})


async def employee_or_404(employee_id: str) -> dict:
    from app.modules.core_hr.service import get_employee
    return await get_employee(employee_id)


def emp_scope_fields(emp: dict) -> dict:
    e = emp.get("employment", {})
    return {"department_id": e.get("department_id"), "facility_id": e.get("facility_id")}


async def ensure_emp_access(p, perm: str, emp: dict) -> None:
    e = emp.get("employment", {})
    p.ensure_access(perm, employee_id=emp["_id"], department_id=e.get("department_id"), facility_id=e.get("facility_id"))


async def emp_refs(employee_ids) -> dict[str, dict]:
    """employee id -> UI reference {id, name, employee_code, department, designation, grade_code, employment_type, status}."""
    from app.modules.core_hr.service import full_name
    ids = [i for i in set(employee_ids) if i]
    if not ids:
        return {}
    docs = await db.employees.find({"_id": {"$in": ids}}, {"employee_code": 1, "identity": 1, "employment": 1,
                                                           "lifecycle_state": 1}).to_list(None)
    dep_ids = {d.get("employment", {}).get("department_id") for d in docs}
    des_ids = {d.get("employment", {}).get("designation_id") for d in docs}
    gr_ids = {d.get("employment", {}).get("grade_id") for d in docs}
    deps = {x["_id"]: x.get("name") for x in await db.departments.find({"_id": {"$in": list(dep_ids)}}, {"name": 1}).to_list(None)}
    des = {x["_id"]: x.get("name") for x in await db.designations.find({"_id": {"$in": list(des_ids)}}, {"name": 1}).to_list(None)}
    grs = {x["_id"]: x.get("code") for x in await db.grades.find({"_id": {"$in": list(gr_ids)}}, {"code": 1}).to_list(None)}
    out_: dict[str, dict] = {}
    for d in docs:
        e = d.get("employment", {})
        out_[d["_id"]] = {"id": d["_id"], "name": full_name(d), "employee_code": d.get("employee_code") or "",
                          "department": deps.get(e.get("department_id")), "designation": des.get(e.get("designation_id")),
                          "grade_code": grs.get(e.get("grade_id")), "employment_type": e.get("type"),
                          "status": d.get("lifecycle_state"), "facility_id": e.get("facility_id"),
                          "department_id": e.get("department_id"), "date_of_joining": e.get("doj")}
    return out_


async def user_refs(user_ids) -> dict[str, dict]:
    """user id -> {id (employee id when linked, so the UI can compare with its employee_id), user_id, name, employee_code}."""
    ids = [i for i in set(user_ids) if i]
    if not ids:
        return {}
    users = await db.users.find({"_id": {"$in": ids}}, {"email": 1, "employee_id": 1, "username": 1}).to_list(None)
    emps = await emp_refs([u.get("employee_id") for u in users])
    res = {}
    for u in users:
        e = emps.get(u.get("employee_id")) or {}
        res[u["_id"]] = {"id": u.get("employee_id") or u["_id"], "user_id": u["_id"],
                         "name": e.get("name") or u.get("username") or u.get("email"), "employee_code": e.get("employee_code", "")}
    return res


async def audit_history(entity_ids: list[str], names: dict[str, dict] | None = None, limit: int = 100) -> list[dict]:
    """Audit-trail entries for the given entities as UI history rows {id, action, by, by_name, at, comment}."""
    rows = await db.audit_logs.find({"entity_id": {"$in": [i for i in entity_ids if i]}}).sort("seq", 1).to_list(limit)
    names = names if names is not None else await user_refs([r.get("actor_id") for r in rows])
    out_ = []
    for r in rows:
        after = r.get("after") if isinstance(r.get("after"), dict) else {}
        comment = after.get("reason") or after.get("comment") or (r.get("meta") or {}).get("comment")
        who = names.get(r.get("actor_id")) or {}
        out_.append({"id": r["_id"], "action": r["action"].split(".")[-1].replace("_", " "), "by": who.get("id"),
                     "by_name": who.get("name") or "System", "at": r.get("timestamp"), "comment": comment})
    return out_


def text_filter(q: str | None, fields: list[str]) -> dict:
    if not q:
        return {}
    rx = {"$regex": re.escape(q.strip()), "$options": "i"}
    return {"$or": [{f: rx} for f in fields]}


def and_(*parts: dict) -> dict:
    parts = [p for p in parts if p]
    return {} if not parts else parts[0] if len(parts) == 1 else {"$and": parts}


async def emp_ids_matching(q: str | None) -> list[str] | None:
    """Employee ids whose name/code match q (None when q is empty)."""
    if not q:
        return None
    rx = {"$regex": re.escape(q.strip()), "$options": "i"}
    docs = await db.employees.find({"$or": [{"employee_code": rx}, {"identity.first_name": rx}, {"identity.last_name": rx}]},
                                   {"_id": 1}).to_list(2000)
    return [d["_id"] for d in docs]


async def latest_locked_period(employee_id: str) -> str | None:
    doc = await db.payroll_run_employees.find_one({"employee_id": employee_id, "run_status": {"$in": ["locked", "disbursed"]}},
                                                  sort=[("period", DESCENDING)])
    return doc["period"] if doc else None
