"""Module 6 — Leave: apply / approve / reject / cancel, approval queue, team calendar.

Approval runs through the shared WorkflowEngine (key `leave.approval`). Final approval writes
status + ledger deduction in one transaction, then publishes `leave.approved` with the
cross-module payload {leave_request_id, employee_id, from_date, to_date, half_day, unpaid, days}.
Sensitive (medical) reasons are never logged and are hidden from non-HR approvers per policy.
"""
from __future__ import annotations

from decimal import Decimal

from fastapi import APIRouter, Depends, File, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db, transaction
from app.core.deps import client_ip, get_principal
from app.core.errors import BusinessRuleError, Forbidden
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, parse_date, today_local, utcnow
from app.modules.core_hr.service import employee_brief, full_name, get_employee
from app.modules.leave import service as svc
from app.modules.leave.router import scope_check, scoped_employee_ids, user_names
from app.shared import files, policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish, subscribe
from app.shared.notifications import notify

router = APIRouter(prefix="/leave", tags=["Leave"])

WF_KEY = "leave.approval"
DATE = r"^\d{4}-\d{2}-\d{2}$"
_AUDIT_FIELDS = ("employee_id", "leave_type_code", "from_date", "to_date", "half_day", "half_day_session", "days",
                 "unpaid", "status", "applied_by", "on_behalf")  # never the reason / attachments


def _audit_view(req: dict) -> dict:
    return {k: req.get(k) for k in _AUDIT_FIELDS}


def payload(req: dict) -> dict:
    """Exact cross-module event payload (conventions doc)."""
    return {"leave_request_id": req["_id"], "employee_id": req["employee_id"], "from_date": req["from_date"],
            "to_date": req["to_date"], "half_day": bool(req.get("half_day")), "unpaid": bool(req.get("unpaid")),
            "days": float(svc.to_dec(req["days"]))}


async def _hide_reason(req: dict, p: Principal, types: dict) -> bool:
    if req["employee_id"] == p.employee_id or svc.is_hr(p):
        return False
    t = types.get(req["leave_type_code"]) or {}
    emp = await db.employees.find_one({"_id": req["employee_id"]}, {"employment.facility_id": 1})
    pol = await svc.effective_policy(req["leave_type_code"], (emp or {}).get("employment", {}).get("facility_id"), req["from_date"])
    if pol.get("hide_reason_from_approvers") is not None:
        return bool(pol["hide_reason_from_approvers"])
    privacy = await policy.value("leave.privacy")
    return bool(t.get("sensitive") and privacy.get("hide_sensitive_reason", True))


def can_cancel(req: dict, p: Principal) -> bool:
    """Mirror of the cancel endpoint's rules (UI hint only; the endpoint re-checks, incl. period locks)."""
    if req["status"] not in ("pending", "approved"):
        return False
    own = req["employee_id"] == p.employee_id or req.get("applied_by") == p.user_id
    has_cancel = p.has("leave.cancel") and p.can_access("leave.cancel", employee_id=req["employee_id"],
                                                         department_id=req.get("department_id"), facility_id=req.get("facility_id"))
    if req["status"] == "pending":
        return own or has_cancel
    return has_cancel or (req["employee_id"] == p.employee_id and today_local().isoformat() < req["from_date"])


async def present(req: dict, p: Principal, types: dict | None = None) -> dict:
    types = types or await svc.types_map()
    d = out(req)
    if await _hide_reason(req, p, types):
        d["reason"] = None
        d["attachment_file_ids"] = []
        d["reason_hidden"] = True
    d["can_cancel"] = can_cancel(req, p)
    return d


async def approver_info(reqs: list[dict]) -> dict[str, dict]:
    """leave_request id -> {user_ids, employee_id, name} of the pending approver(s) (or the decider)."""
    inst_ids = [r["workflow_instance_id"] for r in reqs if r.get("workflow_instance_id")]
    insts = {i["_id"]: i for i in await db.workflow_instances.find(
        {"_id": {"$in": inst_ids}}, {"pending_approver_ids": 1, "steps": 1}).to_list(None)}
    wanted: dict[str, list[str]] = {}
    for r in reqs:
        inst = insts.get(r.get("workflow_instance_id")) or {}
        uids = list(inst.get("pending_approver_ids") or []) if r["status"] == "pending" else \
            [u for u in [r.get("decided_by")] if u]
        wanted[r["_id"]] = uids
    all_ids = [u for v in wanted.values() for u in v]
    names = await user_names(all_ids)
    users = {u["_id"]: u.get("employee_id") for u in await db.users.find({"_id": {"$in": all_ids}}, {"employee_id": 1}).to_list(None)}
    res = {}
    for rid, uids in wanted.items():
        if uids:
            res[rid] = {"user_ids": uids, "employee_id": users.get(uids[0]), "name": " / ".join(n for n in (names.get(u) for u in uids) if n)}
    return res


