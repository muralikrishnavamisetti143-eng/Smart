"""WorkflowEngine — the shared approval engine used by every module.

Definition (`workflow_definitions`, owned by Company Admin):
  {key, name, applies_to, version, status: draft|published|inactive, active,
   allow_self_approval: false, escalation: {after_hours, to_role} (default),
   steps: [{order, name, approver: {type, role_code?, user_id?}, condition?: {field, op, value},
            escalation?: {after_hours, to_role}, action?}]}
  approver.type: reporting_manager | department_head | role | user | hr

Instance (`workflow_instances`): one per record awaiting approval; keeps the definition version
it started on.  Modules register handlers that run when an instance is finally approved/rejected:

    @on_decision("leave.approval")
    async def _leave_decided(instance, decision, actor): ...
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Awaitable, Callable

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.errors import BusinessRuleError, Forbidden, NotFound, ValidationFailed
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

log = logging.getLogger("hrms.workflow")

register_indexes("workflow_definitions", [IndexModel([("key", ASCENDING), ("version", DESCENDING)], unique=True),
                                          IndexModel([("key", ASCENDING), ("active", ASCENDING)])])
register_indexes("workflow_instances", [
    IndexModel([("status", ASCENDING), ("pending_approver_ids", ASCENDING)]),
    IndexModel([("key", ASCENDING), ("record_id", ASCENDING)]),
    IndexModel([("requester_user_id", ASCENDING), ("created_at", DESCENDING)]),
])

APPROVER_TYPES = {"reporting_manager", "department_head", "role", "user", "hr"}
_OPS: dict[str, Callable[[Any, Any], bool]] = {
    "gt": lambda a, b: a is not None and float(a) > float(b),
    "gte": lambda a, b: a is not None and float(a) >= float(b),
    "lt": lambda a, b: a is not None and float(a) < float(b),
    "lte": lambda a, b: a is not None and float(a) <= float(b),
    "eq": lambda a, b: a == b,
    "ne": lambda a, b: a != b,
    "in": lambda a, b: a in (b or []),
}

DecisionHandler = Callable[[dict, str, str | None], Awaitable[None]]
_handlers: dict[str, list[DecisionHandler]] = {}


def on_decision(key: str):
    def deco(fn: DecisionHandler) -> DecisionHandler:
        _handlers.setdefault(key, []).append(fn)
        return fn
    return deco


# ---- definitions -----------------------------------------------------------

def validate_definition(defn: dict) -> None:
    steps = defn.get("steps") or []
    if not steps:
        raise ValidationFailed("Workflow needs at least one step", code="INVALID_WORKFLOW")
    orders = [s.get("order") for s in steps]
    if len(set(orders)) != len(orders) or any(o is None for o in orders):
        raise ValidationFailed("Step orders must be unique", code="INVALID_WORKFLOW")
    for s in steps:
        ap = s.get("approver") or {}
        if ap.get("type") not in APPROVER_TYPES:
            raise ValidationFailed(f"Invalid approver type in step {s.get('order')}", code="INVALID_WORKFLOW")
        if ap["type"] == "role" and not ap.get("role_code"):
            raise ValidationFailed(f"Step {s.get('order')} needs role_code", code="INVALID_WORKFLOW")
        if ap["type"] == "user" and not ap.get("user_id"):
            raise ValidationFailed(f"Step {s.get('order')} needs user_id", code="INVALID_WORKFLOW")
        cond = s.get("condition")
        if cond and cond.get("op") not in _OPS:
            raise ValidationFailed(f"Invalid condition operator in step {s.get('order')}", code="INVALID_WORKFLOW")


async def active_definition(key: str) -> dict | None:
    return await db.workflow_definitions.find_one({"key": key, "status": "published", "active": True},
                                                  sort=[("version", DESCENDING)])


# ---- approver resolution -----------------------------------------------------

async def _users_for_employees(emp_ids: list[str]) -> list[str]:
    if not emp_ids:
        return []
    users = await db.users.find({"employee_id": {"$in": emp_ids}, "status": "active"}, {"_id": 1}).to_list(None)
    return [u["_id"] for u in users]


async def users_with_role(role_code: str, facility_id: str | None = None) -> list[str]:
    role = await db.roles.find_one({"code": role_code, "active": True})
    if not role:
        return []
    assignments = await db.user_roles.find({"role_id": role["_id"]}).to_list(None)
    ids = []
    for a in assignments:
        fac_ids = (a.get("scope") or {}).get("facility_ids") or []
        if facility_id and fac_ids and facility_id not in fac_ids:
            continue
        ids.append(a["user_id"])
    active = await db.users.find({"_id": {"$in": ids}, "status": "active"}, {"_id": 1}).to_list(None)
    return [u["_id"] for u in active]


async def resolve_approvers(approver: dict, requester_employee: dict | None) -> list[str]:
    t = approver.get("type")
    emp = (requester_employee or {}).get("employment", {})
    if t == "reporting_manager":
        return await _users_for_employees([emp["manager_id"]] if emp.get("manager_id") else [])
    if t == "department_head":
        dept = await db.departments.find_one({"_id": emp.get("department_id")}) if emp.get("department_id") else None
        return await _users_for_employees([dept["head_employee_id"]] if dept and dept.get("head_employee_id") else [])
    if t == "role":
        return await users_with_role(approver["role_code"], emp.get("facility_id"))
    if t == "hr":
        return await users_with_role("hr_manager", emp.get("facility_id"))
    if t == "user":
        return [approver["user_id"]]
    return []


def _condition_holds(cond: dict | None, context: dict) -> bool:
    if not cond:
        return True
    return _OPS[cond["op"]](context.get(cond["field"]), cond.get("value"))


# ---- engine --------------------------------------------------------------------

async def start(key: str, *, record_id: str, requester_user_id: str | None, requester_employee_id: str | None,
                context: dict | None = None, summary: str | None = None,
                default_steps: list[dict] | None = None, session=None) -> dict:
    """Start an approval for a record. Falls back to `default_steps` (or reporting manager -> HR)
    when no published definition exists for `key`."""
    context = context or {}
    defn = await active_definition(key)
    steps_def = (defn or {}).get("steps") or default_steps or [
        {"order": 1, "name": "Reporting manager", "approver": {"type": "reporting_manager"}}]
    allow_self = bool((defn or {}).get("allow_self_approval", False))
    default_esc = (defn or {}).get("escalation")
    requester_emp = await db.employees.find_one({"_id": requester_employee_id}) if requester_employee_id else None

    steps = []
    for s in sorted(steps_def, key=lambda x: x["order"]):
        steps.append({"order": s["order"], "name": s.get("name") or f"Step {s['order']}", "approver": s["approver"],
                      "condition": s.get("condition"), "escalation": s.get("escalation") or default_esc,
                      "action": s.get("action"), "status": "waiting", "approver_user_ids": [],
                      "decided_by": None, "decision": None, "comment": None, "decided_at": None, "due_at": None})

    inst = {"_id": new_id(), "key": key, "definition_version": (defn or {}).get("version"), "record_id": record_id,
            "requester_user_id": requester_user_id, "requester_employee_id": requester_employee_id,
            "context": context, "summary": summary, "allow_self_approval": allow_self, "status": "pending",
            "current_step": None, "pending_approver_ids": [], "steps": steps, "created_at": utcnow(),
            "updated_at": utcnow()}
    await _advance(inst, requester_emp)
    await db.workflow_instances.insert_one(inst, session=session)
    if inst["status"] != "pending":  # every step skipped by conditions -> auto-approved
        await _finish(inst, inst["status"], None)
    else:
        await _notify_pending(inst)
    return inst


async def _advance(inst: dict, requester_emp: dict | None) -> None:
    """Move to the next step whose condition holds; resolve its approvers."""
    for step in inst["steps"]:
        if step["status"] != "waiting":
            continue
        if not _condition_holds(step.get("condition"), inst["context"]):
            step["status"] = "skipped"
            continue
        approvers = await resolve_approvers(step["approver"], requester_emp)
        if not inst["allow_self_approval"]:
            approvers = [a for a in approvers if a != inst["requester_user_id"]]
        if not approvers:  # fallback: HR, then super admins — never leave a request orphaned
            approvers = [a for a in await users_with_role("hr_manager") if a != inst["requester_user_id"]] \
                or [a for a in await users_with_role("super_admin") if a != inst["requester_user_id"]]
        step["status"] = "pending"
        step["approver_user_ids"] = approvers
        esc = step.get("escalation") or {}
        if esc.get("after_hours"):
            step["due_at"] = utcnow() + dt.timedelta(hours=float(esc["after_hours"]))
        inst["current_step"] = step["order"]
        inst["pending_approver_ids"] = approvers
        return
    inst["status"] = "approved"
    inst["current_step"] = None
    inst["pending_approver_ids"] = []


async def decide(instance_id: str, principal: Principal, decision: str, comment: str | None = None,
                 ip: str | None = None) -> dict:
    if decision not in ("approve", "reject"):
        raise ValidationFailed("decision must be approve or reject")
    inst = await db.workflow_instances.find_one({"_id": instance_id})
    if not inst:
        raise NotFound("Approval not found")
    if inst["status"] != "pending":
        raise BusinessRuleError(f"Approval already {inst['status']}", code="ALREADY_DECIDED")
    step = next(s for s in inst["steps"] if s["order"] == inst["current_step"])
    if principal.user_id not in step["approver_user_ids"] and not principal.is_super:
        raise Forbidden("You are not an approver for this step", code="FORBIDDEN")
    if principal.user_id == inst["requester_user_id"] and not inst["allow_self_approval"]:
        raise Forbidden("Self-approval is not allowed", code="SELF_APPROVAL_FORBIDDEN")
    if decision == "reject" and not comment:
        raise ValidationFailed("A reason is required to reject", code="REASON_REQUIRED")

    step.update(status="approved" if decision == "approve" else "rejected", decided_by=principal.user_id,
                decision=decision, comment=comment, decided_at=utcnow())
    if decision == "reject":
        inst["status"] = "rejected"
        inst["pending_approver_ids"] = []
    else:
        requester_emp = await db.employees.find_one({"_id": inst["requester_employee_id"]}) if inst.get("requester_employee_id") else None
        await _advance(inst, requester_emp)
    inst["updated_at"] = utcnow()
    res = await db.workflow_instances.replace_one({"_id": inst["_id"], "status": "pending",
                                                   "current_step": step["order"]}, inst)
    if res.modified_count == 0:
        raise BusinessRuleError("Approval changed concurrently; reload", code="CONFLICT", status_code=409)
    await audit(f"workflow.{decision}", "workflow_instance", inst["_id"], actor_id=principal.user_id,
                after={"key": inst["key"], "record_id": inst["record_id"], "step": step["order"], "comment": comment}, ip=ip)
    await publish("workflow.step.completed", {"instance_id": inst["_id"], "key": inst["key"], "record_id": inst["record_id"],
                                              "step": step["order"], "decision": decision})
    if inst["status"] == "pending":
        await _notify_pending(inst)
    else:
        await _finish(inst, inst["status"], principal.user_id)
    return inst


async def cancel(instance_id: str, actor_user_id: str | None, reason: str | None = None) -> None:
    inst = await db.workflow_instances.find_one({"_id": instance_id})
    if not inst or inst["status"] != "pending":
        return
    await db.workflow_instances.update_one({"_id": instance_id}, {"$set": {
        "status": "cancelled", "pending_approver_ids": [], "cancel_reason": reason, "updated_at": utcnow()}})
    await audit("workflow.cancel", "workflow_instance", instance_id, actor_id=actor_user_id, after={"reason": reason})


async def cancel_for_record(key: str, record_id: str, actor_user_id: str | None, reason: str | None = None) -> None:
    async for inst in db.workflow_instances.find({"key": key, "record_id": record_id, "status": "pending"}):
        await cancel(inst["_id"], actor_user_id, reason)


async def _finish(inst: dict, status: str, actor: str | None) -> None:
    await publish(f"workflow.{status}", {"instance_id": inst["_id"], "key": inst["key"], "record_id": inst["record_id"]})
    for h in _handlers.get(inst["key"], []):
        await h(inst, status, actor)
    if inst.get("requester_user_id"):
        await notify("workflow.decided", user_ids=[inst["requester_user_id"]],
                     title=f"Your request was {status}", body=inst.get("summary") or inst["key"],
                     data={"key": inst["key"], "record_id": inst["record_id"], "status": status},
                     dedupe_key=f"wf-final-{inst['_id']}")


async def _notify_pending(inst: dict) -> None:
    await notify("approval.pending", user_ids=inst["pending_approver_ids"], channels=("in_app", "email"),
                 title="Approval pending", body=inst.get("summary") or inst["key"],
                 data={"key": inst["key"], "record_id": inst["record_id"], "instance_id": inst["_id"]},
                 dedupe_key=f"wf-{inst['_id']}-step-{inst['current_step']}")


async def escalate_overdue() -> int:
    """Scheduler job: escalate steps past their SLA to `escalation.to_role`."""
    n = 0
    async for inst in db.workflow_instances.find({"status": "pending"}):
        step = next((s for s in inst["steps"] if s["order"] == inst["current_step"]), None)
        if not step or not step.get("due_at") or step.get("escalated"):
            continue
        due = step["due_at"]
        if due.tzinfo is None:
            due = due.replace(tzinfo=dt.timezone.utc)
        if due > utcnow():
            continue
        to_role = (step.get("escalation") or {}).get("to_role") or "hr_manager"
        extra = [u for u in await users_with_role(to_role) if u != inst["requester_user_id"]]
        approvers = sorted(set(step["approver_user_ids"]) | set(extra))
        await db.workflow_instances.update_one(
            {"_id": inst["_id"], "steps.order": step["order"]},
            {"$set": {"steps.$.approver_user_ids": approvers, "steps.$.escalated": True, "pending_approver_ids": approvers}})
        await publish("workflow.escalated", {"instance_id": inst["_id"], "key": inst["key"], "to_role": to_role})
        await notify("approval.escalated", user_ids=extra, title="Approval escalated to you",
                     body=inst.get("summary") or inst["key"], dedupe_key=f"wf-esc-{inst['_id']}-{step['order']}")
        n += 1
    return n
