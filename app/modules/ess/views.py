"""Module 10 — ESS / Mobile BFF: aggregated screens (home, approvals inbox), offline punch, pass-through views.

Nothing here is stored: every value is read live from the owning module, and every action is relayed to the
owning module's own service or route function, so the same rules, the same RBAC and the same audit apply as
on the web. Other modules are imported lazily, so a broken module degrades only its own card.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
from collections import Counter
from typing import Any, Awaitable, Callable

from fastapi import APIRouter, Depends, Header, Request
from pydantic import BaseModel, Field, ValidationError

from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import AppError, Forbidden, NotFound, ValidationFailed
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import out, today_local, utcnow
from app.modules.ess import service as svc
from app.modules.ess.router import app_principal
from app.modules.leave.requests import ApplyIn
from app.shared.audit import audit

log = logging.getLogger("hrms.ess")

router = APIRouter(prefix="/app", tags=["ESS & Mobile App"])

KIND_BY_KEY = {"leave.approval": "leave", "attendance.regularization": "regularization",
               "reimbursement.approval": "reimbursement", "employee.change_request": "profile_change",
               "employee.lifecycle": "lifecycle", "travel.approval": "travel", "separation.approval": "separation",
               "offer.approval": "offer", "requisition.approval": "requisition"}
WORKFLOW_KINDS = set(KIND_BY_KEY.values()) | {"workflow"}
_EVENT_FIELDS = ("_id", "employee_id", "work_date", "timestamp", "direction", "source", "mode", "inside_fence",
                 "validation", "flags", "review_status")


def _event_view(e: dict) -> dict:
    """Same list-safe punch view as Attendance: no raw coordinates."""
    d = {k: e.get(k) for k in _EVENT_FIELDS}
    d["id"] = d.pop("_id")
    d["distance_m"] = e.get("distance_m")
    d["duplicate"] = bool(e.get("duplicate"))
    return d


# ---- approvals inbox -----------------------------------------------------------------------------
# workflow key -> (portal module, request label, link template) for the shared web inbox
WF_DISPLAY = {
    "leave.approval": ("leave", "Leave request", "/leave/approvals"),
    "attendance.regularization": ("attendance", "Attendance regularisation", "/attendance/regularizations"),
    "reimbursement.approval": ("reimbursement", "Reimbursement claim", "/payroll/reimbursements"),
    "travel.approval": ("travel", "Travel request", "/payroll/travel"),
    "requisition.approval": ("requisition", "Job requisition", "/recruitment/requisitions/{record_id}"),
    "offer.approval": ("offer", "Job offer", "/recruitment/offers"),
    "employee.change_request": ("change_request", "Profile change", "/change-requests"),
    "employee.lifecycle": ("lifecycle", "Employee lifecycle change", "/employees/{employee_id}"),
    "separation.approval": ("separation", "Separation", "/separations/{record_id}"),
}
NON_WF_DISPLAY = {
    "swap_accept": ("roster", "Shift swap request", "/roster/swaps"),
    "swap_approve": ("roster", "Shift swap approval", "/roster/swaps"),
    "flagged_punch": ("attendance", "Flagged punch review", "/attendance/exceptions"),
    "overtime": ("attendance", "Overtime approval", "/attendance/exceptions"),
}


async def enrich_instances(insts: list[dict]) -> list[dict]:
    """Add portal display fields to workflow instances (already passed through `out`): requester reference,
    title, module, link to the source record, step x of y, last decision. Nothing is removed."""
    from app.modules.ess.refs import employee_refs, user_refs
    if not insts:
        return insts
    reqs = await employee_refs([i.get("requester_employee_id") for i in insts])
    deciders = await user_refs({s.get("decided_by") for i in insts for s in i.get("steps", [])})
    lifecycle = {d["_id"]: d.get("employee_id") for d in await db.lifecycle_requests.find(
        {"_id": {"$in": [i["record_id"] for i in insts if i.get("key") == "employee.lifecycle"]}}, {"employee_id": 1}).to_list(None)}
    for i in insts:
        module, label, link = WF_DISPLAY.get(i.get("key"), ("workflow", (i.get("key") or "Request").replace(".", " ").title(), "/approvals"))
        req = reqs.get(i.get("requester_employee_id"))
        steps = [s for s in i.get("steps", []) if s.get("status") != "skipped"]
        decided = [s for s in steps if s.get("decided_at")]
        last = decided[-1] if decided else None
        i["module"] = module
        i["title"] = f"{label} — {req['name']}" if req else label
        i["link"] = link.format(record_id=i.get("record_id"), employee_id=lifecycle.get(i.get("record_id")) or "")
        if i["link"].endswith("/"):
            i["link"] = "/employees"
        i["requester"] = req
        i["total_steps"] = len(steps) or 1
        i["step_no"] = next((n for n, s in enumerate(steps, 1) if s["order"] == i.get("current_step")), len(steps) or 1)
        i["step_name"] = next((s.get("name") for s in steps if s["order"] == i.get("current_step")), None)
        i["decided_at"] = last.get("decided_at") if last and i.get("status") != "pending" else None
        i["decision_comment"] = last.get("comment") if last else None
        i["decided_by_user_id"] = last.get("decided_by") if last else None
        i["decided_by_employee_id"] = (deciders.get(last.get("decided_by")) or {}).get("employee_id") if last else None
        i["decided_by_name"] = (deciders.get(last.get("decided_by")) or {}).get("name") if last else None
    return insts


async def approval_inbox(p: Principal) -> list[dict]:
    """Workflow instances pending for me + swaps awaiting me + flagged punches / overtime in my scope."""
    from app.modules.core_hr.service import employee_brief
    items: list[dict] = []
    insts = await db.workflow_instances.find({"status": "pending", "pending_approver_ids": p.user_id}
                                             ).sort("created_at", 1).to_list(500)
    swaps_mine = await db.swap_requests.find({"status": "requested", "to_emp": p.employee_id}).to_list(200) \
        if p.employee_id else []
    swaps_mgr: list[dict] = []
    if p.has("swap.approve") and p.scope_of("swap.approve") != "self":
        filt: dict = {"status": "accepted"}
        g = p.grant("swap.approve")
        if g.scope == "department":
            filt["department_id"] = {"$in": sorted(g.department_ids)}
        swaps_mgr = [s for s in await db.swap_requests.find(filt).to_list(200)
                     if p.employee_id not in (s["from_emp"], s["to_emp"])]
    flagged: list[dict] = []
    overtime: list[dict] = []
    if p.has("attendance.regularize.approve"):
        scope = p.filter("attendance.regularize.approve")
        flagged = await db.attendance_events.find({"validation": "flagged", "review_status": "pending", **scope,
                                                   "employee_id": {"$ne": p.employee_id}}
                                                  ).sort("timestamp", -1).to_list(200)
        overtime = await db.overtime_requests.find({"status": "pending", **scope}).sort("work_date", -1).to_list(200)
        overtime = [o for o in overtime if o["employee_id"] != p.employee_id]

    emp_ids = [i.get("requester_employee_id") for i in insts] + [s["from_emp"] for s in swaps_mine + swaps_mgr] \
        + [e["employee_id"] for e in flagged + overtime]
    names = await employee_brief([x for x in emp_ids if x])

    for i in insts:
        kind = KIND_BY_KEY.get(i["key"], "workflow")
        item = {"kind": kind, "source": "workflow", "id": i["_id"], "instance_id": i["_id"], "record_id": i["record_id"],
                "key": i["key"], "summary": i.get("summary"), "requester_employee_id": i.get("requester_employee_id"),
                "requester": names.get(i.get("requester_employee_id")), "current_step": i.get("current_step"),
                "context": i.get("context") or {}, "created_at": i.get("created_at"),
                "deep_link": {"kind": kind, "record_id": i["record_id"], "instance_id": i["_id"]}}
        if kind == "leave":  # balance context is read through, never recomputed here
            try:
                from app.modules.leave import service as leave_svc
                req = await db.leave_requests.find_one({"_id": i["record_id"]}, {"employee_id": 1, "leave_type_code": 1})
                if req:
                    item["balance"] = await leave_svc.balance_of(req["employee_id"], req["leave_type_code"])
            except Exception:  # noqa: BLE001
                item["balance"] = None
        items.append(item)
    for s in swaps_mine:
        items.append({"kind": "swap_accept", "source": "shifts", "id": s["_id"], "record_id": s["_id"],
                      "summary": "Shift swap request from a colleague", "requester_employee_id": s["from_emp"],
                      "requester": names.get(s["from_emp"]), "created_at": s.get("created_at"),
                      "deep_link": {"kind": "swap", "record_id": s["_id"]}})
    for s in swaps_mgr:
        items.append({"kind": "swap_approve", "source": "shifts", "id": s["_id"], "record_id": s["_id"],
                      "summary": "Shift swap awaiting manager approval", "requester_employee_id": s["from_emp"],
                      "requester": names.get(s["from_emp"]), "created_at": s.get("created_at"),
                      "deep_link": {"kind": "swap", "record_id": s["_id"]}})
    for e in flagged:
        items.append({"kind": "flagged_punch", "source": "attendance", "id": e["_id"], "record_id": e["_id"],
                      "summary": f"Flagged punch on {e.get('work_date')}: {', '.join(e.get('flags') or [])}",
                      "requester_employee_id": e["employee_id"], "requester": names.get(e["employee_id"]),
                      "created_at": e.get("timestamp"), "deep_link": {"kind": "flagged_punch", "record_id": e["_id"]}})
    for o in overtime:
        items.append({"kind": "overtime", "source": "attendance", "id": o["_id"], "record_id": o["_id"],
                      "summary": f"Overtime {o.get('candidate_minutes')} min on {o.get('work_date')}",
                      "requester_employee_id": o["employee_id"], "requester": names.get(o["employee_id"]),
                      "created_at": o.get("created_at"), "deep_link": {"kind": "overtime", "record_id": o["_id"]}})
    # portal display fields (additive): title, module, link, step x of y, requester reference with names
    from app.modules.ess.refs import employee_refs
    enriched = {i["id"]: i for i in await enrich_instances([out(x) for x in insts])}
    refs = await employee_refs([i.get("requester_employee_id") for i in items])
    for item in items:
        if item["source"] == "workflow":
            e = enriched[item["id"]]
            item.update({k: e[k] for k in ("module", "title", "link", "total_steps", "step_no", "step_name")},
                        requester_ref=e["requester"], status="pending")
        else:
            module, label, link = NON_WF_DISPLAY[item["kind"]]
            ref = refs.get(item.get("requester_employee_id"))
            item.update(module=module, title=f"{label} — {ref['name']}" if ref else label, link=link,
                        total_steps=2 if item["kind"].startswith("swap") else 1,
                        step_no=2 if item["kind"] == "swap_approve" else 1, requester_ref=ref, status="pending")
    return items


@router.get("/approvals", summary="Unified approvals inbox (scope enforced by each owning module's rules)")
async def approvals(kind: str | None = None, p: Principal = Depends(app_principal)):
    items = await approval_inbox(p)
    if kind:
        items = [i for i in items if i["kind"] == kind]
    return {"items": items, "total": len(items), "by_kind": dict(Counter(i["kind"] for i in items))}


class DecideIn(BaseModel):
    decision: str = Field(..., pattern="^(approve|reject)$")
    comment: str | None = Field(None, max_length=2000)
    kind: str | None = Field(None, description="Omit for workflow items; swap_accept | swap_approve | flagged_punch | "
                                               "overtime for the non-workflow items (id = record id)")
    approved_amount: Any | None = Field(None, description="Reimbursement only")


def _model(cls, **kw):
    try:
        return cls(**kw)
    except ValidationError as exc:
        msg = exc.errors()[0].get("msg", "invalid input")
        raise ValidationFailed(f"Invalid decision: {msg}", code="REASON_REQUIRED" if "comment" in str(exc) else "VALIDATION_ERROR") from None


@router.post("/approvals/{item_id}/decide", summary="Approve / reject, relayed to the owning module (which applies + audits)")
async def decide(item_id: str, body: DecideIn, request: Request, p: Principal = Depends(app_principal)):
    approve = body.decision == "approve"
    kind = body.kind or "workflow"
    if kind in WORKFLOW_KINDS:
        from app.shared import workflow as wf
        inst = await db.workflow_instances.find_one({"_id": item_id})
        if not inst:
            raise NotFound("Approval not available", code="NOT_FOUND")
        if inst["status"] != "pending":  # actioned elsewhere: return the current state, not a duplicate action
            return {"already_actioned": True, "status": inst["status"], "instance": out(inst)}
        if p.user_id not in inst.get("pending_approver_ids", []) and not p.is_super:
            raise Forbidden("You are not an approver for this item", code="FORBIDDEN")
        key, rec_id = inst["key"], inst["record_id"]
        if key == "leave.approval":
            from app.modules.leave import requests as lr
            body_in = _model(lr.DecisionIn, comment=body.comment)
            record = await (lr.approve if approve else lr.reject)(rec_id, body_in, request, p)
        elif key == "attendance.regularization":
            from app.modules.attendance import router as att
            p.require("attendance.regularize.approve")
            record = await att.decide_regularization(rec_id, att.ReviewIn(approve=approve, reason=body.comment), request, p)
        elif key == "reimbursement.approval":
            from app.modules.reimbursement import router as rb
            if approve:
                record = await rb.approve(rec_id, _model(rb.ApproveIn, comment=body.comment,
                                                         approved_amount=body.approved_amount), request, p)
            else:
                record = await rb.reject(rec_id, _model(rb.RejectIn, comment=body.comment), request, p)
        else:
            await wf.decide(item_id, p, body.decision, body.comment, ip=client_ip(request))
            record = None
        inst = await db.workflow_instances.find_one({"_id": item_id})
        return {"already_actioned": False, "status": inst["status"], "instance": out(inst), "record": record}

    if kind in ("swap_accept", "swap_approve"):
        from app.modules.shifts import router as sh
        sd = sh.SwapDecisionIn(accept=approve, comment=body.comment)
        if kind == "swap_accept":
            record = await sh.accept_swap(item_id, sd, p)
        else:
            p.require("swap.approve")
            record = await sh.approve_swap(item_id, sd, request, p)
        return {"already_actioned": False, "status": record.get("status"), "record": record}
    if kind in ("flagged_punch", "overtime"):
        from app.modules.attendance import router as att
        p.require("attendance.regularize.approve")
        if kind == "flagged_punch":
            await att.review_flagged(item_id, att.ReviewIn(approve=approve, reason=body.comment), request, p)
            ev = await db.attendance_events.find_one({"_id": item_id}, {"review_status": 1})
            return {"already_actioned": False, "status": (ev or {}).get("review_status"), "record": {"id": item_id}}
        record = await att.decide_overtime(item_id, att.OTDecisionIn(approve=approve, reason=body.comment), request, p)
        return {"already_actioned": False, "status": record.get("status"), "record": record}
    raise ValidationFailed(f"Unknown approval kind {kind}", code="VALIDATION_ERROR")


# ---- punch (online + offline batch) ------------------------------------------------------------------
class AppPunchIn(BaseModel):
    client_punch_id: str = Field(..., min_length=8, max_length=64, description="Client-generated UUID (idempotency key)")
    direction: str = Field(..., pattern="^(in|out)$")
    captured_at: dt.datetime | None = Field(None, description="Client-captured time (offline); server receive time is kept too")
    lat: float | None = Field(None, ge=-90, le=90)
    lng: float | None = Field(None, ge=-180, le=180)
    accuracy_m: float | None = Field(None, ge=0)
    mock_location: bool = False
    selfie_file_id: str | None = None
    device_id: str | None = Field(None, description="Defaults to the X-Device-Id header")


async def _punch(emp: dict, dev: dict, body: AppPunchIn, ip: str | None) -> dict:
    from app.modules.attendance import service as att_svc
    ts = body.captured_at
    if ts and ts.tzinfo is None:
        ts = ts.replace(tzinfo=dt.timezone.utc)
    source = "web" if dev.get("platform") == "web" else "mobile"
    return await att_svc.record_punch(emp, direction=body.direction, source=source, timestamp=ts,
                                      geo=att_svc.GeoFix(body.lat, body.lng, body.accuracy_m, body.mock_location),
                                      client_punch_id=body.client_punch_id, selfie_file_id=body.selfie_file_id,
                                      device_id=dev["device_id"], ip=ip)


async def _punch_context(p: Principal, device_id: str | None) -> tuple[dict, dict]:
    if not p.employee_id:
        raise Forbidden("Only employees can punch", code="FORBIDDEN")
    dev = await svc.check_device(device_id, p.user_id, required=True)
    emp = await db.employees.find_one({"_id": p.employee_id})
    if not emp:
        raise NotFound("Employee not found", code="NOT_FOUND")
    return emp, dev


@router.post("/punch", status_code=201, summary="Punch via Attendance (idempotent by client_punch_id; device-bound)")
async def punch(body: AppPunchIn, request: Request, p: Principal = Depends(require("attendance.punch.self")),
                x_device_id: str | None = Header(None, alias="X-Device-Id")):
    emp, dev = await _punch_context(p, body.device_id or x_device_id)
    return _event_view(await _punch(emp, dev, body, client_ip(request)))


class SyncIn(BaseModel):
    device_id: str | None = None
    items: list[AppPunchIn] = Field(..., min_length=1, max_length=100)


@router.post("/punch/sync", summary="Replay queued offline punches in order; per-item results (clear only ack=true)")
async def punch_sync(body: SyncIn, request: Request, p: Principal = Depends(require("attendance.punch.self")),
                     x_device_id: str | None = Header(None, alias="X-Device-Id")):
    emp, dev = await _punch_context(p, body.device_id or x_device_id)
    results = []
    for item in body.items:  # in the client's queue order
        res: dict = {"client_punch_id": item.client_punch_id, "direction": item.direction}
        try:
            ev = await _punch(emp, dev, item, client_ip(request))
            res.update(status="duplicate" if ev.get("duplicate") else ev.get("validation", "accepted"), ack=True,
                       event_id=ev["_id"], validation=ev.get("validation"), flags=ev.get("flags") or [])
        except AppError as exc:  # business rejection is final (and replayed identically) -> acknowledged
            final = exc.status_code < 500 and exc.code not in ("DEVICE_REVOKED", "DEVICE_NOT_REGISTERED")
            res.update(status="rejected", ack=final, code=exc.code, message=exc.message)
        except Exception:
            log.exception("offline punch sync item failed")
            res.update(status="error", ack=False, code="RETRY_LATER", message="Temporary failure; will retry")
        results.append(res)
    return {"device_id": dev["device_id"], "results": results,
            "acknowledged": [r["client_punch_id"] for r in results if r["ack"]]}


# ---- home ----------------------------------------------------------------------------------------
async def _home_today(p: Principal) -> dict | None:
    if not p.employee_id:
        return None
    from app.modules.shifts import router as sh
    today = today_local().isoformat()
    shifts = await sh.my_roster(date_from=today, date_to=today, p=p)
    last = await db.attendance_events.find_one({"employee_id": p.employee_id, "work_date": today,
                                                "validation": {"$in": ["accepted", "flagged"]}}, sort=[("timestamp", -1)])
    state = "not_punched" if not last else ("checked_in" if last["direction"] == "in" else "checked_out")
    return {"date": today, "punch_state": state, "next_action": "out" if state == "checked_in" else "in",
            "last_punch_at": (last or {}).get("timestamp"),
            "shifts": [{k: s.get(k) for k in ("id", "shift_code", "type", "start_at", "end_at", "department_id")}
                       for s in shifts]}


async def _home_leave(p: Principal) -> list | None:
    if not p.employee_id:
        return None
    from app.modules.leave import router as lv
    return (await lv.my_balances(p))["balances"]


async def _home_approvals(p: Principal) -> dict:
    items = await approval_inbox(p)
    return {"pending_count": len(items), "by_kind": dict(Counter(i["kind"] for i in items))}


async def _home_notifications(p: Principal) -> dict:
    unread = await db.notifications.count_documents({"user_id": p.user_id, "read": False})
    latest = await db.notifications.find({"user_id": p.user_id, "read": False},
                                         {"title": 1, "event": 1, "link": 1, "created_at": 1}
                                         ).sort("created_at", -1).limit(5).to_list(None)
    return {"unread_count": unread, "latest": [out(n) for n in latest]}


async def _home_payslip(p: Principal) -> dict | None:
    if not p.employee_id:
        return None
    from app.modules.payroll import runs_router as pr
    rows = await pr.my_payslips(p)
    if not rows:
        return None
    s = rows[0]  # figures stay behind the payslip screen (app unlock); the card only links to it
    return {"id": s.get("id"), "period": s.get("period"), "status": s.get("status"),
            "published_at": s.get("published_at") or s.get("created_at")}


async def _home_compliance(p: Principal) -> dict | None:
    if not p.employee_id:
        return None
    from app.modules.compliance import esign
    from app.modules.compliance import router as comp
    st = await comp.my_status(p)
    acks = await esign.my_acks(status="pending", p=p)
    return {"state": st.get("state"), "expiring": st.get("expiring") or [], "missing": st.get("missing") or [],
            "non_compliant": st.get("non_compliant") or [], "fitness_blocked": bool(st.get("fitness_block")),
            "pending_acknowledgements": len(acks)}


async def _home_announcements(p: Principal) -> list:
    from app.modules.engagement import router as eng
    rows = await eng.feed(unread_only=False, p=p)
    return [{k: a.get(k) for k in ("id", "title", "priority", "publish_at", "read")} for a in rows[:5]]


async def _home_birthdays(p: Principal) -> list:
    from app.modules.engagement import router as eng
    rows = await eng.upcoming(days=7, p=p)
    return [{k: b.get(k) for k in ("employee_id", "name", "day", "month")} for b in rows]  # never the year


async def _home_tickets(p: Principal) -> dict:
    from app.modules.helpdesk import router as hd
    from app.modules.helpdesk import service as hd_svc
    res = await hd.tickets_mine(status=",".join(hd_svc.OPEN_STATES), params=PageParams(page=1, page_size=1), p=p)
    return {"open_count": res["total"]}


HOME_SECTIONS: dict[str, Callable[[Principal], Awaitable[Any]]] = {
    "today": _home_today, "leave_balances": _home_leave, "approvals": _home_approvals,
    "notifications": _home_notifications, "payslip": _home_payslip, "compliance": _home_compliance,
    "announcements": _home_announcements, "birthdays": _home_birthdays, "tickets": _home_tickets,
}


async def _run_section(name: str, fn, p: Principal) -> tuple[str, Any, dict | None]:
    try:
        return name, await fn(p), None
    except AppError as exc:  # owning module's own code passes through
        return name, None, {"section": name, "code": exc.code, "message": exc.message}
    except Exception as exc:  # noqa: BLE001
        log.warning("home section %s failed: %s", name, type(exc).__name__)
        return name, None, {"section": name, "code": "SECTION_UNAVAILABLE", "message": "Temporarily unavailable"}


@router.get("/home", summary="Aggregated home (fail-soft: each card independent; failures listed in errors[])")
async def home(p: Principal = Depends(app_principal)):
    results = await asyncio.gather(*[_run_section(n, f, p) for n, f in list(HOME_SECTIONS.items())])
    return {"generated_at": utcnow(), "sections": {n: v for n, v, _ in results}, "errors": [e for _, _, e in results if e]}


# ---- My Requests hub (tickets + cases + separations I raised) -----------------------------------------
_CLOSED = {"resolved", "closed", "cancelled", "completed", "withdrawn", "rejected"}
_EVENT_LABEL = {"created": "Request raised", "assigned": "Assigned", "comment": "Comment", "reopened": "Reopened",
                "attachment": "Attachment added", "submitter_revealed": "Submitter revealed"}


@router.get("/requests", summary="My Requests: help-desk tickets, complaint / feedback cases and my separation, with timelines")
async def my_requests(kind: str | None = None, status: str | None = None, q: str | None = None,
                      params: PageParams = Depends(page_params), p: Principal = Depends(app_principal)):
    from app.modules.ess.refs import user_refs
    from app.modules.helpdesk import router as hd
    from app.modules.helpdesk import service as hd_svc
    from app.modules.separation import router as sep_r
    items: list[dict] = []
    tickets = (await hd._mine(p, hd_svc.KINDS, None, PageParams(page=1, page_size=500)))["items"]
    events = await db.ticket_events.find({"ticket_id": {"$in": [t["id"] for t in tickets]}, "visibility": "public"}
                                         ).sort("timestamp", 1).to_list(None)
    names = await user_refs({e.get("actor_id") for e in events})
    by_ticket: dict[str, list] = {}
    for e in events:
        title = f"Status: {str(e.get('new_value') or '').replace('_', ' ')}" if e["event_type"] == "status_changed" \
            else _EVENT_LABEL.get(e["event_type"], e["event_type"].replace("_", " ").capitalize())
        actor = (names.get(e.get("actor_id")) or {}).get("name") if e.get("actor_id") else \
            ("You" if e.get("actor_role") == "requester" else "System")
        by_ticket.setdefault(e["ticket_id"], []).append({"id": e["_id"], "title": title, "note": e.get("comment"),
                                                         "actor": actor, "at": e["timestamp"]})
    for t in tickets:
        is_case = t["kind"] in hd_svc.CASE_KINDS
        cat = (t.get("category_code") or "").lower()
        label = ("Suggestion" if cat == "suggestion" else t["kind"].capitalize()) if is_case else \
            ("HR" if t["kind"] == "hr" else "IT")
        items.append({"id": t["id"], "kind": "case" if is_case else "helpdesk", "ref_no": t["ticket_no"], "title": t["subject"],
                      "category": f"{label} · {t.get('subcategory_code') or t.get('category_code')}", "status": t["status"],
                      "backend_kind": t["kind"], "created_at": t["created_at"], "updated_at": t.get("updated_at") or t["created_at"],
                      "link": f"/feedback/{t['id']}" if is_case else f"/helpdesk/{t['id']}",
                      "timeline": by_ticket.get(t["id"], [])})
    if p.employee_id:
        for s in await sep_r.my_separations(p):
            items.append({"id": s["id"], "kind": "separation", "ref_no": s.get("sep_no") or f"SEP-{s['id'][-6:].upper()}",
                          "title": f"{s['separation_type'].replace('_', ' ').capitalize()} — LWD {s.get('confirmed_lwd') or s['proposed_lwd']}",
                          "category": f"Separation · {s.get('reason_category', '').replace('_', ' ')}", "status": s["status"],
                          "created_at": s["created_at"], "updated_at": s.get("completed_at") or s.get("approved_at") or s["created_at"],
                          "link": "/me/resignation",
                          "timeline": [{"id": e["id"], "title": e["title"], "note": e.get("note"), "actor": e.get("actor_name"),
                                        "at": e["timestamp"]} for e in s.get("events", [])]})
    if kind:
        items = [i for i in items if i["kind"] == kind]
    if status == "open":
        items = [i for i in items if i["status"] not in _CLOSED]
    elif status == "closed":
        items = [i for i in items if i["status"] in _CLOSED]
    if q:
        ql = q.lower()
        items = [i for i in items if ql in f"{i['title']} {i['ref_no']} {i['category']}".lower()]
    items.sort(key=lambda i: i["updated_at"], reverse=True)
    return {"items": items[params.skip: params.skip + params.page_size], "total": len(items), "page": params.page,
            "page_size": params.page_size}


# ---- pass-through read views (owning module logic + RBAC) --------------------------------------------
@router.get("/roster", summary="My published shifts (Shifts)")
async def roster(date_from: str | None = None, date_to: str | None = None, p: Principal = Depends(app_principal)):
    from app.modules.shifts import router as sh
    return await sh.my_roster(date_from=date_from, date_to=date_to, p=p)


@router.get("/attendance", summary="My dailies, punches and period summary (Attendance)")
async def attendance(date_from: str | None = None, date_to: str | None = None, p: Principal = Depends(app_principal)):
    from app.modules.attendance import router as att
    return await att.my_attendance(date_from=date_from, date_to=date_to, p=p)


@router.get("/leave/balances", summary="My leave balances (Leave)")
async def leave_balances(p: Principal = Depends(app_principal)):
    from app.modules.leave import router as lv
    return await lv.my_balances(p)


@router.get("/leave/requests", summary="My leave requests (Leave)")
async def leave_requests(status: str | None = None, params: PageParams = Depends(page_params),
                         p: Principal = Depends(app_principal)):
    from app.modules.leave import requests as lr
    return await lr.my_requests(status=status, params=params, p=p)


@router.post("/leave/requests", status_code=201, summary="Apply for leave via Leave's own apply (idempotent by client_request_id)")
async def leave_apply(body: ApplyIn, request: Request, p: Principal = Depends(app_principal)):
    from app.modules.leave import requests as lr
    return await lr.apply(body, request, p)


@router.get("/payslips", summary="My published payslips (Payroll)")
async def payslips(p: Principal = Depends(app_principal)):
    from app.modules.payroll import runs_router as pr
    return await pr.my_payslips(p)


async def _audit_sensitive(request: Request, p: Principal, what: str, entity_id: str) -> None:
    dev = getattr(request.state, "app_device", None)
    await audit(f"app.{what}", what.split(".")[0], entity_id, actor_id=p.user_id, ip=client_ip(request),
                meta={"device_id": (dev or {}).get("device_id"), "channel": "app"})


@router.get("/payslips/{payslip_id}", summary="Payslip detail (Payroll audits the view; device context audited here)")
async def payslip(payslip_id: str, request: Request, p: Principal = Depends(app_principal)):
    from app.modules.payroll import runs_router as pr
    res = await pr.get_payslip(payslip_id, request, p)
    await _audit_sensitive(request, p, "payslip.view", payslip_id)
    return res


@router.get("/payslips/{payslip_id}/download", summary="Signed PDF URL (own payslip only)")
async def payslip_download(payslip_id: str, request: Request, p: Principal = Depends(app_principal)):
    from app.modules.payroll import runs_router as pr
    res = await pr.download_payslip(payslip_id, request, p)
    await _audit_sensitive(request, p, "payslip.download", payslip_id)
    return res


@router.get("/profile", summary="My profile (masked; edits go to Core HR as change requests)")
async def profile(p: Principal = Depends(app_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile linked to this login", code="NO_EMPLOYEE")
    from app.modules.core_hr import service as core
    emp = await core.get_employee(p.employee_id)
    d = core.serialize(emp, None, detail=True)  # principal=None -> sensitive identifiers always masked
    d.pop("custom_fields", None)
    return d


@router.get("/documents", summary="My documents, credentials and pending acknowledgements (Core HR / Compliance)")
async def documents(_request: Request, p: Principal = Depends(app_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile linked to this login", code="NO_EMPLOYEE")
    from app.modules.compliance import esign
    from app.modules.core_hr import documents as docs
    res: dict = {"errors": []}
    for name, coro in (("documents", docs.list_documents(p.employee_id, include_history=False, p=p)),
                       ("credentials", docs.list_credentials(p.employee_id, include_history=False, p=p)),
                       ("acknowledgements", esign.my_acks(status="pending", p=p))):
        n, v, err = await _run_section(name, lambda _p, c=coro: c, p)
        res[n] = v
        if err:
            res["errors"].append(err)
    return res


@router.get("/notifications", summary="Notification centre with unread badge count")
async def notifications(unread: bool | None = None, params: PageParams = Depends(page_params),
                        p: Principal = Depends(app_principal)):
    from app.modules.admin import audit_router as ar
    return await ar.my_notifications(unread=unread, params=params, p=p)


@router.post("/notifications/{notification_id}/read")
async def notification_read(notification_id: str, p: Principal = Depends(app_principal)):
    from app.modules.admin import audit_router as ar
    return await ar.mark_read(notification_id, p)


@router.post("/notifications/read-all")
async def notifications_read_all(p: Principal = Depends(app_principal)):
    from app.modules.admin import audit_router as ar
    return await ar.mark_all_read(p)
