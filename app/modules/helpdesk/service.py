"""One ticket engine (31.3 IT & HR assistance + 31.8 tickets / My Requests + 31.7 complaints & feedback).

Kinds: it | hr | general (service requests, permission `ticket.create` / `ticket.agent`)
       complaint | feedback (cases, permission `case.submit` / `case.review`)

Visibility rules (enforced here, for every read/write):
  * requesters see their own tickets, public comments and public attachments only;
  * agents see tickets of teams they are members of (or assigned to them) — never cases;
  * `hr_private` tickets live only in a *private* team and are visible only to its members
    (so never to IT agents), even if an agent holds `ticket.agent`;
  * cases are visible only to `case.review` holders; confidential cases additionally exclude the
    submitter's reporting manager / department head and the person complained about unless assigned;
  * anonymous cases store no plain submitter id — only an encrypted reference (revealed to a case
    reviewer through an audited endpoint) and a keyed hash so the submitter can track "My Requests".
Ticket events (`ticket_events`) are insert-only — the immutable status history / timeline.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.config import settings
from app.core.database import db, register_indexes
from app.core.rbac import Principal
from app.core.security import decrypt, encrypt
from app.core.utils import new_id, utcnow
from app.shared import policy

register_indexes("ticket_teams", [IndexModel([("code", ASCENDING)], unique=True),
                                  IndexModel([("member_user_ids", ASCENDING)])])
register_indexes("ticket_categories", [IndexModel([("code", ASCENDING)], unique=True)])
register_indexes("tickets", [
    IndexModel([("ticket_no", ASCENDING)], unique=True),
    IndexModel([("requester_id", ASCENDING), ("created_at", DESCENDING)]),
    IndexModel([("submitter_lookup", ASCENDING)], partialFilterExpression={"submitter_lookup": {"$type": "string"}}),
    IndexModel([("assigned_team", ASCENDING), ("status", ASCENDING), ("due_at", ASCENDING)]),
    IndexModel([("assigned_to", ASCENDING), ("status", ASCENDING)]),
    IndexModel([("kind", ASCENDING), ("status", ASCENDING)]),
])
register_indexes("ticket_events", [IndexModel([("ticket_id", ASCENDING), ("timestamp", ASCENDING)])])

# Placeholders pending confirmation (31.3 / 31.7 / 31.8 Confirm items).
policy.DEFAULTS.setdefault("helpdesk.general", {
    "priorities": ["low", "medium", "high", "urgent"],
    "sla_hours": {"low": 72, "medium": 48, "high": 24, "urgent": 8},
    "case_sla_hours": {"low": 240, "medium": 168, "high": 72, "urgent": 24},
    "reopen_days": 7,
    "anonymous_cases_allowed": True,
    "requester_sees_case_status": True,
})

SERVICE_KINDS = ("it", "hr", "general")
CASE_KINDS = ("complaint", "feedback")
KINDS = SERVICE_KINDS + CASE_KINDS
OPEN_STATES = ("open", "reopened", "assigned", "in_progress", "awaiting_info")
PREFIX = {"it": "IT-", "hr": "HR-", "general": "TKT-", "complaint": "CASE-", "feedback": "CASE-"}

# agent / reviewer transitions (assignment is a separate action)
AGENT_TRANSITIONS: dict[str, set[str]] = {
    "open": {"in_progress", "awaiting_info", "resolved", "cancelled"},
    "reopened": {"in_progress", "awaiting_info", "resolved"},
    "assigned": {"in_progress", "awaiting_info", "resolved"},
    "in_progress": {"awaiting_info", "resolved"},
    "awaiting_info": {"in_progress", "resolved"},
    "resolved": {"closed", "in_progress"},
}
REQUESTER_TRANSITIONS: dict[str, set[str]] = {
    "open": {"cancelled"}, "reopened": {"cancelled"}, "assigned": {"cancelled"}, "resolved": {"closed"},
}


def submitter_lookup(employee_id: str) -> str:
    return hmac.new(settings.SIGNING_SECRET.encode(), f"case-submitter:{employee_id}".encode(), hashlib.sha256).hexdigest()


def protect_submitter(employee_id: str) -> dict:
    return {"submitter_ref_enc": encrypt(employee_id), "submitter_lookup": submitter_lookup(employee_id)}


def submitter_employee_id(t: dict) -> str | None:
    """Server-side only (notifications, exclusion checks, audited reveal) — never returned by list/detail APIs."""
    return t.get("requester_id") or decrypt(t.get("submitter_ref_enc"))


def is_requester(p: Principal, t: dict) -> bool:
    if not p.employee_id:
        return t.get("requester_user_id") == p.user_id and bool(p.user_id)
    if t.get("requester_id") == p.employee_id:
        return True
    return bool(t.get("submitter_lookup")) and t["submitter_lookup"] == submitter_lookup(p.employee_id)


async def my_teams(p: Principal) -> list[dict]:
    return await db.ticket_teams.find({"member_user_ids": p.user_id, "active": True}).to_list(None)


async def _excluded_reviewer(p: Principal, t: dict) -> bool:
    """Confidential cases: the submitter's manager / department head and the accused never see it by default."""
    if not p.employee_id:
        return False
    if t.get("against_employee_id") == p.employee_id:
        return True
    if t.get("confidentiality") != "confidential":
        return False
    sub = submitter_employee_id(t)
    if not sub:
        return False
    if sub == p.employee_id:
        return True  # the submitter acts only as requester on their own case
    emp = await db.employees.find_one({"_id": sub}, {"employment": 1})
    e = (emp or {}).get("employment", {})
    if e.get("manager_id") == p.employee_id:
        return True
    if e.get("department_id"):
        dept = await db.departments.find_one({"_id": e["department_id"]}, {"head_employee_id": 1})
        if dept and dept.get("head_employee_id") == p.employee_id:
            return True
    return False


