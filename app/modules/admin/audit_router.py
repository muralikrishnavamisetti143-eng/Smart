"""Audit log (read-only), approvals inbox, in-app notifications, signed file downloads."""
from __future__ import annotations

import csv
import io
import datetime as dt

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import out, utcnow
from app.shared import files as file_svc
from app.shared import workflow as wf
from app.shared.audit import audit, verify_chain

router = APIRouter(tags=["Audit, Approvals & Notifications"])


def _audit_filter(actor_id, entity_type, entity_id, action, date_from, date_to) -> dict:
    filt: dict = {}
    for k, v in (("actor_id", actor_id), ("entity_type", entity_type), ("entity_id", entity_id)):
        if v:
            filt[k] = v
    if action:
        filt["action"] = {"$regex": f"^{action}"}
    if date_from or date_to:
        ts: dict = {}
        if date_from:
            ts["$gte"] = dt.datetime.fromisoformat(date_from).replace(tzinfo=dt.timezone.utc)
        if date_to:
            ts["$lt"] = dt.datetime.fromisoformat(date_to).replace(tzinfo=dt.timezone.utc) + dt.timedelta(days=1)
        filt["timestamp"] = ts
    return filt


async def _actor_ids_matching(text: str) -> list[str]:
    import re as _re
    rx = {"$regex": _re.escape(text), "$options": "i"}
    emp_ids = [e["_id"] for e in await db.employees.find(
        {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]}, {"_id": 1}).to_list(None)]
    users = await db.users.find({"$or": [{"email": rx}, {"username": rx}, {"employee_id": {"$in": emp_ids}}]},
                                {"_id": 1}).to_list(None)
    return [u["_id"] for u in users]


async def _actor_names(actor_ids: set[str]) -> dict[str, str]:
    users = await db.users.find({"_id": {"$in": list(actor_ids)}}, {"email": 1, "username": 1, "employee_id": 1}).to_list(None)
    emps = {e["_id"]: e for e in await db.employees.find(
        {"_id": {"$in": [u["employee_id"] for u in users if u.get("employee_id")]}}, {"identity": 1}).to_list(None)}
    names = {}
    for u in users:
        i = (emps.get(u.get("employee_id")) or {}).get("identity") or {}
        names[u["_id"]] = " ".join(filter(None, [i.get("first_name"), i.get("last_name")])) or u.get("username") or u.get("email")
    return names


@router.get("/admin/audit", summary="Query the audit log (read-only; access is itself audited)")
async def query_audit(_request: Request, actor_id: str | None = None, entity_type: str | None = None,
                      entity_id: str | None = None, action: str | None = None, date_from: str | None = None,
                      date_to: str | None = None, actor: str | None = Query(None, description="Actor name / email contains"),
                      params: PageParams = Depends(page_params),
                      p: Principal = Depends(require("audit.view"))):
    filt = _audit_filter(actor_id, entity_type, entity_id, action, date_from, date_to)
    if actor and not actor_id:
        filt["actor_id"] = {"$in": await _actor_ids_matching(actor)}
    if p.scope_of("audit.view") != "all":  # HR / facility admins: no security-level entries
        filt["entity_type"] = filt.get("entity_type") or {"$nin": ["user", "role", "integration", "system_setting"]}
    res = await paginate(db.audit_logs, filt, params, default_sort="-seq")
    names = await _actor_names({i["actor_id"] for i in res["items"] if i.get("actor_id")})
    for i in res["items"]:
        i["actor_name"] = names.get(i.get("actor_id")) or ("System" if not i.get("actor_id") else i["actor_id"])
    return res


class AuditExportRecord(BaseModel):
    filters: dict[str, str | None] = Field(default_factory=dict)
    rows: int = Field(0, ge=0)
    sha256: str | None = Field(None, pattern=r"^[0-9a-fA-F]{64}$")


