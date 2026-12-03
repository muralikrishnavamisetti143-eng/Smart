"""Standard report catalogue (code-defined, seeded into `report_definitions`) + custom report runners.

A definition is either a governed semantic-layer `spec` (dataset + dimensions/measures or columns + fixed
filters) or a named `runner` for reports that need post-processing (muster roll pivot, coverage, attrition,
statutory registers).  Every runner reads through the semantic layer or applies the same RBAC scope, so
row-level security is identical to the dataset's.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any, Awaitable, Callable

from app.core.database import db
from app.core.errors import ValidationFailed
from app.core.rbac import Principal
from app.core.utils import today_local
from app.modules.reports import semantic as sem

ACTIVE = sem.ACTIVE_STATES
STD_PARAMS = ["facility_id", "department_id", "employment_type", "period", "date_from", "date_to"]
ORG_PARAMS = ["facility_id", "department_id", "employment_type"]


def _d(code, name, category, subject, *, spec=None, runner=None, dataset=None, params=None, derived=None,
       description="", default_period=True, reconcile=None, extra_params=None) -> dict:
    return {"code": code, "name": name, "category": category, "subject": subject, "spec": spec, "runner": runner,
            "dataset": dataset or (spec or {}).get("dataset"), "params": (params or STD_PARAMS) + (extra_params or []),
            "derived": derived or [], "version": 1, "locked": category == "compliance",
            "description": description, "default_period": default_period, "reconcile": reconcile}


STANDARD_REPORTS: list[dict] = [
    # ---- attendance ---------------------------------------------------------------------------------
    _d("attendance.daily_register", "Daily attendance register", "standard", "attendance",
       spec={"dataset": "attendance", "columns": ["work_date", "employee_code", "employee_name", "department_id",
                                                  "shift_code", "status", "first_in", "last_out", "worked_minutes",
                                                  "late_minutes", "early_out_minutes"],
             "sort": ["work_date", "employee_code"]}),
    _d("attendance.late_early", "Late arrival / early exit", "standard", "attendance",
       spec={"dataset": "attendance", "dimensions": ["employee_code", "employee_name", "department_id"],
             "measures": ["late_count", "late_minutes", "early_out_count", "early_out_minutes"],
             "sort": ["-late_count", "employee_code"]}),
    _d("attendance.absenteeism", "Absenteeism by department", "standard", "attendance",
       spec={"dataset": "attendance", "dimensions": ["department_id"],
             "measures": ["employees", "scheduled_days", "absent_days", "lop_days"]},
       derived=[{"key": "absenteeism_pct", "label": "Absenteeism %", "num": "absent_days", "den": "scheduled_days"}]),
    _d("attendance.overtime", "Overtime hours", "standard", "attendance",
       spec={"dataset": "attendance", "dimensions": ["department_id", "employee_code", "employee_name"],
             "measures": ["ot_hours", "worked_hours"], "filters": [{"field": "ot_approved_minutes", "op": "gt", "value": 0}],
             "sort": ["department_id", "-ot_hours"]}),
    _d("attendance.muster_roll", "Muster roll", "standard", "attendance", runner="muster_roll", dataset="attendance"),
    # ---- roster ---------------------------------------------------------------------------------------
    _d("roster.coverage_gaps", "Shift coverage gaps", "standard", "roster", runner="coverage_gaps", dataset="roster",
       extra_params=["include_ok"]),
    _d("roster.night_distribution", "Night-shift distribution", "standard", "roster",
       spec={"dataset": "roster", "dimensions": ["department_id", "employee_code", "employee_name"],
             "measures": ["night_shifts", "assignments"], "sort": ["department_id", "-night_shifts"]},
       derived=[{"key": "night_share_pct", "label": "Night share %", "num": "night_shifts", "den": "assignments"}]),
    # ---- leave ------------------------------------------------------------------------------------------
    _d("leave.balance", "Leave balance", "standard", "leave", params=ORG_PARAMS, default_period=False,
       spec={"dataset": "leave_balances", "columns": ["employee_code", "employee_name", "department_id", "type_code", "balance"],
             "filters": [{"field": "lifecycle_state", "op": "in", "value": ACTIVE}], "sort": ["employee_code", "type_code"]}),
    _d("leave.availed", "Leave availed", "standard", "leave",
       spec={"dataset": "leave_requests", "dimensions": ["department_id", "leave_type_code"],
             "measures": ["requests", "days", "employees"], "filters": [{"field": "status", "op": "eq", "value": "approved"}]}),
    _d("leave.liability", "Leave liability (days)", "standard", "leave", params=ORG_PARAMS, default_period=False,
       spec={"dataset": "leave_balances", "dimensions": ["department_id", "type_code"],
             "measures": ["employees", "balance_days", "negative_balances"],
             "filters": [{"field": "lifecycle_state", "op": "in", "value": ACTIVE}]}),
    # ---- payroll ----------------------------------------------------------------------------------------
    _d("payroll.salary_register", "Salary register", "standard", "payroll", reconcile="payroll_net",
       spec={"dataset": "payroll", "columns": ["period", "employee_code", "employee_name", "department_id", "run_type",
                                               "payable_days", "gross", "deductions_total", "employer_total", "net"],
             "sort": ["period", "employee_code"]}),
    _d("payroll.variance", "Payroll variance vs previous cycle", "standard", "payroll", runner="payroll_variance",
       dataset="payroll"),
    _d("payroll.cost_by_department", "Payroll cost by department", "standard", "payroll",
       spec={"dataset": "payroll", "dimensions": ["department_id"],
             "measures": ["headcount", "gross", "employer", "cost", "net"]}),
    # ---- statutory (locked compliance templates; read Payroll's registers) -------------------------------
    *[_d(f"statutory.{t.lower()}", f"{t} register", "compliance", "statutory", runner="statutory", dataset="payroll",
         description=f"{t} register from locked payroll runs (Payroll module register logic).")
      for t in ("PF", "ESI", "PT", "TDS")],
    # ---- compliance -------------------------------------------------------------------------------------
    _d("compliance.credential_expiry", "Credential / licence expiry", "compliance", "compliance",
       params=ORG_PARAMS, extra_params=["within_days"], default_period=False, runner="credential_expiry",
       dataset="credentials"),
    _d("compliance.background_check", "Background-check status", "compliance", "compliance", params=ORG_PARAMS,
       default_period=False,
       spec={"dataset": "credentials", "columns": ["employee_code", "employee_name", "department_id", "credential_name",
                                                   "verification_status", "status", "issue_date", "expiry_date"],
             "filters": [{"field": "type", "op": "eq", "value": "background_check"}], "sort": ["employee_code"]}),
    _d("compliance.mandatory_training", "Mandatory training status", "compliance", "compliance", params=ORG_PARAMS,
       default_period=False,
       spec={"dataset": "training", "columns": ["employee_code", "employee_name", "department_id", "training_name",
                                                "status", "due_date", "overdue", "expiry_date"],
             "filters": [{"field": "mandatory", "op": "eq", "value": True}], "sort": ["employee_code", "training_name"]}),
    _d("compliance.fitness_blocks", "Fitness-to-work blocks", "compliance", "compliance", params=ORG_PARAMS,
       default_period=False,
       spec={"dataset": "fitness_blocks", "columns": ["employee_code", "employee_name", "department_id",
                                                      "requirement_name", "reason", "status", "raised_at", "cleared_at"],
             "filters": [{"field": "status", "op": "eq", "value": "active"}], "sort": ["employee_code"]}),
    # ---- workforce --------------------------------------------------------------------------------------
    _d("workforce.headcount", "Headcount by department", "standard", "workforce", params=ORG_PARAMS,
       default_period=False, reconcile="headcount",
       spec={"dataset": "workforce", "dimensions": ["department_id"], "measures": ["headcount"],
             "filters": [{"field": "lifecycle_state", "op": "in", "value": ACTIVE}]}),
    _d("workforce.demographics", "Workforce demographics", "standard", "workforce", params=ORG_PARAMS,
       default_period=False,
       spec={"dataset": "workforce", "dimensions": ["gender", "age_band", "employment_type"], "measures": ["headcount"],
             "filters": [{"field": "lifecycle_state", "op": "in", "value": ACTIVE}]}),
    _d("workforce.attrition", "Attrition by department", "standard", "workforce", runner="attrition", dataset="workforce",
       params=[*ORG_PARAMS, "period"]),
    _d("workforce.joiners_leavers", "Joiners & leavers", "standard", "workforce", runner="joiners_leavers",
       dataset="workforce", params=[*ORG_PARAMS, "period", "date_from", "date_to"]),
]
STANDARD_BY_CODE = {r["code"]: r for r in STANDARD_REPORTS}


# ---- helpers ----------------------------------------------------------------------------------------------
def pct(num: Any, den: Any) -> float | None:
    """Divide-by-zero renders as None ('—'), never NaN."""
    try:
        n, d = float(num or 0), float(den or 0)
    except (TypeError, ValueError):
        return None
    return round(n * 100 / d, 2) if d else None


def date_range(params: dict, *, max_days: int | None = None) -> tuple[str, str]:
    lo = hi = None
    if params.get("period"):
        lo, hi = sem.period_bounds(params["period"])
    lo, hi = params.get("date_from") or lo, params.get("date_to") or hi
    today = today_local()
    if not lo and not hi:
        lo, hi = sem.period_bounds(today.strftime("%Y-%m"))
    lo, hi = lo or hi, hi or lo
    try:
        a, b = dt.date.fromisoformat(lo), dt.date.fromisoformat(hi)
    except ValueError:
        raise ValidationFailed("Invalid date range", code="INVALID_QUERY") from None
    if b < a:
        raise ValidationFailed("date_to is before date_from", code="INVALID_QUERY")
    if max_days and (b - a).days + 1 > max_days:
        raise ValidationFailed(f"Date range is limited to {max_days} days", code="INVALID_QUERY")
    return a.isoformat(), b.isoformat()


async def _detail(dataset: str, columns: list[str], params: dict, p: Principal, *, filters=None, date=True,
                  cap: int | None = None) -> list[dict]:
    ds = sem.get_dataset(dataset)
    prm = dict(params) if date else {k: v for k, v in params.items() if k not in ("period", "date_from", "date_to")}
    pf, pre = await sem.params_to_filters(ds, prm, p)
    spec = sem.validate_spec({"dataset": dataset, "columns": columns, "filters": (filters or []) + pf})
    return (await sem.execute(spec, p, pre_match=pre, cap=cap))["rows"]


async def _agg(dataset: str, dims: list[str], measures: list[str], params: dict, p: Principal, *, filters=None) -> list[dict]:
    ds = sem.get_dataset(dataset)
    pf, pre = await sem.params_to_filters(ds, params, p)
    spec = sem.validate_spec({"dataset": dataset, "dimensions": dims, "measures": measures, "filters": (filters or []) + pf})
    return (await sem.execute(spec, p, pre_match=pre))["rows"]


def col(key, label, kind="str", role="column") -> dict:
    return {"key": key, "label": label, "kind": kind, "role": role, "masked": False}


async def scoped_departments(p: Principal, perm: str, params: dict) -> list[dict]:
    g = p.require(perm)
    q: dict = {"active": {"$ne": False}}
    if g.scope == "facility":
        q["facility_id"] = {"$in": sorted(g.facility_ids)}
    elif g.scope == "department":
        q["_id"] = {"$in": sorted(g.department_ids)}
    elif g.scope == "self":
        q["_id"] = p.department_id or "__none__"
    if params.get("department_id"):
        q = {"$and": [q, {"_id": params["department_id"]}]}
    if params.get("facility_id"):
        q = {"$and": [q, {"facility_id": params["facility_id"]}]}
    return await db.departments.find(q, {"name": 1, "facility_id": 1, "head_employee_id": 1}).to_list(None)


# ---- runners -------------------------------------------------------------------------------------------
_MUSTER = {"present": "P", "late": "L", "early_out": "E", "half_day": "H", "absent": "A", "on_leave": "LV",
           "holiday": "HO", "weekly_off": "WO", "not_marked": "-"}


async def muster_roll(_defn: dict, params: dict, p: Principal, _ctx: sem.Ctx) -> dict:
    lo, hi = date_range(params, max_days=31)
    prm = {**params, "date_from": lo, "date_to": hi}
    rows = await _detail("attendance", ["employee_id", "employee_code", "employee_name", "department_id", "work_date", "status"],
                         prm, p)
    days = []
    d = dt.date.fromisoformat(lo)
    while d <= dt.date.fromisoformat(hi):
        days.append(d.isoformat())
        d += dt.timedelta(days=1)
    by_emp: dict[str, dict] = {}
    for r in rows:
        e = by_emp.setdefault(r["employee_id"], {"employee_code": r.get("employee_code"), "employee_name": r.get("employee_name"),
                                                 "department_id": r.get("department_id"), "present_days": 0.0, "absent_days": 0})
        e[f"d{r['work_date'][8:10]}" if len(days) <= 31 and lo[:7] == hi[:7] else r["work_date"]] = _MUSTER.get(r["status"], r["status"])
        if r["status"] in ("present", "late", "early_out"):
            e["present_days"] += 1
        elif r["status"] == "half_day":
            e["present_days"] += 0.5
        elif r["status"] == "absent":
            e["absent_days"] += 1
    same_month = lo[:7] == hi[:7]
    day_cols = [col(f"d{x[8:10]}" if same_month else x, x[8:10] if same_month else x) for x in days]
    cols = [col("employee_code", "Employee code"), col("employee_name", "Employee"), col("department_id", "Department"),
            *day_cols, col("present_days", "Present days", "num", "measure"), col("absent_days", "Absent days", "int", "measure")]
    out = sorted(by_emp.values(), key=lambda x: x.get("employee_code") or "")
    for r in out:
        for c in day_cols:
            r.setdefault(c["key"], "")
    return {"columns": cols, "rows": out, "truncated": False}


async def coverage_gaps(_defn: dict, params: dict, p: Principal, _ctx: sem.Ctx) -> dict:
    from app.modules.shifts.engine import coverage
    ds = sem.get_dataset("roster")
    perm = sem.ensure_use(ds, p)
    lo, hi = date_range(params, max_days=62)
    include_ok = str(params.get("include_ok", "")).lower() in ("1", "true", "yes")
    rows = []
    for dept in await scoped_departments(p, perm, params):
        for c in await coverage(dept["_id"], lo, hi):
            if not include_ok and c["ok"]:
                continue
            rows.append({"date": c["date"], "department_id": dept["_id"], "department": dept.get("name"),
                         "shift_code": c["shift_code"], "day_type": c["day_type"], "required": c["required"],
                         "assigned": c["assigned"], "gap": c["gap"],
                         "skill_gaps": ", ".join(f"{s['skill']} {s['assigned']}/{s['required']}" for s in c["skill_gaps"])})
    rows.sort(key=lambda r: (r["date"], r["department"] or "", r["shift_code"]))
    cols = [col("date", "Date", "date"), col("department", "Department"), col("shift_code", "Shift"),
            col("day_type", "Day type"), col("required", "Required", "int", "measure"),
            col("assigned", "Assigned", "int", "measure"), col("gap", "Gap", "int", "measure"), col("skill_gaps", "Skill gaps")]
    return {"columns": cols, "rows": rows, "truncated": False}


def _prev_period(period: str) -> str:
    y, m = map(int, period.split("-"))
    return f"{y - (m == 1)}-{12 if m == 1 else m - 1:02d}"


async def payroll_variance(_defn: dict, params: dict, p: Principal, _ctx: sem.Ctx) -> dict:
    period = params.get("period") or today_local().strftime("%Y-%m")
    sem.period_bounds(period)
    prev = _prev_period(period)
    base = {k: v for k, v in params.items() if k not in ("period", "date_from", "date_to")}
    cur = {r.get("department_id"): r for r in await _agg("payroll", ["department_id"], ["headcount", "cost", "net"],
                                                         {**base, "period": period}, p)}
    old = {r.get("department_id"): r for r in await _agg("payroll", ["department_id"], ["headcount", "cost", "net"],
                                                         {**base, "period": prev}, p)}
    rows = []
    zero = Decimal("0")
    for dept in sorted(set(cur) | set(old), key=lambda x: x or ""):
        c, o = cur.get(dept, {}), old.get(dept, {})
        cc, oc = c.get("cost") or zero, o.get("cost") or zero
        rows.append({"department_id": dept, "headcount": c.get("headcount", 0), "previous_headcount": o.get("headcount", 0),
                     "cost": cc, "previous_cost": oc, "variance": cc - oc, "variance_pct": pct(cc - oc, oc),
                     "net": c.get("net") or zero, "previous_net": o.get("net") or zero})
    cols = [col("department_id", "Department", role="dimension"), col("headcount", f"Headcount {period}", "int", "measure"),
            col("previous_headcount", f"Headcount {prev}", "int", "measure"), col("cost", f"Cost {period}", "money", "measure"),
            col("previous_cost", f"Cost {prev}", "money", "measure"), col("variance", "Variance", "money", "measure"),
            col("variance_pct", "Variance %", "pct", "measure"), col("net", f"Net {period}", "money", "measure"),
            col("previous_net", f"Net {prev}", "money", "measure")]
    return {"columns": cols, "rows": rows, "truncated": False}


async def statutory(defn: dict, params: dict, p: Principal, _ctx: sem.Ctx) -> dict:
    from app.modules.payroll.runs import FROZEN, REGISTERS, register_rows
    typ = defn["code"].split(".")[1].upper()
    period = params.get("period") or today_local().strftime("%Y-%m")
    sem.period_bounds(period)
    allowed = {r["employee_id"] for r in await _detail("payroll", ["employee_id", "run_id"],
                                                         {**params, "period": period}, p)}
    _, cols = REGISTERS[typ]
    runs = await db.payroll_runs.find({"period": period, "status": {"$in": list(FROZEN)}}, {"_id": 1}).to_list(None)
    rows = []
    for run in runs:
        for r in await register_rows(run["_id"], typ):
            if r["employee_id"] in allowed:
                rows.append({"period": period, "run_id": run["_id"], **{c: r.get(c) for c in cols}, "employee_id": r["employee_id"]})
    rows.sort(key=lambda x: x.get("employee_code") or "")
    meta = [col("period", "Period")]
    for c in cols:
        kind = "str" if c in ("employee_code", "name", "regime") else "money"
        meta.append(col(c, c.replace("_", " ").title(), kind, "column" if kind == "str" else "measure"))
    for r in rows:
        r.pop("employee_id", None)
        r.pop("run_id", None)
    return {"columns": meta, "rows": rows, "truncated": False}


async def credential_expiry(_defn: dict, params: dict, p: Principal, ctx: sem.Ctx) -> dict:
    try:
        within = int(params.get("within_days") or 90)
    except (TypeError, ValueError):
        raise ValidationFailed("within_days must be a number", code="INVALID_QUERY") from None
    if not 1 <= within <= 730:
        raise ValidationFailed("within_days must be between 1 and 730", code="INVALID_QUERY")
    end = (dt.date.fromisoformat(ctx.today) + dt.timedelta(days=within)).isoformat()
    ds = sem.get_dataset("credentials")
    pf, pre = await sem.params_to_filters(ds, {k: v for k, v in params.items() if k in ORG_PARAMS}, p)
    spec = sem.validate_spec({"dataset": "credentials", "columns": list(ds.default_columns), "filters": [*pf, {"field": "expiry_date", "op": "lte", "value": end}, {"field": "expiry_date", "op": "exists", "value": True}, {"field": "lifecycle_state", "op": "in", "value": ACTIVE}], "sort": ["expiry_date", "employee_code"]})
    res = await sem.execute(spec, p, pre_match=pre)
    for r in res["rows"]:
        dte = r.get("days_to_expiry")
        r["bucket"] = "expired" if dte is not None and dte < 0 else "0-30" if dte is not None and dte <= 30 else \
            "31-60" if dte is not None and dte <= 60 else "61-90" if dte is not None and dte <= 90 else "90+"
    res["columns"].append(col("bucket", "Bucket"))
    return res


def _active_on(r: dict, day: str) -> bool:
    doj, sep = r.get("doj"), r.get("separation_date")
    return bool(doj and doj <= day and (not sep or sep > day) and r.get("lifecycle_state") != "pre_boarding")


async def _workforce_rows(params: dict, p: Principal) -> list[dict]:
    return await _detail("workforce", ["employee_id", "employee_code", "employee_name", "department_id", "designation_id",
                                       "employment_type", "doj", "separation_date", "lifecycle_state"],
                         params, p, date=False,
                         filters=[{"field": "lifecycle_state", "op": "ne", "value": "pre_boarding"}])


def movement_summary(rows: list[dict], lo: str, hi: str) -> dict:
    before = (dt.date.fromisoformat(lo) - dt.timedelta(days=1)).isoformat()
    opening = sum(1 for r in rows if _active_on(r, before))
    closing = sum(1 for r in rows if _active_on(r, hi))
    joiners = sum(1 for r in rows if r.get("doj") and lo <= r["doj"] <= hi)
    leavers = sum(1 for r in rows if r.get("separation_date") and lo <= r["separation_date"] <= hi)
    avg = (opening + closing) / 2
    return {"opening": opening, "closing": closing, "joiners": joiners, "leavers": leavers,
            "attrition_pct": pct(leavers, avg) if avg else None}


async def attrition(_defn: dict, params: dict, p: Principal, _ctx: sem.Ctx) -> dict:
    lo, hi = date_range({"period": params.get("period")} if params.get("period") else {})
    rows = await _workforce_rows(params, p)
    by: dict[str | None, list[dict]] = {}
    for r in rows:
        by.setdefault(r.get("department_id"), []).append(r)
    out = [{"department_id": dept, **movement_summary(rs, lo, hi)} for dept, rs in sorted(by.items(), key=lambda x: x[0] or "")]
    cols = [col("department_id", "Department", role="dimension"), col("opening", "Opening headcount", "int", "measure"),
            col("joiners", "Joiners", "int", "measure"), col("leavers", "Leavers", "int", "measure"),
            col("closing", "Closing headcount", "int", "measure"), col("attrition_pct", "Attrition %", "pct", "measure")]
    return {"columns": cols, "rows": out, "truncated": False, "summary": movement_summary(rows, lo, hi), "range": [lo, hi]}


async def joiners_leavers(_defn: dict, params: dict, p: Principal, _ctx: sem.Ctx) -> dict:
    lo, hi = date_range(params)
    rows = await _workforce_rows(params, p)
    out = []
    for r in rows:
        if r.get("doj") and lo <= r["doj"] <= hi:
            out.append({**r, "movement": "joiner", "date": r["doj"]})
        if r.get("separation_date") and lo <= r["separation_date"] <= hi:
            out.append({**r, "movement": "leaver", "date": r["separation_date"]})
    for r in out:
        r.pop("employee_id", None)
        r.pop("doj", None)
        r.pop("separation_date", None)
    out.sort(key=lambda r: (r["date"], r.get("employee_code") or ""))
    cols = [col("movement", "Movement"), col("date", "Date", "date"), col("employee_code", "Employee code"),
            col("employee_name", "Employee"), col("department_id", "Department"), col("designation_id", "Designation"),
            col("employment_type", "Employment type"), col("lifecycle_state", "Lifecycle state")]
    return {"columns": cols, "rows": out, "truncated": False}


RUNNERS: dict[str, Callable[[dict, dict, Principal, sem.Ctx], Awaitable[dict]]] = {
    "muster_roll": muster_roll, "coverage_gaps": coverage_gaps, "payroll_variance": payroll_variance,
    "statutory": statutory, "credential_expiry": credential_expiry, "attrition": attrition,
    "joiners_leavers": joiners_leavers,
}
