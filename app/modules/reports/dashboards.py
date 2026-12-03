"""Role dashboards: KPI tiles + series, all computed through the semantic layer (same RLS as reports).

A tile whose source permission the caller lacks is listed under `unavailable` — it is never computed with a wider
scope.  Templates only choose WHICH tiles to show; the data is always the caller's own scope."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Awaitable, Callable

from app.core.database import db
from app.core.errors import Forbidden, NotFound, ValidationFailed
from app.core.rbac import Principal
from app.core.utils import today_local, utcnow
from app.modules.reports import catalog
from app.modules.reports import semantic as sem
from app.modules.reports import service as svc
from app.shared import policy

ACTIVE_FILTER = [{"field": "lifecycle_state", "op": "in", "value": sem.ACTIVE_STATES}]
PRESENT = ("present", "late", "early_out", "half_day")
ZERO = Decimal("0")


class P:
    """Dashboard parameters."""

    def __init__(self, period: str, facility_id: str | None, department_id: str | None, employment_type: str | None):
        self.period = period
        self.lo, self.hi = sem.period_bounds(period)
        self.org = {k: v for k, v in (("facility_id", facility_id), ("department_id", department_id),
                                      ("employment_type", employment_type)) if v}
        self.today = today_local().isoformat()

    @property
    def with_period(self) -> dict:
        return {**self.org, "period": self.period}


async def _agg(dataset, dims, measures, params, p, filters=None, pre=None) -> list[dict]:
    ds = sem.get_dataset(dataset)
    pf, pre2 = await sem.params_to_filters(ds, params, p)
    pre_all = {"$and": [x for x in (pre, pre2) if x]} if (pre and pre2) else (pre or pre2)
    spec = sem.validate_spec({"dataset": dataset, "dimensions": dims, "measures": measures,
                              "filters": (filters or []) + pf})
    return (await sem.execute(spec, p, pre_match=pre_all))["rows"]


async def _detail(dataset, columns, params, p, filters=None, sort=None, limit=None, pre=None) -> list[dict]:
    ds = sem.get_dataset(dataset)
    pf, pre2 = await sem.params_to_filters(ds, params, p)
    pre_all = {"$and": [x for x in (pre, pre2) if x]} if (pre and pre2) else (pre or pre2)
    spec = sem.validate_spec({"dataset": dataset, "columns": columns, "filters": (filters or []) + pf,
                              "sort": sort or [], "limit": limit})
    return (await sem.execute(spec, p, pre_match=pre_all))["rows"]


def kpi(key, label, value, *, unit=None, extra=None, source=None) -> dict:
    return {"key": key, "type": "kpi", "label": label, "value": value, "unit": unit, **(extra or {}), "source": source}


def chart(key, label, series, *, x, y, source=None, viz="bar") -> dict:
    return {"key": key, "type": "chart", "viz": viz, "label": label, "x": x, "y": y, "series": series, "source": source}


def table(key, label, rows, columns, source=None) -> dict:
    return {"key": key, "type": "table", "label": label, "columns": columns, "rows": rows, "source": source}


# ---- tiles ------------------------------------------------------------------------------------------------
async def t_headcount(p: Principal, q: P) -> list[dict]:
    rows = await _agg("workforce", ["department_id"], ["headcount"], q.org, p, ACTIVE_FILTER)
    total = sum(r["headcount"] for r in rows)
    return [kpi("headcount", "Headcount", total, source="workforce"),
            chart("headcount_by_department", "Headcount by department", rows, x="department_id", y="headcount",
                  source="workforce")]


async def t_movement(p: Principal, q: P) -> list[dict]:
    rows = await catalog._workforce_rows(q.org, p)
    m = catalog.movement_summary(rows, q.lo, q.hi)
    return [kpi("joiners", "Joiners", m["joiners"], source="workforce"),
            kpi("leavers", "Leavers", m["leavers"], source="workforce"),
            kpi("attrition", "Attrition %", m["attrition_pct"], unit="%",
                extra={"opening": m["opening"], "closing": m["closing"]}, source="workforce")]


async def t_absenteeism(p: Principal, q: P) -> list[dict]:
    rows = await _agg("attendance", [], ["absent_days", "scheduled_days"], q.with_period, p)
    r = rows[0] if rows else {"absent_days": 0, "scheduled_days": 0}
    trend = await _agg("attendance", ["work_date"], ["absent_days", "scheduled_days"], q.with_period, p)
    for t in trend:
        t["absenteeism_pct"] = catalog.pct(t["absent_days"], t["scheduled_days"])
    return [kpi("absenteeism", "Absenteeism %", catalog.pct(r["absent_days"], r["scheduled_days"]), unit="%",
                extra={"absent_days": r["absent_days"], "scheduled_days": r["scheduled_days"]}, source="attendance"),
            chart("absenteeism_trend", "Absenteeism trend", trend, x="work_date", y="absenteeism_pct", viz="line",
                  source="attendance")]


async def t_overtime_hours(p: Principal, q: P) -> list[dict]:
    rows = await _agg("attendance", ["department_id"], ["ot_hours"], q.with_period, p)
    total = round(sum(r["ot_hours"] or 0 for r in rows), 2)
    return [kpi("overtime_hours", "Overtime hours", total, unit="h", source="attendance"),
            chart("overtime_by_department", "Overtime hours by department", rows, x="department_id", y="ot_hours",
                  source="attendance")]


async def t_overtime_cost(p: Principal, q: P) -> list[dict]:
    codes = (await policy.value("reports.metrics")).get("overtime_component_codes") or ["OT"]
    rows = await _agg("payroll_lines", ["department_id"], ["amount"], q.with_period, p,
                      [{"field": "component_code", "op": "in", "value": codes}])
    total = sum((r["amount"] or ZERO for r in rows), ZERO)
    return [kpi("overtime_cost", "Overtime cost", total, unit="INR", source="payroll"),
            chart("overtime_cost_by_department", "Overtime cost by department", rows, x="department_id", y="amount",
                  source="payroll")]


async def t_payroll_cost(p: Principal, q: P) -> list[dict]:
    rows = await _agg("payroll", ["department_id"], ["headcount", "cost", "net"], q.with_period, p)
    prev = catalog._prev_period(q.period)
    prev_rows = await _agg("payroll", [], ["cost"], {**q.org, "period": prev}, p)
    total = sum((r["cost"] or ZERO for r in rows), ZERO)
    prev_total = (prev_rows[0]["cost"] if prev_rows else None) or ZERO
    return [kpi("payroll_cost", "Payroll cost", total, unit="INR",
                extra={"previous": prev_total, "variance": total - prev_total,
                       "variance_pct": catalog.pct(total - prev_total, prev_total)}, source="payroll"),
            chart("payroll_cost_by_department", "Payroll cost by department", rows, x="department_id", y="cost",
                  source="payroll")]


async def t_statutory(p: Principal, q: P) -> list[dict]:
    codes = (await policy.value("reports.metrics")).get("statutory_component_codes") or []
    rows = await _agg("payroll_lines", ["component_code"], ["amount"], q.with_period, p,
                      [{"field": "component_code", "op": "in", "value": codes}])
    return [table("statutory_liabilities", "Statutory liabilities", rows,
                  [{"key": "component_code", "label": "Component"}, {"key": "amount", "label": "Amount", "kind": "money"}],
                  source="payroll")]


async def t_pending_reimbursements(p: Principal, _q: P) -> list[dict]:
    perm = "reimbursement.pay" if p.has("reimbursement.pay") else "reimbursement.approve"
    filt = {"$and": [p.filter(perm), {"status": {"$in": ["submitted", "approved"]}, "deleted": {"$ne": True}}]}
    rows = await (await db.reimbursement_claims.aggregate([{"$match": filt}, {"$group": {
        "_id": "$status", "n": {"$sum": 1}, "amount": {"$sum": {"$ifNull": ["$claimed_amount", 0]}}}}])).to_list(None)
    return [kpi("pending_reimbursements", "Pending reimbursements", sum(r["n"] for r in rows),
                extra={"by_status": {r["_id"]: {"count": r["n"], "amount": r["amount"]} for r in rows}},
                source="reimbursement")]


async def t_live_attendance(p: Principal, q: P) -> list[dict]:
    today = {**q.org, "date_from": q.today, "date_to": q.today}
    by_status = await _agg("attendance", ["status"], ["records"], today, p)
    counts = {r["status"]: r["records"] for r in by_status}
    present = sum(counts.get(s, 0) for s in PRESENT)
    absent = counts.get("absent", 0)
    required_rows = await _agg("roster", [], ["assignments", "gaps"], today, p)
    req = required_rows[0] if required_rows else {"assignments": 0, "gaps": 0}
    required = (req["assignments"] or 0) + (req["gaps"] or 0)
    return [kpi("live_present", "Present now", present, extra={"required": required, "absent": absent,
                                                               "on_leave": counts.get("on_leave", 0),
                                                               "fill_pct": catalog.pct(present, required)},
                source="attendance"),
            kpi("live_absent", "Absent today", absent, source="attendance")]


async def t_coverage_today(p: Principal, q: P) -> list[dict]:
    res = await catalog.coverage_gaps({}, {**q.org, "date_from": q.today, "date_to": q.today, "include_ok": "true"}, p,
                                      sem.Ctx(p))
    rows = res["rows"]
    return [kpi("coverage_gaps", "Open shift gaps today", sum(r["gap"] for r in rows), source="roster"),
            table("coverage_today", "Coverage vs required (today)", rows, res["columns"], source="roster")]


async def t_leave_calendar(p: Principal, q: P) -> list[dict]:
    end = (dt.date.fromisoformat(q.today) + dt.timedelta(days=14)).isoformat()
    rows = await _detail("leave_requests", ["employee_name", "department_id", "leave_type_code", "from_date", "to_date", "days"],
                         q.org, p, [{"field": "status", "op": "eq", "value": "approved"},
                                    {"field": "from_date", "op": "lte", "value": end},
                                    {"field": "to_date", "op": "gte", "value": q.today}], sort=["from_date"], limit=200)
    return [table("leave_calendar", "Approved leave (next 14 days)", rows,
                  [{"key": k, "label": k.replace("_", " ").title()} for k in
                   ("employee_name", "department_id", "leave_type_code", "from_date", "to_date", "days")], source="leave")]


async def t_leave_trend(p: Principal, q: P) -> list[dict]:
    start = dt.date.fromisoformat(q.lo)
    six = (start.replace(day=1) - dt.timedelta(days=150)).replace(day=1).isoformat()
    rows = await _agg("leave_requests", ["month"], ["days", "requests"], {**q.org, "date_from": six, "date_to": q.hi}, p,
                      [{"field": "status", "op": "eq", "value": "approved"}])
    return [chart("leave_trend", "Leave days by month", rows, x="month", y="days", viz="line", source="leave")]


async def t_credentials(p: Principal, q: P) -> list[dict]:
    rows = await _agg("credentials", [], ["expired", "expiring_30", "expiring_60", "expiring_90"], q.org, p,
                      [{"field": "lifecycle_state", "op": "in", "value": sem.ACTIVE_STATES}])
    r = rows[0] if rows else {"expired": 0, "expiring_30": 0, "expiring_60": 0, "expiring_90": 0}
    return [kpi("credential_expiries", "Credentials expiring (90 days)", r["expiring_90"],
                extra={"in_30": r["expiring_30"], "in_60": r["expiring_60"], "in_90": r["expiring_90"],
                       "expired": r["expired"]}, source="compliance")]


async def t_fitness(p: Principal, q: P) -> list[dict]:
    rows = await _agg("fitness_blocks", [], ["active"], q.org, p)
    return [kpi("fitness_blocks", "Active fitness-to-work blocks", rows[0]["active"] if rows else 0, source="compliance")]


async def t_compliance_status(p: Principal, q: P) -> list[dict]:
    rows = await _agg("compliance_status", ["state"], ["employees"], q.org, p)
    return [chart("compliance_status", "Compliance status", rows, x="state", y="employees", viz="donut",
                  source="compliance")]


async def t_recruitment(p: Principal, q: P) -> list[dict]:
    rows = await _agg("applications", ["stage"], ["applications"], q.org, p,
                      [{"field": "status", "op": "eq", "value": "active"}])
    from app.modules.recruitment.common import STAGES
    order = {s: i for i, s in enumerate(STAGES)}
    rows.sort(key=lambda r: order.get(r["stage"], 99))
    return [chart("recruitment_pipeline", "Recruitment pipeline", rows, x="stage", y="applications", viz="funnel",
                  source="recruitment"),
            kpi("open_applications", "Active applications", sum(r["applications"] for r in rows), source="recruitment")]


async def t_pending_approvals(p: Principal, _q: P) -> list[dict]:
    rows = await (await db.workflow_instances.aggregate([
        {"$match": {"status": "pending", "pending_approver_ids": p.user_id}},
        {"$group": {"_id": "$key", "n": {"$sum": 1}}}])).to_list(None)
    return [kpi("pending_approvals", "Pending my approval", sum(r["n"] for r in rows),
                extra={"by_type": {r["_id"]: r["n"] for r in rows}}, source="workflow")]


def _me(p: Principal) -> dict:
    if not p.employee_id:
        raise Forbidden("No employee profile linked to this login", code="FORBIDDEN")
    return {"employee_id": p.employee_id}


async def t_my_attendance(p: Principal, q: P) -> list[dict]:
    rows = await _agg("attendance", [], ["present_days", "absent_days", "late_count", "ot_hours", "lop_days", "records"],
                      {"period": q.period}, p, pre=_me(p))
    r = rows[0] if rows else {"present_days": 0, "absent_days": 0, "late_count": 0, "ot_hours": 0, "lop_days": 0, "records": 0}
    return [kpi("my_attendance", f"My attendance {q.period}", r["present_days"], unit="days", extra=r, source="attendance")]


async def t_my_leave(p: Principal, _q: P) -> list[dict]:
    rows = await _detail("leave_balances", ["type_code", "balance"], {}, p, sort=["type_code"], pre=_me(p))
    return [table("my_leave_balance", "My leave balance", rows,
                  [{"key": "type_code", "label": "Leave type"}, {"key": "balance", "label": "Balance", "kind": "num"}],
                  source="leave")]


async def t_my_payslip(p: Principal, _q: P) -> list[dict]:
    me = _me(p)
    if not p.has("payslip.view"):
        raise Forbidden("payslip.view required", code="FORBIDDEN")
    slip = await db.payslips.find_one({**me, "status": "published"}, sort=[("period", -1), ("published_at", -1)],
                                      projection={"period": 1, "net": 1, "gross": 1, "run_id": 1, "published_at": 1})
    return [kpi("latest_payslip", "Latest payslip", (slip or {}).get("net"), unit="INR",
                extra={"period": (slip or {}).get("period"), "gross": (slip or {}).get("gross"),
                       "payslip_id": (slip or {}).get("_id")}, source="payroll")]


async def t_next_shifts(p: Principal, q: P) -> list[dict]:
    rows = await _detail("roster", ["date", "shift_code", "status"], {"date_from": q.today}, p,
                         [{"field": "status", "op": "eq", "value": "assigned"}, {"field": "type", "op": "eq", "value": "shift"}],
                         sort=["date"], limit=7, pre=_me(p))
    return [table("next_shifts", "My next shifts", rows, [{"key": "date", "label": "Date"},
                                                          {"key": "shift_code", "label": "Shift"}], source="roster")]


Tile = Callable[[Principal, P], Awaitable[list[dict]]]
TILES: dict[str, tuple[Tile, tuple[str, ...]]] = {
    "headcount": (t_headcount, ("employee.view",)),
    "movement": (t_movement, ("employee.view",)),
    "absenteeism": (t_absenteeism, ("attendance.view",)),
    "overtime_hours": (t_overtime_hours, ("attendance.view",)),
    "overtime_cost": (t_overtime_cost, ("payroll.view",)),
    "payroll_cost": (t_payroll_cost, ("payroll.view",)),
    "statutory": (t_statutory, ("payroll.view",)),
    "pending_reimbursements": (t_pending_reimbursements, ("reimbursement.pay", "reimbursement.approve")),
    "live_attendance": (t_live_attendance, ("attendance.view",)),
    "coverage_today": (t_coverage_today, ("roster.view",)),
    "leave_calendar": (t_leave_calendar, ("leave.view",)),
    "leave_trend": (t_leave_trend, ("leave.view",)),
    "credentials": (t_credentials, ("compliance.view",)),
    "fitness": (t_fitness, ("compliance.view",)),
    "compliance_status": (t_compliance_status, ("compliance.view",)),
    "recruitment": (t_recruitment, ("candidate.view",)),
    "pending_approvals": (t_pending_approvals, ()),
    "my_attendance": (t_my_attendance, ("attendance.view",)),
    "my_leave": (t_my_leave, ("leave.view",)),
    "my_payslip": (t_my_payslip, ("payslip.view",)),
    "next_shifts": (t_next_shifts, ("roster.view",)),
}


def _wide(p: Principal, perm: str, scopes: tuple[str, ...]) -> bool:
    return p.scope_of(perm) in scopes


ROLES: dict[str, dict] = {
    "leadership": {"name": "Leadership", "tiles": ["headcount", "movement", "absenteeism", "overtime_hours", "overtime_cost",
                                                   "payroll_cost", "compliance_status", "credentials"],
                   "gate": lambda p: _wide(p, "employee.view", ("facility", "all"))},
    "hr": {"name": "HR operations", "tiles": ["headcount", "movement", "pending_approvals", "credentials", "fitness",
                                              "leave_trend", "leave_calendar", "recruitment", "absenteeism"],
           "gate": lambda p: _wide(p, "employee.view", ("facility", "all"))},
    "payroll": {"name": "Payroll / finance", "tiles": ["payroll_cost", "statutory", "overtime_cost",
                                                       "pending_reimbursements", "headcount"],
                "gate": lambda p: p.has("payroll.view")},
    "department_head": {"name": "Department", "tiles": ["live_attendance", "coverage_today", "overtime_hours",
                                                        "leave_calendar", "headcount", "absenteeism", "pending_approvals",
                                                        "credentials", "fitness"],
                        "gate": lambda p: _wide(p, "employee.view", ("department", "facility", "all"))},
    "employee": {"name": "My workspace", "tiles": ["my_attendance", "my_leave", "my_payslip", "next_shifts",
                                                   "pending_approvals"],
                 "gate": lambda p: bool(p.employee_id)},
}


def available_roles(p: Principal) -> list[dict]:
    return [{"role": k, "name": v["name"], "tiles": v["tiles"]} for k, v in ROLES.items() if p.is_super or v["gate"](p)]


async def build(role: str, p: Principal, *, period: str | None, facility_id: str | None, department_id: str | None,
                employment_type: str | None) -> dict:
    tpl = ROLES.get(role)
    if not tpl:
        raise NotFound(f"Unknown dashboard '{role}'; available: {list(ROLES)}", code="NOT_FOUND")
    if not (p.is_super or tpl["gate"](p)):
        raise Forbidden(f"The {tpl['name']} dashboard is not available for your role", code="FORBIDDEN")
    try:
        q = P(period or today_local().strftime("%Y-%m"), facility_id, department_id, employment_type)
    except ValidationFailed:
        raise
    tiles, unavailable = [], []
    for name in tpl["tiles"]:
        fn, perms = TILES[name]
        if perms and not p.has_any(*perms):
            unavailable.append({"tile": name, "reason": f"requires one of {list(perms)}"})
            continue
        try:
            tiles.extend(await fn(p, q))
        except Forbidden as exc:
            unavailable.append({"tile": name, "reason": exc.message})
    return {"role": role, "name": tpl["name"], "period": q.period, "filters": q.org, "generated_at": utcnow().isoformat(),
            "data_as_of": utcnow().isoformat(), "tiles": svc.plain(tiles), "unavailable": unavailable}