@router.post("/admin/audit/export", summary="Record a client-side CSV export (rows + SHA-256) in the audit log")
async def record_audit_export(body: AuditExportRecord, request: Request, p: Principal = Depends(require("audit.export"))):
    await audit("audit.export", "audit_log", None, actor_id=p.user_id,
                meta={"filter": body.filters, "rows": body.rows, "sha256": body.sha256, "format": "csv", "client_side": True},
                ip=client_ip(request))
    return {"ok": True}


@router.get("/admin/audit/export", summary="Export audit entries as CSV (export is audited)")
async def export_audit(request: Request, actor_id: str | None = None, entity_type: str | None = None,
                       entity_id: str | None = None, action: str | None = None, date_from: str | None = None,
                       date_to: str | None = None, p: Principal = Depends(require("audit.export"))):
    filt = _audit_filter(actor_id, entity_type, entity_id, action, date_from, date_to)
    rows = await db.audit_logs.find(filt).sort("seq", 1).limit(100_000).to_list(None)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["seq", "timestamp", "actor_id", "action", "entity_type", "entity_id", "ip", "before", "after", "hash"])
    for r in rows:
        w.writerow([r["seq"], r["timestamp"].isoformat(), r.get("actor_id"), r["action"], r["entity_type"], r.get("entity_id"),
                    r.get("ip"), r.get("before"), r.get("after"), r["hash"]])
    await audit("audit.export", "audit_log", None, actor_id=p.user_id, meta={"filter": str(filt), "rows": len(rows)},
                ip=client_ip(request))
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": f"attachment; filename=audit-{utcnow():%Y%m%d%H%M}.csv"})


@router.get("/admin/audit/verify", summary="Verify the tamper-evident hash chain")
async def verify_audit(_p: Principal = Depends(require("audit.view"))):
    return await verify_chain()


# ---- approvals inbox (shared approval engine) -----------------------------------------
class DecisionIn(BaseModel):
    comment: str | None = Field(None, max_length=2000)


async def _enrich(page_or_items):
    """Portal display fields (title, module, link, requester, step x of y, last decision) — additive."""
    from app.modules.ess.views import enrich_instances
    if isinstance(page_or_items, dict):
        await enrich_instances(page_or_items["items"])
        return page_or_items
    return await enrich_instances(page_or_items)