async def agent_access(p: Principal, t: dict, teams: list[dict] | None = None) -> bool:
    """True when the caller may work the ticket as an agent / case reviewer."""
    if t["kind"] in CASE_KINDS:
        if not p.has("case.review"):
            return False
        if t.get("assigned_to") == p.user_id:
            return True
        return not await _excluded_reviewer(p, t)
    if not p.has("ticket.agent"):
        return False
    if p.is_super:
        return True
    teams = teams if teams is not None else await my_teams(p)
    by_code = {tm["code"]: tm for tm in teams}
    if t.get("hr_private"):
        tm = by_code.get(t.get("assigned_team"))
        return bool(tm and tm.get("private"))
    return t.get("assigned_team") in by_code or t.get("assigned_to") == p.user_id


async def queue_filter(p: Principal, kinds: tuple[str, ...]) -> dict:
    """Mongo pre-filter for the agent queue (confidential-case exclusions are applied afterwards)."""
    case_kinds = [k for k in kinds if k in CASE_KINDS]
    svc_kinds = [k for k in kinds if k in SERVICE_KINDS]
    ors: list[dict] = []
    if case_kinds and p.has("case.review"):
        ors.append({"kind": {"$in": case_kinds}})
    if svc_kinds and p.has("ticket.agent"):
        if p.is_super:
            ors.append({"kind": {"$in": svc_kinds}})
        else:
            teams = await my_teams(p)
            codes = [tm["code"] for tm in teams]
            private = [tm["code"] for tm in teams if tm.get("private")]
            ors.append({"kind": {"$in": svc_kinds}, "$and": [
                {"$or": [{"assigned_team": {"$in": codes}}, {"assigned_to": p.user_id}]},
                {"$or": [{"hr_private": {"$ne": True}}, {"assigned_team": {"$in": private}}]}]})
    return {"$or": ors} if ors else {"_id": "__none__"}


async def sla_due(kind: str, priority: str, category: dict | None, start: dt.datetime) -> dt.datetime:
    cfg = await policy.value("helpdesk.general")
    table = (category or {}).get("sla_hours") or (cfg["case_sla_hours"] if kind in CASE_KINDS else cfg["sla_hours"])
    hours = float(table.get(priority) or cfg["sla_hours"].get(priority, 48))
    return start + dt.timedelta(hours=hours)


async def add_event(ticket_id: str, event_type: str, *, actor_id: str | None, actor_role: str, visibility: str = "public",
                    old=None, new=None, comment: str | None = None, file_ref: str | None = None) -> dict:
    ev = {"_id": new_id(), "ticket_id": ticket_id, "event_type": event_type, "old_value": old, "new_value": new,
          "actor_id": actor_id, "actor_role": actor_role, "comment": comment, "file_ref": file_ref,
          "visibility": visibility, "timestamp": utcnow()}
    await db.ticket_events.insert_one(ev)  # insert-only: never updated or deleted
    return ev
