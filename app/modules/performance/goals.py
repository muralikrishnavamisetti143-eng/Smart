"""GoalService — goals & KPIs per employee, department goals cascading to individuals, check-ins, KPI refresh."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, today_local, utcnow
from app.modules.core_hr.service import get_employee
from app.modules.performance.common import check_weights, dec, emp_ctx, ensure, ensure_unlocked, get_cycle, q2
from app.shared.audit import audit

router = APIRouter(prefix="/perf", tags=["Performance — Goals & KPIs"])

ACTIVE = {"$nin": ["withdrawn"]}


class KpiIn(BaseModel):
    source: Literal["manual", "attendance_pct", "training_completion"] = "manual"
    target_value: Decimal | None = None
    unit: str | None = None


class GoalIn(BaseModel):
    title: str
    description: str | None = None
    target: str | None = None
    weight: Decimal = Field(ge=0, le=100)
    kpi: KpiIn = KpiIn()
    due_date: dt.date | None = None
    aligned_to: str | None = None


class GoalCreate(GoalIn):
    cycle_id: str
    employee_id: str | None = None
    department_id: str | None = None  # department goal when employee_id is empty


class GoalBulk(BaseModel):
    cycle_id: str
    employee_id: str
    goals: list[GoalIn]


class GoalPatch(BaseModel):
    title: str | None = None
    description: str | None = None
    target: str | None = None
    weight: Decimal | None = Field(None, ge=0, le=100)
    kpi: KpiIn | None = None
    due_date: dt.date | None = None
    status: Literal["draft", "proposed", "agreed", "withdrawn"] | None = None


class Finalize(BaseModel):
    cycle_id: str
    employee_id: str


class Cascade(BaseModel):
    employee_ids: list[str] | None = None  # default: all participants in the department
    weight: Decimal = Field(ge=0, le=100)


class CheckIn(BaseModel):
    progress: Decimal = Field(ge=0, le=100)
    comment: str | None = None


def _kpi_doc(k: dict) -> dict:
    if k["source"] != "manual" and k.get("target_value") is None:
        raise BusinessRuleError("An automatic KPI needs target_value", code="VALIDATION_ERROR")
    return {**k, "actual": None, "missing": False, "refreshed_at": None}


async def _cycle_for_goals(cycle_id: str) -> dict:
    cycle = await get_cycle(cycle_id)
    ensure_unlocked(cycle)
    if cycle["status"] not in ("draft", "open"):
        raise BusinessRuleError("Goals can only be set while the cycle is draft/open", code="CYCLE_CLOSED")
    return cycle


async def _goal_access(p: Principal, emp: dict) -> str:
    """Returns the goal status a new goal gets: 'agreed' for managers/HR, 'proposed' for the employee."""
    ctx = emp_ctx(emp)
    if emp["_id"] == p.employee_id:
        return "proposed"
    ensure(p, "goal.set", {**ctx, "manager_id": emp.get("employment", {}).get("manager_id")}, allow_self=False, manager_ok=True)
    if not p.has("goal.set"):
        raise Forbidden("Missing permission: goal.set", code="FORBIDDEN")
    return "agreed"


def _goal_doc(g: dict, cycle_id: str, emp: dict | None, status: str, actor: str, department_id: str | None = None) -> dict:
    e = (emp or {}).get("employment", {})
    return stamp_new({"_id": new_id(), "cycle_id": cycle_id, "scope": "individual" if emp else "department",
                      "employee_id": emp["_id"] if emp else None,
                      "department_id": e.get("department_id") if emp else department_id,
                      "facility_id": e.get("facility_id"), "title": g["title"], "description": g.get("description"),
                      "target": g.get("target"), "weight": g["weight"], "kpi": _kpi_doc(g.get("kpi") or {"source": "manual"}),
                      "due_date": g["due_date"].isoformat() if g.get("due_date") else None, "aligned_to": g.get("aligned_to"),
                      "progress": Decimal(0), "checkins": [], "status": status, "fixed": False}, actor)


@router.post("/goals", status_code=201, summary="Add a goal (employee proposes own; manager/HR sets; or a department goal)")
async def create_goal(body: GoalCreate, request: Request, p: Principal = Depends(get_principal)):
    await _cycle_for_goals(body.cycle_id)
    data = body.model_dump(mode="python")
    if data.get("aligned_to"):
        await get_or_404(db.goals, data["aligned_to"], "Aligned goal")
    if body.employee_id:
        emp = await get_employee(body.employee_id)
        status = await _goal_access(p, emp)
        doc = _goal_doc(data, body.cycle_id, emp, status, p.user_id)
    else:
        if not body.department_id:
            raise BusinessRuleError("employee_id or department_id is required", code="VALIDATION_ERROR")
        dept = await get_or_404(db.departments, body.department_id, "Department")
        ensure(p, "goal.set", {"department_id": dept["_id"], "facility_id": dept.get("facility_id")}, allow_self=False)
        doc = _goal_doc(data, body.cycle_id, None, "agreed", p.user_id, department_id=dept["_id"])
        doc["facility_id"] = dept.get("facility_id")
    await db.goals.insert_one(doc)
    await audit_goal("perf.goal.create", doc, p, request)
    return out(doc)


async def audit_goal(action: str, doc: dict, p: Principal, request: Request | None, before=None) -> None:
    await audit(action, "goal", doc["_id"], actor_id=p.user_id, before=before, after=doc,
                ip=client_ip(request) if request else None)


@router.post("/goals/bulk", summary="Replace an employee's goal set for a cycle (weights must total 100)")
async def bulk_goals(body: GoalBulk, request: Request, p: Principal = Depends(get_principal)):
    await _cycle_for_goals(body.cycle_id)
    emp = await get_employee(body.employee_id)
    status = await _goal_access(p, emp)
    data = body.model_dump(mode="python")
    check_weights(data["goals"], "Goal")
    old = await db.goals.find({"cycle_id": body.cycle_id, "employee_id": body.employee_id, "status": ACTIVE}).to_list(None)
    docs = [_goal_doc(g, body.cycle_id, emp, status, p.user_id) for g in data["goals"]]
    await db.goals.update_many({"_id": {"$in": [g["_id"] for g in old]}},
                               {"$set": {"status": "withdrawn", "updated_at": utcnow(), "updated_by": p.user_id}})
    await db.goals.insert_many(docs)
    await audit("perf.goal.bulk", "employee", body.employee_id, actor_id=p.user_id,
                before=[g["_id"] for g in old], after=[{"id": d["_id"], "title": d["title"], "weight": d["weight"]} for d in docs],
                ip=client_ip(request))
    return outs(docs)


@router.post("/goals/finalize", summary="Agree an employee's goal set (weights must total 100)")
async def finalize_goals(body: Finalize, request: Request, p: Principal = Depends(get_principal)):
    await _cycle_for_goals(body.cycle_id)
    emp = await get_employee(body.employee_id)
    if await _goal_access(p, emp) != "agreed":
        raise Forbidden("Only the manager or HR can agree goals", code="FORBIDDEN")
    goals = await db.goals.find({"cycle_id": body.cycle_id, "employee_id": body.employee_id, "status": ACTIVE}).to_list(None)
    check_weights(goals, "Goal")
    await db.goals.update_many({"_id": {"$in": [g["_id"] for g in goals]}},
                               {"$set": {"status": "agreed", "updated_at": utcnow(), "updated_by": p.user_id}, "$inc": {"version": 1}})
    await audit("perf.goal.finalize", "employee", body.employee_id, actor_id=p.user_id,
                after={"cycle_id": body.cycle_id, "goals": [g["_id"] for g in goals]}, ip=client_ip(request))
    return outs(await db.goals.find({"_id": {"$in": [g["_id"] for g in goals]}}).to_list(None))


@router.get("/goals")
async def list_goals(cycle_id: str | None = None, employee_id: str | None = None, department_id: str | None = None,
                     scope: str | None = None, include_withdrawn: bool = False, p: Principal = Depends(get_principal)):
    if employee_id and employee_id == p.employee_id:
        filt: dict = {"employee_id": employee_id}
    else:
        if not p.has("goal.set") and not p.has("performance.view"):
            raise Forbidden("Missing permission: goal.set", code="FORBIDDEN")
        perm = "goal.set" if p.has("goal.set") else "performance.view"
        filt = p.filter(perm)
        if employee_id:
            filt["employee_id"] = employee_id
    if cycle_id:
        filt["cycle_id"] = cycle_id
    if department_id:
        filt["department_id"] = department_id
    if scope:
        filt["scope"] = scope
    if not include_withdrawn:
        filt["status"] = ACTIVE
    from app.modules.performance.views import decorate_goals
    return await decorate_goals(outs(await db.goals.find(filt).sort("created_at", 1).to_list(500)))


async def _editable_goal(goal_id: str, _p: Principal) -> tuple[dict, dict]:
    goal = await get_or_404(db.goals, goal_id, "Goal")
    cycle = await get_cycle(goal["cycle_id"])
    ensure_unlocked(cycle)
    if goal.get("fixed"):
        raise BusinessRuleError("Goal is fixed", code="CYCLE_LOCKED", status_code=409)
    return goal, cycle


@router.patch("/goals/{goal_id}")
async def patch_goal(goal_id: str, body: GoalPatch, request: Request, p: Principal = Depends(get_principal)):
    goal, _cycle = await _editable_goal(goal_id, p)
    changes = body.model_dump(mode="python", exclude_unset=True)
    if goal.get("employee_id"):
        emp = await get_employee(goal["employee_id"])
        role = await _goal_access(p, emp)
        # the employee may edit only their own proposals
        if role == "proposed" and (goal["status"] not in ("draft", "proposed") or changes.get("status") == "agreed"):
            raise Forbidden("Agreed goals can only be changed by the manager/HR", code="FORBIDDEN")
    else:
        ensure(p, "goal.set", goal, allow_self=False)
    if "kpi" in changes and changes["kpi"] is not None:
        changes["kpi"] = _kpi_doc(changes["kpi"])
    if changes.get("due_date"):
        changes["due_date"] = changes["due_date"].isoformat()
    res = await db.goals.find_one_and_update({"_id": goal_id, "version": goal.get("version", 1)},
                                             {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id},
                                              "$inc": {"version": 1}}, return_document=True)
    if not res:
        raise BusinessRuleError("Goal changed concurrently; reload", code="VERSION_CONFLICT", status_code=409)
    await audit_goal("perf.goal.update", res, p, request, before={k: goal.get(k) for k in changes})
    return out(res)


@router.post("/goals/{goal_id}/cascade", summary="Cascade a department goal to individuals")
async def cascade_goal(goal_id: str, body: Cascade, request: Request, p: Principal = Depends(require("goal.set"))):
    goal, _cycle = await _editable_goal(goal_id, p)
    if goal["scope"] != "department":
        raise BusinessRuleError("Only department goals can be cascaded", code="VALIDATION_ERROR")
    ensure(p, "goal.set", goal, allow_self=False)
    if body.employee_ids:
        emps = await db.employees.find({"_id": {"$in": body.employee_ids}}).to_list(None)
    else:
        emps = await db.employees.find({"employment.department_id": goal["department_id"],
                                        "lifecycle_state": {"$in": ["probation", "confirmed"]}}).to_list(None)
    created = []
    for emp in emps:
        if emp["_id"] == p.employee_id:
            continue
        if await db.goals.find_one({"aligned_to": goal_id, "employee_id": emp["_id"], "status": ACTIVE}):
            continue
        doc = _goal_doc({**goal, "weight": body.weight, "aligned_to": goal_id, "due_date": None,
                         "kpi": {k: goal["kpi"].get(k) for k in ("source", "target_value", "unit")}},
                        goal["cycle_id"], emp, "draft", p.user_id)
        doc["due_date"] = goal.get("due_date")
        created.append(doc)
    if created:
        await db.goals.insert_many(created)
    await audit("perf.goal.cascade", "goal", goal_id, actor_id=p.user_id, after={"created": [c["_id"] for c in created]},
                ip=client_ip(request))
    return outs(created)


@router.post("/goals/{goal_id}/checkins", status_code=201, summary="Mid-cycle check-in / progress update")
async def checkin(goal_id: str, body: CheckIn, request: Request, p: Principal = Depends(get_principal)):
    goal, _cycle = await _editable_goal(goal_id, p)
    if goal.get("employee_id") != p.employee_id:
        ensure(p, "goal.set", {**goal, "manager_id": (await get_employee(goal["employee_id"])).get("employment", {}).get("manager_id")
                               if goal.get("employee_id") else None}, allow_self=False, manager_ok=True)
    entry = {"id": new_id(), "progress": body.progress, "comment": body.comment, "by": p.user_id, "at": utcnow()}
    res = await db.goals.find_one_and_update({"_id": goal_id}, {"$push": {"checkins": entry},
                                                                "$set": {"progress": body.progress, "updated_at": utcnow()},
                                                                "$inc": {"version": 1}}, return_document=True)
    await audit_goal("perf.goal.checkin", res, p, request, before={"progress": goal.get("progress")})
    return out(res)


# ---- automatic KPIs ------------------------------------------------------------------------------
async def attendance_pct(employee_id: str, start: str, end: str) -> Decimal | None:
    rows = await db.attendance_daily.find({"employee_id": employee_id, "work_date": {"$gte": start, "$lte": end}},
                                          {"present_units": 1, "paid_leave_units": 1, "unpaid_leave_units": 1,
                                           "holiday": 1, "weekly_off": 1}).to_list(None)
    present, working = Decimal(0), Decimal(0)
    for r in rows:
        if r.get("holiday") or r.get("weekly_off"):
            continue
        day = Decimal(1) - dec(r.get("paid_leave_units") or 0)
        working += day
        present += dec(r.get("present_units") or 0)
    if working <= 0:
        return None
    return q2(min(present / working * 100, Decimal(100)))


async def training_completion_pct(employee_id: str) -> Decimal | None:
    recs = await db.training_records.find({"employee_id": employee_id, "mandatory": True, "superseded": {"$ne": True}},
                                          {"status": 1}).to_list(None)
    if not recs:
        return None
    done = sum(1 for r in recs if r["status"] in ("completed", "expiring"))
    return q2(Decimal(done) / Decimal(len(recs)) * 100)


async def refresh_kpis(cycle_id: str | None = None) -> int:
    """Pull automatic KPI actuals from the owning modules; missing source -> flag + manager rating fallback."""
    filt: dict = {"scope": "individual", "status": ACTIVE, "fixed": {"$ne": True},
                  "kpi.source": {"$in": ["attendance_pct", "training_completion"]}}
    if cycle_id:
        filt["cycle_id"] = cycle_id
    cycles: dict[str, dict] = {}
    n = 0
    async for g in db.goals.find(filt):
        cyc = cycles.get(g["cycle_id"]) or await db.appraisal_cycles.find_one({"_id": g["cycle_id"]})
        cycles[g["cycle_id"]] = cyc
        if not cyc or cyc.get("status") == "locked":
            continue
        if g["kpi"]["source"] == "attendance_pct":
            end = min(cyc["period"]["end"], today_local().isoformat())
            actual = await attendance_pct(g["employee_id"], cyc["period"]["start"], end)
        else:
            actual = await training_completion_pct(g["employee_id"])
        sets = {"kpi.actual": actual, "kpi.missing": actual is None, "kpi.refreshed_at": utcnow()}
        tgt = g["kpi"].get("target_value")
        if actual is not None and tgt:
            sets["progress"] = q2(min(dec(actual) / dec(tgt) * 100, Decimal(100)))
        await db.goals.update_one({"_id": g["_id"]}, {"$set": sets})
        n += 1
    return n


@router.post("/goals/refresh-kpis", summary="Refresh automatic KPI actuals for a cycle")
async def refresh_kpis_ep(cycle_id: str, _p: Principal = Depends(require("goal.set"))):
    return {"refreshed": await refresh_kpis(cycle_id)}
