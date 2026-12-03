"""Employee separation API (31.1)."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, today_local, utcnow
from app.modules.core_hr import service as core
from app.modules.separation import service as svc
from app.shared import files, policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.sequences import next_code

router = APIRouter(tags=["Employee Separation"])
WF_KEY = "separation.approval"


# ---- schemas ---------------------------------------------------------------------
class SeparationIn(BaseModel):
    employee_id: str | None = Field(None, description="Omit for self-initiated resignation")
    separation_type: str = Field("resignation", description=" | ".join(svc.SEPARATION_TYPES))
    reason_category: str = Field(..., min_length=2, max_length=60)
    reason: str | None = Field(None, max_length=2000)
    resignation_date: dt.date | None = Field(None, description="Defaults to today")
    proposed_lwd: dt.date


class ApproveIn(BaseModel):
    approve: bool = True
    comment: str | None = Field(None, max_length=2000)
    confirmed_lwd: dt.date | None = None
    access_revoke_at: dt.datetime | None = Field(None, description="Override the approved access-revocation time (UTC)")


class ClearanceIn(BaseModel):
    template: bool = Field(False, description="Create the policy's default clearance tasks (other fields ignored)")
    department: str | None = Field(None, min_length=2, max_length=40, examples=["IT", "Finance", "Admin"])
    title: str | None = None
    notes: str | None = None
    owner_user_id: str | None = None
    owner_employee_id: str | None = Field(None, description="Alternative to owner_user_id (the employee's login is used)")
    owner_role: str | None = None
    due_date: dt.date | None = None


class ClearancePatch(BaseModel):
    status: str | None = Field(None, pattern="^(pending|in_progress|completed|waived)$")
    remarks: str | None = None
    owner_user_id: str | None = None
    owner_employee_id: str | None = None
    due_date: dt.date | None = None


class ExitInterviewRecord(BaseModel):
    conducted_on: dt.date
    interviewer_name: str | None = None
    primary_reason: str = Field(..., min_length=1)
    would_rejoin: str | None = Field(None, pattern="^(yes|no|maybe)$")
    rating: int = Field(..., ge=1, le=5)
    comments: str | None = Field(None, max_length=5000)


class ExitRecordIn(BaseModel):
    """Web-portal exit record (handover + exit interview + document names) in one call."""
    handover_status: str | None = Field(None, pattern="^(not_started|pending|in_progress|completed|not_required)$")
    exit_interview: ExitInterviewRecord | None = None
    document_refs: list[str] | None = None


class ExitInterviewIn(BaseModel):
    conducted_on: dt.date
    interviewer: str | None = None
    primary_reason: str | None = None
    feedback: str | None = Field(None, max_length=5000)
    rating: int | None = Field(None, ge=1, le=5)
    would_rejoin: bool | None = None


class ExitPatch(BaseModel):
    handover_status: str | None = Field(None, pattern="^(pending|in_progress|completed|not_required)$")
    handover_to_employee_id: str | None = None
    notes: str | None = None


class CompleteIn(BaseModel):
    separation_date: dt.date | None = Field(None, description="Defaults to the confirmed last working day")
    remarks: str | None = None


class WithdrawIn(BaseModel):
    reason: str = Field(..., min_length=3)


# ---- helpers -----------------------------------------------------------------------
def _can_manage(p: Principal, sep: dict) -> bool:
    return p.can_access("separation.manage", employee_id=sep["employee_id"], department_id=sep.get("department_id"),
                        facility_id=sep.get("facility_id")) and sep["employee_id"] != p.employee_id


def _present(sep: dict, p: Principal) -> dict:
    d = out(sep)
    if not _can_manage(p, sep):
        exit_ = dict(d.get("exit") or {})
        exit_.pop("exit_interview", None)  # confidential to HR
        d["exit"] = exit_
    return d


_EVENT_TITLES = {
    "separation.initiate": "Separation submitted", "separation.terms": "Notice / LWD terms updated",
    "separation.approve": "Approved — last working day confirmed", "separation.reject": "Separation rejected",
    "separation.withdraw": "Withdrawn", "separation.clearance.create": "Clearance task created",
    "separation.clearance.update": "Clearance task updated", "separation.exit_interview": "Exit interview recorded",
    "separation.exit_update": "Exit record updated", "separation.document": "Exit document attached",
    "separation.complete": "Separation completed", "separation.access_revoked": "Application access revoked",
}


async def _views(seps: list[dict], p: Principal, *, detail: bool = False) -> list[dict]:
    """Presentation for the web portal: employee reference, workflow step, clearance progress (+ timeline)."""
    from app.modules.ess.refs import employee_refs, user_refs
    if not seps:
        return []
    emp_refs = await employee_refs([s["employee_id"] for s in seps])
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": [s["employee_id"] for s in seps]}},
                                                        {"employment": 1, "lifecycle_state": 1}).to_list(None)}
    insts = {i["_id"]: i for i in await db.workflow_instances.find(
        {"_id": {"$in": [s.get("workflow_instance_id") for s in seps if s.get("workflow_instance_id")]}}).to_list(None)}
    counts: dict = {}
    async for t in db.separation_clearance_tasks.find({"separation_id": {"$in": [s["_id"] for s in seps]}}, {"separation_id": 1, "status": 1}):
        c = counts.setdefault(t["separation_id"], {"total": 0, "done": 0})
        c["total"] += 1
        c["done"] += t["status"] in ("completed", "waived")
    user_ids = {s.get("initiated_by") for s in seps} | {st.get("decided_by") for i in insts.values() for st in i["steps"]}
    audits: list[dict] = []
    if detail:
        audits = await db.audit_logs.find({"entity_type": "separation", "entity_id": {"$in": [s["_id"] for s in seps]}},
                                          {"action": 1, "entity_id": 1, "actor_id": 1, "timestamp": 1, "after": 1}
                                          ).sort("seq", 1).to_list(500)
        user_ids |= {a.get("actor_id") for a in audits}
    names = await user_refs(user_ids)
    res = []
    for s in seps:
        d = _present(s, p)
        emp = emps.get(s["employee_id"]) or {}
        notice = int((emp.get("employment") or {}).get("notice_days") or 30)
        d["employee"] = emp_refs.get(s["employee_id"])
        d["employee_status"] = emp.get("lifecycle_state")
        d["initiated_by_name"] = (names.get(s.get("initiated_by")) or {}).get("name")
        d["notice_period_days"] = notice
        try:
            d["earliest_lwd"] = (dt.date.fromisoformat(s["resignation_date"]) + dt.timedelta(days=notice)).isoformat()
        except (KeyError, TypeError, ValueError):
            d["earliest_lwd"] = None
        d["clearance"] = counts.get(s["_id"], {"total": 0, "done": 0})
        inst = insts.get(s.get("workflow_instance_id"))
        steps = [st for st in (inst or {}).get("steps", []) if st.get("status") != "skipped"]
        d["approval"] = None if not inst else {
            "instance_id": inst["_id"], "status": inst["status"], "current_step": inst.get("current_step"),
            "step_no": next((n for n, st in enumerate(steps, 1) if st["order"] == inst.get("current_step")), len(steps)),
            "total_steps": len(steps),
            "steps": [{"order": st["order"], "name": st.get("name"), "approver_type": (st.get("approver") or {}).get("type"),
                       "status": st.get("status"), "decision": st.get("decision"), "comment": st.get("comment"),
                       "decided_at": st.get("decided_at"), "decided_by_name": (names.get(st.get("decided_by")) or {}).get("name")}
                      for st in steps]}
        if detail:
            ev = [{"id": a["_id"], "title": _EVENT_TITLES.get(a["action"], a["action"]),
                   "note": (a.get("after") or {}).get("reason") or (a.get("after") or {}).get("department") if isinstance(a.get("after"), dict) else None,
                   "actor_name": (names.get(a.get("actor_id")) or {}).get("name") or "System", "timestamp": a["timestamp"]}
                  for a in audits if a["entity_id"] == s["_id"]]
            for st in steps:
                if st.get("decided_at"):
                    ev.append({"id": f"{inst['_id']}-{st['order']}", "title": f"{st.get('name')}: {'approved' if st['decision'] == 'approve' else 'rejected'}",
                               "note": st.get("comment"), "actor_name": (names.get(st.get("decided_by")) or {}).get("name") or "Approver",
                               "timestamp": st["decided_at"]})
            d["events"] = sorted(ev, key=lambda e: e["timestamp"])
        res.append(d)
    return res


async def _view(sep: dict, p: Principal, *, detail: bool = True) -> dict:
    return (await _views([sep], p, detail=detail))[0]


async def _task_views(tasks: list[dict]) -> list[dict]:
    from app.modules.ess.refs import employee_refs, user_refs
    owners = await user_refs({u for t in tasks for u in (t.get("owner_user_ids") or [])[:1]})
    emps = await employee_refs([t.get("employee_id") for t in tasks])
    res = []
    for t in tasks:
        d = out(t)
        first = (t.get("owner_user_ids") or [None])[0]
        d["owner_id"] = first
        d["owner"] = owners.get(first) if first else ({"id": "", "employee_code": "", "name": (t.get("owner_role") or "").replace("_", " ").title()}
                                                     if t.get("owner_role") else None)
        d["employee"] = emps.get(t.get("employee_id"))
        res.append(d)
    return res


async def _load_for(p: Principal, sep_id: str) -> dict:
    sep = await get_or_404(db.separations, sep_id, "Separation")
    if sep["employee_id"] != p.employee_id and not p.can_access(
            "separation.manage", employee_id=sep["employee_id"], department_id=sep.get("department_id"),
            facility_id=sep.get("facility_id")):
        # approvers on the workflow (e.g. a reporting manager without separation.manage) may read it
        inst = await db.workflow_instances.find_one({"_id": sep.get("workflow_instance_id")}) if sep.get("workflow_instance_id") else None
        approvers = {u for s in (inst or {}).get("steps", []) for u in s.get("approver_user_ids", [])}
        if p.user_id not in approvers:
            raise Forbidden("You do not have access to this separation", code="FORBIDDEN")
    return sep


def _require_manage(p: Principal, sep: dict) -> None:
    p.require("separation.manage")
    if sep["employee_id"] == p.employee_id:
        raise Forbidden("You cannot act on your own separation", code="SELF_APPROVAL_FORBIDDEN")
    p.ensure_access("separation.manage", employee_id=sep["employee_id"], department_id=sep.get("department_id"),
                    facility_id=sep.get("facility_id"))


# ---- initiate ----------------------------------------------------------------------
@router.post("/separations", status_code=201, summary="Initiate exit (employee resignation or HR-initiated)")
async def initiate(body: SeparationIn, request: Request,
                   p: Principal = Depends(require("separation.initiate", "separation.manage", any_of=True))):
    if body.separation_type not in svc.SEPARATION_TYPES:
        raise BusinessRuleError(f"separation_type must be one of {svc.SEPARATION_TYPES}", code="VALIDATION_ERROR")
    employee_id = body.employee_id or p.employee_id
    if not employee_id:
        raise BusinessRuleError("employee_id is required", code="VALIDATION_ERROR")
    emp = await core.get_employee(employee_id)
    employment = emp.get("employment", {})
    self_initiated = employee_id == p.employee_id
    cfg = await policy.value("separation.general", employee=emp)
    if self_initiated:
        p.require("separation.initiate")
        if body.separation_type not in cfg.get("self_initiated_types", ["resignation"]):
            raise Forbidden(f"Employees can only initiate: {cfg.get('self_initiated_types')}", code="FORBIDDEN")
    else:
        p.require("separation.manage")
        p.ensure_access("separation.manage", employee_id=employee_id, department_id=employment.get("department_id"),
                        facility_id=employment.get("facility_id"))
    if await db.separations.find_one({"employee_id": employee_id, "status": {"$in": list(svc.OPEN_STATES)}}, {"_id": 1}):
        raise Conflict("An open separation already exists for this employee", code="SEPARATION_EXISTS")
    # HR may also record the separation of someone Core HR already put on notice (resignation captured there):
    # the existing `resign` transition is reused instead of applying it again.
    already_on_notice = emp["lifecycle_state"] == "on_notice" and not self_initiated \
        and body.separation_type in svc.NOTICE_TYPES
    if emp["lifecycle_state"] not in ("probation", "confirmed") and not already_on_notice:
        raise BusinessRuleError(f"Cannot start a separation for an employee in state {emp['lifecycle_state']}",
                                code="INVALID_TRANSITION")
    resignation_date = body.resignation_date or today_local()
    if body.proposed_lwd < resignation_date:
        raise BusinessRuleError("proposed_lwd cannot be before the resignation date", code="INVALID_DATES")

    sep = {"_id": new_id(), "employee_id": employee_id, "department_id": employment.get("department_id"),
           "facility_id": employment.get("facility_id"), "separation_type": body.separation_type,
           "initiated_by": p.user_id, "initiated_by_type": "employee" if self_initiated else "hr",
           "reason_category": body.reason_category, "reason": body.reason, "submitted_at": utcnow(),
           "resignation_date": resignation_date.isoformat(), "proposed_lwd": body.proposed_lwd.isoformat(),
           "confirmed_lwd": None, "status": "submitted", "core_hr_transition": None,
           "access_revoke_at": None, "access_revoked_at": None,
           "exit": {"handover_status": "pending", "exit_interview": None, "document_refs": [], "separation_date": None},
           "created_at": utcnow(), "created_by": p.user_id, "version": 1,
           "sep_no": await next_code("separation", "SEP-", 5)}
    if already_on_notice:
        sep["core_hr_transition"] = "resign"
    elif body.separation_type in svc.NOTICE_TYPES:
        await core.apply_transition(employee_id, "resign", {"effective_date": resignation_date.isoformat(),
                                                            "last_working_day": body.proposed_lwd.isoformat(),
                                                            "reason": body.reason or body.reason_category},
                                    p.user_id, client_ip(request))
        sep["core_hr_transition"] = "resign"
    await db.separations.insert_one(sep)
    await audit("separation.initiate", "separation", sep["_id"], actor_id=p.user_id, after=sep, ip=client_ip(request))
    await publish("separation.initiated", {"separation_id": sep["_id"], "employee_id": employee_id,
                                           "separation_type": body.separation_type, "proposed_lwd": sep["proposed_lwd"]})
    inst = await wf.start(WF_KEY, record_id=sep["_id"], requester_user_id=p.user_id, requester_employee_id=employee_id,
                          context={"separation_type": body.separation_type, "initiated_by_type": sep["initiated_by_type"]},
                          summary=f"Separation ({body.separation_type}) of {core.full_name(emp)} — proposed LWD {sep['proposed_lwd']}",
                          default_steps=[{"order": 1, "name": "Reporting manager", "approver": {"type": "reporting_manager"}},
                                         {"order": 2, "name": "HR confirmation", "approver": {"type": "hr"}}])
    await db.separations.update_one({"_id": sep["_id"]}, {"$set": {"workflow_instance_id": inst["_id"]}})
    return await _view(await db.separations.find_one({"_id": sep["_id"]}), p, detail=False)


# ---- read --------------------------------------------------------------------------
@router.get("/separations", summary="Separations in my scope (HR / department head)")
async def list_separations(status: str | None = None, employee_id: str | None = None,
                           params: PageParams = Depends(page_params), p: Principal = Depends(require("separation.manage"))):
    filt = p.filter("separation.manage", emp="employee_id", dept="department_id", fac="facility_id")
    if status:
        filt["status"] = {"$in": status.split(",")}
    if employee_id:
        filt["employee_id"] = employee_id
    page = await paginate(db.separations, filt, params, projection={"exit.exit_interview": 0})
    raw = await db.separations.find({"_id": {"$in": [i["id"] for i in page["items"]]}},
                                    {"exit.exit_interview": 0}).to_list(None)
    by_id = {s["_id"]: s for s in raw}
    page["items"] = await _views([by_id[i["id"]] for i in page["items"] if i["id"] in by_id], p)
    return page


@router.get("/separations/mine")
async def my_separations(p: Principal = Depends(get_principal)):
    docs = await db.separations.find({"employee_id": p.employee_id or "__none__"}).sort("created_at", -1).to_list(50)
    return await _views(docs, p, detail=True)


@router.get("/separations/{sep_id}")
async def get_separation(sep_id: str, p: Principal = Depends(get_principal)):
    sep = await _load_for(p, sep_id)
    d = await _view(sep, p)
    d["clearance_tasks"] = await _task_views(await db.separation_clearance_tasks.find({"separation_id": sep_id}).to_list(None))
    return d


# ---- approve / withdraw ----------------------------------------------------------------
@router.post("/separations/{sep_id}/approve", summary="Manager / HR confirm notice & LWD (approve=false rejects)")
async def approve(sep_id: str, body: ApproveIn, request: Request, p: Principal = Depends(get_principal)):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    if sep["status"] != "submitted":
        raise BusinessRuleError(f"Separation is {sep['status']}", code="INVALID_STATE")
    if sep["employee_id"] == p.employee_id:
        raise Forbidden("You cannot approve your own separation", code="SELF_APPROVAL_FORBIDDEN")
    inst = await get_or_404(db.workflow_instances, sep["workflow_instance_id"], "Approval")
    step = next((s for s in inst["steps"] if s["order"] == inst.get("current_step")), None)
    if not step or (p.user_id not in step["approver_user_ids"] and not p.is_super):
        raise Forbidden("You are not an approver for this step", code="FORBIDDEN")
    sets: dict = {}
    if body.confirmed_lwd:
        if body.confirmed_lwd.isoformat() < sep["resignation_date"]:
            raise BusinessRuleError("confirmed_lwd cannot be before the resignation date", code="INVALID_DATES")
        sets["confirmed_lwd"] = body.confirmed_lwd.isoformat()
    if body.access_revoke_at:
        p.require("separation.manage")
        rv = body.access_revoke_at if body.access_revoke_at.tzinfo else body.access_revoke_at.replace(tzinfo=dt.timezone.utc)
        sets["access_revoke_override"] = rv
    if sets:
        await db.separations.update_one({"_id": sep_id}, {"$set": sets})
        await audit("separation.terms", "separation", sep_id, actor_id=p.user_id,
                    before={k: sep.get(k) for k in sets}, after=sets, ip=client_ip(request))
    await wf.decide(inst["_id"], p, "approve" if body.approve else "reject", body.comment, ip=client_ip(request))
    return await _view(await db.separations.find_one({"_id": sep_id}), p, detail=False)


@wf.on_decision(WF_KEY)
async def _decided(inst: dict, status: str, actor: str | None) -> None:
    sep = await db.separations.find_one({"_id": inst["record_id"]})
    if not sep or sep["status"] != "submitted":
        return
    if status == "approved":
        lwd = sep.get("confirmed_lwd") or sep["proposed_lwd"]
        cfg = await policy.value("separation.general", facility_id=sep.get("facility_id"))
        revoke_at = sep.get("access_revoke_override") or svc.revoke_time(cfg.get("access_revocation", "lwd_end"), lwd)
        await db.separations.update_one({"_id": sep["_id"]}, {"$set": {
            "status": "approved", "confirmed_lwd": lwd, "approved_at": utcnow(), "approved_by": actor,
            "access_revoke_at": revoke_at}})
        if sep.get("core_hr_transition") == "resign" and lwd != sep["proposed_lwd"]:
            emp = await db.employees.find_one({"_id": sep["employee_id"]}, {"separation": 1})
            before = (emp or {}).get("separation", {}).get("last_working_day")
            await db.employees.update_one({"_id": sep["employee_id"]}, {"$set": {
                "separation.last_working_day": lwd, "updated_at": utcnow(), "updated_by": actor}, "$inc": {"version": 1}})
            await core.write_history(sep["employee_id"], "lwd_confirmed", before, lwd, lwd, actor, "separation approval")
        sep = await db.separations.find_one({"_id": sep["_id"]})
        await svc.create_default_clearance(sep, actor)
        await audit("separation.approve", "separation", sep["_id"], actor_id=actor,
                    after={"confirmed_lwd": lwd, "access_revoke_at": revoke_at})
        await publish("separation.approved", {"separation_id": sep["_id"], "employee_id": sep["employee_id"],
                                              "confirmed_lwd": lwd})
        await notify("separation.approved", employee_ids=[sep["employee_id"]], title="Your separation was approved",
                     body=f"Confirmed last working day: {lwd}", dedupe_key=f"sep-approved-{sep['_id']}")
        if revoke_at and revoke_at <= utcnow():
            await svc.revoke_access(sep, actor, "approved revocation time reached")
    else:
        await db.separations.update_one({"_id": sep["_id"]}, {"$set": {"status": "rejected", "decided_by": actor,
                                                                       "decided_at": utcnow()}})
        await _undo_notice(sep, actor, "separation rejected")
        await audit("separation.reject", "separation", sep["_id"], actor_id=actor)


async def _undo_notice(sep: dict, actor: str | None, reason: str) -> None:
    if sep.get("core_hr_transition") != "resign":
        return
    emp = await db.employees.find_one({"_id": sep["employee_id"]}, {"lifecycle_state": 1})
    if emp and emp.get("lifecycle_state") == "on_notice":
        await core.apply_transition(sep["employee_id"], "withdraw_resignation",
                                    {"effective_date": today_local().isoformat(), "reason": reason}, actor)


@router.post("/separations/{sep_id}/withdraw", summary="Employee withdraws a resignation before approval")
async def withdraw(sep_id: str, body: WithdrawIn, request: Request, p: Principal = Depends(get_principal)):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    if sep["status"] != "submitted":
        raise BusinessRuleError("Only a submitted separation can be withdrawn", code="INVALID_STATE")
    if sep["employee_id"] != p.employee_id and sep["initiated_by"] != p.user_id:
        raise Forbidden("Only the initiator can withdraw", code="FORBIDDEN")
    await wf.cancel_for_record(WF_KEY, sep_id, p.user_id, body.reason)
    await db.separations.update_one({"_id": sep_id}, {"$set": {"status": "withdrawn", "withdrawn_at": utcnow(),
                                                               "withdraw_reason": body.reason}})
    await _undo_notice(sep, p.user_id, body.reason)
    await audit("separation.withdraw", "separation", sep_id, actor_id=p.user_id, after={"reason": body.reason},
                ip=client_ip(request))
    return await _view(await db.separations.find_one({"_id": sep_id}), p, detail=False)


# ---- clearance ------------------------------------------------------------------------
@router.post("/separations/{sep_id}/clearance-tasks", status_code=201, summary="Add a clearance task (IT/Finance/Admin…)")
async def add_task(sep_id: str, body: ClearanceIn, p: Principal = Depends(require("separation.manage"))):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    _require_manage(p, sep)
    if sep["status"] not in ("approved",):
        raise BusinessRuleError("Clearance tasks are added after the separation is approved", code="INVALID_STATE")
    if body.template:
        if await db.separation_clearance_tasks.count_documents({"separation_id": sep_id}):
            raise BusinessRuleError("Clearance tasks already exist for this separation", code="CLEARANCE_EXISTS",
                                    status_code=409)
        return await _task_views(await svc.create_default_clearance(sep, p.user_id))
    if not body.department or not body.due_date:
        raise BusinessRuleError("department and due_date are required", code="VALIDATION_ERROR")
    data = body.model_dump(mode="json", exclude={"template", "owner_employee_id"})
    if body.owner_employee_id and not body.owner_user_id:
        data["owner_user_id"] = await _user_of(body.owner_employee_id)
    if not data.get("owner_user_id") and not body.owner_role:
        raise BusinessRuleError("owner_user_id or owner_role is required", code="VALIDATION_ERROR")
    task = await svc.add_clearance_task(sep, data, p.user_id)
    return out(task)


async def _user_of(employee_id: str) -> str:
    u = await db.users.find_one({"employee_id": employee_id, "status": "active"}, {"_id": 1})
    if not u:
        raise BusinessRuleError("The selected owner has no active login", code="VALIDATION_ERROR")
    return u["_id"]


@router.get("/separations/{sep_id}/clearance-tasks")
async def list_tasks(sep_id: str, p: Principal = Depends(get_principal)):
    await _load_for(p, sep_id)
    return await _task_views(await db.separation_clearance_tasks.find({"separation_id": sep_id}).sort("created_at", 1).to_list(None))


@router.get("/clearance-tasks/mine", summary="Clearance tasks routed to me / my role")
async def my_tasks(status: str | None = "pending,in_progress", p: Principal = Depends(get_principal)):
    q: dict = {"$or": [{"owner_user_ids": p.user_id}, {"owner_role": {"$in": p.role_codes}}]}
    if status:
        q["status"] = {"$in": status.split(",")}
    open_seps = [s["_id"] for s in await db.separations.find({"status": {"$in": ["approved", "completed"]}}, {"_id": 1}).to_list(None)]
    q["separation_id"] = {"$in": open_seps}
    return await _task_views(await db.separation_clearance_tasks.find(q).sort("due_date", 1).to_list(500))


@router.patch("/clearance-tasks/{task_id}")
async def update_task(task_id: str, body: ClearancePatch, request: Request, p: Principal = Depends(get_principal)):
    task = await get_or_404(db.separation_clearance_tasks, task_id, "Clearance task")
    sep = await get_or_404(db.separations, task["separation_id"], "Separation")
    is_owner = p.user_id in task.get("owner_user_ids", []) or (task.get("owner_role") in p.role_codes)
    manager = p.has("separation.manage") and _can_manage(p, sep)
    if not (is_owner or manager) or sep["employee_id"] == p.employee_id:
        raise Forbidden("Only the task owner or HR can update this clearance task", code="FORBIDDEN")
    if sep["status"] != "approved":
        raise BusinessRuleError(f"Separation is {sep['status']}", code="INVALID_STATE")
    if task["status"] in ("completed", "waived") and body.status not in (None, "pending", "in_progress"):
        raise BusinessRuleError("Task already closed", code="INVALID_STATE")
    sets: dict = {}
    if body.status:
        if body.status == "waived" and not manager:
            raise Forbidden("Only HR can waive a clearance task", code="FORBIDDEN")
        if body.status in ("pending", "in_progress") and task["status"] in ("completed", "waived") and not manager:
            raise Forbidden("Only HR can reopen a clearance task", code="FORBIDDEN")
        sets["status"] = body.status
        if body.status in ("completed", "waived"):
            sets.update(completed_at=utcnow(), completed_by=p.user_id)
        else:
            sets.update(completed_at=None, completed_by=None)
    if body.remarks is not None:
        sets["remarks"] = body.remarks
    if body.owner_employee_id and not body.owner_user_id:
        body.owner_user_id = await _user_of(body.owner_employee_id)
    if body.owner_user_id or body.due_date:
        if not manager:
            raise Forbidden("Only HR can reassign or reschedule", code="FORBIDDEN")
        if body.owner_user_id:
            sets.update(owner_user_id=body.owner_user_id, owner_user_ids=[body.owner_user_id])
        if body.due_date:
            sets["due_date"] = body.due_date.isoformat()
    if not sets:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    sets["updated_at"], sets["updated_by"] = utcnow(), p.user_id
    await db.separation_clearance_tasks.update_one({"_id": task_id}, {"$set": sets})
    await audit("separation.clearance.update", "separation", sep["_id"], actor_id=p.user_id,
                before={k: task.get(k) for k in sets}, after={**sets, "task_id": task_id}, ip=client_ip(request))
    remaining = await db.separation_clearance_tasks.count_documents(
        {"separation_id": sep["_id"], "status": {"$nin": ["completed", "waived"]}})
    if remaining == 0:
        await publish("separation.clearance_completed", {"separation_id": sep["_id"], "employee_id": sep["employee_id"]})
    return (await _task_views([await db.separation_clearance_tasks.find_one({"_id": task_id})]))[0]


# ---- exit record ------------------------------------------------------------------------
@router.post("/separations/{sep_id}/exit-interview", summary="Record exit interview (HR-confidential)")
async def exit_interview(sep_id: str, body: ExitInterviewIn, request: Request, p: Principal = Depends(require("separation.manage"))):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    _require_manage(p, sep)
    if sep["status"] not in ("approved", "completed"):
        raise BusinessRuleError("Exit interview is recorded for an approved separation", code="INVALID_STATE")
    data = {**body.model_dump(mode="json"), "recorded_by": p.user_id, "recorded_at": utcnow()}
    await db.separations.update_one({"_id": sep_id}, {"$set": {"exit.exit_interview": data}})
    await audit("separation.exit_interview", "separation", sep_id, actor_id=p.user_id,
                after={"conducted_on": data["conducted_on"]}, ip=client_ip(request))
    return _present(await db.separations.find_one({"_id": sep_id}), p)


@router.patch("/separations/{sep_id}/exit", summary="Handover status / notes")
async def exit_patch(sep_id: str, body: ExitPatch, request: Request, p: Principal = Depends(require("separation.manage"))):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    _require_manage(p, sep)
    sets = {f"exit.{k}": v for k, v in body.model_dump(exclude_none=True).items()}
    if not sets:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    await db.separations.update_one({"_id": sep_id}, {"$set": sets})
    await audit("separation.exit_update", "separation", sep_id, actor_id=p.user_id,
                before={k: (sep.get("exit") or {}).get(k.split(".", 1)[1]) for k in sets}, after=sets, ip=client_ip(request))
    return _present(await db.separations.find_one({"_id": sep_id}), p)


_HANDOVER_IN = {"not_started": "pending"}


@router.put("/separations/{sep_id}/exit-record", summary="Update handover status, exit interview and document names at once")
async def exit_record(sep_id: str, body: ExitRecordIn, request: Request, p: Principal = Depends(require("separation.manage"))):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    _require_manage(p, sep)
    if sep["status"] != "approved":
        raise BusinessRuleError("The exit record can be updated only while the separation is approved and not completed",
                                code="INVALID_STATE")
    sets: dict = {}
    if body.handover_status:
        sets["exit.handover_status"] = _HANDOVER_IN.get(body.handover_status, body.handover_status)
    if body.exit_interview:
        ei = body.exit_interview
        if ei.conducted_on > today_local():
            raise BusinessRuleError("The exit interview date cannot be in the future", code="INVALID_DATES")
        interviewer = ei.interviewer_name
        if not interviewer:
            from app.modules.ess.refs import user_refs
            interviewer = ((await user_refs([p.user_id])).get(p.user_id) or {}).get("name")
        sets["exit.exit_interview"] = {
            "conducted_on": ei.conducted_on.isoformat(), "interviewer": interviewer, "primary_reason": ei.primary_reason,
            "feedback": ei.comments, "rating": ei.rating,
            "would_rejoin": {"yes": True, "no": False}.get(ei.would_rejoin or ""), "would_rejoin_choice": ei.would_rejoin,
            "recorded_by": p.user_id, "recorded_at": utcnow()}
    if body.document_refs is not None:
        existing = {d.get("filename"): d for d in (sep.get("exit") or {}).get("document_refs", []) if isinstance(d, dict)}
        sets["exit.document_refs"] = [existing.get(n) or {"file_id": None, "filename": n, "document_type": "reference",
                                                           "uploaded_at": utcnow(), "uploaded_by": p.user_id}
                                      for n in dict.fromkeys(x.strip() for x in body.document_refs if x and x.strip())]
    if not sets:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    await db.separations.update_one({"_id": sep_id}, {"$set": sets, "$inc": {"version": 1}})
    await audit("separation.exit_interview" if body.exit_interview else "separation.exit_update", "separation", sep_id,
                actor_id=p.user_id, before={k: (sep.get("exit") or {}).get(k.split(".", 1)[1]) for k in sets if k != "exit.exit_interview"},
                after={k: v for k, v in sets.items() if k != "exit.exit_interview"} | (
                    {"exit_interview_on": sets["exit.exit_interview"]["conducted_on"]} if body.exit_interview else {}),
                ip=client_ip(request))
    return await _view(await db.separations.find_one({"_id": sep_id}), p)


@router.post("/separations/{sep_id}/documents", status_code=201, summary="Attach exit documents (relieving letter, NOC…)")
async def exit_document(sep_id: str, request: Request, file: UploadFile = File(...),
                        document_type: str = Query("exit_document", max_length=60),
                        p: Principal = Depends(require("separation.manage"))):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    _require_manage(p, sep)
    f = await files.save_upload(file, owner_type="separation", owner_id=sep_id, uploaded_by=p.user_id)
    ref = {"file_id": f["_id"], "filename": f["filename"], "document_type": document_type, "uploaded_at": utcnow(),
           "uploaded_by": p.user_id}
    await db.separations.update_one({"_id": sep_id}, {"$push": {"exit.document_refs": ref}})
    await audit("separation.document", "separation", sep_id, actor_id=p.user_id,
                after={"file_id": f["_id"], "document_type": document_type}, ip=client_ip(request))
    return {**ref, "url": files.signed_url(f["_id"])}


# ---- complete & access ------------------------------------------------------------------
@router.post("/separations/{sep_id}/complete", summary="HR finalises the separation (Core HR exit_complete / terminate)")
async def complete(sep_id: str, body: CompleteIn, request: Request,
                   p: Principal = Depends(require("separation.manage", "employee.lifecycle.approve"))):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    _require_manage(p, sep)
    if sep["status"] != "approved":
        raise BusinessRuleError(f"Only an approved separation can be completed (status: {sep['status']})", code="INVALID_STATE")
    open_tasks = await db.separation_clearance_tasks.find(
        {"separation_id": sep_id, "status": {"$nin": ["completed", "waived"]}}, {"department": 1, "status": 1}).to_list(None)
    if open_tasks:
        raise BusinessRuleError("Clearance is not complete", code="CLEARANCE_PENDING",
                                details={"pending": [{"task_id": t["_id"], "department": t["department"]} for t in open_tasks]})
    sep_date = (body.separation_date.isoformat() if body.separation_date else sep["confirmed_lwd"])
    action = "exit_complete" if sep.get("core_hr_transition") == "resign" else "terminate"
    await core.apply_transition(sep["employee_id"], action, {"effective_date": sep_date,
                                                             "reason": body.remarks or f"separation {sep['separation_type']}"},
                                p.user_id, client_ip(request))
    await db.separations.update_one({"_id": sep_id, "status": "approved"}, {"$set": {
        "status": "completed", "exit.separation_date": sep_date, "completed_at": utcnow(), "completed_by": p.user_id,
        "completion_remarks": body.remarks}, "$inc": {"version": 1}})
    await audit("separation.complete", "separation", sep_id, actor_id=p.user_id,
                after={"separation_date": sep_date, "core_hr_action": action}, ip=client_ip(request))
    await publish("separation.completed", {"separation_id": sep_id, "employee_id": sep["employee_id"],
                                           "separation_type": sep["separation_type"], "separation_date": sep_date,
                                           "last_working_day": sep["confirmed_lwd"]})
    sep = await db.separations.find_one({"_id": sep_id})
    cfg = await policy.value("separation.general", facility_id=sep.get("facility_id"))
    if cfg.get("access_revocation") == "on_completion" or (sep.get("access_revoke_at") and sep["access_revoke_at"] <= utcnow()):
        await svc.revoke_access(sep, p.user_id, "separation completed")
    return await _view(await db.separations.find_one({"_id": sep_id}), p, detail=False)


@router.post("/separations/{sep_id}/revoke-access", summary="Revoke application access now (HR override)")
async def revoke_now(sep_id: str, _request: Request, p: Principal = Depends(require("separation.manage", "user.manage"))):
    sep = await get_or_404(db.separations, sep_id, "Separation")
    _require_manage(p, sep)
    if sep["status"] not in ("approved", "completed"):
        raise BusinessRuleError("Access is revoked only for an approved separation", code="INVALID_STATE")
    done = await svc.revoke_access(sep, p.user_id, "manual revocation by HR")
    return {"revoked": done, "separation": _present(await db.separations.find_one({"_id": sep_id}), p)}