# ---- attachments -------------------------------------------------------------------------------------
@router.post("/attachments", status_code=201, summary="Upload a supporting document (e.g. medical certificate)")
async def upload_attachment(file: UploadFile = File(...), p: Principal = Depends(get_principal)):
    doc = await files.save_upload(file, owner_type="leave_request", owner_id=None, uploaded_by=p.user_id)
    return {"file_id": doc["_id"], "filename": doc["filename"], "size": doc["size"]}


# ---- apply -------------------------------------------------------------------------------------------
class ApplyIn(BaseModel):
    employee_id: str | None = Field(None, description="On behalf of (leave.apply.onbehalf); default self")
    leave_type_code: str
    from_date: str = Field(..., pattern=DATE)
    to_date: str = Field(..., pattern=DATE)
    half_day: bool = False
    half_day_session: str | None = Field(None, pattern="^(first|second)$")
    reason: str | None = Field(None, max_length=2000)
    attachment_file_ids: list[str] = Field(default_factory=list)
    client_request_id: str | None = Field(None, min_length=8, max_length=64, description="Idempotency key")


async def _resolve_applicant(body: ApplyIn, p: Principal) -> tuple[dict, bool]:
    emp_id = body.employee_id or p.employee_id
    if not emp_id:
        raise Forbidden("No employee record to apply for", code="FORBIDDEN")
    emp = await get_employee(emp_id)
    on_behalf = emp_id != p.employee_id
    if on_behalf:
        p.require("leave.apply.onbehalf")
        scope_check(p, "leave.apply.onbehalf", emp)
    else:
        p.require("leave.apply.self")
    if emp.get("lifecycle_state") not in svc.EMPLOYED:
        raise BusinessRuleError(f"Employee is {emp.get('lifecycle_state')}", code="NOT_ELIGIBLE")
    return emp, on_behalf


