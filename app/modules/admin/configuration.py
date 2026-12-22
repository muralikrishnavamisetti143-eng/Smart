"""Company Admin — policy engine, workflow definitions, notification & document templates."""
from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, outs, today_local, utcnow
from app.modules.core_hr.service import full_name
from app.shared import policy as policy_svc
from app.shared import workflow as wf
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify, render

router = APIRouter(prefix="/admin", tags=["Company Admin — Configuration"])

register_indexes("notification_templates", [IndexModel([("event", ASCENDING), ("channel", ASCENDING), ("locale", ASCENDING)])])
register_indexes("document_templates", [IndexModel([("type", ASCENDING), ("active", ASCENDING)])])
register_indexes("period_locks", [IndexModel([("module", ASCENDING), ("period_end", DESCENDING)])])


# ---- policies --------------------------------------------------------------------
class PolicyIn(BaseModel):
    key: str = Field(..., examples=["attendance.rules"])
    scope: str = Field("group", pattern="^(group|facility|employment_type|grade|employee)$")
    scope_ref: str | None = None
    value: dict[str, Any]
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    description: str | None = None
    notes: str | None = Field(None, max_length=1000, description="Change note shown in the policy register")
    base_version: int | None = Field(None, description="Latest version the editor saw (optimistic concurrency)")


class PolicyPatch(BaseModel):
    """Edit a SCHEDULED (future) version, or withdraw a version with status='inactive'. History is never rewritten."""
    value: dict[str, Any] | None = None
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    notes: str | None = None
    status: str | None = Field(None, pattern="^inactive$")
    version: int | None = None
    updated_at: str | None = None


# Console catalogue of the policy keys modules actually read (fields derived from policy.DEFAULTS).
# area -> the console tab; select options for enumerated string values.
POLICY_CATALOG: list[tuple[str, str, str, str]] = [  # key, area, label, description
    ("attendance.rules", "attendance", "Attendance rules", "Grace, half/full-day thresholds, GPS and geo-fence handling."),
    ("roster.fatigue", "attendance", "Fatigue & rest rules", "Minimum rest, consecutive nights / days and weekly hours."),
    ("leave.compoff", "overtime", "Comp-off for extra work", "Comp-off earning threshold and expiry."),
    ("leave.general", "leave", "Leave — general", "Holiday / weekly-off counting, back-dating and sandwich rule."),
    ("leave.optional_holidays", "leave", "Optional holidays", "Restricted / optional holidays per year."),
    ("leave.concurrency", "leave", "Leave concurrency", "Maximum staff off per department at once."),
    ("leave.reminders", "leave", "Leave reminders", "Reminder to approvers for pending requests."),
    ("employee.probation", "probation_notice", "Probation", "Default probation length."),
    ("employee.notice", "probation_notice", "Notice period", "Default notice period after confirmation."),
    ("separation.general", "probation_notice", "Separation", "Exit process rules."),
    ("payroll.general", "payroll", "Payroll — general", "Proration, rounding and pay day."),
    ("payroll.run", "payroll", "Payroll run", "Payroll run controls."),
    ("reimbursement.general", "payroll", "Reimbursement", "Claim limits and receipt rules."),
    ("travel.general", "payroll", "Travel", "Travel request and settlement rules."),
]
POLICY_SELECTS: dict[str, list[str]] = {
    "out_of_fence_action": ["flag", "reject", "allow"], "mock_location_action": ["reject", "flag"],
    "proration": ["calendar_days", "working_days", "fixed_30"], "rounding": ["nearest_rupee", "none", "up"],
    "action": ["warn", "block"],
}
POLICY_SCOPES_UI = ["group", "facility", "grade"]  # scopes the console edits (employee / employment_type via API only)


def _policy_fields(key: str) -> list[dict]:
    fields = []
    for name, v in (policy_svc.DEFAULTS.get(key) or {}).items():
        label = name.replace("_", " ").capitalize()
        if isinstance(v, bool):
            f = {"name": name, "label": label, "type": "boolean"}
        elif name in POLICY_SELECTS:
            f = {"name": name, "label": label, "type": "select",
                 "options": [{"value": o, "label": o.replace("_", " ").capitalize()} for o in POLICY_SELECTS[name]]}
        elif isinstance(v, int) or v is None:
            f = {"name": name, "label": label, "type": "number", "min": 0}
        elif isinstance(v, (float, Decimal)):
            f = {"name": name, "label": label, "type": "decimal", "min": 0}
        elif isinstance(v, str):
            f = {"name": name, "label": label, "type": "text"}
        else:
            continue  # lists / nested objects are edited through the API
        if name.endswith("_minutes"):
            f["unit"] = "min"
        elif name.endswith("_hours"):
            f["unit"] = "h"
        elif name.endswith("_days") or name == "days":
            f["unit"] = "days"
        elif name == "months":
            f["unit"] = "months"
        fields.append(f)
    return fields


@router.get("/policies/meta", summary="Policy catalogue for the console (keys, fields, scopes, locked period)")
async def policy_meta(_: Principal = Depends(require("policy.configure"))):
    defs = [{"key": k, "area": area, "label": label, "description": desc, "fields": _policy_fields(k),
             "overridable_at": POLICY_SCOPES_UI if not k.startswith("payroll.") else ["group", "facility"]}
            for k, area, label, desc in POLICY_CATALOG if k in policy_svc.DEFAULTS]
    locked = await db.period_locks.find_one({}, sort=[("period_end", DESCENDING)])
    return {"definitions": [d for d in defs if d["fields"]], "locked_through": locked["period_end"] if locked else None,
            "precedence": ["group", "facility", "grade"]}


