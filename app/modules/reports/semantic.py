"""Governed semantic layer — the single place a reporting metric / dimension is defined.

Each `Dataset` is code-defined (change-controlled) and declares:
  * the source collection (+ base filter / enrichment stages),
  * the source-module permission(s) whose data scope applies (RBAC is inherited, never widened),
  * the fields (usable as dimension, detail column or filter) and measures,
  * PII fields + the permission that unmasks them.

Query compilation (`compile_query`) always produces:
    $match (row-level security + base + param pre-filters)   <- forbidden rows are never read
    [enrichment stages]                                      <- e.g. employee lookup
    $project (governed fields + measure inputs only)
    $match (validated user filters)
    $group / $sort / $limit
Callers never supply raw Mongo: every name is looked up in the registry and every filter value is a
scalar (or list of scalars), so operator injection is impossible.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Awaitable, Callable

from app.core.database import db
from app.core.errors import Forbidden, NotFound, ValidationFailed
from app.core.rbac import Principal
from app.core.security import mask
from app.core.utils import today_local
from app.modules.core_hr.schemas import EMPLOYED_STATES, EMPLOYMENT_TYPES

OPS = ("eq", "ne", "in", "nin", "gt", "gte", "lt", "lte", "between", "exists", "contains")
AGG_OPS = ("count", "sum", "avg", "min", "max", "count_distinct")
_SCOPE_FIELD = {"facility": "fac", "department": "dept", "self": "emp"}


@dataclass
class Ctx:
    principal: Principal
    today: str = field(default_factory=lambda: today_local().isoformat())


@dataclass
class Field:
    expr: Any
    label: str
    kind: str = "str"          # str | int | num | money | date | datetime | bool
    pii: bool = False


@dataclass
class Measure:
    op: str
    label: str
    expr: Any = None           # Mongo expression over the RAW (enriched) document, or callable(ctx)
    kind: str = "int"          # int | num | money
    sensitive: bool = False    # value shown only with the dataset's sensitive permission


@dataclass
class Dataset:
    key: str
    name: str
    subject_area: str
    collection: str
    source_perms: tuple[str, ...]                 # caller must hold one; the widest-scoped one is used
    scope: dict[str, str | None]                  # emp / dept / fac raw paths; None -> resolved via employees
    fields: dict[str, Field]
    measures: dict[str, Measure]
    sensitive_perm: str | None = None
    base: dict | Callable[[Ctx], Awaitable[dict]] | None = None
    enrich: list | Callable[[Ctx], list] | None = None
    date_field: str | None = None                 # field name used by period params
    direct: dict[str, str] = field(default_factory=dict)   # param name -> field name when present on the doc
    default_columns: list[str] = field(default_factory=list)
    description: str = ""

    @property
    def emp_path(self) -> str:
        return self.scope.get("emp") or "employee_id"


# ---- expression helpers ------------------------------------------------------------------------
def _f(path: str) -> str:
    return f"${path}"


def _cond_count(cond: dict) -> dict:
    return {"$cond": [cond, 1, 0]}


def _num(path: str) -> dict:
    return {"$toDouble": {"$ifNull": [_f(path), 0]}}


def _month(path: str) -> dict:
    return {"$substrCP": [{"$ifNull": [_f(path), ""]}, 0, 7]}


_NAME = {"$trim": {"input": {"$concat": [{"$ifNull": ["$__e.identity.first_name", ""]}, " ",
                                         {"$ifNull": ["$__e.identity.last_name", ""]}]}}}


def employee_lookup(local: str = "employee_id") -> list[dict]:
    """Enrichment: attach the employee (name / code / employment) as `__e`."""
    return [
        {"$lookup": {"from": "employees", "localField": local, "foreignField": "_id", "as": "__e",
                     "pipeline": [{"$project": {"employee_code": 1, "identity.first_name": 1, "identity.last_name": 1,
                                                "employment": 1, "lifecycle_state": 1}}]}},
        {"$set": {"__e": {"$first": "$__e"}}},
    ]


def _emp_fields() -> dict[str, Field]:
    return {
        "employee_name": Field(_NAME, "Employee"),
        "employee_code": Field("$__e.employee_code", "Employee code"),
        "designation_id": Field("$__e.employment.designation_id", "Designation"),
        "employment_type": Field("$__e.employment.type", "Employment type"),
    }


def _age_band(ctx: Ctx) -> dict:
    year = int(ctx.today[:4])
    y = {"$convert": {"input": {"$substrCP": [{"$ifNull": ["$identity.dob", ""]}, 0, 4]}, "to": "int",
                      "onError": None, "onNull": None}}
    age = {"$subtract": [year, "$$y"]}
    return {"$let": {"vars": {"y": y}, "in": {"$switch": {"branches": [
        {"case": {"$eq": ["$$y", None]}, "then": "unknown"},
        {"case": {"$lt": [age, 25]}, "then": "<25"},
        {"case": {"$lt": [age, 35]}, "then": "25-34"},
        {"case": {"$lt": [age, 45]}, "then": "35-44"},
        {"case": {"$lt": [age, 55]}, "then": "45-54"}], "default": "55+"}}}}


def _days_to(path: str):
    def build(ctx: Ctx) -> dict:
        return {"$dateDiff": {"startDate": dt.datetime.fromisoformat(ctx.today).replace(tzinfo=dt.timezone.utc),
                              "endDate": {"$dateFromString": {"dateString": _f(path), "onError": None, "onNull": None}},
                              "unit": "day"}}
    return build


def _expiring_within(path: str, days: int):
    def build(ctx: Ctx) -> dict:
        end = (dt.date.fromisoformat(ctx.today) + dt.timedelta(days=days)).isoformat()
        return _cond_count({"$and": [{"$gte": [_f(path), ctx.today]}, {"$lte": [_f(path), end]}]})
    return build


async def _locked_payroll(_ctx: Ctx) -> dict:
    return {"run_status": {"$in": ["locked", "disbursed"]}}


async def _locked_payroll_lines(_ctx: Ctx) -> dict:
    runs = await db.payroll_runs.distinct("_id", {"status": {"$in": ["locked", "disbursed"]}})
    return {"run_id": {"$in": runs}}


# ---- registry --------------------------------------------------------------------------------------
_DIRECT = {"facility_id": "facility_id", "department_id": "department_id"}

DATASETS: dict[str, Dataset] = {}


def register(ds: Dataset) -> Dataset:
    DATASETS[ds.key] = ds
    return ds


register(Dataset(
    key="workforce", name="Workforce (employee master)", subject_area="Core HR", collection="employees",
    source_perms=("employee.view",), sensitive_perm="employee.view.sensitive",
    scope={"emp": "_id", "dept": "employment.department_id", "fac": "employment.facility_id"},
    direct={"facility_id": "facility_id", "department_id": "department_id", "employment_type": "employment_type"},
    fields={
        "employee_id": Field("$_id", "Employee ID"),
        "employee_code": Field("$employee_code", "Employee code"),
        "employee_name": Field({"$trim": {"input": {"$concat": [{"$ifNull": ["$identity.first_name", ""]}, " ",
                                                                 {"$ifNull": ["$identity.last_name", ""]}]}}}, "Employee"),
        "facility_id": Field("$employment.facility_id", "Facility"),
        "department_id": Field("$employment.department_id", "Department"),
        "designation_id": Field("$employment.designation_id", "Designation"),
        "grade_id": Field("$employment.grade_id", "Grade"),
        "employment_type": Field("$employment.type", "Employment type"),
        "manager_id": Field("$employment.manager_id", "Manager"),
        "doj": Field("$employment.doj", "Date of joining", "date"),
        "doj_month": Field(_month("employment.doj"), "Joining month"),
        "lifecycle_state": Field("$lifecycle_state", "Lifecycle state"),
        "gender": Field("$identity.gender", "Gender"),
        "age_band": Field(_age_band, "Age band"),
        "dob": Field("$identity.dob", "Date of birth", "date", pii=True),
        "national_id_last4": Field("$identity.national_id_last4", "National ID (last 4)", pii=True),
        "personal_phone": Field("$contact.personal_phone", "Personal phone", pii=True),
        "separation_date": Field("$separation.separation_date", "Separation date", "date"),
        "separation_month": Field(_month("separation.separation_date"), "Separation month"),
    },
    measures={"headcount": Measure("count", "Headcount")},
    default_columns=["employee_code", "employee_name", "department_id", "designation_id", "employment_type", "doj",
                     "lifecycle_state"],
    description="One row per employee record; headcount = rows matching the filters.",
))

register(Dataset(
    key="attendance", name="Daily attendance", subject_area="Attendance", collection="attendance_daily",
    source_perms=("attendance.view",), scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT), date_field="work_date", enrich=employee_lookup(),
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "work_date": Field("$work_date", "Date", "date"), "month": Field(_month("work_date"), "Month"),
        "status": Field("$status", "Status"), "shift_code": Field("$shift_code", "Shift"),
        "first_in": Field("$first_in", "First in", "datetime"), "last_out": Field("$last_out", "Last out", "datetime"),
        "worked_minutes": Field("$worked_minutes", "Worked minutes", "int"),
        "late_minutes": Field("$late_minutes", "Late minutes", "int"),
        "early_out_minutes": Field("$early_out_minutes", "Early-out minutes", "int"),
        "ot_approved_minutes": Field("$ot_approved_minutes", "Approved OT minutes", "int"),
        "lop": Field("$lop", "LOP days", "num"),
    },
    measures={
        "records": Measure("count", "Day records"),
        "employees": Measure("count_distinct", "Employees", "$employee_id"),
        "present_days": Measure("sum", "Present days", _num("present_units"), "num"),
        "absent_days": Measure("sum", "Absent days", _cond_count({"$eq": ["$status", "absent"]})),
        "scheduled_days": Measure("sum", "Scheduled working days", _cond_count(
            {"$not": [{"$in": ["$status", ["holiday", "weekly_off", "not_marked"]]}]})),
        "late_count": Measure("sum", "Late arrivals", _cond_count({"$gt": [{"$ifNull": ["$late_minutes", 0]}, 0]})),
        "late_minutes": Measure("sum", "Late minutes", {"$ifNull": ["$late_minutes", 0]}),
        "early_out_count": Measure("sum", "Early exits", _cond_count({"$gt": [{"$ifNull": ["$early_out_minutes", 0]}, 0]})),
        "early_out_minutes": Measure("sum", "Early-out minutes", {"$ifNull": ["$early_out_minutes", 0]}),
        "worked_hours": Measure("sum", "Worked hours", {"$divide": [_num("worked_minutes"), 60]}, "num"),
        "ot_hours": Measure("sum", "Approved OT hours", {"$divide": [_num("ot_approved_minutes"), 60]}, "num"),
        "night_hours": Measure("sum", "Night hours", {"$divide": [_num("night_minutes"), 60]}, "num"),
        "lop_days": Measure("sum", "LOP days", _num("lop"), "num"),
    },
    default_columns=["work_date", "employee_code", "employee_name", "department_id", "shift_code", "status",
                     "first_in", "last_out", "worked_minutes", "late_minutes"],
))

register(Dataset(
    key="roster", name="Roster assignments", subject_area="Shifts & Roster", collection="roster_assignments",
    source_perms=("roster.view",), scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT), date_field="date", enrich=employee_lookup(),
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "date": Field("$date", "Date", "date"), "month": Field(_month("date"), "Month"),
        "shift_code": Field("$shift_code", "Shift"), "type": Field("$type", "Type"), "status": Field("$status", "Status"),
        "is_night": Field({"$ifNull": ["$is_night", False]}, "Night shift", "bool"),
    },
    measures={
        "assignments": Measure("sum", "Shifts assigned", _cond_count(
            {"$and": [{"$eq": ["$type", "shift"]}, {"$eq": ["$status", "assigned"]}]})),
        "night_shifts": Measure("sum", "Night shifts", _cond_count(
            {"$and": [{"$eq": ["$is_night", True]}, {"$eq": ["$status", "assigned"]}]})),
        "gaps": Measure("sum", "Released / gap shifts", _cond_count({"$eq": ["$status", "gap"]})),
        "hours": Measure("sum", "Rostered hours", {"$cond": [{"$eq": ["$status", "assigned"]},
                                                             {"$divide": [_num("minutes"), 60]}, 0]}, "num"),
        "employees": Measure("count_distinct", "Employees", "$employee_id"),
    },
    default_columns=["date", "employee_code", "employee_name", "department_id", "shift_code", "status"],
))

register(Dataset(
    key="leave_requests", name="Leave requests", subject_area="Leave", collection="leave_requests",
    source_perms=("leave.view",), scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT), date_field="from_date", enrich=employee_lookup(),
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "leave_type_code": Field("$leave_type_code", "Leave type"), "status": Field("$status", "Status"),
        "from_date": Field("$from_date", "From", "date"), "to_date": Field("$to_date", "To", "date"),
        "month": Field(_month("from_date"), "Month"), "days": Field(_num("days"), "Days", "num"),
        "unpaid": Field({"$ifNull": ["$unpaid", False]}, "Unpaid", "bool"),
        "half_day": Field({"$ifNull": ["$half_day", False]}, "Half day", "bool"),
    },
    measures={
        "requests": Measure("count", "Requests"),
        "days": Measure("sum", "Days", _num("days"), "num"),
        "employees": Measure("count_distinct", "Employees", "$employee_id"),
    },
    default_columns=["employee_code", "employee_name", "leave_type_code", "from_date", "to_date", "days", "status"],
))

register(Dataset(
    key="leave_balances", name="Leave balances", subject_area="Leave", collection="leave_balances",
    source_perms=("leave.view",), scope={"emp": "employee_id", "dept": None, "fac": None},
    enrich=[*employee_lookup(), {"$set": {"department_id": "$__e.employment.department_id", "facility_id": "$__e.employment.facility_id"}}],
    direct={**_DIRECT, "employment_type": "employment_type"},
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "type_code": Field("$type_code", "Leave type"), "balance": Field(_num("balance"), "Balance (days)", "num"),
        "lifecycle_state": Field("$__e.lifecycle_state", "Lifecycle state"),
    },
    measures={
        "balance_days": Measure("sum", "Balance (days)", _num("balance"), "num"),
        "employees": Measure("count_distinct", "Employees", "$employee_id"),
        "negative_balances": Measure("sum", "Negative balances", _cond_count({"$lt": [_num("balance"), 0]})),
    },
    default_columns=["employee_code", "employee_name", "department_id", "type_code", "balance"],
))

register(Dataset(
    key="payroll", name="Payroll results (locked runs)", subject_area="Payroll", collection="payroll_run_employees",
    source_perms=("payroll.view",), scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT), date_field="period", base=_locked_payroll, enrich=employee_lookup(),
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "period": Field("$period", "Period"), "run_id": Field("$run_id", "Run"), "run_type": Field("$run_type", "Run type"),
        "gross": Field("$gross", "Gross", "money"), "deductions_total": Field("$deductions_total", "Deductions", "money"),
        "employer_total": Field("$employer_total", "Employer contributions", "money"),
        "net": Field("$net", "Net pay", "money"), "tds": Field("$tds", "TDS", "money"),
        "payable_days": Field("$payable_days", "Payable days", "num"), "lop_days": Field("$lop_days", "LOP days", "num"),
    },
    measures={
        "headcount": Measure("count", "Employees paid"),
        "gross": Measure("sum", "Gross", {"$ifNull": ["$gross", 0]}, "money"),
        "deductions": Measure("sum", "Deductions", {"$ifNull": ["$deductions_total", 0]}, "money"),
        "employer": Measure("sum", "Employer contributions", {"$ifNull": ["$employer_total", 0]}, "money"),
        "net": Measure("sum", "Net pay", {"$ifNull": ["$net", 0]}, "money"),
        "cost": Measure("sum", "Employer cost (gross + employer)", {"$add": [{"$ifNull": ["$gross", 0]},
                                                                            {"$ifNull": ["$employer_total", 0]}]}, "money"),
        "tds": Measure("sum", "TDS", {"$ifNull": ["$tds", 0]}, "money"),
    },
    default_columns=["period", "employee_code", "employee_name", "department_id", "gross", "deductions_total", "net"],
))

register(Dataset(
    key="payroll_lines", name="Payroll line items (locked runs)", subject_area="Payroll", collection="payroll_line_items",
    source_perms=("payroll.view",), scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT), date_field="period", base=_locked_payroll_lines,
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), "facility_id": Field("$facility_id", "Facility"),
        "department_id": Field("$department_id", "Department"), "period": Field("$period", "Period"),
        "component_code": Field("$component_code", "Component"), "component_name": Field("$name", "Component name"),
        "type": Field("$type", "Line type"), "amount": Field("$amount", "Amount", "money"),
    },
    measures={"amount": Measure("sum", "Amount", {"$ifNull": ["$amount", 0]}, "money"),
              "lines": Measure("count", "Lines")},
    default_columns=["period", "employee_id", "component_code", "type", "amount"],
))

register(Dataset(
    key="credentials", name="Employee credentials & licences", subject_area="Compliance", collection="employee_credentials",
    source_perms=("compliance.view",), sensitive_perm="compliance.credential.verify",
    scope={"emp": "employee_id", "dept": None, "fac": None}, base={"superseded": {"$ne": True}},
    enrich=[*employee_lookup(), {"$set": {"department_id": "$__e.employment.department_id", "facility_id": "$__e.employment.facility_id"}}],
    direct={**_DIRECT, "employment_type": "employment_type"}, date_field="expiry_date",
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "credential_name": Field("$name", "Credential"), "type": Field("$type", "Type"),
        "number": Field("$number", "Number", pii=True), "issue_date": Field("$issue_date", "Issued", "date"),
        "expiry_date": Field("$expiry_date", "Expires", "date"), "expiry_month": Field(_month("expiry_date"), "Expiry month"),
        "days_to_expiry": Field(_days_to("expiry_date"), "Days to expiry", "int"),
        "verification_status": Field("$verification_status", "Verification"), "status": Field("$status", "Status"),
        "mandatory": Field({"$ifNull": ["$mandatory", False]}, "Mandatory", "bool"),
        "blocking": Field({"$ifNull": ["$blocking", False]}, "Blocking", "bool"),
        "lifecycle_state": Field("$__e.lifecycle_state", "Lifecycle state"),
    },
    measures={
        "credentials": Measure("count", "Credentials"),
        "expired": Measure("sum", "Expired", lambda ctx: _cond_count({"$and": [
            {"$gt": ["$expiry_date", None]}, {"$lt": ["$expiry_date", ctx.today]}]})),
        "expiring_30": Measure("sum", "Expiring in 30 days", _expiring_within("expiry_date", 30)),
        "expiring_60": Measure("sum", "Expiring in 60 days", _expiring_within("expiry_date", 60)),
        "expiring_90": Measure("sum", "Expiring in 90 days", _expiring_within("expiry_date", 90)),
    },
    default_columns=["employee_code", "employee_name", "department_id", "credential_name", "type", "number",
                     "expiry_date", "days_to_expiry", "verification_status", "status"],
))

register(Dataset(
    key="fitness_blocks", name="Fitness-to-work blocks", subject_area="Compliance", collection="fitness_blocks",
    source_perms=("compliance.view",), sensitive_perm="compliance.fitness.override",
    scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT), date_field="raised_on", enrich=employee_lookup(),
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "status": Field("$status", "Status"), "requirement_name": Field("$requirement_name", "Requirement"),
        "reason": Field("$reason", "Reason", pii=True), "raised_on": Field("$raised_on", "Raised on", "date"),
        "raised_at": Field("$raised_at", "Raised at", "datetime"), "cleared_at": Field("$cleared_at", "Cleared at", "datetime"),
    },
    measures={"blocks": Measure("count", "Blocks"),
              "active": Measure("sum", "Active blocks", _cond_count({"$eq": ["$status", "active"]}))},
    default_columns=["employee_code", "employee_name", "department_id", "requirement_name", "reason", "status", "raised_at"],
))

register(Dataset(
    key="training", name="Training records", subject_area="Performance / Compliance", collection="training_records",
    source_perms=("performance.view", "compliance.view"),
    scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"}, base={"superseded": {"$ne": True}},
    direct=dict(_DIRECT), date_field="due_date", enrich=employee_lookup(),
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "training_code": Field("$training_code", "Training"), "training_name": Field("$name", "Training name"),
        "mandatory": Field({"$ifNull": ["$mandatory", False]}, "Mandatory", "bool"), "status": Field("$status", "Status"),
        "due_date": Field("$due_date", "Due", "date"), "expiry_date": Field("$expiry_date", "Expires", "date"),
        "completed_at": Field("$completed_at", "Completed", "datetime"),
        "overdue": Field(lambda ctx: {"$and": [{"$eq": ["$status", "assigned"]}, {"$gt": ["$due_date", None]},
                                               {"$lt": ["$due_date", ctx.today]}]}, "Overdue", "bool"),
    },
    measures={
        "records": Measure("count", "Records"),
        "completed": Measure("sum", "Completed", _cond_count({"$in": ["$status", ["completed", "verified"]]})),
        "overdue": Measure("sum", "Overdue", lambda ctx: _cond_count({"$and": [
            {"$eq": ["$status", "assigned"]}, {"$gt": ["$due_date", None]}, {"$lt": ["$due_date", ctx.today]}]})),
    },
    default_columns=["employee_code", "employee_name", "department_id", "training_name", "mandatory", "status",
                     "due_date", "expiry_date"],
))

register(Dataset(
    key="compliance_status", name="Compliance status", subject_area="Compliance", collection="compliance_status",
    source_perms=("compliance.view",), scope={"emp": "employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT), enrich=employee_lookup(),
    fields={
        "employee_id": Field("$employee_id", "Employee ID"), **_emp_fields(),
        "facility_id": Field("$facility_id", "Facility"), "department_id": Field("$department_id", "Department"),
        "state": Field("$state", "State"), "evaluated_on": Field("$evaluated_on", "Evaluated on", "date"),
    },
    measures={"employees": Measure("count", "Employees"),
              "non_compliant": Measure("sum", "Non-compliant", _cond_count({"$eq": ["$state", "non_compliant"]}))},
    default_columns=["employee_code", "employee_name", "department_id", "state", "evaluated_on"],
))

register(Dataset(
    key="applications", name="Recruitment applications", subject_area="Recruitment", collection="applications",
    source_perms=("candidate.view",),
    scope={"emp": "hiring_manager_employee_id", "dept": "department_id", "fac": "facility_id"},
    direct=dict(_DIRECT),
    fields={
        "application_id": Field("$_id", "Application"), "candidate_name": Field("$candidate_name", "Candidate"),
        "job_title": Field("$job_title", "Job"), "facility_id": Field("$facility_id", "Facility"),
        "department_id": Field("$department_id", "Department"), "stage": Field("$stage", "Stage"),
        "status": Field("$status", "Status"), "source": Field("$source", "Source"),
        "submitted_at": Field("$submitted_at", "Submitted", "datetime"),
    },
    measures={"applications": Measure("count", "Applications"),
              "active": Measure("sum", "Active", _cond_count({"$eq": ["$status", "active"]}))},
    default_columns=["candidate_name", "job_title", "department_id", "stage", "status", "source", "submitted_at"],
))


# ---- access ----------------------------------------------------------------------------------------
def get_dataset(key: str) -> Dataset:
    ds = DATASETS.get(key)
    if not ds:
        raise NotFound(f"Unknown dataset '{key}'", code="NOT_FOUND")
    return ds


def source_perm(ds: Dataset, p: Principal) -> str | None:
    """The held source permission with the widest scope (None if the caller holds none)."""
    from app.core.permissions import SCOPE_RANK
    best, rank = None, -1
    for perm in ds.source_perms:
        g = p.grant(perm)
        if g and SCOPE_RANK[g.scope] > rank:
            best, rank = perm, SCOPE_RANK[g.scope]
    return best


def can_use(ds: Dataset, p: Principal) -> bool:
    return source_perm(ds, p) is not None


def ensure_use(ds: Dataset, p: Principal) -> str:
    perm = source_perm(ds, p)
    if not perm:
        raise Forbidden(f"Dataset '{ds.key}' needs one of {list(ds.source_perms)}", code="FORBIDDEN")
    return perm


async def scoped_employee_ids(p: Principal, perm: str, extra: dict | None = None) -> list[str] | None:
    """Employee ids visible to `p` under `perm` (None = unrestricted)."""
    g = p.require(perm)
    if g.scope == "all" and not extra:
        return None
    q = {} if g.scope == "all" else p.filter(perm, emp="_id", dept="employment.department_id", fac="employment.facility_id")
    if extra:
        q = {"$and": [q, extra]} if q else extra
    return await db.employees.distinct("_id", q)


async def rls_match(ds: Dataset, p: Principal) -> dict:
    """Row-level security for the dataset, applied as the very first $match."""
    perm = ensure_use(ds, p)
    g = p.require(perm)
    if g.scope == "all":
        return {}
    needed = ds.scope.get(_SCOPE_FIELD[g.scope])
    if needed:
        return p.filter(perm, emp=ds.emp_path, dept=ds.scope.get("dept"), fac=ds.scope.get("fac"))
    ids = await scoped_employee_ids(p, perm)
    return {ds.emp_path: {"$in": ids or []}}


def entitled_to_pii(ds: Dataset, p: Principal, row: dict | None = None) -> bool:
    if not ds.sensitive_perm or not p.has(ds.sensitive_perm):
        return False
    if row is None:  # aggregate: the sensitive grant must cover at least the rows the source scope exposes
        from app.core.permissions import SCOPE_RANK
        src = source_perm(ds, p)
        src_rank = SCOPE_RANK[p.scope_of(src)] if src else 0
        return SCOPE_RANK[p.scope_of(ds.sensitive_perm)] >= src_rank
    return p.can_access(ds.sensitive_perm, employee_id=row.get("employee_id"), department_id=row.get("department_id"),
                        facility_id=row.get("facility_id"))


def mask_value(value: Any, kind: str) -> Any:
    if value in (None, ""):
        return value
    if kind in ("date", "datetime"):
        return "****-**-**"
    if isinstance(value, str):
        return mask(value) if len(value) > 4 else "****"
    return None


# ---- query spec validation -------------------------------------------------------------------------
def _invalid(msg: str, details: Any = None):
    raise ValidationFailed(msg, code="INVALID_QUERY", details=details)


def _scalar(v: Any) -> bool:
    return v is None or isinstance(v, (str, int, float, bool))


def validate_spec(spec: dict, *, max_limit: int | None = None) -> dict:
    """Normalise + validate a query spec against the registry. Raises 422 INVALID_QUERY on anything unknown."""
    if not isinstance(spec, dict):
        _invalid("Query spec must be an object")
    allowed_keys = {"dataset", "dimensions", "measures", "columns", "filters", "sort", "limit"}
    unknown = set(spec) - allowed_keys
    if unknown:
        _invalid(f"Unknown spec keys: {sorted(unknown)}")
    ds_key = spec.get("dataset")
    if not isinstance(ds_key, str) or ds_key not in DATASETS:
        _invalid(f"Unknown dataset '{ds_key}'", {"datasets": sorted(DATASETS)})
    ds = DATASETS[ds_key]

    def names(key: str, pool: dict) -> list[str]:
        vals = spec.get(key) or []
        if not isinstance(vals, list) or not all(isinstance(v, str) for v in vals):
            _invalid(f"'{key}' must be a list of names")
        bad = [v for v in vals if v not in pool]
        if bad:
            _invalid(f"Unknown {key} for dataset '{ds.key}': {bad}", {"allowed": sorted(pool)})
        return list(dict.fromkeys(vals))

    dims = names("dimensions", ds.fields)
    meas = names("measures", ds.measures)
    cols = names("columns", ds.fields)
    if meas and cols:
        _invalid("Use either measures (+ dimensions) or detail columns, not both")
    if not meas and not cols:
        if dims:
            _invalid("Dimensions need at least one measure")
        cols = list(ds.default_columns)
    filters = []
    for f in spec.get("filters") or []:
        if not isinstance(f, dict) or set(f) - {"field", "op", "value"}:
            _invalid("Each filter must be {field, op, value}", f)
        name, op, val = f.get("field"), f.get("op", "eq"), f.get("value")
        if name not in ds.fields:
            _invalid(f"Unknown filter field '{name}' for dataset '{ds.key}'", {"allowed": sorted(ds.fields)})
        if op not in OPS:
            _invalid(f"Unknown filter operator '{op}'", {"allowed": list(OPS)})
        if op in ("in", "nin"):
            if not isinstance(val, list) or not all(_scalar(v) for v in val) or len(val) > 500:
                _invalid(f"'{op}' needs a list of scalar values", f)
        elif op == "between":
            if not isinstance(val, list) or len(val) != 2 or not all(_scalar(v) for v in val):
                _invalid("'between' needs [low, high]", f)
        elif op == "exists":
            if not isinstance(val, bool):
                _invalid("'exists' needs true/false", f)
        elif not _scalar(val):
            _invalid("Filter values must be scalars", f)
        if op == "contains" and not isinstance(val, str):
            _invalid("'contains' needs a string", f)
        filters.append({"field": name, "op": op, "value": val})
    out_names = set(dims) | set(meas) | set(cols)
    sort = []
    for s in spec.get("sort") or []:
        if not isinstance(s, str) or s.lstrip("-") not in out_names:
            _invalid(f"Sort key '{s}' must be one of the selected fields", {"allowed": sorted(out_names)})
        sort.append(s)
    limit = spec.get("limit")
    if limit is not None and (not isinstance(limit, int) or limit < 1 or (max_limit and limit > max_limit)):
        _invalid(f"limit must be between 1 and {max_limit}")
    return {"dataset": ds.key, "dimensions": dims, "measures": meas, "columns": cols, "filters": filters,
            "sort": sort, "limit": limit}


# ---- compilation -----------------------------------------------------------------------------------
def _resolve(expr: Any, ctx: Ctx) -> Any:
    return expr(ctx) if callable(expr) else expr


def _coerce(value: Any, kind: str) -> Any:
    if kind == "datetime" and isinstance(value, str):
        try:
            v = dt.datetime.fromisoformat(value)
        except ValueError:
            _invalid(f"Invalid datetime '{value}'")
        return v if v.tzinfo else v.replace(tzinfo=dt.timezone.utc)
    if kind in ("money", "num", "int") and isinstance(value, str):
        try:
            return Decimal(value) if kind == "money" else float(value)
        except Exception:  # noqa: BLE001
            _invalid(f"Invalid number '{value}'")
    return value


def _filter_clause(f: dict, ds: Dataset) -> dict:
    kind = ds.fields[f["field"]].kind
    op, val, name = f["op"], f["value"], f["field"]
    if op == "eq":
        return {name: _coerce(val, kind)}
    if op == "ne":
        return {name: {"$ne": _coerce(val, kind)}}
    if op in ("in", "nin"):
        return {name: {f"${op}": [_coerce(v, kind) for v in val]}}
    if op == "between":
        return {name: {"$gte": _coerce(val[0], kind), "$lte": _coerce(val[1], kind)}}
    if op == "exists":
        return {name: {"$nin": [None, ""]}} if val else {name: {"$in": [None, ""]}}
    if op == "contains":
        import re
        return {name: {"$regex": re.escape(val), "$options": "i"}}
    return {name: {f"${op}": _coerce(val, kind)}}


def _acc(m: Measure, name: str) -> dict:
    if m.op == "count":
        return {"$sum": 1}
    if m.op == "count_distinct":
        return {"$addToSet": f"$__m_{name}"}
    return {f"${m.op}": f"$__m_{name}"}


async def compile_query(spec: dict, p: Principal, *, pre_match: dict | None = None, ctx: Ctx | None = None,
                        cap: int | None = None) -> tuple[Dataset, list[dict]]:
    ctx = ctx or Ctx(p)
    ds = DATASETS[spec["dataset"]]
    match: list[dict] = []
    rls = await rls_match(ds, p)
    if rls:
        match.append(rls)
    base = (await ds.base(ctx)) if callable(ds.base) else ds.base
    if base:
        match.append(base)
    if pre_match:
        match.append(pre_match)
    pipeline: list[dict] = [{"$match": {"$and": match} if len(match) > 1 else (match[0] if match else {})}]
    pipeline += list(_resolve(ds.enrich, ctx) or [])
    used = set(spec["dimensions"]) | set(spec["columns"]) | {f["field"] for f in spec["filters"]}
    # row-level PII checks need the scoping keys on each detail row
    if spec["columns"]:
        used |= {k for k in ("employee_id", "department_id", "facility_id") if k in ds.fields}
    proj: dict[str, Any] = {"_id": 0}
    for name in used:
        proj[name] = _resolve(ds.fields[name].expr, ctx)
    for name in spec["measures"]:
        m = ds.measures[name]
        if m.op != "count":
            proj[f"__m_{name}"] = _resolve(m.expr, ctx)
    pipeline.append({"$project": proj})
    if spec["filters"]:
        clauses = [_filter_clause(f, ds) for f in spec["filters"]]
        pipeline.append({"$match": {"$and": clauses} if len(clauses) > 1 else clauses[0]})
    if spec["measures"]:
        group: dict[str, Any] = {"_id": {d: f"${d}" for d in spec["dimensions"]} if spec["dimensions"] else None}
        for name in spec["measures"]:
            group[name] = _acc(ds.measures[name], name)
        pipeline.append({"$group": group})
        flat: dict[str, Any] = {"_id": 0}
        for d in spec["dimensions"]:
            flat[d] = f"$_id.{d}"
        for name in spec["measures"]:
            flat[name] = {"$size": f"${name}"} if ds.measures[name].op == "count_distinct" else 1
        pipeline.append({"$project": flat})
        order = spec["sort"] or spec["dimensions"]
    else:
        order = spec["sort"] or spec["columns"][:1]
    if order:
        pipeline.append({"$sort": {s.lstrip("-"): -1 if s.startswith("-") else 1 for s in order}})
    limit = spec.get("limit") or cap
    if limit:
        pipeline.append({"$limit": int(limit) + 1})  # +1 detects truncation
    return ds, pipeline


def columns_meta(ds: Dataset, spec: dict, p: Principal) -> list[dict]:
    cols = []
    if spec["measures"]:
        for d in spec["dimensions"]:
            f = ds.fields[d]
            cols.append({"key": d, "label": f.label, "kind": f.kind, "role": "dimension",
                         "masked": f.pii and not entitled_to_pii(ds, p)})
        for m in spec["measures"]:
            ms = ds.measures[m]
            cols.append({"key": m, "label": ms.label, "kind": ms.kind, "role": "measure",
                         "masked": ms.sensitive and not entitled_to_pii(ds, p)})
    else:
        for c in spec["columns"]:
            f = ds.fields[c]
            cols.append({"key": c, "label": f.label, "kind": f.kind, "role": "column",
                         "masked": f.pii and not entitled_to_pii(ds, p)})
    return cols


def apply_masking(ds: Dataset, spec: dict, rows: list[dict], p: Principal) -> list[dict]:
    """Server-side PII masking ('never sent then hidden'). Detail rows are checked row by row."""
    if spec["measures"]:
        pii_dims = [d for d in spec["dimensions"] if ds.fields[d].pii]
        sens = [m for m in spec["measures"] if ds.measures[m].sensitive]
        if (pii_dims or sens) and not entitled_to_pii(ds, p):
            for r in rows:
                for d in pii_dims:
                    r[d] = mask_value(r.get(d), ds.fields[d].kind)
                for m in sens:
                    r[m] = None
        return rows
    pii_cols = [c for c in spec["columns"] if ds.fields[c].pii]
    keep = set(spec["columns"])
    for r in rows:
        if pii_cols and not entitled_to_pii(ds, p, r):
            for c in pii_cols:
                r[c] = mask_value(r.get(c), ds.fields[c].kind)
        for k in list(r):
            if k not in keep:
                r.pop(k)
    return rows


async def execute(spec: dict, p: Principal, *, pre_match: dict | None = None, cap: int | None = None,
                  ctx: Ctx | None = None) -> dict:
    """Validate-compiled spec -> {columns, rows, truncated}. `spec` must come from validate_spec()."""
    ds, pipeline = await compile_query(spec, p, pre_match=pre_match, cap=cap, ctx=ctx)
    rows = await (await db[ds.collection].aggregate(pipeline)).to_list(None)
    limit = spec.get("limit") or cap
    truncated = bool(limit and len(rows) > limit)
    if truncated:
        rows = rows[:limit]
    rows = apply_masking(ds, spec, rows, p)
    return {"dataset": ds.key, "columns": columns_meta(ds, spec, p), "rows": rows, "truncated": truncated}


# ---- standard params -> filters ---------------------------------------------------------------------
def period_bounds(period: str) -> tuple[str, str]:
    try:
        y, m = map(int, period.split("-"))
        start = dt.date(y, m, 1)
    except (ValueError, TypeError):
        _invalid(f"period must be YYYY-MM, got '{period}'")
    end = dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)
    return start.isoformat(), end.isoformat()


async def params_to_filters(ds: Dataset, params: dict, _p: Principal) -> tuple[list[dict], dict | None]:
    """Translate standard report params (facility / department / employment type / period) to filters.

    Returns (field filters, pre-match on the raw employee key for params the dataset cannot filter directly)."""
    filters: list[dict] = []
    via_emp: dict[str, Any] = {}
    for param, emp_path in (("facility_id", "employment.facility_id"), ("department_id", "employment.department_id"),
                            ("employment_type", "employment.type")):
        val = params.get(param)
        if not val:
            continue
        if param == "employment_type" and val not in EMPLOYMENT_TYPES:
            _invalid(f"employment_type must be one of {EMPLOYMENT_TYPES}")
        vals = val if isinstance(val, list) else [val]
        if not all(isinstance(v, str) for v in vals):
            _invalid(f"{param} must be a string or list of strings")
        target = ds.direct.get(param)
        if target and target in ds.fields:
            filters.append({"field": target, "op": "in", "value": vals})
        else:
            via_emp[emp_path] = {"$in": vals}
    if ds.date_field:
        lo = hi = None
        if params.get("period"):
            lo, hi = period_bounds(params["period"])
        lo = params.get("date_from") or lo
        hi = params.get("date_to") or hi
        if ds.date_field == "period" and (lo or hi):
            lo, hi = (lo or "0000-01")[:7], (hi or "9999-12")[:7]
        for v in (lo, hi):
            if v is not None and not isinstance(v, str):
                _invalid("date_from / date_to must be ISO date strings")
        if lo and hi:
            filters.append({"field": ds.date_field, "op": "between", "value": [lo, hi]})
        elif lo:
            filters.append({"field": ds.date_field, "op": "gte", "value": lo})
        elif hi:
            filters.append({"field": ds.date_field, "op": "lte", "value": hi})
    pre = None
    if via_emp:
        ids = await db.employees.distinct("_id", via_emp)
        pre = {ds.emp_path: {"$in": ids}}
    return filters, pre


def describe(ds: Dataset, p: Principal) -> dict:
    return {"key": ds.key, "name": ds.name, "subject_area": ds.subject_area, "description": ds.description,
            "source_permissions": list(ds.source_perms), "scope_permission": source_perm(ds, p),
            "scope": p.scope_of(source_perm(ds, p)) if source_perm(ds, p) else None,
            "date_field": ds.date_field, "pii_unmasked": entitled_to_pii(ds, p),
            "fields": [{"key": k, "label": f.label, "kind": f.kind, "pii": f.pii} for k, f in ds.fields.items()],
            "measures": [{"key": k, "label": m.label, "kind": m.kind, "aggregation": m.op} for k, m in ds.measures.items()],
            "default_columns": ds.default_columns}


ACTIVE_STATES = list(EMPLOYED_STATES)