async def evaluate(body: ApplyIn, emp: dict, *, exclude_id: str | None = None, preview: bool = False) -> dict:
    """All apply-time validations. Raises the spec error codes; returns days, balance, warnings, impact."""
    t = await svc.get_type(body.leave_type_code)
    fac = emp["employment"].get("facility_id")
    if t.get("facility_scope") and fac not in t["facility_scope"]:
        raise BusinessRuleError("Leave type not offered at this facility", code="NOT_ELIGIBLE")
    if body.to_date < body.from_date:
        raise BusinessRuleError("to_date is before from_date", code="VALIDATION_ERROR")
    if (parse_date(body.to_date) - parse_date(body.from_date)).days > 366:
        raise BusinessRuleError("Leave span too long", code="VALIDATION_ERROR")
    pol = await svc.effective_policy(t["code"], fac, body.from_date)
    if body.half_day:
        allowed = t.get("half_day_allowed", True) if pol.get("half_day_allowed") is None else pol["half_day_allowed"]
        if not allowed:
            raise BusinessRuleError("Half-day is not allowed for this leave type", code="HALF_DAY_NOT_ALLOWED")
        if body.from_date != body.to_date:
            raise BusinessRuleError("A half-day leave covers a single date", code="VALIDATION_ERROR")
    today = today_local()
    general = await policy.value("leave.general", employee=emp)
    if parse_date(body.from_date) < today:
        back = int(general.get("allow_backdated_days", 7))
        if (today - parse_date(body.from_date)).days > back:
            raise BusinessRuleError(f"Back-dated leave is allowed up to {back} days", code="BACKDATE_LIMIT")
    problem = svc.eligibility_problem(emp, pol, body.from_date)
    if problem:
        raise BusinessRuleError(problem, code="NOT_ELIGIBLE")
    notice = int(pol.get("min_notice_days") or 0)
    if notice and (parse_date(body.from_date) - today).days < notice:
        raise BusinessRuleError(f"{t['name']} needs {notice} day(s) notice", code="MIN_NOTICE",
                                details={"min_notice_days": notice})
    for b in pol.get("blackout_dates") or []:
        if body.from_date <= b["to"] and body.to_date >= b["from"]:
            raise BusinessRuleError(f"Leave is blocked between {b['from']} and {b['to']}", code="BLACKOUT_PERIOD")
    counted = await svc.count_days(emp, pol, body.from_date, body.to_date, body.half_day)
    days: Decimal = counted["days"]
    if days <= 0:
        raise BusinessRuleError("The selected dates are all holidays / weekly-offs", code="NO_WORKING_DAYS",
                                details={"excluded_dates": counted["excluded_dates"]})
    if pol.get("max_consecutive_days") and days > svc.to_dec(pol["max_consecutive_days"]):
        raise BusinessRuleError(f"Maximum {pol['max_consecutive_days']} day(s) at once", code="MAX_CONSECUTIVE_EXCEEDED")
    docs_required = pol.get("docs_required_after_days") is not None and days > svc.to_dec(pol["docs_required_after_days"])
    if docs_required and not body.attachment_file_ids and not preview:  # preview reports it so the UI can ask for a file
        raise BusinessRuleError(f"A supporting document is required beyond {pol['docs_required_after_days']} day(s)",
                                code="DOCUMENT_REQUIRED")
    for fid in body.attachment_file_ids:
        if not await db.files.find_one({"_id": fid}, {"_id": 1}):
            raise BusinessRuleError(f"Attachment {fid} not found", code="VALIDATION_ERROR")
    # overlap with pending / approved leave (two half-days in different sessions may share a date)
    q: dict = {"employee_id": emp["_id"], "status": {"$in": ["pending", "approved"]},
               "from_date": {"$lte": body.to_date}, "to_date": {"$gte": body.from_date}}
    if exclude_id:
        q["_id"] = {"$ne": exclude_id}
    for o in await db.leave_requests.find(q).to_list(None):
        if body.half_day and o.get("half_day") and o.get("half_day_session") and body.half_day_session \
                and o["half_day_session"] != body.half_day_session:
            continue
        raise BusinessRuleError(f"Overlaps leave {o['from_date']}..{o['to_date']} ({o['status']})", code="OVERLAPPING_LEAVE",
                                details={"leave_request_id": o["_id"]})
    unpaid = not t.get("paid", True)
    balance = available = None
    if not unpaid:
        balance = await svc.balance_of(emp["_id"], t["code"])
        available = balance - await svc.pending_days(emp["_id"], t["code"], exclude_id) \
            - await svc.pending_encash_days(emp["_id"], t["code"])
        floor = -svc.to_dec(pol.get("negative_limit")) if pol.get("negative_balance_allowed") else svc.ZERO
        if available - days < floor:
            raise BusinessRuleError(f"Insufficient {t['name']} balance", code="INSUFFICIENT_BALANCE",
                                    details={"balance": float(balance), "available": float(available),
                                             "requested": float(days)})
    from app.modules.leave.blackouts import check_blackout
    await check_blackout(emp, t["code"], body.from_date, body.to_date)
    warnings = []
    conc = await policy.value("leave.concurrency", employee=emp)
    if conc.get("max_off_per_department"):
        dept = emp["employment"].get("department_id")
        for ds in counted["counted_dates"]:
            n = await db.leave_requests.count_documents({"department_id": dept, "status": "approved",
                                                         "from_date": {"$lte": ds}, "to_date": {"$gte": ds}})
            if n >= int(conc["max_off_per_department"]):
                if conc.get("action") == "block":
                    raise BusinessRuleError(f"Department already has {n} staff on leave on {ds}", code="CONCURRENCY_LIMIT")
                warnings.append({"code": "CONCURRENCY_LIMIT", "date": ds, "on_leave": n})
    impact = await svc.roster_impact(emp["_id"], body.from_date, body.to_date)
    if impact["below_min_count"]:
        warnings.append({"code": "COVERAGE_BELOW_MIN", "count": impact["below_min_count"]})
    return {"type": t, "policy": pol, "days": days, "unpaid": unpaid, "balance": balance, "available": available,
            "counted_dates": counted["counted_dates"], "excluded_dates": counted["excluded_dates"],
            "warnings": warnings, "roster_impact": impact, "docs_required": docs_required}


@router.post("/requests/preview", summary="Dry run: charged days, balance, roster impact (no write)")
async def preview(body: ApplyIn, p: Principal = Depends(get_principal)):
    emp, _ = await _resolve_applicant(body, p)
    ev = await evaluate(body, emp, preview=True)
    return {k: v for k, v in ev.items() if k not in ("type", "policy")} | {"leave_type_code": ev["type"]["code"]}


