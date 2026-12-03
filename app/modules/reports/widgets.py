"""Per-widget dashboard data (the web home dashboard).

Each widget is computed on its own request (`GET /reporting/dashboards/{role}/widgets/{wid}/data`) so one failing
tile never breaks the page. Every figure goes through the caller's own data scope: semantic-layer datasets (same RLS
as reports) or a direct query restricted with `Principal.filter`. Self cards only ever read the caller's own records.

Personalisation (hidden tiles + default period) is stored per user and dashboard in `dashboard_prefs`.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any, Awaitable, Callable

from bson.decimal128 import Decimal128
from pymongo import ASCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.errors import Forbidden, NotFound, ValidationFailed
from app.core.rbac import Principal
from app.core.utils import today_local, utcnow
from app.modules.reports import catalog
from app.modules.reports import dashboards as dash
from app.modules.reports import semantic as sem
from app.modules.reports import service as svc
from app.shared import policy

register_indexes("dashboard_prefs", [IndexModel([("user_id", ASCENDING), ("dashboard", ASCENDING)], unique=True)])

policy.DEFAULTS.setdefault("reports.dashboard", {"ot_budget_hours_per_head": 10, "default_period": "last_6_months"})

PERIODS = ("this_month", "last_month", "last_3_months", "last_6_months", "last_12_months")
ALIASES = {"department": "department_head"}
PAY_EXCLUDED = ["draft", "cancelled", "discarded", "rejected", "failed"]
ZERO = Decimal("0")


def _w(wid: str, typ: str, title: str, mandatory: bool = False) -> dict:
    return {"id": wid, "type": typ, "title": title, "mandatory": mandatory}


LAYOUTS: dict[str, dict] = {
    "leadership": {
        "name": "Organisation dashboard",
        "description": "Headcount, attrition, overtime & payroll cost, absenteeism and compliance across facilities",
        "widgets": [_w("kpi_headcount", "kpi", "Headcount", True), _w("kpi_attrition", "kpi", "Attrition (annualised)"),
                    _w("kpi_overtime_cost", "kpi", "Overtime cost"), _w("kpi_absenteeism", "kpi", "Absenteeism"),
                    _w("kpi_compliance", "kpi", "Compliance", True), _w("chart_headcount_trend", "chart", "Headcount trend"),
                    _w("chart_payroll_by_dept", "chart", "Payroll cost by department"),
                    _w("chart_overtime_trend", "chart", "Overtime cost trend"),
                    _w("chart_absenteeism_by_dept", "chart", "Absenteeism by department"),
                    _w("chart_compliance_status", "chart", "Compliance status"),
                    _w("table_ot_budget", "table", "Departments over overtime budget")]},
    "hr": {
        "name": "HR operations",
        "description": "Joiners & leavers, approvals, credential expiries, leave trends and recruitment pipeline",
        "widgets": [_w("kpi_joiners", "kpi", "Joiners"), _w("kpi_leavers", "kpi", "Leavers"),
                    _w("kpi_pending_approvals", "kpi", "Pending approvals", True),
                    _w("kpi_cred_expiring", "kpi", "Credentials expiring (30d)", True),
                    _w("chart_joiners_leavers", "chart", "Joiners vs leavers"),
                    _w("chart_leave_trend", "chart", "Leave trend by type"),
                    _w("chart_recruitment_pipeline", "chart", "Recruitment pipeline"),
                    _w("chart_headcount_by_dept", "chart", "Headcount by department"),
                    _w("table_expiring_credentials", "table", "Credentials expiring soon")]},
    "payroll": {
        "name": "Payroll & finance",
        "description": "Payroll cost, statutory liabilities, variance vs last cycle and pending reimbursements",
        "widgets": [_w("kpi_payroll_cost", "kpi", "Payroll cost (this cycle)", True),
                    _w("kpi_variance", "kpi", "Variance vs last cycle"), _w("kpi_statutory", "kpi", "Statutory liabilities"),
                    _w("kpi_reimbursements", "kpi", "Pending reimbursements"),
                    _w("chart_payroll_trend", "chart", "Payroll cost trend"),
                    _w("chart_statutory", "chart", "Statutory liabilities"),
                    _w("chart_cost_by_dept", "chart", "Cost by department"),
                    _w("table_variance", "table", "Variance by department")]},
    "department_head": {
        "name": "Department dashboard",
        "description": "Live presence, coverage vs required, overtime and the team leave calendar",
        "widgets": [_w("kpi_present", "kpi", "Present now", True), _w("kpi_absent", "kpi", "Absent today"),
                    _w("kpi_on_leave", "kpi", "On leave today"), _w("kpi_coverage", "kpi", "Coverage vs required", True),
                    _w("chart_coverage", "chart", "Coverage by shift (today)"),
                    _w("chart_dept_overtime", "chart", "Team overtime hours"),
                    _w("table_live_status", "table", "Live team status"),
                    _w("table_team_leave", "table", "Team leave calendar (next 14 days)")]},
    "employee": {
        "name": "My workspace",
        "description": "Your shift, leave, pay, credentials and requests at a glance",
        "widgets": [_w("card_today", "card", "Today's shift", True), _w("card_leave_balance", "card", "Leave balance"),
                    _w("card_next_shifts", "card", "Next shifts"), _w("card_payslip", "card", "Latest payslip"),
                    _w("card_credentials", "card", "Credential reminders"),
                    _w("card_requests", "card", "My pending requests")]},
}


# ---- helpers ------------------------------------------------------------------------------------------------
class Month:
    def __init__(self, key: str, today: str):
        self.key = key
        self.start, self.end = sem.period_bounds(key)
        self.until = min(self.end, today)  # never look past today
        self.label = dt.date.fromisoformat(self.start).strftime("%b %y")


def _months_back(today: dt.date, n: int) -> list[Month]:
    out, y, m = [], today.year, today.month
    for _ in range(n):
        out.append(Month(f"{y}-{m:02d}", today.isoformat()))
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    return list(reversed(out))


class F:
    """Widget filters: period preset + optional facility / department."""

    def __init__(self, period: str | None, facility_id: str | None, department_id: str | None):
        period = period or "this_month"
        if period not in PERIODS:
            raise ValidationFailed(f"period must be one of {PERIODS}", code="VALIDATION_ERROR")
        self.period = period
        t = today_local()
        self.today = t.isoformat()
        self.months12 = _months_back(t, 12)
        self.months6 = self.months12[-6:]
        n = {"this_month": 1, "last_month": 1, "last_3_months": 3, "last_6_months": 6, "last_12_months": 12}[period]
        self.months = self.months12[-2:-1] if period == "last_month" else self.months12[-n:]
        self.lo, self.hi = self.months[0].start, self.months[-1].until
        self.org = {k: v for k, v in (("facility_id", facility_id), ("department_id", department_id)) if v}

    @property
    def ranged(self) -> dict:
        return {**self.org, "date_from": self.lo, "date_to": self.hi}

    @property
    def latest_period(self) -> str:
        return self.months[-1].key


def kpi(value: Any, unit: str, **extra: Any) -> dict:
    return {"value": value, "unit": unit, **{k: v for k, v in extra.items() if v is not None or k == "delta"}}


def series(x: str, keys: list[tuple[str, str]], rows: list[dict], unit: str = "number") -> dict:
    return {"x": x, "unit": unit, "keys": [{"key": k, "label": lbl} for k, lbl in keys], "rows": rows}


def table(columns: list[dict], rows: list[dict], link: str | None = None) -> dict:
    return {"columns": columns, "rows": rows, **({"link": link} if link else {})}


def c(key: str, label: str, typ: str = "text", align: str | None = None) -> dict:
    return {"key": key, "label": label, "type": typ, **({"align": align} if align else {})}


def dec(v: Any) -> Decimal:
    if isinstance(v, Decimal128):
        return v.to_decimal()
    if v in (None, ""):
        return ZERO
    return Decimal(str(v))


def pct(num: Any, den: Any, digits: int = 1) -> float | None:
    try:
        n, d = float(num or 0), float(den or 0)
    except (TypeError, ValueError):
        return None
    return round(n * 100 / d, digits) if d else None


async def _dept_names() -> dict[str, str]:
    return {d["_id"]: d.get("name") or d.get("code") for d in await db.departments.find({}, {"name": 1, "code": 1}).to_list(None)}


async def _clinical_designations() -> set[str]:
    return set(await db.designations.distinct("_id", {"is_clinical": True}))


async def _shift_info(ids: list[str]) -> dict[str, dict]:
    out = {}
    for s in await db.shifts.find({"_id": {"$in": [i for i in ids if i]}}).to_list(None):
        blocks = s.get("blocks") or [{}]
        out[s["_id"]] = {"name": s.get("name") or s.get("code"), "start": blocks[0].get("start", ""),
                         "end": blocks[-1].get("end", "")}
    return out


def _org_match(f: F) -> dict:
    return dict(f.org.items())


async def _pay(p: Principal, f: F, periods: list[str], by_dept: bool = False) -> list[dict]:
    """Payroll results per period (+department) in the caller's payroll scope. Locked runs are authoritative; the
    latest computed / approved run is shown as provisional so the cycle in progress is visible."""
    scope = p.filter("payroll.view", emp="employee_id", dept="department_id", fac="facility_id")
    match = {"$and": [scope or {}, {"period": {"$in": periods}}, {"run_status": {"$nin": PAY_EXCLUDED}},
                      {"run_type": {"$in": ["regular", None]}}, _org_match(f)]}
    gid: Any = {"period": "$period", **({"dept": "$department_id"} if by_dept else {})}
    rows = await (await db.payroll_run_employees.aggregate([
        {"$match": match},
        {"$group": {"_id": gid, "gross": {"$sum": {"$toDecimal": {"$ifNull": ["$gross", 0]}}},
                    "employer": {"$sum": {"$toDecimal": {"$ifNull": ["$employer_total", 0]}}},
                    "net": {"$sum": {"$toDecimal": {"$ifNull": ["$net", 0]}}}, "headcount": {"$sum": 1},
                    "statuses": {"$addToSet": "$run_status"}}}])).to_list(None)
    return [{"period": r["_id"]["period"], "department_id": r["_id"].get("dept"), "gross": dec(r["gross"]),
             "employer": dec(r["employer"]), "net": dec(r["net"]), "cost": dec(r["gross"]) + dec(r["employer"]),
             "headcount": r["headcount"], "provisional": any(s not in ("locked", "disbursed") for s in r["statuses"])}
            for r in rows]


async def _pay_lines(p: Principal, f: F, periods: list[str], codes: list[str], by: str = "period") -> list[dict]:
    scope = p.filter("payroll.view", emp="employee_id", dept="department_id", fac="facility_id")
    match = {"$and": [scope or {}, {"period": {"$in": periods}}, {"run_status": {"$nin": PAY_EXCLUDED}}, _org_match(f)]}
    rows = await (await db.payroll_run_employees.aggregate([
        {"$match": match}, {"$unwind": "$lines"}, {"$match": {"lines.component_code": {"$in": codes}}},
        {"$group": {"_id": "$period" if by == "period" else "$lines.component_code",
                    "amount": {"$sum": {"$toDecimal": {"$ifNull": ["$lines.amount", 0]}}}}}])).to_list(None)
    return [{"key": r["_id"], "amount": dec(r["amount"])} for r in rows]


async def _latest_pay_period(p: Principal, f: F) -> str | None:
    keys = [m.key for m in f.months12 if m.key <= f.latest_period]
    rows = await _pay(p, f, keys)
    have = sorted({r["period"] for r in rows})
    return have[-1] if have else None


def _prev(period: str) -> str:
    return catalog._prev_period(period)


async def _metrics() -> dict:
    return await policy.value("reports.metrics")


# ---- leadership ------------------------------------------------------------------------------------------------
async def kpi_headcount(p: Principal, f: F):
    rows = await catalog._workforce_rows(f.org, p)
    clinical = await _clinical_designations()
    active = [r for r in rows if r.get("lifecycle_state") in sem.ACTIVE_STATES]
    prev = sum(1 for r in rows if catalog._active_on(r, f.months12[-2].end))
    return kpi(len(active), "number", delta=len(active) - prev, delta_label="vs last month", good="up",
               hint=f"{sum(1 for r in active if r.get('designation_id') in clinical)} clinical")


async def kpi_attrition(p: Principal, f: F):
    rows = await catalog._workforce_rows(f.org, p)
    m = catalog.movement_summary(rows, f.lo, f.hi)
    avg = (m["opening"] + m["closing"]) / 2
    rate = pct(m["leavers"] * 12 / len(f.months), avg)
    return kpi(rate, "percent", good="down", hint=f"{m['leavers']} leaver(s) in period")


async def kpi_overtime_cost(p: Principal, f: F):
    codes = (await _metrics()).get("overtime_component_codes") or ["OT"]
    rows = await _pay_lines(p, f, [m.key for m in f.months], codes)
    total = sum((r["amount"] for r in rows), ZERO)
    hint = None
    if p.has("attendance.view"):
        ot = await dash._agg("attendance", [], ["ot_hours"], f.ranged, p)
        hint = f"{round((ot[0]['ot_hours'] if ot else 0) or 0, 1)} approved OT hours"
    return kpi(str(total), "money", good="down", hint=hint)


async def kpi_absenteeism(p: Principal, f: F):
    rows = await dash._agg("attendance", [], ["absent_days", "scheduled_days"], f.ranged, p)
    r = rows[0] if rows else {"absent_days": 0, "scheduled_days": 0}
    return kpi(pct(r["absent_days"], r["scheduled_days"]), "percent", good="down",
               hint=f"{r['absent_days']} unplanned absence day(s)")


async def _compliance_states(p: Principal, f: F) -> dict[str, int]:
    rows = await dash._agg("compliance_status", ["state"], ["employees"], f.org, p)
    return {r["state"]: r["employees"] for r in rows}


async def _cred_windows(p: Principal, f: F) -> dict:
    rows = await dash._agg("credentials", [], ["expired", "expiring_30", "expiring_60", "expiring_90"], f.org, p,
                           [{"field": "lifecycle_state", "op": "in", "value": sem.ACTIVE_STATES}])
    return rows[0] if rows else {"expired": 0, "expiring_30": 0, "expiring_60": 0, "expiring_90": 0}


async def kpi_compliance(p: Principal, f: F):
    st = await _compliance_states(p, f)
    total = sum(st.values())
    blocks = await dash._agg("fitness_blocks", [], ["active"], f.org, p)
    w = await _cred_windows(p, f)
    return kpi(pct(st.get("compliant", 0), total), "percent", good="up",
               hint=f"{blocks[0]['active'] if blocks else 0} fitness block(s) · {w['expiring_30']} expiring in 30d")


async def chart_headcount_trend(p: Principal, f: F):
    rows = await catalog._workforce_rows(f.org, p)
    clinical = await _clinical_designations()
    out = []
    for m in f.months12:
        act = [r for r in rows if catalog._active_on(r, m.until)]
        out.append({"month": m.label, "headcount": len(act),
                    "clinical": sum(1 for r in act if r.get("designation_id") in clinical)})
    return series("month", [("headcount", "Headcount"), ("clinical", "Clinical")], out)


async def chart_payroll_by_dept(p: Principal, f: F):
    period = await _latest_pay_period(p, f)
    names = await _dept_names()
    rows = await _pay(p, f, [period], by_dept=True) if period else []
    out = sorted(({"department": names.get(r["department_id"], "—"), "gross": float(r["gross"]),
                   "employer": float(r["employer"])} for r in rows), key=lambda x: -(x["gross"] + x["employer"]))
    return series("department", [("gross", "Gross pay"), ("employer", "Employer contributions")], out, "money")


async def chart_overtime_trend(p: Principal, f: F):
    codes = (await _metrics()).get("overtime_component_codes") or ["OT"]
    got = {r["key"]: r["amount"] for r in await _pay_lines(p, f, [m.key for m in f.months12], codes)}
    return series("month", [("cost", "Overtime cost")],
                  [{"month": m.label, "cost": float(got.get(m.key, ZERO))} for m in f.months12], "money")


async def chart_absenteeism_by_dept(p: Principal, f: F):
    names = await _dept_names()
    rows = await dash._agg("attendance", ["department_id"], ["absent_days", "scheduled_days"], f.ranged, p)
    return series("department", [("rate", "Absenteeism %")],
                  [{"department": names.get(r["department_id"], "—"), "rate": pct(r["absent_days"], r["scheduled_days"])}
                   for r in rows], "percent")


STATE_LABEL = {"compliant": "Compliant", "expiring": "Expiring", "in_grace": "In grace", "non_compliant": "Non-compliant",
               "pending": "Pending"}


async def chart_compliance_status(p: Principal, f: F):
    st = await _compliance_states(p, f)
    order = ["compliant", "expiring", "in_grace", "non_compliant"]
    keys = order + sorted(k for k in st if k not in order)
    return series("state", [("value", "Employees")],
                  [{"state": STATE_LABEL.get(k, str(k).replace("_", " ").title()), "value": st.get(k, 0)} for k in keys])


async def table_ot_budget(p: Principal, f: F):
    names = await _dept_names()
    budget_per_head = (await policy.value("reports.dashboard")).get("ot_budget_hours_per_head", 10)
    m = f.months12[-1]
    ot = await dash._agg("attendance", ["department_id"], ["ot_hours"], {**f.org, "date_from": m.start, "date_to": m.until}, p)
    hc = {r["department_id"]: r["headcount"] for r in
          await dash._agg("workforce", ["department_id"], ["headcount"], f.org, p, dash.ACTIVE_FILTER)}
    rows = []
    for r in ot:
        budget = hc.get(r["department_id"], 0) * budget_per_head
        hours = round(r["ot_hours"] or 0, 1)
        over = pct(hours - budget, budget)
        if over is not None and over > 0:
            rows.append({"department": names.get(r["department_id"], "—"), "hours": hours, "budget": budget, "over_pct": over})
    rows.sort(key=lambda x: -x["over_pct"])
    return table([c("department", "Department"), c("hours", "OT hours", "number", "right"),
                  c("budget", "Budget", "number", "right"), c("over_pct", "Over budget", "percent", "right")],
                 rows[:6], "/reports/attendance.overtime")


# ---- HR --------------------------------------------------------------------------------------------------------
async def kpi_joiners(p: Principal, f: F):
    m = catalog.movement_summary(await catalog._workforce_rows(f.org, p), f.lo, f.hi)
    return kpi(m["joiners"], "number", good="up", hint=f"{f.lo} → {f.hi}")


async def kpi_leavers(p: Principal, f: F):
    rows = await catalog._workforce_rows(f.org, p)
    m = catalog.movement_summary(rows, f.lo, f.hi)
    return kpi(m["leavers"], "number", good="down",
               hint=f"{sum(1 for r in rows if r.get('lifecycle_state') == 'on_notice')} currently on notice")


async def kpi_pending_approvals(p: Principal, f: F):
    wf = await db.workflow_instances.count_documents({"status": "pending", "pending_approver_ids": p.user_id})
    verif = 0
    if p.has("compliance.view"):
        rows = await dash._agg("credentials", [], ["credentials"], f.org, p,
                               [{"field": "verification_status", "op": "eq", "value": "pending"}])
        verif = rows[0]["credentials"] if rows else 0
    return kpi(wf + verif, "number", hint=f"{wf} workflow approval(s) · {verif} verification(s)")


async def kpi_cred_expiring(p: Principal, f: F):
    w = await _cred_windows(p, f)
    return kpi(w["expiring_30"], "number", good="down",
               hint=f"{w['expiring_60']} in 60d · {w['expiring_90']} in 90d · {w['expired']} expired")


async def chart_joiners_leavers(p: Principal, f: F):
    rows = await catalog._workforce_rows(f.org, p)
    out = []
    for m in f.months6:
        s = catalog.movement_summary(rows, m.start, m.until)
        out.append({"month": m.label, "joiners": s["joiners"], "leavers": s["leavers"]})
    return series("month", [("joiners", "Joiners"), ("leavers", "Leavers")], out)


async def chart_leave_trend(p: Principal, f: F):
    rows = await dash._agg("leave_requests", ["month", "leave_type_code"], ["days"],
                           {**f.org, "date_from": f.months6[0].start, "date_to": f.months6[-1].end}, p,
                           [{"field": "status", "op": "eq", "value": "approved"}])
    types = sorted({r["leave_type_code"] for r in rows if r.get("leave_type_code")})
    names = {t["code"]: t.get("name") or t["code"] for t in await db.leave_types.find({"code": {"$in": types}}).to_list(None)}
    by = {(r["month"], r["leave_type_code"]): r["days"] for r in rows}
    out = [{"month": m.label, **{t: by.get((m.key, t), 0) for t in types}} for m in f.months6]
    return series("month", [(t, names.get(t, t)) for t in types], out)


async def chart_recruitment_pipeline(p: Principal, f: F):
    rows = await dash._agg("applications", ["stage"], ["applications"], f.org, p,
                           [{"field": "status", "op": "eq", "value": "active"}])
    from app.modules.recruitment.common import STAGES
    order = {s: i for i, s in enumerate(STAGES)}
    rows.sort(key=lambda r: order.get(r["stage"], 99))
    return series("stage", [("count", "Candidates")],
                  [{"stage": str(r["stage"]).replace("_", " ").title(), "count": r["applications"]} for r in rows])


async def chart_headcount_by_dept(p: Principal, f: F):
    names = await _dept_names()
    rows = await dash._agg("workforce", ["department_id"], ["headcount"], f.org, p, dash.ACTIVE_FILTER)
    rows.sort(key=lambda r: -r["headcount"])
    return series("department", [("count", "Headcount")],
                  [{"department": names.get(r["department_id"], "—"), "count": r["headcount"]} for r in rows])


async def table_expiring_credentials(p: Principal, f: F):
    end = (dt.date.fromisoformat(f.today) + dt.timedelta(days=90)).isoformat()
    rows = await dash._detail("credentials", ["employee_name", "credential_name", "expiry_date", "days_to_expiry", "status"],
                              f.org, p, [{"field": "expiry_date", "op": "lte", "value": end},
                                         {"field": "expiry_date", "op": "exists", "value": True},
                                         {"field": "lifecycle_state", "op": "in", "value": sem.ACTIVE_STATES}],
                              sort=["expiry_date"], limit=6)
    out = [{"employee": r.get("employee_name"), "credential": r.get("credential_name"), "expiry": r.get("expiry_date"),
            "status": "expired" if (r.get("days_to_expiry") or 0) < 0 else (r.get("status") or "expiring")} for r in rows]
    return table([c("employee", "Employee"), c("credential", "Credential"), c("expiry", "Valid through", "date"),
                  c("status", "Status", "status")], out, "/compliance/credentials?expiring_within=90")


# ---- payroll ----------------------------------------------------------------------------------------------------
async def kpi_payroll_cost(p: Principal, f: F):
    period = await _latest_pay_period(p, f)
    rows = await _pay(p, f, [period]) if period else []
    if not rows:
        return kpi("0.00", "money", hint="No payroll run in this period yet")
    r = rows[0]
    return kpi(str(r["cost"]), "money", hint=f"{period} · {r['headcount']} employees"
               + (" · provisional (run not locked)" if r["provisional"] else ""))


async def kpi_variance(p: Principal, f: F):
    period = await _latest_pay_period(p, f)
    if not period:
        return kpi(None, "percent", hint="No payroll run in this period yet")
    got = {r["period"]: r for r in await _pay(p, f, [period, _prev(period)])}
    cur, prev = got.get(period, {}).get("cost", ZERO), got.get(_prev(period), {}).get("cost", ZERO)
    return kpi(pct(cur - prev, prev, 2), "percent", good="down",
               hint=f"Last cycle {prev}" if prev else "No previous cycle to compare")


async def kpi_statutory(p: Principal, f: F):
    period = await _latest_pay_period(p, f)
    codes = (await _metrics()).get("statutory_component_codes") or []
    rows = await _pay_lines(p, f, [period], codes) if period else []
    return kpi(str(sum((r["amount"] for r in rows), ZERO)), "money", hint=f"{period or '—'} · PF + ESI + PT + TDS + LWF")


async def kpi_reimbursements(p: Principal, f: F):
    if not p.has_any("reimbursement.pay", "reimbursement.approve"):
        raise Forbidden("Requires reimbursement approve / pay rights", code="FORBIDDEN")
    tile = (await dash.t_pending_reimbursements(p, dash.P(f.latest_period, None, None, None)))[0]
    amount = sum((dec(v["amount"]) for v in tile["by_status"].values()), ZERO)
    return kpi(tile["value"], "number", hint=f"₹{amount} awaiting action" if tile["value"] else "Nothing pending")


async def chart_payroll_trend(p: Principal, f: F):
    got = {r["period"]: r for r in await _pay(p, f, [m.key for m in f.months12])}
    return series("month", [("gross", "Gross payroll")],
                  [{"month": m.label, "gross": float(got[m.key]["gross"]) if m.key in got else 0} for m in f.months12], "money")


async def chart_statutory(p: Principal, f: F):
    period = await _latest_pay_period(p, f)
    codes = (await _metrics()).get("statutory_component_codes") or []
    rows = await _pay_lines(p, f, [period], codes, by="component") if period else []
    return series("head", [("amount", "Amount")],
                  [{"head": r["key"], "amount": float(r["amount"])} for r in sorted(rows, key=lambda x: x["key"])], "money")


async def table_variance(p: Principal, f: F):
    period = await _latest_pay_period(p, f)
    names = await _dept_names()
    rows = await _pay(p, f, [period, _prev(period)], by_dept=True) if period else []
    by: dict[str, dict] = {}
    for r in rows:
        by.setdefault(r["department_id"], {})[r["period"]] = r["cost"]
    out = [{"department": names.get(d, "—"), "last": str(v.get(_prev(period), ZERO)), "current": str(v.get(period, ZERO)),
            "variance": pct(v.get(period, ZERO) - v.get(_prev(period), ZERO), v.get(_prev(period), ZERO), 2)}
           for d, v in by.items()]
    out.sort(key=lambda x: x["department"] or "")
    return table([c("department", "Department"), c("last", "Last cycle", "money", "right"),
                  c("current", "This cycle", "money", "right"), c("variance", "Variance", "percent", "right")],
                 out, "/reports/payroll.variance")


# ---- department head ---------------------------------------------------------------------------------------------
async def _today_status(p: Principal, f: F) -> tuple[dict, int]:
    today = {**f.org, "date_from": f.today, "date_to": f.today}
    counts = {r["status"]: r["records"] for r in await dash._agg("attendance", ["status"], ["records"], today, p)}
    rostered = 0
    if p.has("roster.view"):
        rr = await dash._agg("roster", [], ["assignments"], today, p)
        rostered = (rr[0]["assignments"] if rr else 0) or 0
    return counts, rostered


async def kpi_present(p: Principal, f: F):
    counts, rostered = await _today_status(p, f)
    present = sum(counts.get(s, 0) for s in dash.PRESENT)
    return kpi(present, "number", hint=f"of {rostered} rostered today")


async def kpi_absent(p: Principal, f: F):
    counts, _ = await _today_status(p, f)
    return kpi(counts.get("absent", 0), "number", good="down", hint="Unplanned — no punch, no leave")


async def kpi_on_leave(p: Principal, f: F):
    counts, _ = await _today_status(p, f)
    return kpi(counts.get("on_leave", 0), "number", hint="Approved leave")


async def _coverage(p: Principal, f: F) -> list[dict]:
    res = await catalog.coverage_gaps({}, {**f.org, "date_from": f.today, "date_to": f.today, "include_ok": "true"}, p,
                                      sem.Ctx(p))
    by: dict[str, dict] = {}
    for r in res["rows"]:
        x = by.setdefault(r["shift_code"], {"shift": r["shift_code"], "required": 0, "rostered": 0})
        x["required"] += r["required"] or 0
        x["rostered"] += r["assigned"] or 0
    return sorted(by.values(), key=lambda x: x["shift"])


async def kpi_coverage(p: Principal, f: F):
    rows = await _coverage(p, f)
    req = sum(r["required"] for r in rows)
    got = sum(min(r["rostered"], r["required"]) for r in rows)
    return kpi(pct(got, req, 0), "percent", good="up",
               hint=f"{sum(1 for r in rows if r['rostered'] < r['required'])} shift(s) under minimum")


async def chart_coverage(p: Principal, f: F):
    return series("shift", [("required", "Required"), ("rostered", "Rostered")], await _coverage(p, f))


async def chart_dept_overtime(p: Principal, f: F):
    rows = await dash._agg("attendance", ["month"], ["ot_hours"],
                           {**f.org, "date_from": f.months6[0].start, "date_to": f.today}, p)
    got = {r["month"]: r["ot_hours"] for r in rows}
    return series("month", [("hours", "OT hours")],
                  [{"month": m.label, "hours": round(got.get(m.key) or 0, 1)} for m in f.months6], "hours")


async def table_live_status(p: Principal, f: F):
    today = {**f.org, "date_from": f.today, "date_to": f.today}
    att = {r["employee_id"]: r for r in await dash._detail(
        "attendance", ["employee_id", "employee_name", "shift_code", "status", "first_in"], today, p, limit=200)}
    rows: dict[str, dict] = {}
    if p.has("roster.view"):
        for r in await dash._detail("roster", ["employee_id", "employee_name", "shift_code"], today, p,
                                    [{"field": "type", "op": "eq", "value": "shift"},
                                     {"field": "status", "op": "eq", "value": "assigned"}], limit=200):
            rows[r["employee_id"]] = {"employee": r.get("employee_name"), "shift": r.get("shift_code") or "—",
                                      "status": "not_yet_in", "in": "—"}
    for eid, a in att.items():
        first = a.get("first_in")
        rows[eid] = {"employee": a.get("employee_name"), "shift": a.get("shift_code") or rows.get(eid, {}).get("shift", "—"),
                     "status": a.get("status") or "not_marked",
                     "in": first.astimezone(dt.timezone.utc).isoformat()[11:16] + " UTC" if isinstance(first, dt.datetime) else "—"}
    out = sorted(rows.values(), key=lambda x: x["employee"] or "")[:12]
    return table([c("employee", "Employee"), c("shift", "Shift"), c("status", "Status", "status"), c("in", "In")],
                 out, "/attendance")


async def table_team_leave(p: Principal, f: F):
    end = (dt.date.fromisoformat(f.today) + dt.timedelta(days=13)).isoformat()
    rows = await dash._detail("leave_requests", ["employee_name", "leave_type_code", "from_date", "to_date", "days"], f.org, p,
                              [{"field": "status", "op": "eq", "value": "approved"},
                               {"field": "from_date", "op": "lte", "value": end},
                               {"field": "to_date", "op": "gte", "value": f.today}], sort=["from_date"], limit=8)
    names = {t["code"]: t.get("name") or t["code"] for t in await db.leave_types.find({}, {"code": 1, "name": 1}).to_list(None)}
    out = [{"employee": r.get("employee_name"), "type": names.get(r.get("leave_type_code"), r.get("leave_type_code")),
            "from": r.get("from_date"), "to": r.get("to_date"), "days": r.get("days")} for r in rows]
    return table([c("employee", "Employee"), c("type", "Type"), c("from", "From", "date"), c("to", "To", "date"),
                  c("days", "Days", "number", "right")], out, "/leave")


# ---- employee (self) -----------------------------------------------------------------------------------------------
def _me(p: Principal) -> str:
    if not p.employee_id:
        raise Forbidden("No employee profile linked to this login", code="FORBIDDEN")
    return p.employee_id


async def card_today(p: Principal, f: F):
    me = _me(p)
    emp = await db.employees.find_one({"_id": me}, {"employment": 1})
    a = await db.roster_assignments.find_one({"employee_id": me, "date": f.today, "type": "shift",
                                              "status": {"$in": ["assigned", "published"]}})
    att = await db.attendance_daily.find_one({"employee_id": me, "work_date": f.today})
    leave = await db.leave_requests.find_one({"employee_id": me, "status": "approved", "from_date": {"$lte": f.today},
                                              "to_date": {"$gte": f.today}}, {"_id": 1})
    block = await db.fitness_blocks.find_one({"employee_id": me, "status": "active"}, {"reason": 1})
    shift = None
    if a and not leave:
        info = (await _shift_info([a.get("shift_id")])).get(a.get("shift_id")) or {"name": a.get("shift_code"), "start": "", "end": ""}
        dept = await db.departments.find_one({"_id": a.get("department_id")}, {"name": 1})
        fac = await db.facilities.find_one({"_id": a.get("facility_id") or (emp or {}).get("employment", {}).get("facility_id")},
                                           {"name": 1})
        shift = {**info, "department": (dept or {}).get("name", ""), "location": (fac or {}).get("name", "")}
    if leave:
        punch = {"status": "on_leave"}
    elif att and att.get("last_out"):
        punch = {"status": "checked_out", "in_at": svc.plain(att.get("first_in")), "out_at": svc.plain(att.get("last_out"))}
    elif att and att.get("first_in"):
        punch = {"status": "checked_in", "in_at": svc.plain(att.get("first_in"))}
    elif not a:
        punch = {"status": "weekly_off"}  # no shift rostered today
    else:
        punch = {"status": "not_yet_in"}
    return {"shift": shift, "punch": punch, "blocked": (block or {}).get("reason")}


async def card_leave_balance(p: Principal, f: F):
    me = _me(p)
    year = f.today[:4]
    bals = await db.leave_balances.find({"employee_id": me}).to_list(None)
    types = {t["code"]: t for t in await db.leave_types.find({}, {"code": 1, "name": 1}).to_list(None)}
    used = {r["_id"]: float(dec(r["days"])) for r in await (await db.leave_requests.aggregate([
        {"$match": {"employee_id": me, "status": "approved", "from_date": {"$gte": f"{year}-01-01"}}},
        {"$group": {"_id": "$leave_type_code", "days": {"$sum": {"$toDecimal": {"$ifNull": ["$days", 0]}}}}}])).to_list(None)}
    out = []
    for b in sorted(bals, key=lambda x: x.get("type_code") or ""):
        avail = float(dec(b.get("balance")))
        total = avail + used.get(b.get("type_code"), 0.0)
        if total <= 0 and avail <= 0:
            continue
        out.append({"type": (types.get(b.get("type_code")) or {}).get("name") or b.get("type_code"), "available": avail,
                    "total": max(total, avail)})
    return {"balances": out}


async def card_next_shifts(p: Principal, f: F):
    me = _me(p)
    end = (dt.date.fromisoformat(f.today) + dt.timedelta(days=14)).isoformat()
    rows = await db.roster_assignments.find({"employee_id": me, "type": "shift", "status": {"$in": ["assigned", "published"]},
                                             "date": {"$gt": f.today, "$lte": end}}).sort("date", 1).to_list(5)
    info = await _shift_info([r.get("shift_id") for r in rows])
    names = await _dept_names()
    return {"shifts": [{"date": r["date"], **(info.get(r.get("shift_id")) or {"name": r.get("shift_code"), "start": "", "end": ""}),
                        "department": names.get(r.get("department_id"), "")} for r in rows]}


async def card_payslip(p: Principal, _f: F):
    me = _me(p)
    if not p.has("payslip.view"):
        raise Forbidden("payslip.view required", code="FORBIDDEN")
    slip = await db.payslips.find_one({"employee_id": me, "status": "published"}, sort=[("period", -1), ("published_at", -1)])
    if not slip:
        raise NotFound("No payslip has been published for you yet", code="NOT_FOUND")
    label = dt.date.fromisoformat(f"{slip['period']}-01").strftime("%b %Y")
    paid = slip.get("published_at")
    return {"period": label, "net_pay": str(dec(slip.get("net"))), "gross": str(dec(slip.get("gross"))),
            "paid_on": paid.date().isoformat() if isinstance(paid, dt.datetime) else sem.period_bounds(slip["period"])[1]}


async def card_credentials(p: Principal, f: F):
    me = _me(p)
    today = dt.date.fromisoformat(f.today)
    soon = (today + dt.timedelta(days=90)).isoformat()
    items = []
    for x in await db.employee_credentials.find({"employee_id": me, "superseded": {"$ne": True},
                                                 "status": {"$ne": "rejected"}}).to_list(None):
        exp = x.get("expiry_date")
        days = (dt.date.fromisoformat(exp) - today).days if exp else None
        pending = x.get("verification_status") == "pending"
        if not pending and (not exp or exp > soon):
            continue
        status = "captured" if pending else ("expired" if days is not None and days < 0 and x.get("status") != "restricted"
                                             else x.get("status") or "expiring")
        items.append({"id": x["_id"], "label": x.get("name") or x.get("type"), "expiry_date": exp, "days": days, "status": status})
    items.sort(key=lambda i: i["days"] if i["days"] is not None else 9999)
    return {"items": items}


async def card_requests(p: Principal, _f: F):
    me = _me(p)
    items: list[dict] = []
    sigs = await db.signature_requests.find({"state": {"$in": ["sent", "viewed"]},
                                             "signers": {"$elemMatch": {"user_id": p.user_id, "status": "pending"}}}).to_list(20)
    titles = {d["_id"]: d.get("title") for d in await db.documents.find(
        {"_id": {"$in": [s.get("document_id") for s in sigs]}}, {"title": 1}).to_list(None)}
    for s in sigs:
        items.append({"id": s["_id"], "title": titles.get(s.get("document_id")) or "Document to sign", "kind": "signature",
                      "status": "awaiting you", "created_at": svc.plain(s.get("created_at")), "link": "/me/sign"})
    acks = await db.acknowledgements.find({"employee_id": me, "status": "pending"}).to_list(20)
    camps = {c_["_id"]: c_.get("title") for c_ in await db.ack_campaigns.find(
        {"_id": {"$in": [a.get("campaign_id") for a in acks]}}, {"title": 1}).to_list(None)}
    for a in acks:
        items.append({"id": a["_id"], "title": camps.get(a.get("campaign_id")) or "Policy acknowledgement",
                      "kind": "acknowledgement", "status": "awaiting you", "created_at": svc.plain(a.get("created_at")),
                      "link": "/me/sign"})
    for w in await db.workflow_instances.find({"status": "pending", "requester_employee_id": me}).sort("created_at", -1).to_list(20):
        items.append({"id": w["_id"], "title": w.get("summary") or w.get("key"), "kind": str(w.get("key", "")).split(".")[0].replace("_", " "),
                      "status": "pending", "created_at": svc.plain(w.get("created_at")), "link": "/me/requests"})
    for x in await db.employee_credentials.find({"employee_id": me, "verification_status": "pending",
                                                 "superseded": {"$ne": True}}).to_list(20):
        items.append({"id": x["_id"], "title": f"{x.get('name') or x.get('type')} — verification", "kind": "credential",
                      "status": "pending", "created_at": svc.plain(x.get("created_at")), "link": "/me/credentials"})
    return {"items": items}


Widget = Callable[[Principal, F], Awaitable[Any]]
WIDGETS: dict[str, Widget] = {fn.__name__: fn for fn in (
    kpi_headcount, kpi_attrition, kpi_overtime_cost, kpi_absenteeism, kpi_compliance, chart_headcount_trend,
    chart_payroll_by_dept, chart_overtime_trend, chart_absenteeism_by_dept, chart_compliance_status, table_ot_budget,
    kpi_joiners, kpi_leavers, kpi_pending_approvals, kpi_cred_expiring, chart_joiners_leavers, chart_leave_trend,
    chart_recruitment_pipeline, chart_headcount_by_dept, table_expiring_credentials,
    kpi_payroll_cost, kpi_variance, kpi_statutory, kpi_reimbursements, chart_payroll_trend, chart_statutory,
    table_variance, kpi_present, kpi_absent, kpi_on_leave, kpi_coverage, chart_coverage, chart_dept_overtime,
    table_live_status, table_team_leave, card_today, card_leave_balance, card_next_shifts, card_payslip,
    card_credentials, card_requests)}
WIDGETS["chart_cost_by_dept"] = chart_payroll_by_dept


# ---- dashboard access, layout, prefs ----------------------------------------------------------------------------
def resolve_role(role: str, p: Principal) -> str:
    role = ALIASES.get(role, role)
    tpl = dash.ROLES.get(role)
    if not tpl or role not in LAYOUTS:
        raise NotFound(f"Unknown dashboard '{role}'", code="NOT_FOUND")
    if not (p.is_super or tpl["gate"](p)):
        raise Forbidden(f"The {tpl['name']} dashboard is not available for your role", code="FORBIDDEN")
    return role


def _scope_label(p: Principal, role: str) -> str:
    if role == "employee":
        return "Your own records"
    scope = p.scope_of("employee.view") or "self"
    return {"all": "All facilities", "facility": "Your facility", "department": "Your department",
            "team": "Your team", "self": "Your own records"}.get(scope, scope)


async def layout(role: str, p: Principal) -> dict:
    role = resolve_role(role, p)
    tpl = LAYOUTS[role]
    pref = await db.dashboard_prefs.find_one({"user_id": p.user_id, "dashboard": role}) or {}
    locked = p.department_id if role == "department_head" and p.scope_of("employee.view") in ("department", "team") else None
    default_period = pref.get("default_period") or (await policy.value("reports.dashboard")).get("default_period", "last_6_months")
    return {"id": role, "name": tpl["name"], "description": tpl["description"], "widgets": tpl["widgets"],
            "hidden": pref.get("hidden") or [], "default_period": default_period, "locked_department": locked,
            "scope_label": _scope_label(p, role)}


async def save_prefs(role: str, body: dict, p: Principal) -> dict:
    role = resolve_role(role, p)
    tpl = LAYOUTS[role]
    ids = {w["id"] for w in tpl["widgets"]}
    mandatory = {w["id"] for w in tpl["widgets"] if w["mandatory"]}
    hidden = [h for h in dict.fromkeys(body.get("hidden") or []) if h in ids and h not in mandatory]
    period = body.get("default_period")
    if period is not None and period not in PERIODS:
        raise ValidationFailed(f"default_period must be one of {PERIODS}", code="VALIDATION_ERROR")
    sets: dict = {"hidden": hidden, "updated_at": utcnow()}
    if period:
        sets["default_period"] = period
    await db.dashboard_prefs.update_one({"user_id": p.user_id, "dashboard": role}, {"$set": sets}, upsert=True)
    return await layout(role, p)


async def widget_data(role: str, wid: str, p: Principal, *, period: str | None, facility_id: str | None,
                      department_id: str | None) -> dict:
    role = resolve_role(role, p)
    if wid not in {w["id"] for w in LAYOUTS[role]["widgets"]} or wid not in WIDGETS:
        raise NotFound(f"Unknown widget '{wid}' on the {role} dashboard", code="NOT_FOUND")
    if role == "department_head" and p.scope_of("employee.view") in ("department", "team"):
        department_id = p.department_id  # department heads are pinned to their department
    f = F(period, facility_id, department_id)
    data = await WIDGETS[wid](p, f)
    return {"widget_id": wid, "as_of": utcnow().isoformat(), "scope_label": _scope_label(p, role), "data": svc.plain(data)}