@router.get("/approvals/mine", summary="Approvals assigned to me (all modules): pending (default), decided or all")
async def my_approvals(key: str | None = None, status: str = Query("pending", pattern="^(pending|decided|all)$"),
                       params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    pending = {"status": "pending", "pending_approver_ids": p.user_id}
    decided = {"steps.decided_by": p.user_id}
    filt: dict = pending if status == "pending" else decided if status == "decided" else {"$or": [pending, decided]}
    if key:
        filt = {"$and": [filt, {"key": key}]}
    return await _enrich(await paginate(db.workflow_instances, filt, params,
                                        default_sort="created_at" if status == "pending" else "-updated_at"))


@router.get("/approvals/requested", summary="Approvals I have raised")
async def requested_approvals(status: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    filt: dict = {"requester_user_id": p.user_id}
    if status:
        filt["status"] = status
    return await _enrich(await paginate(db.workflow_instances, filt, params))


@router.get("/approvals/{instance_id}")
async def get_approval(instance_id: str, p: Principal = Depends(get_principal)):
    inst = await get_or_404(db.workflow_instances, instance_id, "Approval")
    involved = {inst.get("requester_user_id")} | {u for s in inst["steps"] for u in s.get("approver_user_ids", [])}
    if p.user_id not in involved and not p.is_super:
        from app.core.errors import Forbidden
        raise Forbidden("Not your approval")
    return (await _enrich([out(inst)]))[0]


@router.post("/approvals/{instance_id}/approve")
async def approve(instance_id: str, body: DecisionIn, request: Request, p: Principal = Depends(get_principal)):
    return out(await wf.decide(instance_id, p, "approve", body.comment, ip=client_ip(request)))


@router.post("/approvals/{instance_id}/reject")
async def reject(instance_id: str, body: DecisionIn, request: Request, p: Principal = Depends(get_principal)):
    return out(await wf.decide(instance_id, p, "reject", body.comment, ip=client_ip(request)))


# ---- in-app notifications ------------------------------------------------------------
@router.get("/notifications")
async def my_notifications(unread: bool | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    filt: dict = {"user_id": p.user_id}
    if unread is not None:
        filt["read"] = not unread
    page = await paginate(db.notifications, filt, params)
    tids = [(n.get("data") or {}).get("ticket_id") for n in page["items"] if (n.get("data") or {}).get("ticket_id")]
    case_ids = {t["_id"] for t in await db.tickets.find({"_id": {"$in": tids}, "kind": {"$in": ["complaint", "feedback"]}},
                                                        {"_id": 1}).to_list(None)} if tids else set()
    for n in page["items"]:
        data = n.get("data") or {}
        n["link"] = n.get("link") or _notification_link("case." if data.get("ticket_id") in case_ids else n.get("event"), data)
    page["unread_count"] = await db.notifications.count_documents({"user_id": p.user_id, "read": False})
    page["unread"] = page["unread_count"]  # web portal name for the same badge count
    return page


def _notification_link(event: str | None, data: dict) -> str | None:
    """Deep link into the web portal for notifications raised without an explicit link."""
    event = event or ""
    if data.get("instance_id") or event.startswith("approval."):
        return "/approvals"
    if data.get("ticket_id"):
        kind_case = event.startswith("case.")
        return f"/feedback/{data['ticket_id']}" if kind_case else f"/helpdesk/{data['ticket_id']}"
    if data.get("task_id") and data.get("separation_id"):
        return "/me/requests"
    if data.get("separation_id"):
        return f"/separations/{data['separation_id']}"
    if data.get("announcement_id"):
        return f"/announcements/{data['announcement_id']}"
    if event.startswith("separation."):
        return "/me/resignation"
    if event.startswith("birthday."):
        return "/directory"
    if event == "workflow.decided":
        key = data.get("key") or ""
        return {"leave.approval": "/me/leave", "attendance.regularization": "/me/attendance",
                "reimbursement.approval": "/me/reimbursements", "travel.approval": "/me/travel",
                "separation.approval": "/me/resignation", "employee.change_request": "/me/profile"}.get(key, "/approvals")
    return None


@router.post("/notifications/{notification_id}/read")
async def mark_read(notification_id: str, p: Principal = Depends(get_principal)):
    await db.notifications.update_one({"_id": notification_id, "user_id": p.user_id}, {"$set": {"read": True, "read_at": utcnow()}})
    return {"ok": True}


@router.post("/notifications/read-all")
async def mark_all_read(p: Principal = Depends(get_principal)):
    res = await db.notifications.update_many({"user_id": p.user_id, "read": False}, {"$set": {"read": True, "read_at": utcnow()}})
    return {"updated": res.modified_count}


class PrefsIn(BaseModel):
    locale: str = "en"
    muted_events: list[str] = Field(default_factory=list)


@router.put("/notifications/preferences")
async def set_prefs(body: PrefsIn, p: Principal = Depends(get_principal)):
    await db.notification_prefs.update_one({"user_id": p.user_id}, {"$set": {**body.model_dump(), "user_id": p.user_id}}, upsert=True)
    return body


# ---- signed file download --------------------------------------------------------------
@router.get("/files/{file_id}/download", summary="Download via a short-lived signed URL (no bearer token needed)")
async def download(file_id: str, token: str = Query(...)):
    path, doc, inline = await file_svc.resolve_download(file_id, token)
    return FileResponse(path, media_type=doc["content_type"], filename=doc["filename"],
                        content_disposition_type="inline" if inline else "attachment")