@router.post("/requests", status_code=201, summary="Apply for leave (self or on behalf); returns balance + roster impact")
async def apply(body: ApplyIn, request: Request, p: Principal = Depends(get_principal)):
    emp, on_behalf = await _resolve_applicant(body, p)
    if body.client_request_id:
        existing = await db.leave_requests.find_one({"employee_id": emp["_id"], "client_request_id": body.client_request_id})
        if existing:
            return await present(existing, p) | {"duplicate": True}
    ev = await evaluate(body, emp)
    t = ev["type"]
    emp_user = await db.users.find_one({"employee_id": emp["_id"]}, {"_id": 1})
    req = {"_id": new_id(), "employee_id": emp["_id"], "department_id": emp["employment"].get("department_id"),
           "facility_id": emp["employment"].get("facility_id"), "leave_type_code": t["code"],
           "from_date": body.from_date, "to_date": body.to_date, "half_day": body.half_day,
           "half_day_session": body.half_day_session if body.half_day else None, "days": ev["days"], "unpaid": ev["unpaid"],
           "reason": body.reason, "attachment_file_ids": body.attachment_file_ids, "status": "pending", "approvals": [],
           "counted_dates": ev["counted_dates"], "excluded_dates": ev["excluded_dates"], "warnings": ev["warnings"],
           "roster_impact": ev["roster_impact"], "policy_id": ev["policy"].get("policy_id"),
           "applied_by": p.user_id, "on_behalf": on_behalf, "client_request_id": body.client_request_id,
           "created_at": utcnow(), "updated_at": utcnow(), "version": 1}
    await db.leave_requests.insert_one(req)
    for fid in body.attachment_file_ids:
        await db.files.update_one({"_id": fid, "owner_id": None}, {"$set": {"owner_id": req["_id"]}})
    steps = (await policy.value("leave.approval", employee=emp)).get("default_steps")
    inst = await wf.start(WF_KEY, record_id=req["_id"], requester_user_id=(emp_user or {}).get("_id") or p.user_id,
                          requester_employee_id=emp["_id"],
                          context={"days": float(ev["days"]), "leave_type_code": t["code"], "unpaid": ev["unpaid"],
                                   "below_min": ev["roster_impact"]["below_min_count"]},
                          summary=f"{t['name']} for {full_name(emp)}: {body.from_date} to {body.to_date} ({ev['days']} day(s))",
                          default_steps=steps)
    await db.leave_requests.update_one({"_id": req["_id"]}, {"$set": {"workflow_instance_id": inst["_id"]}})
    req = await db.leave_requests.find_one({"_id": req["_id"]})
    await publish("leave.applied", {**payload(req), "leave_type_code": t["code"], "workflow_instance_id": inst["_id"]})
    await audit("leave.apply", "leave_request", req["_id"], actor_id=p.user_id, after=_audit_view(req), ip=client_ip(request))
    if ev["roster_impact"]["below_min_count"] and inst.get("pending_approver_ids"):
        await notify("leave.coverage_warning", user_ids=inst["pending_approver_ids"], channels=("in_app",),
                     title="Leave request affects minimum coverage",
                     body=f"{full_name(emp)}: {ev['roster_impact']['below_min_count']} shift(s) would fall below minimum",
                     dedupe_key=f"leave-cov-{req['_id']}")
    res = await present(req, p)
    res.update(balance=ev["balance"], available_after=(ev["available"] - ev["days"]) if ev["available"] is not None else None)
    return res


# ---- workflow decision handlers -----------------------------------------------------------------------
def _approvals_from(inst: dict) -> list[dict]:
    return [{"step": s["order"], "name": s.get("name"), "status": s.get("status"), "decided_by": s.get("decided_by"),
             "comment": s.get("comment"), "decided_at": s.get("decided_at")} for s in inst.get("steps", [])]


@subscribe("workflow.step.completed")
async def _step_completed(evt: dict) -> None:
    if evt.get("key") != WF_KEY:
        return
    inst = await db.workflow_instances.find_one({"_id": evt["instance_id"]})
    if inst:
        await db.leave_requests.update_one({"_id": inst["record_id"]}, {"$set": {"approvals": _approvals_from(inst)}})


@wf.on_decision(WF_KEY)
async def _leave_decided(inst: dict, status: str, actor: str | None) -> None:
    req = await db.leave_requests.find_one({"_id": inst["record_id"]})
    if not req or req["status"] != "pending":
        return
    if status == "approved":
        await finalize_approval(req, actor, _approvals_from(inst))
        return
    comment = next((s.get("comment") for s in inst.get("steps", []) if s.get("status") == "rejected"), None)
    res = await db.leave_requests.update_one({"_id": req["_id"], "status": "pending"}, {"$set": {
        "status": "rejected", "rejection_reason": comment, "decided_by": actor, "decided_at": utcnow(),
        "approvals": _approvals_from(inst), "updated_at": utcnow()}, "$inc": {"version": 1}})
    if res.modified_count:
        await publish("leave.rejected", payload(req) | {"leave_type_code": req["leave_type_code"]})
        await audit("leave.reject", "leave_request", req["_id"], actor_id=actor, before={"status": "pending"},
                    after={"status": "rejected"})