async def _latest_locked_period_end(key: str) -> str | None:
    module = key.split(".")[0]
    doc = await db.period_locks.find_one({"module": {"$in": [module, "payroll"]}}, sort=[("period_end", DESCENDING)])
    return doc["period_end"] if doc else None


@router.get("/policies/defaults", summary="Built-in default values (used until a policy is configured)")
async def policy_defaults(_: Principal = Depends(get_principal)):
    return policy_svc.DEFAULTS


@router.get("/policies")
async def list_policies(key: str | None = None, scope: str | None = None, scope_ref: str | None = None,
                        params: PageParams = Depends(page_params), _: Principal = Depends(require("policy.configure"))):
    filt = clean({"key": key, "scope": scope, "scope_ref": scope_ref})
    return await paginate(db.policies, filt, params, default_sort="key,-effective_from")


@router.post("/policies", status_code=201, summary="Create a new policy version (never edits history)")
async def create_policy(body: PolicyIn, request: Request, p: Principal = Depends(require("policy.configure"))):
    if body.scope != "group" and not body.scope_ref:
        raise BusinessRuleError("scope_ref is required for non-group scopes", code="SCOPE_REF_REQUIRED")
    if body.scope == "group":
        body.scope_ref = None
    if p.scope_of("policy.configure") == "facility" and (body.scope != "facility" or body.scope_ref not in p.grant("policy.configure").facility_ids):
        raise BusinessRuleError("Facility admins may only set overrides for their own facility", code="FORBIDDEN", status_code=403)
    locked = await _latest_locked_period_end(body.key)
    if locked and body.effective_from <= locked:
        raise BusinessRuleError(f"Effective date falls in a locked period (locked through {locked})", code="EFFECTIVE_DATE_LOCKED")
    same = {"key": body.key, "scope": body.scope, "scope_ref": body.scope_ref}
    if await db.policies.find_one({**same, "effective_from": body.effective_from, "active": True}):
        raise Conflict("A policy for this key/scope already starts on that date", code="DUPLICATE_POLICY")
    last = await db.policies.find_one(same, sort=[("version", DESCENDING)])
    if body.base_version is not None and body.base_version != (last or {}).get("version", 0):
        raise Conflict("A newer version of this policy was saved by someone else. Reload first.", code="VERSION_CONFLICT")
    doc = stamp_new({"_id": new_id(), **body.model_dump(exclude={"base_version"}),
                     "version": (last or {}).get("version", 0) + 1, "active": True}, p.user_id)
    await db.policies.insert_one(doc)
    await audit("policy.create", "policy", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("policy.changed", {"key": body.key, "scope": body.scope, "scope_ref": body.scope_ref})
    return out(doc)


@router.post("/policies/{policy_id}/deactivate")
async def deactivate_policy(policy_id: str, request: Request, p: Principal = Depends(require("policy.configure"))):
    before = await get_or_404(db.policies, policy_id, "Policy")
    await db.policies.update_one({"_id": policy_id}, {"$set": {"active": False}})
    await audit("policy.deactivate", "policy", policy_id, actor_id=p.user_id, before=before, ip=client_ip(request))
    await publish("policy.changed", {"key": before["key"]})
    return {"ok": True}


@router.patch("/policies/{policy_id}", summary="Edit a scheduled version, or withdraw one (status=inactive)")
async def update_policy(policy_id: str, body: PolicyPatch, request: Request, p: Principal = Depends(require("policy.configure"))):
    before = await get_or_404(db.policies, policy_id, "Policy")
    if p.scope_of("policy.configure") == "facility" and (before["scope"] != "facility" or
                                                        before.get("scope_ref") not in p.grant("policy.configure").facility_ids):
        raise BusinessRuleError("Facility admins may only change their own facility's overrides", code="FORBIDDEN", status_code=403)
    # `version` is the number in the scope chain; updated_at is the concurrency token for edits.
    if body.version is not None and body.version != before.get("version"):
        raise Conflict("Someone else changed this policy; reload and retry", code="VERSION_CONFLICT")
    if body.updated_at and before.get("updated_at") and body.updated_at[:19] != before["updated_at"].isoformat()[:19]:
        raise Conflict("Someone else changed this policy version since you opened it; reload and retry", code="VERSION_CONFLICT")
    today = today_local().isoformat()
    changes: dict[str, Any] = {}
    if body.status == "inactive":
        if before["scope"] == "group" and before.get("active") and before["effective_from"] <= today:
            current = await db.policies.find_one({"key": before["key"], "scope": "group", "active": True,
                                                  "effective_from": {"$lte": today}},
                                                 sort=[("effective_from", DESCENDING), ("version", DESCENDING)])
            if current and current["_id"] == policy_id:
                raise BusinessRuleError("The group default in force cannot be withdrawn. Create a new version instead.",
                                        code="GROUP_DEFAULT_REQUIRED")
        changes["active"] = False
        action = "policy.withdraw"
    else:
        if not before.get("active") or before["effective_from"] <= today:
            raise BusinessRuleError("Only future (scheduled) versions can be edited. Create a new version to change a "
                                    "policy in force — history is never rewritten.", code="EFFECTIVE_DATE_LOCKED")
        if body.effective_from is not None:
            locked = await _latest_locked_period_end(before["key"])
            if locked and body.effective_from <= locked:
                raise BusinessRuleError(f"Effective date falls in a locked period (locked through {locked})",
                                        code="EFFECTIVE_DATE_LOCKED", details={"effective_from": f"Must be after {locked}"})
            if await db.policies.find_one({"_id": {"$ne": policy_id}, "key": before["key"], "scope": before["scope"],
                                           "scope_ref": before.get("scope_ref"), "active": True,
                                           "effective_from": body.effective_from}):
                raise Conflict("Another version already takes effect on that date", code="DUPLICATE_POLICY")
            changes["effective_from"] = body.effective_from
        if body.value is not None:
            changes["value"] = body.value
        if body.notes is not None:
            changes["notes"] = body.notes or None
        action = "policy.update"
    changes.update(updated_at=utcnow(), updated_by=p.user_id)
    await db.policies.update_one({"_id": policy_id}, {"$set": changes})
    doc = await db.policies.find_one({"_id": policy_id})
    await audit(action, "policy", policy_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    await publish("policy.changed", {"key": before["key"], "scope": before["scope"], "scope_ref": before.get("scope_ref")})
    return out(doc)


@router.get("/policies/resolve", summary="Resolve the effective policy for an employee / context on a date")
async def resolve_policy(key: str, employee_id: str | None = None, facility_id: str | None = None,
                         grade_id: str | None = None, employment_type: str | None = None,
                         date: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
                         as_of: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
                         _: Principal = Depends(get_principal)):
    """The most specific in-force version wins as a whole (merged over the built-in defaults).
    `chain` lists the in-force version at each level (lowest precedence first) for the preview."""
    on = date or as_of or today_local().isoformat()
    emp = await db.employees.find_one({"_id": employee_id}) if employee_id else None
    if employee_id and not emp:
        raise NotFound("Employee not found", code="NOT_FOUND")
    if not emp and (grade_id or employment_type):  # context preview without an employee
        emp = {"employment": clean({"grade_id": grade_id, "type": employment_type, "facility_id": facility_id})}
    value, version_id = await policy_svc.resolve(key, employee=emp, facility_id=facility_id, on_date=on)
    e = (emp or {}).get("employment", {})
    refs = {"employee": (emp or {}).get("_id"), "grade": e.get("grade_id"), "employment_type": e.get("type"),
            "facility": facility_id or e.get("facility_id"), "group": None}
    chain = []
    for scope in reversed(policy_svc.SCOPE_ORDER):
        if scope != "group" and not refs[scope]:
            continue
        d = await db.policies.find_one({"key": key, "scope": scope, "scope_ref": refs[scope], "active": True,
                                        "effective_from": {"$lte": on}},
                                       sort=[("effective_from", DESCENDING), ("version", DESCENDING)])
        if d:
            chain.append({"scope": scope, "scope_ref": refs[scope], "policy_id": d["_id"], "version": d.get("version"),
                          "effective_from": d["effective_from"], "value": d.get("value", {})})
    winner = next((c for c in chain if c["policy_id"] == version_id), None)
    fac = await db.facilities.find_one({"_id": refs["facility"]}, {"name": 1}) if refs["facility"] else None
    grade = await db.grades.find_one({"_id": refs["grade"]}, {"code": 1}) if refs["grade"] else None
    dept = await db.departments.find_one({"_id": e.get("department_id")}, {"name": 1}) if e.get("department_id") else None
    return {"key": key, "as_of": on, "value": value, "policy_id": version_id,
            "source": "configured" if version_id else "default", "source_scope": winner["scope"] if winner else None,
            "defaults": policy_svc.DEFAULTS.get(key, {}), "chain": chain,
            "context": {"facility": (fac or {}).get("name"), "grade": (grade or {}).get("code"),
                        "department": (dept or {}).get("name"),
                        "employee": f"{full_name(emp)} ({emp.get('employee_code')})" if emp and emp.get("_id") else None}}


# ---- workflow definitions ---------------------------------------------------------
class StepIn(BaseModel):
    order: int
    name: str | None = None
    approver: dict[str, Any] = Field(..., examples=[{"type": "role", "role_code": "finance_approver"}])
    condition: dict[str, Any] | None = Field(None, examples=[{"field": "amount", "op": "gt", "value": 10000}])
    escalation: dict[str, Any] | None = Field(None, examples=[{"after_hours": 48, "to_role": "hr_manager"}])
    action: str | None = None
    ui_id: str | None = Field(None, description="Editor step id (kept for the visual editor)")
    extra_approvers: list[dict[str, Any]] | None = Field(None, description="Rejected by validation: one approver per step")


class WorkflowIn(BaseModel):
    key: str = Field(..., pattern=r"^[a-z_]+\.[a-z_]+$", examples=["reimbursement.approval"])
    name: str
    applies_to: str
    steps: list[StepIn]
    escalation: dict[str, Any] | None = None
    allow_self_approval: bool = False


KNOWN_WORKFLOW_KEYS = {
    "leave.approval", "leave.cancellation", "attendance.regularization", "attendance.overtime", "roster.swap",
    "roster.publish", "payroll.run", "requisition.approval", "offer.approval", "reimbursement.approval",
    "travel.approval", "separation.approval", "employee.lifecycle", "employee.change_request", "bank.change",
    "compoff.approval", "encashment.approval", "probation.decision", "appraisal.signoff", "allowance.approval",
}


@router.get("/workflow-keys")
async def workflow_keys(_: Principal = Depends(get_principal)):
    return sorted(KNOWN_WORKFLOW_KEYS)


async def _step_issues(steps: list[dict]) -> list[dict]:
    """All problems with a step list (the engine: one approver per step, executed in `order`)."""
    issues: list[dict] = []
    if not steps:
        return [{"message": "Add at least one step."}]
    orders = [s.get("order") for s in steps]
    if len(set(orders)) != len(orders) or any(o is None for o in orders):
        issues.append({"message": "Step orders must be unique."})
    for i, s in enumerate(steps, 1):
        sid = s.get("ui_id") or f"s{s.get('order', i)}"
        label = f"Step {i} ({s.get('name') or 'unnamed'})"
        ap = s.get("approver") or {}
        t = ap.get("type")
        if t not in wf.APPROVER_TYPES:
            issues.append({"step_id": sid, "message": f"{label}: approver type '{t}' is not supported."})
        elif t == "role":
            if not ap.get("role_code"):
                issues.append({"step_id": sid, "message": f"{label}: choose the approver role."})
            elif not await db.roles.find_one({"code": ap["role_code"], "active": True}, {"_id": 1}):
                issues.append({"step_id": sid, "message": f"{label}: \"{ap['role_code']}\" is not an active role."})
        elif t == "user" and not ap.get("user_id"):
            issues.append({"step_id": sid, "message": f"{label}: the selected approver has no user account."})
        if s.get("extra_approvers"):
            issues.append({"step_id": sid, "message": f"{label}: the approval engine supports one approver per step — "
                                                      "split parallel approvers into consecutive steps."})
        cond = s.get("condition")
        if cond and (cond.get("op") not in wf._OPS or not cond.get("field") or cond.get("value") in (None, "")):
            issues.append({"step_id": sid, "message": f"{label}: condition needs a field, a valid operator and a value."})
        esc = s.get("escalation")
        if esc and (not esc.get("after_hours") or float(esc["after_hours"]) <= 0 or
                    not await db.roles.find_one({"code": esc.get("to_role"), "active": True}, {"_id": 1})):
            issues.append({"step_id": sid, "message": f"{label}: escalation needs hours > 0 and an active role."})
    return issues


async def _normalise_steps(steps: list[dict]) -> list[dict]:
    """Specific-user approvers may be given as employee_id; the engine needs the user id."""
    for s in steps:
        ap = s.get("approver") or {}
        if ap.get("type") == "user" and not ap.get("user_id") and ap.get("employee_id"):
            u = await db.users.find_one({"employee_id": ap["employee_id"], "status": "active"}, {"_id": 1})
            if u:
                ap["user_id"] = u["_id"]
    return steps


async def _raise_if_invalid(steps: list[dict]) -> None:
    issues = await _step_issues(steps)
    if issues:
        more = f" (+{len(issues) - 1} more)" if len(issues) > 1 else ""
        raise BusinessRuleError(issues[0]["message"] + more, code="INVALID_WORKFLOW", details=issues)


async def _in_flight() -> dict[str, int]:
    rows = await (await db.workflow_instances.aggregate([
        {"$match": {"status": "pending"}}, {"$group": {"_id": "$key", "n": {"$sum": 1}}}])).to_list(None)
    return {r["_id"]: r["n"] for r in rows}


@router.get("/workflows")
async def list_workflows(key: str | None = None, _: Principal = Depends(require("workflow.manage"))):
    """Every version of every definition (newest first per key) with `in_flight` = pending instances for the key."""
    filt = {"key": key} if key else {}
    counts = await _in_flight()
    return [{**out(d), "in_flight": counts.get(d["key"], 0)}
            for d in await db.workflow_definitions.find(filt).sort([("key", 1), ("version", -1)]).to_list(None)]


class StepsIn(BaseModel):
    steps: list[StepIn]


@router.post("/workflows/validate", summary="Validate a step list without saving (returns issues, never raises)")
async def validate_workflow(body: StepsIn, _: Principal = Depends(require("workflow.manage"))):
    issues = await _step_issues(await _normalise_steps([s.model_dump() for s in body.steps]))
    return {"valid": not issues, "issues": issues}


@router.post("/workflows", status_code=201, summary="Create a draft workflow definition (validated)")
async def create_workflow(body: WorkflowIn, request: Request, p: Principal = Depends(require("workflow.manage"))):
    defn = body.model_dump()
    defn["steps"] = await _normalise_steps(defn["steps"])
    await _raise_if_invalid(defn["steps"])
    if await db.workflow_definitions.find_one({"key": body.key, "status": "draft"}):
        raise Conflict("A draft already exists for this workflow; edit it instead", code="DRAFT_EXISTS")
    last = await db.workflow_definitions.find_one({"key": body.key}, sort=[("version", DESCENDING)])
    doc = stamp_new({"_id": new_id(), **defn, "version": (last or {}).get("version", 0) + 1, "status": "draft",
                     "active": False}, p.user_id)
    doc["rev"] = 1
    await db.workflow_definitions.insert_one(doc)
    await audit("workflow.create", "workflow_definition", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.get("/workflows/{definition_id}")
async def get_workflow(definition_id: str, _: Principal = Depends(require("workflow.manage"))):
    doc = await get_or_404(db.workflow_definitions, definition_id, "Workflow")
    return {**out(doc), "in_flight": (await _in_flight()).get(doc["key"], 0)}


class WorkflowPatch(BaseModel):
    name: str | None = None
    applies_to: str | None = None
    description: str | None = None
    steps: list[StepIn] | None = None
    escalation: dict[str, Any] | None = None
    rev: int | None = Field(None, description="Draft edit revision the editor saw (optimistic concurrency)")


@router.patch("/workflows/{definition_id}", summary="Edit a DRAFT (published versions are immutable)")
async def update_workflow(definition_id: str, body: WorkflowPatch, request: Request, p: Principal = Depends(require("workflow.manage"))):
    before = await get_or_404(db.workflow_definitions, definition_id, "Workflow")
    if before["status"] != "draft":
        raise BusinessRuleError("Only drafts can be edited; restore or create a new draft", code="INVALID_STATE")
    if body.rev is not None and body.rev != before.get("rev", 1):
        raise Conflict("Someone else changed this draft; reload and retry", code="VERSION_CONFLICT")
    changes = clean(body.model_dump(exclude={"rev", "steps"}))
    if body.steps is not None:
        changes["steps"] = await _normalise_steps([s.model_dump() for s in body.steps])
        await _raise_if_invalid(changes["steps"])
    changes.update(updated_at=utcnow(), updated_by=p.user_id, rev=before.get("rev", 1) + 1)
    await db.workflow_definitions.update_one({"_id": definition_id}, {"$set": changes})
    doc = await db.workflow_definitions.find_one({"_id": definition_id})
    await audit("workflow.draft_saved", "workflow_definition", definition_id, actor_id=p.user_id, before=before, after=doc,
                ip=client_ip(request))
    return out(doc)


class PublishIn(BaseModel):
    notes: str | None = Field(None, max_length=1000)


@router.post("/workflows/{definition_id}/publish", summary="Publish a draft; in-flight instances keep their version")
async def publish_workflow(definition_id: str, request: Request, body: PublishIn | None = None,
                           p: Principal = Depends(require("workflow.manage"))):
    doc = await get_or_404(db.workflow_definitions, definition_id, "Workflow")
    if doc["status"] != "draft":
        raise BusinessRuleError("Only drafts can be published", code="INVALID_STATE")
    wf.validate_definition(doc)
    await _raise_if_invalid(doc["steps"])
    await db.workflow_definitions.update_many({"key": doc["key"], "status": "published"},
                                              {"$set": {"status": "superseded", "active": False}})
    await db.workflow_definitions.update_one({"_id": definition_id}, {"$set": {
        "status": "published", "active": True, "published_at": utcnow(), "published_by": p.user_id,
        "publish_notes": (body.notes if body else None)}})
    await audit("workflow.publish", "workflow_definition", definition_id, actor_id=p.user_id, after={"key": doc["key"], "version": doc["version"]},
                ip=client_ip(request))
    await publish("workflow.updated", {"key": doc["key"], "version": doc["version"]})
    return out(await db.workflow_definitions.find_one({"_id": definition_id}))


@router.post("/workflows/{definition_id}/restore",
             summary="Copy an older version's steps into the draft (creates the draft when none exists)")
async def restore_workflow(definition_id: str, request: Request, p: Principal = Depends(require("workflow.manage"))):
    src = await get_or_404(db.workflow_definitions, definition_id, "Workflow")
    draft = await db.workflow_definitions.find_one({"key": src["key"], "status": "draft"})
    if draft:
        if draft["_id"] == definition_id:
            raise BusinessRuleError("This is already the draft", code="INVALID_STATE")
        await db.workflow_definitions.update_one({"_id": draft["_id"]}, {"$set": {
            "steps": src["steps"], "updated_at": utcnow(), "updated_by": p.user_id, "rev": draft.get("rev", 1) + 1,
            "restored_from": src["version"]}})
        doc = await db.workflow_definitions.find_one({"_id": draft["_id"]})
    else:
        last = await db.workflow_definitions.find_one({"key": src["key"]}, sort=[("version", DESCENDING)])
        doc = stamp_new({"_id": new_id(), **{k: src.get(k) for k in ("key", "name", "applies_to", "escalation", "allow_self_approval")},
                         "steps": src["steps"], "version": last["version"] + 1, "status": "draft", "active": False, "rev": 1,
                         "restored_from": src["version"]}, p.user_id)
        await db.workflow_definitions.insert_one(doc)
    await audit("workflow.version_restored", "workflow_definition", doc["_id"], actor_id=p.user_id,
                after={"key": src["key"], "restored_from": src["version"]}, ip=client_ip(request))
    return out(doc)


@router.post("/workflows/{definition_id}/deactivate")
async def deactivate_workflow(definition_id: str, request: Request, p: Principal = Depends(require("workflow.manage"))):
    doc = await get_or_404(db.workflow_definitions, definition_id, "Workflow")
    await db.workflow_definitions.update_one({"_id": definition_id}, {"$set": {"status": "inactive", "active": False}})
    await audit("workflow.deactivate", "workflow_definition", definition_id, actor_id=p.user_id, ip=client_ip(request))
    await publish("workflow.updated", {"key": doc["key"]})
    return {"ok": True}


# ---- notification templates ------------------------------------------------------------
_FIELDS = re.compile(r"{{\s*([\w.]+)\s*}}")


class NotificationTemplateIn(BaseModel):
    event: str
    channel: str = Field(..., pattern="^(in_app|email|sms|push|whatsapp)$")
    locale: str = "en"
    subject: str | None = None
    body: str
    merge_fields: list[str] = Field(default_factory=list, description="Fields the event guarantees to supply")
    active: bool = False


def _check_merge_fields(subject: str | None, body: str, declared: list[str]) -> None:
    used = set(_FIELDS.findall((subject or "") + " " + body))
    unresolved = sorted(used - set(declared))
    if unresolved:
        raise BusinessRuleError(f"Unresolved merge fields: {unresolved}", code="UNRESOLVED_MERGE_FIELDS")


@router.get("/templates/notifications")
async def list_notification_templates(event: str | None = None, _: Principal = Depends(require("template.manage"))):
    return outs(await db.notification_templates.find({"event": event} if event else {}).to_list(None))


@router.post("/templates/notifications", status_code=201)
async def create_notification_template(body: NotificationTemplateIn, request: Request, p: Principal = Depends(require("template.manage"))):
    if body.active:
        _check_merge_fields(body.subject, body.body, body.merge_fields)
        await db.notification_templates.update_many({"event": body.event, "channel": body.channel, "locale": body.locale},
                                                    {"$set": {"active": False}})
    doc = stamp_new({"_id": new_id(), **body.model_dump()}, p.user_id)
    await db.notification_templates.insert_one(doc)
    await audit("template.create", "notification_template", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("template.updated", {"event": body.event})
    return out(doc)


@router.patch("/templates/notifications/{template_id}")
async def update_notification_template(template_id: str, body: dict[str, Any], request: Request,
                                       p: Principal = Depends(require("template.manage"))):
    before = await get_or_404(db.notification_templates, template_id, "Template")
    changes = {k: v for k, v in body.items() if k in {"subject", "body", "merge_fields", "active"}}
    merged = {**before, **changes}
    if merged.get("active"):
        _check_merge_fields(merged.get("subject"), merged["body"], merged.get("merge_fields", []))
        await db.notification_templates.update_many({"event": merged["event"], "channel": merged["channel"],
                                                     "locale": merged["locale"], "_id": {"$ne": template_id}},
                                                    {"$set": {"active": False}})
    doc = await update_versioned(db.notification_templates, template_id, changes, p.user_id)
    await audit("template.update", "notification_template", template_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    await publish("template.updated", {"event": doc["event"]})
    return out(doc)


# ---- document templates (offer letters, contracts, certificates, payslips) ----------------
class DocumentTemplateIn(BaseModel):
    type: str = Field(..., examples=["offer_letter", "appointment_letter", "experience_certificate", "payslip", "relieving_letter"])
    name: str
    body: str = Field(..., description="Text/HTML with {{merge.fields}}")
    merge_fields: list[str] = Field(default_factory=list)
    active: bool = False


@router.get("/templates/documents")
async def list_document_templates(type: str | None = None, _: Principal = Depends(require("template.manage"))):
    return outs(await db.document_templates.find({"type": type} if type else {}).to_list(None))


@router.post("/templates/documents", status_code=201)
async def create_document_template(body: DocumentTemplateIn, request: Request, p: Principal = Depends(require("template.manage"))):
    if body.active:
        _check_merge_fields(None, body.body, body.merge_fields)
        await db.document_templates.update_many({"type": body.type}, {"$set": {"active": False}})
    doc = stamp_new({"_id": new_id(), **body.model_dump()}, p.user_id)
    await db.document_templates.insert_one(doc)
    await audit("template.create", "document_template", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.post("/templates/documents/{template_id}/preview")
async def preview_document_template(template_id: str, data: dict[str, Any], _: Principal = Depends(require("template.manage"))):
    tpl = await get_or_404(db.document_templates, template_id, "Template")
    text, missing = render(tpl["body"], data)
    return {"rendered": text, "missing_fields": missing}


# ---- unified template console (notification + document templates in one list) -------------------------
# Defined after /templates/notifications and /templates/documents so those literal paths keep precedence.
MERGE_FIELDS: list[dict[str, str]] = [
    {"key": k, "label": lbl, "sample": smp, "group": grp} for k, lbl, smp, grp in [
        ("employee.name", "Employee full name", "Priya Nair", "Employee"),
        ("employee.first_name", "First name", "Priya", "Employee"),
        ("employee.code", "Employee code", "CGH-0008", "Employee"),
        ("employee.designation", "Designation", "Staff Nurse", "Employee"),
        ("employee.department", "Department", "Intensive Care Unit", "Employee"),
        ("employee.facility", "Facility", "City General Hospital", "Employee"),
        ("employee.date_of_joining", "Date of joining", "17 Aug 2020", "Employee"),
        ("manager.name", "Manager name", "Meera Iyer", "Employee"),
        ("leave.type", "Leave type", "Sick leave", "Leave"),
        ("leave.from", "Leave from", "04 Dec 2026", "Leave"),
        ("leave.to", "Leave to", "05 Dec 2026", "Leave"),
        ("leave.days", "Leave days", "2", "Leave"),
        ("approval.status", "Decision", "approved", "Approval"),
        ("approval.approver", "Approver name", "Meera Iyer", "Approval"),
        ("approval.comment", "Approver comment", "Get well soon.", "Approval"),
        ("approval.link", "Link to request", "https://hrms.example/approvals", "Approval"),
        ("payslip.month", "Payslip month", "November 2026", "Payroll"),
        ("payslip.net_pay", "Net pay", "₹48,250.00", "Payroll"),
        ("payslip.link", "Payslip link", "https://hrms.example/me/payslips", "Payroll"),
        ("shift.date", "Shift date", "07 Dec 2026", "Roster"),
        ("shift.name", "Shift name", "Night (20:00–08:00)", "Roster"),
        ("credential.name", "Credential", "Nursing Council Registration", "Compliance"),
        ("credential.expiry_date", "Credential expiry date", "31 Dec 2026", "Compliance"),
        ("offer.position", "Offered position", "Staff Nurse — ICU", "Recruitment"),
        ("offer.ctc", "Offered CTC", "₹6,00,000 per annum", "Recruitment"),
        ("offer.joining_date", "Joining date", "02 Jan 2027", "Recruitment"),
        ("offer.expiry_date", "Offer valid until", "15 Dec 2026", "Recruitment"),
        ("candidate.name", "Candidate name", "Anjali Menon", "Recruitment"),
        ("separation.last_working_day", "Last working day", "31 Jan 2027", "Separation"),
        ("letter.effective_date", "Effective date", "01 Jan 2027", "HR letter"),
        ("letter.new_designation", "New designation", "Senior Staff Nurse", "HR letter"),
        ("letter.old_ctc", "Current CTC", "₹6,00,000 per annum", "HR letter"),
        ("letter.new_ctc", "Revised CTC", "₹6,60,000 per annum", "HR letter"),
        ("letter.reason", "Reason / details", "repeated late arrival in November", "HR letter"),
        ("letter.last_working_day", "Last working day", "31 Jan 2027", "HR letter"),
        ("letter.reference", "Letter reference no.", "HR/2026/0042", "HR letter"),
        ("org.name", "Organisation name", "City General Hospital Group", "Organisation"),
        ("org.hr_email", "HR email", "hr@hospital.example", "Organisation"),
        ("today", "Today's date", "01 Dec 2026", "Organisation"),
    ]]
TEMPLATE_EVENTS: list[dict[str, str]] = [
    {"event": e, "label": lbl, "module": m} for e, lbl, m in [
        ("leave.submitted", "Leave request submitted", "Leave"), ("leave.decided", "Leave request decided", "Leave"),
        ("payslip.ready", "Payslip ready", "Payroll"), ("roster.published", "Roster published", "Roster"),
        ("shift.swap.decided", "Shift swap decided", "Roster"), ("credential.expiring", "Credential expiring", "Compliance"),
        ("approval.pending", "Approval pending (generic)", "Approvals"), ("approval.escalated", "Approval escalated", "Approvals"),
        ("birthday.today", "Birthday greeting", "Engagement"), ("separation.approved", "Separation approved", "Separation"),
        ("user.welcome", "New user account", "Security"), ("user.password_reset_admin", "Password reset by admin", "Security"),
    ]]
DOC_TYPES = {"offer": "offer_letter", "appointment": "appointment_letter", "experience": "experience_certificate",
             "relieving": "relieving_letter", "contract": "contract", "certificate": "certificate", "payslip": "payslip",
             # HR Letters (Company Settings > HR Letters)
             "increment": "increment_letter", "promotion": "promotion_letter", "warning": "warning_letter",
             "termination": "termination_letter", "other_letter": "other_letter"}
_DOC_TYPES_REV = {v: k for k, v in DOC_TYPES.items()}
_KNOWN_FIELDS = {f["key"] for f in MERGE_FIELDS}


def _fields_in(*texts: str | None) -> list[str]:
    seen: list[str] = []
    for t in texts:
        for f in _FIELDS.findall(t or ""):
            if f not in seen:
                seen.append(f)
    return seen


def _tpl_out(d: dict, kind: str) -> dict:
    o = out(d)
    o["kind"] = kind
    o["status"] = "active" if d.get("active") else (d.get("status") if d.get("status") in ("draft", "inactive") else "draft")
    o["merge_fields"] = _fields_in(d.get("subject"), d.get("body"))
    if kind == "document":
        o["doc_type"] = _DOC_TYPES_REV.get(d.get("type"), d.get("type"))
        o.setdefault("locale", "en")
        o.setdefault("subject", None)
        o["event"] = o["channel"] = None
    else:
        o.setdefault("name", f"{d.get('event')} — {d.get('channel')}")
        o["doc_type"] = None
    return o


async def _find_template(template_id: str) -> tuple[dict, str, Any]:
    d = await db.notification_templates.find_one({"_id": template_id})
    if d:
        return d, "notification", db.notification_templates
    d = await db.document_templates.find_one({"_id": template_id})
    if d:
        return d, "document", db.document_templates
    raise NotFound("Template not found", code="NOT_FOUND")


def _validate_tpl(t: dict) -> None:
    fe: dict[str, str] = {}
    if not str(t.get("name") or "").strip():
        fe["name"] = "Required"
    if not str(t.get("body") or "").strip():
        fe["body"] = "Required"
    if t["kind"] == "notification":
        if not t.get("event"):
            fe["event"] = "Required"
        if t.get("channel") not in ("in_app", "email", "sms", "push", "whatsapp"):
            fe["channel"] = "Required"
        if t.get("channel") == "email" and not str(t.get("subject") or "").strip():
            fe["subject"] = "Email needs a subject"
        if t.get("channel") == "sms" and len(t.get("body") or "") > 480:
            fe["body"] = "SMS body is limited to 480 characters (3 segments)"
    elif not t.get("type"):
        fe["doc_type"] = "Required"
    if fe:
        raise BusinessRuleError("Please fix the highlighted fields.", code="VALIDATION_ERROR", details=fe)


def _unknown_fields(t: dict) -> list[str]:
    return [f for f in _fields_in(t.get("subject"), t.get("body")) if f not in _KNOWN_FIELDS]


class TemplateIn(BaseModel):
    kind: str = Field("notification", pattern="^(notification|document)$")
    name: str
    event: str | None = None
    channel: str | None = None
    doc_type: str | None = None
    locale: str = "en"
    subject: str | None = None
    body: str


class TemplatePatch(BaseModel):
    name: str | None = None
    event: str | None = None
    channel: str | None = None
    doc_type: str | None = None
    locale: str | None = None
    subject: str | None = None
    body: str | None = None
    status: str | None = Field(None, pattern="^(draft|inactive)$", description="Activate via POST /{id}/activate")
    version: int | None = None


@router.get("/templates/merge-fields", summary="Merge-field catalogue and notification events for the editor")
async def merge_fields(_: Principal = Depends(require("template.manage"))):
    events = list(TEMPLATE_EVENTS)
    known = {e["event"] for e in events}
    for ev in await db.notification_templates.distinct("event"):
        if ev and ev not in known:
            events.append({"event": ev, "label": ev, "module": ev.split(".")[0].title()})
    return {"fields": MERGE_FIELDS, "events": events}


@router.get("/templates", summary="Notification and document templates in one list")
async def list_templates(kind: str | None = None, channel: str | None = None, status: str | None = None,
                         q: str | None = None, locale: str | None = None, params: PageParams = Depends(page_params),
                         _: Principal = Depends(require("template.manage"))):
    items: list[dict] = []
    if kind in (None, "", "notification"):
        items += [_tpl_out(d, "notification") for d in await db.notification_templates.find({}).to_list(None)]
    if kind in (None, "", "document") and not channel:
        items += [_tpl_out(d, "document") for d in await db.document_templates.find({}).to_list(None)]
    if channel:
        items = [i for i in items if i.get("channel") == channel]
    if status:
        items = [i for i in items if i["status"] == status]
    if locale:
        items = [i for i in items if i.get("locale") == locale]
    if q:
        ql = q.lower()
        items = [i for i in items if any(ql in str(i.get(k) or "").lower() for k in ("name", "event", "subject", "doc_type"))]
    items.sort(key=lambda i: (i["kind"], str(i.get("name") or "").lower()))
    return {"items": items[params.skip: params.skip + params.page_size], "total": len(items), "page": params.page,
            "page_size": params.page_size}


@router.get("/templates/{template_id}")
async def get_template(template_id: str, _: Principal = Depends(require("template.manage"))):
    d, kind, _c = await _find_template(template_id)
    return _tpl_out(d, kind)


@router.post("/templates", status_code=201, summary="Create a template (always starts as a draft)")
async def create_template(body: TemplateIn, request: Request, p: Principal = Depends(require("template.manage"))):
    doc: dict[str, Any] = {"_id": new_id(), "name": body.name.strip(), "locale": body.locale or "en", "subject": body.subject,
                           "body": body.body, "active": False, "status": "draft",
                           "merge_fields": _fields_in(body.subject, body.body)}
    if body.kind == "document":
        doc["type"] = DOC_TYPES.get(body.doc_type or "", body.doc_type)
        coll = db.document_templates
    else:
        doc.update(event=body.event, channel=body.channel)
        coll = db.notification_templates
    _validate_tpl({**doc, "kind": body.kind})
    stamp_new(doc, p.user_id)
    await coll.insert_one(doc)
    await audit("template.create", f"{body.kind}_template", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return _tpl_out(doc, body.kind)


@router.patch("/templates/{template_id}")
async def update_template(template_id: str, body: TemplatePatch, request: Request, p: Principal = Depends(require("template.manage"))):
    before, kind, coll = await _find_template(template_id)
    changes = clean(body.model_dump(exclude={"version", "doc_type", "status"}))
    if kind == "document":
        changes.pop("event", None)
        changes.pop("channel", None)
        if body.doc_type:
            changes["type"] = DOC_TYPES.get(body.doc_type, body.doc_type)
    if body.status:
        changes.update(status=body.status, active=False)
    merged = {**before, **changes, "kind": kind}
    _validate_tpl(merged)
    if merged.get("active") and (bad := _unknown_fields(merged)):
        raise BusinessRuleError(f"This template is active, so unknown merge fields are not allowed: {', '.join(bad)}.",
                                code="UNRESOLVED_MERGE_FIELD", details={"body": f"Unknown: {', '.join(bad)}"})
    changes["merge_fields"] = _fields_in(merged.get("subject"), merged.get("body"))
    doc = await update_versioned(coll, template_id, changes, p.user_id, body.version)
    await audit("template.update", f"{kind}_template", template_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    if kind == "notification":
        await publish("template.updated", {"event": doc.get("event")})
    return _tpl_out(doc, kind)


class ActivateIn(BaseModel):
    version: int | None = None


@router.post("/templates/{template_id}/activate", summary="Activate; supersedes the active one for the same event/channel/locale")
async def activate_template(template_id: str, request: Request, body: ActivateIn | None = None,
                            p: Principal = Depends(require("template.manage"))):
    t, kind, coll = await _find_template(template_id)
    if bad := _unknown_fields(t):
        raise BusinessRuleError(f"Cannot activate: unknown merge field(s) {', '.join('{{' + b + '}}' for b in bad)}.",
                                code="UNRESOLVED_MERGE_FIELD", details={"body": f"Unknown: {', '.join(bad)}"})
    same = ({"event": t.get("event"), "channel": t.get("channel"), "locale": t.get("locale")} if kind == "notification"
            else {"type": t.get("type"), "locale": t.get("locale")})
    await coll.update_many({**same, "_id": {"$ne": template_id}, "active": True},
                           {"$set": {"active": False, "status": "inactive", "superseded_by": template_id}})
    doc = await update_versioned(coll, template_id, {"active": True, "status": "active",
                                                     "merge_fields": _fields_in(t.get("subject"), t.get("body"))},
                                 p.user_id, body.version if body else None)
    await audit("template.activate", f"{kind}_template", template_id, actor_id=p.user_id, before={"active": t.get("active")},
                after={"active": True}, ip=client_ip(request))
    if kind == "notification":
        await publish("template.updated", {"event": doc.get("event")})
    return _tpl_out(doc, kind)


@router.post("/templates/{template_id}/test-send", summary="Send the template with sample data to yourself (in-app)")
async def test_send_template(template_id: str, p: Principal = Depends(require("template.manage"))):
    t, kind, _c = await _find_template(template_id)
    sample: dict = {}
    for f in MERGE_FIELDS:
        cur = sample
        parts = f["key"].split(".")
        for part in parts[:-1]:
            cur = cur.setdefault(part, {})
        cur[parts[-1]] = f["sample"]
    subject, _m1 = render(t.get("subject") or t.get("name") or "", sample)
    text, missing = render(t.get("body") or "", sample)
    await notify("template.test", user_ids=[p.user_id], channels=("in_app",), system=True,
                 title=f"[Test] {subject}"[:200], body=text[:1000])
    channel = t.get("channel")
    msg = ("Test notification added to your inbox." if kind == "document" or channel in (None, "in_app")
           else f"Rendered with sample data and delivered to your in-app inbox ({channel} delivery is not sent for tests).")
    return {"ok": True, "message": msg, "missing_fields": missing}