async def finalize_approval(req: dict, actor: str | None, approvals: list[dict]) -> None:
    emp = await db.employees.find_one({"_id": req["employee_id"]})
    impact = await svc.roster_impact(req["employee_id"], req["from_date"], req["to_date"])
    impact["shifts_released"] = [s["assignment_id"] for s in impact["shifts"]]
    types = await svc.types_map()
    t = types.get(req["leave_type_code"]) or {}
    days = svc.to_dec(req["days"])
    allocs: list = []
    async with transaction() as s:
        res = await db.leave_requests.update_one({"_id": req["_id"], "status": "pending"}, {"$set": {
            "status": "approved", "approved_by": actor, "decided_by": actor, "decided_at": utcnow(), "approvals": approvals,
            "roster_impact": impact, "updated_at": utcnow()}, "$inc": {"version": 1}}, session=s)
        if res.modified_count == 0:
            return
        if not req.get("unpaid") and days > 0:
            await svc.post_ledger(req["employee_id"], req["leave_type_code"], -days, "leave", ref=req["_id"],
                                  ref_type="leave_request", actor=actor, idem_key=f"leave:{req['_id']}",
                                  note=f"{req['from_date']}..{req['to_date']}", session=s)
            if t.get("is_comp_off"):
                allocs = await svc.redeem_comp_offs(req["employee_id"], days, req["_id"], session=s)
                await db.leave_requests.update_one({"_id": req["_id"]}, {"$set": {"comp_off_allocations": allocs}}, session=s)
    locked = await svc.locked_dates(emp or {"employment": {}}, req.get("counted_dates") or [])
    if locked and emp:
        corr = await svc.record_correction(emp, leave_request_id=req["_id"], action="approve_after_lock", dates=locked,
                                           days=days, unpaid=bool(req.get("unpaid")), actor=actor)
        await db.leave_requests.update_one({"_id": req["_id"]}, {"$set": {"correction_id": corr["_id"]}})
    await publish("leave.approved", payload(req))
    if allocs:
        await publish("compoff.redeemed", {"employee_id": req["employee_id"], "leave_request_id": req["_id"],
                                           "allocations": [{"comp_off_id": a["comp_off_id"], "days": float(a["days"])} for a in allocs]})
    await audit("leave.approve", "leave_request", req["_id"], actor_id=actor, before={"status": "pending"},
                after={"status": "approved", "days": days, "shifts_released": impact["shifts_released"]})


# ---- lists / detail ----------------------------------------------------------------------------------------
@router.get("/requests/mine")
async def my_requests(status: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    filt = clean({"employee_id": p.employee_id or "__none__", "status": status})
    total = await db.leave_requests.count_documents(filt)
    rows = await db.leave_requests.find(filt).sort("from_date", -1).skip(params.skip).limit(params.page_size).to_list(None)
    types = await svc.types_map()
    appr = await approver_info(rows)
    items = []
    for r in rows:
        d = await present(r, p, types)
        d["approver"] = appr.get(r["_id"])
        items.append(d)
    return {"items": items, "total": total, "page": params.page, "page_size": params.page_size}


@router.get("/requests/queue", summary="Leave requests awaiting my approval (with fresh roster impact)")
async def queue(p: Principal = Depends(get_principal)):
    insts = await db.workflow_instances.find({"key": WF_KEY, "status": "pending", "pending_approver_ids": p.user_id}).to_list(500)
    by_rec = {i["record_id"]: i for i in insts}
    rows = await db.leave_requests.find({"_id": {"$in": list(by_rec)}, "status": "pending"}).sort("from_date", 1).to_list(None)
    types = await svc.types_map()
    names = await employee_brief([r["employee_id"] for r in rows])
    res = []
    for r in rows:
        d = await present(r, p, types)
        d["employee"] = names.get(r["employee_id"])
        d["current_step"] = by_rec[r["_id"]].get("current_step")
        d["can_decide"] = r["employee_id"] != p.employee_id
        d["balance"] = await svc.balance_of(r["employee_id"], r["leave_type_code"])
        res.append(d)
    return res


@router.get("/requests", summary="Leave requests in my scope (filters: status, employee, department, dates, type)")
async def list_requests(status: str | None = None, employee_id: str | None = None, department_id: str | None = None,
                        leave_type_code: str | None = None, date_from: str | None = None, date_to: str | None = None,
                        params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    scope = p.filter("leave.view") if p.has("leave.view") else {"employee_id": p.employee_id or "__none__"}
    filt: dict = {**clean({"status": status, "employee_id": employee_id, "department_id": department_id,
                           "leave_type_code": leave_type_code})}
    if date_from:
        filt["to_date"] = {"$gte": date_from}
    if date_to:
        filt["from_date"] = {"$lte": date_to}
    q = {"$and": [scope, filt]} if scope else filt
    total = await db.leave_requests.count_documents(q)
    rows = await db.leave_requests.find(q).sort(params.sort_spec("-from_date")).skip(params.skip).limit(params.page_size).to_list(None)
    types = await svc.types_map()
    names = await employee_brief([r["employee_id"] for r in rows])
    appr = await approver_info(rows)
    items = []
    for r in rows:
        d = await present(r, p, types)
        d["employee"] = names.get(r["employee_id"])
        d["approver"] = appr.get(r["_id"])
        d["can_decide"] = r["status"] == "pending" and r["employee_id"] != p.employee_id \
            and p.user_id in (appr.get(r["_id"]) or {}).get("user_ids", [])
        items.append(d)
    return {"items": items, "total": total, "page": params.page, "page_size": params.page_size}


async def _load_visible(req_id: str, p: Principal) -> dict:
    req = await get_or_404(db.leave_requests, req_id, "Leave request")
    if req["employee_id"] == p.employee_id or req.get("applied_by") == p.user_id:
        return req
    inst = await db.workflow_instances.find_one({"_id": req.get("workflow_instance_id")}) if req.get("workflow_instance_id") else None
    if inst and (p.user_id in {u for s in inst["steps"] for u in s.get("approver_user_ids", [])}):
        return req
    p.ensure_access("leave.view", employee_id=req["employee_id"], department_id=req.get("department_id"),
                    facility_id=req.get("facility_id"))
    return req


@router.get("/requests/{req_id}")
async def get_request(req_id: str, p: Principal = Depends(get_principal)):
    req = await _load_visible(req_id, p)
    if req["status"] == "pending":  # approver always sees the current roster position
        impact = await svc.roster_impact(req["employee_id"], req["from_date"], req["to_date"])
        await db.leave_requests.update_one({"_id": req_id}, {"$set": {"roster_impact": impact}})
        req["roster_impact"] = impact
    d = await present(req, p)
    d["employee"] = (await employee_brief([req["employee_id"]])).get(req["employee_id"])
    d["approver"] = (await approver_info([req])).get(req_id)
    d["can_decide"] = False
    if req.get("workflow_instance_id"):
        inst = await db.workflow_instances.find_one({"_id": req["workflow_instance_id"]},
                                                    {"steps": 1, "current_step": 1, "status": 1, "pending_approver_ids": 1})
        d["workflow"] = {"status": inst.get("status"), "current_step": inst.get("current_step"),
                         "steps": _approvals_from(inst)} if inst else None
        if inst and req["status"] == "pending" and req["employee_id"] != p.employee_id:
            d["can_decide"] = p.user_id in (inst.get("pending_approver_ids") or []) or p.is_super
        names = await user_names([s.get("decided_by") for s in (d["workflow"] or {}).get("steps", [])])
        for s in (d["workflow"] or {}).get("steps", []):
            s["decided_by_name"] = names.get(s.get("decided_by"))
    d["applied_by_name"] = (await user_names([req.get("applied_by")])).get(req.get("applied_by"))
    d["cancelled_by_name"] = (await user_names([req.get("cancelled_by")])).get(req.get("cancelled_by")) if req.get("cancelled_by") else None
    return d


# ---- approve / reject ---------------------------------------------------------------------------------------
class DecisionIn(BaseModel):
    comment: str | None = Field(None, max_length=2000)


async def _decide(req_id: str, decision: str, body: DecisionIn, request: Request, p: Principal) -> dict:
    req = await get_or_404(db.leave_requests, req_id, "Leave request")
    if req["employee_id"] == p.employee_id:
        raise Forbidden("You cannot approve or reject your own leave", code="SELF_APPROVAL_FORBIDDEN")
    if req["status"] != "pending":
        raise BusinessRuleError(f"Leave request is {req['status']}", code="ALREADY_DECIDED")
    inst = await get_or_404(db.workflow_instances, req.get("workflow_instance_id") or "", "Approval")
    if p.user_id not in inst.get("pending_approver_ids", []) and not p.is_super:
        p.require("leave.approve")
        p.ensure_access("leave.approve", employee_id=req["employee_id"], department_id=req.get("department_id"),
                        facility_id=req.get("facility_id"))
    if decision == "approve":
        clash = await db.leave_requests.find_one({"_id": {"$ne": req_id}, "employee_id": req["employee_id"], "status": "approved",
                                                  "from_date": {"$lte": req["to_date"]}, "to_date": {"$gte": req["from_date"]}})
        if clash and not (req.get("half_day") and clash.get("half_day")
                          and req.get("half_day_session") != clash.get("half_day_session")):
            raise BusinessRuleError("Overlaps an approved leave", code="OVERLAPPING_LEAVE", details={"leave_request_id": clash["_id"]})
    await wf.decide(inst["_id"], p, decision, body.comment, ip=client_ip(request))
    return await present(await db.leave_requests.find_one({"_id": req_id}), p)


@router.post("/requests/{req_id}/approve", summary="Approve the current step (final step deducts balance, frees shifts)")
async def approve(req_id: str, body: DecisionIn, request: Request, p: Principal = Depends(get_principal)):
    return await _decide(req_id, "approve", body, request, p)


@router.post("/requests/{req_id}/reject", summary="Reject (reason required)")
async def reject(req_id: str, body: DecisionIn, request: Request, p: Principal = Depends(get_principal)):
    return await _decide(req_id, "reject", body, request, p)


# ---- cancel ------------------------------------------------------------------------------------------------------
class CancelIn(BaseModel):
    reason: str = Field(..., min_length=3)
    as_correction: bool = Field(False, description="Leave falls in a locked period: cancel now and queue a payroll "
                                                   "correction for the next open cycle")


@router.post("/requests/{req_id}/cancel", summary="Cancel (pending, or approved: leave.cancel / self before start)")
async def cancel(req_id: str, body: CancelIn, request: Request, p: Principal = Depends(get_principal)):
    req = await get_or_404(db.leave_requests, req_id, "Leave request")
    own = req["employee_id"] == p.employee_id or req.get("applied_by") == p.user_id
    if req["status"] not in ("pending", "approved"):
        raise BusinessRuleError(f"Leave request is {req['status']}", code="INVALID_STATE")
    has_cancel = p.can_access("leave.cancel", employee_id=req["employee_id"], department_id=req.get("department_id"),
                              facility_id=req.get("facility_id")) and p.has("leave.cancel")
    if req["status"] == "pending":
        if not (own or has_cancel):
            raise Forbidden("You cannot cancel this request", code="FORBIDDEN")
        res = await db.leave_requests.update_one({"_id": req_id, "status": "pending"}, {"$set": {
            "status": "cancelled", "cancelled_by": p.user_id, "cancelled_at": utcnow(), "cancel_reason": body.reason,
            "updated_at": utcnow()}, "$inc": {"version": 1}})
        if res.modified_count == 0:
            raise BusinessRuleError("Request changed concurrently; reload", code="CONFLICT", status_code=409)
        await wf.cancel_for_record(WF_KEY, req_id, p.user_id, "leave cancelled")
        await audit("leave.cancel", "leave_request", req_id, actor_id=p.user_id, before={"status": "pending"},
                    after={"status": "cancelled"}, ip=client_ip(request))
        return await present(await db.leave_requests.find_one({"_id": req_id}), p)

    # approved -> needs leave.cancel (scoped), or the employee before the start date
    self_before_start = req["employee_id"] == p.employee_id and today_local().isoformat() < req["from_date"]
    if not (has_cancel or self_before_start):
        raise Forbidden("Approved leave can be cancelled by you only before it starts", code="FORBIDDEN")
    emp = await get_employee(req["employee_id"])
    locked = await svc.locked_dates(emp, req.get("counted_dates") or [req["from_date"]])
    if locked and not body.as_correction:
        raise BusinessRuleError("Leave falls in a locked payroll/attendance period; resubmit with as_correction=true to "
                                "queue a correction for the next cycle", code="PERIOD_LOCKED", details={"locked_dates": locked})
    deducted = sum((svc.to_dec(e["delta"]) for e in await db.leave_ledger.find({"ref": req_id, "reason": "leave"}).to_list(None)), svc.ZERO)
    async with transaction() as s:
        res = await db.leave_requests.update_one({"_id": req_id, "status": "approved"}, {"$set": {
            "status": "cancelled", "cancelled_by": p.user_id, "cancelled_at": utcnow(), "cancel_reason": body.reason,
            "cancelled_after_approval": True, "updated_at": utcnow()}, "$inc": {"version": 1}}, session=s)
        if res.modified_count == 0:
            raise BusinessRuleError("Request changed concurrently; reload", code="CONFLICT", status_code=409)
        if deducted != 0:  # exact reversal of what was deducted
            await svc.post_ledger(req["employee_id"], req["leave_type_code"], -deducted, "cancel", ref=req_id,
                                  ref_type="leave_request", actor=p.user_id, idem_key=f"cancel:{req_id}",
                                  note="Leave cancelled", session=s)
        if req.get("comp_off_allocations"):
            await svc.restore_comp_offs(req["comp_off_allocations"], session=s)
    if locked:
        corr = await svc.record_correction(emp, leave_request_id=req_id, action="cancel", dates=locked, days=svc.to_dec(req["days"]),
                                           unpaid=bool(req.get("unpaid")), actor=p.user_id, reason=body.reason)
        await db.leave_requests.update_one({"_id": req_id}, {"$set": {"correction_id": corr["_id"]}})
    await publish("leave.cancelled", payload(req))
    await audit("leave.cancel", "leave_request", req_id, actor_id=p.user_id, before={"status": "approved"},
                after={"status": "cancelled", "restored_days": -deducted, "locked_dates": locked}, ip=client_ip(request))
    if req["employee_id"] != p.employee_id:
        await notify("leave.cancelled", employee_ids=[req["employee_id"]], title="Your leave was cancelled",
                     body=f"{req['from_date']} to {req['to_date']}", dedupe_key=f"leave-cancel-{req_id}")
    return await present(await db.leave_requests.find_one({"_id": req_id}), p)


# ---- team calendar ----------------------------------------------------------------------------------------------------
@router.get("/calendar/team", summary="Who is off when (names + dates; no reasons)")
async def team_calendar(date_from: str, date_to: str, department_id: str | None = None, include_pending: bool = False,
                        p: Principal = Depends(get_principal)):
    manager_view = p.has("leave.view") and p.scope_of("leave.view") != "self"
    if manager_view:
        ids = await scoped_employee_ids(p, "leave.view", department_id)
    else:  # employees see their own team (department), dates only
        dept = p.department_id or "__none__"
        ids = await db.employees.distinct("_id", {"employment.department_id": dept, "lifecycle_state": {"$in": list(svc.EMPLOYED)}})
    statuses = ["approved"] + (["pending"] if include_pending and manager_view else [])
    q: dict = {"employee_id": {"$in": ids}, "status": {"$in": statuses},
               "from_date": {"$lte": date_to}, "to_date": {"$gte": date_from}}
    if not manager_view and p.employee_id:  # own pending requests are always visible to the employee
        q = {"$or": [q, {"employee_id": p.employee_id, "status": "pending", "from_date": {"$lte": date_to},
                         "to_date": {"$gte": date_from}}]}
    rows = await db.leave_requests.find(q).sort("from_date", 1).to_list(None)
    names = await employee_brief([r["employee_id"] for r in rows])
    entries, by_date = [], {}
    for r in rows:
        nb = names.get(r["employee_id"]) or {}
        e = {"employee_id": r["employee_id"], "employee": nb.get("name"), "employee_code": nb.get("employee_code"),
             "department_id": nb.get("department_id"), "designation_id": nb.get("designation_id"),
             "from_date": r["from_date"], "to_date": r["to_date"], "half_day": r.get("half_day", False),
             "dates": r.get("counted_dates") or []}
        if manager_view or r["employee_id"] == p.employee_id:  # type visible to managers; reasons never included
            e.update(leave_type_code=r["leave_type_code"], status=r["status"], days=r["days"], id=r["_id"])
        entries.append(e)
        for ds in e["dates"]:
            if date_from <= ds <= date_to:
                by_date.setdefault(ds, []).append(r["employee_id"])
    # holidays of the facility being viewed (department's facility, else the viewer's own)
    fac = None
    if department_id:
        fac = (await db.departments.find_one({"_id": department_id}, {"facility_id": 1}) or {}).get("facility_id")
    if not fac and p.employee_id:
        fac = ((await db.employees.find_one({"_id": p.employee_id}, {"employment.facility_id": 1}) or {}).get("employment") or {}).get("facility_id")
    hols: dict[str, dict] = {}
    async for cal in db.holiday_calendars.find({"facility_id": {"$in": [fac, None]}, "active": True,
                                                "year": {"$in": sorted({int(date_from[:4]), int(date_to[:4])})}}):
        for h in cal.get("holidays", []):
            if date_from <= h["date"] <= date_to:
                hols[h["date"]] = {"date": h["date"], "name": h["name"], "type": "optional" if h.get("optional") else "public"}
    return {"date_from": date_from, "date_to": date_to, "entries": entries, "by_date": by_date,
            "holidays": [hols[d] for d in sorted(hols)]}
