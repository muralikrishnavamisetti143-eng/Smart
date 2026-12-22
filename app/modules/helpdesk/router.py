"""Ticket engine API: /tickets (generic + My Requests), /assistance-requests (IT/HR), /employee-cases (complaints)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden, NotFound
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import new_id, out, utcnow
from app.modules.core_hr.service import employee_brief
from app.modules.customfields.service import validate_custom_fields, visible_custom_fields
from app.modules.ess.refs import user_refs
from app.modules.helpdesk import service as svc
from app.shared import files, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.sequences import next_code
from app.shared.workflow import users_with_role

router = APIRouter(tags=["Helpdesk — Tickets, Assistance & Cases"])


# ---- schemas ---------------------------------------------------------------------------
class TicketIn(BaseModel):
    category_code: str
    subcategory_code: str | None = None
    subject: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=3, max_length=10000)
    priority: str = "medium"
    hr_private: bool = Field(False, description="HR requests only: restrict to the private HR team")
    confidentiality: str = Field("normal", pattern="^(normal|confidential)$", description="Cases only")
    anonymous: bool = Field(False, description="Cases only: store a protected submitter reference instead of the id")
    against_employee_id: str | None = Field(None, description="Cases only: the person the complaint concerns")
    custom_fields: dict = Field(default_factory=dict)


class AssignIn(BaseModel):
    team_code: str | None = Field(None, description="Transfer to another team queue")
    assigned_to: str | None = Field(None, description="User id of the agent; omit to assign to yourself")
    note: str | None = None


class CommentIn(BaseModel):
    message: str = Field(..., min_length=1, max_length=10000)
    visibility: str = Field("public", pattern="^(public|internal)$")


class StatusIn(BaseModel):
    status: str
    note: str | None = Field(None, max_length=5000)


class ReopenIn(BaseModel):
    reason: str = Field(..., min_length=3)


class RevealIn(BaseModel):
    reason: str = Field(..., min_length=10, description="Why identity disclosure is necessary (audited)")


class TeamIn(BaseModel):
    code: str = Field(..., pattern=r"^[a-z][a-z0-9_]{1,30}$")
    name: str
    private: bool = Field(False, description="Private (HR-confidential) queue: hr_private items route only here")
    member_user_ids: list[str] = Field(default_factory=list)


class TeamPatch(BaseModel):
    name: str | None = None
    private: bool | None = None
    member_user_ids: list[str] | None = None
    active: bool | None = None


class SubcategoryIn(BaseModel):
    code: str
    name: str
    team_code: str | None = None


class CategoryIn(BaseModel):
    code: str = Field(..., pattern=r"^[A-Za-z0-9_-]{2,30}$")
    name: str
    kind: str = Field(..., pattern="^(it|hr|general|complaint|feedback)$")
    team_code: str
    subcategories: list[SubcategoryIn] = Field(default_factory=list)
    default_priority: str = "medium"
    sla_hours: dict[str, float] | None = None
    hr_private: bool = Field(False, description="Every request in this category is HR-private")
    allow_anonymous: bool = Field(True, description="Cases: allow anonymous submission")


class CategoryPatch(BaseModel):
    name: str | None = None
    team_code: str | None = None
    subcategories: list[SubcategoryIn] | None = None
    default_priority: str | None = None
    sla_hours: dict[str, float] | None = None
    hr_private: bool | None = None
    allow_anonymous: bool | None = None
    active: bool | None = None


# ---- presentation ------------------------------------------------------------------------
async def _present(t: dict, p: Principal, as_agent: bool) -> dict:
    d = out(t)
    d.pop("submitter_ref_enc", None)
    d.pop("submitter_lookup", None)
    d.pop("requester_user_id", None)
    if t.get("anonymous"):
        d["requester_id"] = None
        d["requester"] = {"name": "Anonymous"} if as_agent else {"name": "You (anonymous)"}
        d.pop("department_id", None)
        d.pop("facility_id", None)
    elif t.get("requester_id"):
        d["requester"] = (await employee_brief([t["requester_id"]])).get(t["requester_id"])
    d["attachments"] = [a for a in t.get("attachments", []) if as_agent or a.get("visibility") == "public"]
    d["custom_fields"] = await visible_custom_fields("ticket", t.get("custom_fields"), p)
    d["sla_breached"] = bool(t.get("due_at") and t["status"] in svc.OPEN_STATES and t["due_at"] < utcnow()) \
        or bool(t.get("sla_breached"))
    d["view"] = "agent" if as_agent else "requester"
    d["is_requester"] = svc.is_requester(p, t)
    d["assignee"] = (await user_refs([t["assigned_to"]])).get(t["assigned_to"]) if t.get("assigned_to") else None
    return d


async def _load(p: Principal, ticket_id: str) -> tuple[dict, bool, bool]:
    """Return (ticket, is_requester, is_agent) or 404 — never reveal that an invisible ticket exists."""
    t = await db.tickets.find_one({"_id": ticket_id})
    if not t:
        raise NotFound("Ticket not found", code="NOT_FOUND")
    req = svc.is_requester(p, t)
    agent = await svc.agent_access(p, t)
    if not req and not agent:
        raise NotFound("Ticket not found", code="NOT_FOUND")
    return t, req, agent


async def _team_members(code: str | None) -> list[str]:
    tm = await db.ticket_teams.find_one({"code": code, "active": True}) if code else None
    return list((tm or {}).get("member_user_ids", []))


async def _notify_requester(t: dict, title: str, body: str) -> None:
    emp_id = svc.submitter_employee_id(t)
    if emp_id:
        await notify("ticket.updated", employee_ids=[emp_id], title=title, body=body,
                     data={"ticket_id": t["_id"], "ticket_no": t["ticket_no"]})


# ---- create -----------------------------------------------------------------------------
async def _create(body: TicketIn, request: Request, p: Principal, allowed: tuple[str, ...]) -> dict:
    cat = await db.ticket_categories.find_one({"code": body.category_code.upper(), "active": True})
    if not cat:
        raise BusinessRuleError("Unknown or inactive category", code="VALIDATION_ERROR")
    kind = cat["kind"]
    if kind not in allowed:
        raise BusinessRuleError(f"Category kind '{kind}' cannot be raised through this endpoint", code="VALIDATION_ERROR")
    p.require("case.submit" if kind in svc.CASE_KINDS else "ticket.create")
    cfg = await policy.value("helpdesk.general")
    priority = body.priority or cat.get("default_priority", "medium")
    if priority not in cfg["priorities"]:
        raise BusinessRuleError(f"priority must be one of {cfg['priorities']}", code="VALIDATION_ERROR")
    sub = None
    if body.subcategory_code:
        sub = next((s for s in cat.get("subcategories", []) if s["code"].lower() == body.subcategory_code.lower()), None)
        if not sub:
            raise BusinessRuleError("Unknown subcategory for this category", code="VALIDATION_ERROR")
    team = (sub or {}).get("team_code") or cat["team_code"]
    hr_private = bool(cat.get("hr_private") or body.hr_private)
    if hr_private:
        if kind != "hr":
            raise BusinessRuleError("Only HR requests can be marked HR-private", code="VALIDATION_ERROR")
        tm = await db.ticket_teams.find_one({"code": team})
        if not tm or not tm.get("private"):
            raise BusinessRuleError("HR-private requests need a private HR team for this category", code="HR_PRIVATE_TEAM_REQUIRED")
    is_case = kind in svc.CASE_KINDS
    if not is_case and (body.anonymous or body.against_employee_id or body.confidentiality != "normal"):
        raise BusinessRuleError("anonymous / confidentiality / against_employee_id apply to cases only", code="VALIDATION_ERROR")
    if body.anonymous and not (cfg.get("anonymous_cases_allowed", True) and cat.get("allow_anonymous", True)):
        raise BusinessRuleError("Anonymous submission is not allowed for this category", code="ANONYMOUS_NOT_ALLOWED")
    if body.anonymous and not p.employee_id:
        raise BusinessRuleError("Anonymous cases need an employee login", code="VALIDATION_ERROR")
    if body.against_employee_id and not await db.employees.find_one({"_id": body.against_employee_id}, {"_id": 1}):
        raise BusinessRuleError("against_employee_id not found", code="VALIDATION_ERROR")
    custom = await validate_custom_fields("ticket", body.custom_fields)
    emp = await db.employees.find_one({"_id": p.employee_id}, {"employment": 1}) if p.employee_id else None
    now = utcnow()
    t = {"_id": new_id(), "ticket_no": await next_code(f"ticket:{prefix_key(kind)}", svc.PREFIX[kind], 6), "kind": kind,
         "category_code": cat["code"], "subcategory_code": (sub or {}).get("code"), "subject": body.subject,
         "description": body.description, "priority": priority, "status": "open", "assigned_team": team,
         "assigned_to": None, "hr_private": hr_private,
         "confidentiality": ("confidential" if body.anonymous else body.confidentiality) if is_case else "normal",
         "anonymous": bool(body.anonymous), "against_employee_id": body.against_employee_id,
         "due_at": await svc.sla_due(kind, priority, cat, now), "sla_breached": False, "resolved_at": None,
         "closed_at": None, "reopen_count": 0, "custom_fields": custom, "attachments": [], "created_at": now,
         "updated_at": now}
    if body.anonymous:
        t.update(requester_id=None, requester_user_id=None, **svc.protect_submitter(p.employee_id))
    else:
        t.update(requester_id=p.employee_id, requester_user_id=p.user_id,
                 department_id=(emp or {}).get("employment", {}).get("department_id"),
                 facility_id=(emp or {}).get("employment", {}).get("facility_id"))
    await db.tickets.insert_one(t)
    actor = None if body.anonymous else p.user_id
    await svc.add_event(t["_id"], "created", actor_id=actor, actor_role="requester", new="open")
    await audit(f"{'case' if is_case else 'ticket'}.create", "ticket", t["_id"], actor_id=actor,
                after={"ticket_no": t["ticket_no"], "kind": kind, "category": cat["code"], "team": team,
                       "anonymous": t["anonymous"], "confidentiality": t["confidentiality"]},
                ip=None if body.anonymous else client_ip(request))
    await publish("ticket.created", {"ticket_id": t["_id"], "kind": kind, "team": team})
    recipients = await users_with_role("hr_manager") if is_case else await _team_members(team)
    if is_case:
        recipients = [u for u in recipients if u != p.user_id]
    await notify("ticket.created", user_ids=recipients, title=f"New {kind} {t['ticket_no']}",
                 body=t["subject"] if not t["hr_private"] and not is_case else "A confidential item was raised",
                 data={"ticket_id": t["_id"]}, dedupe_key=f"ticket-new-{t['_id']}")
    return await _present(t, p, as_agent=False)


def prefix_key(kind: str) -> str:
    return "case" if kind in svc.CASE_KINDS else kind


@router.post("/tickets", status_code=201, summary="Raise a request / ticket (any kind the category allows)")
async def create_ticket(body: TicketIn, request: Request,
                        p: Principal = Depends(require("ticket.create", "case.submit", any_of=True))):
    return await _create(body, request, p, svc.KINDS)


@router.post("/assistance-requests", status_code=201, summary="IT / HR assistance request")
async def create_assistance(body: TicketIn, request: Request, p: Principal = Depends(require("ticket.create"))):
    return await _create(body, request, p, ("it", "hr"))


@router.post("/employee-cases", status_code=201, summary="Complaint / feedback case (confidential / anonymous options)")
async def create_case(body: TicketIn, request: Request, p: Principal = Depends(require("case.submit"))):
    return await _create(body, request, p, svc.CASE_KINDS)


# ---- lists ---------------------------------------------------------------------------------
async def _mine(p: Principal, kinds: tuple[str, ...], status: str | None, params: PageParams) -> dict:
    ors: list[dict] = [{"requester_user_id": p.user_id}]
    if p.employee_id:
        ors += [{"requester_id": p.employee_id}, {"submitter_lookup": svc.submitter_lookup(p.employee_id)}]
    filt: dict = {"$or": ors, "kind": {"$in": list(kinds)}}
    if status:
        filt["status"] = {"$in": status.split(",")}
    total = await db.tickets.count_documents(filt)
    docs = await db.tickets.find(filt).sort("created_at", -1).skip(params.skip).limit(params.page_size).to_list(None)
    return {"items": [await _present(d, p, as_agent=False) for d in docs], "total": total, "page": params.page,
            "page_size": params.page_size}


async def _queue(p: Principal, kinds: tuple[str, ...], status: str | None, team: str | None, assigned_to_me: bool,
                 params: PageParams) -> dict:
    filt = await svc.queue_filter(p, kinds)
    extra: dict = {}
    if status:
        extra["status"] = {"$in": status.split(",")}
    else:
        extra["status"] = {"$in": list(svc.OPEN_STATES)}
    if team:
        extra["assigned_team"] = team
    if assigned_to_me:
        extra["assigned_to"] = p.user_id
    filt = {"$and": [filt, extra]}
    docs = await db.tickets.find(filt).sort([("due_at", 1)]).to_list(2000)
    teams = await svc.my_teams(p)
    visible = [d for d in docs if await svc.agent_access(p, d, teams)]
    page = visible[params.skip: params.skip + params.page_size]
    return {"items": [await _present(d, p, as_agent=True) for d in page], "total": len(visible), "page": params.page,
            "page_size": params.page_size, "teams": [tm["code"] for tm in teams]}


@router.get("/tickets/mine", summary="My Requests — everything I raised (incl. my anonymous cases)")
async def tickets_mine(status: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    return await _mine(p, svc.KINDS, status, params)


@router.get("/assistance-requests/mine")
async def assistance_mine(status: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    return await _mine(p, ("it", "hr"), status, params)


@router.get("/employee-cases/mine")
async def cases_mine(status: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    return await _mine(p, svc.CASE_KINDS, status, params)


@router.get("/tickets/queue", summary="Agent queue (teams I belong to; cases excluded)")
async def tickets_queue(status: str | None = None, team: str | None = None, assigned_to_me: bool = False,
                        params: PageParams = Depends(page_params), p: Principal = Depends(require("ticket.agent"))):
    return await _queue(p, svc.SERVICE_KINDS, status, team, assigned_to_me, params)


@router.get("/assistance-requests/queue")
async def assistance_queue(status: str | None = None, team: str | None = None, assigned_to_me: bool = False,
                           params: PageParams = Depends(page_params), p: Principal = Depends(require("ticket.agent"))):
    return await _queue(p, ("it", "hr"), status, team, assigned_to_me, params)


@router.get("/employee-cases/queue", summary="Case reviewer queue (case.review)")
async def cases_queue(status: str | None = None, assigned_to_me: bool = False,
                      params: PageParams = Depends(page_params), p: Principal = Depends(require("case.review"))):
    return await _queue(p, svc.CASE_KINDS, status, None, assigned_to_me, params)


@router.get("/tickets/agents", summary="Agents of a team (assignment picker); `id` is the agent's user id")
@router.get("/assistance-requests/agents")
async def team_agents(team: str = Query(..., min_length=2, max_length=31), p: Principal = Depends(require("ticket.agent"))):
    tm = await db.ticket_teams.find_one({"code": team.lower(), "active": True})
    if not tm:
        raise NotFound("Team not found", code="NOT_FOUND")
    if not p.is_super and p.user_id not in tm.get("member_user_ids", []):
        raise Forbidden("You are not a member of this team", code="FORBIDDEN")
    active = [u["_id"] for u in await db.users.find({"_id": {"$in": tm.get("member_user_ids", [])}, "status": "active"},
                                                     {"_id": 1}).to_list(None)]
    refs = await user_refs(active)
    return sorted(refs.values(), key=lambda r: r["name"])


@router.get("/employee-cases/reviewers", summary="Authorised case reviewers (assignment picker); `id` is the user id")
async def case_reviewers(_p: Principal = Depends(require("case.review"))):
    roles = await db.roles.find({"active": True, "permissions": "case.review"}, {"_id": 1, "code": 1}).to_list(None)
    senior_roles = {r["_id"] for r in roles if r["code"] in ("hr_manager", "super_admin")}
    links = await db.user_roles.find({"role_id": {"$in": [r["_id"] for r in roles]}}).to_list(None)
    senior = {a["user_id"] for a in links if a["role_id"] in senior_roles}
    active = [u["_id"] for u in await db.users.find({"_id": {"$in": list({a["user_id"] for a in links})}, "status": "active"},
                                                     {"_id": 1}).to_list(None)]
    refs = await user_refs(active)
    return sorted(({**r, "senior": r["id"] in senior} for r in refs.values()), key=lambda r: (not r["senior"], r["name"]))


# ---- categories & teams (config) ------------------------------------------------------------
@router.get("/ticket-categories", summary="Active categories / subcategories for the request form")
async def list_categories(kind: str | None = None, include_inactive: bool = False, p: Principal = Depends(get_principal)):
    # admins (Company Settings > Issue Type) also see switched-off categories so they can switch them back on
    q: dict = {} if include_inactive and p.has("masterdata.manage") else {"active": True}
    if kind:
        q["kind"] = {"$in": kind.split(",")}
    return [out(c) for c in await db.ticket_categories.find(q).sort("name", 1).to_list(None)]


@router.post("/admin/ticket-categories", status_code=201)
async def create_category(body: CategoryIn, request: Request, p: Principal = Depends(require("masterdata.manage"))):
    code = body.code.upper()
    if await db.ticket_categories.find_one({"code": code}):
        raise BusinessRuleError(f"Category {code} exists", code="DUPLICATE_CODE", status_code=409)
    for tc in {body.team_code} | {s.team_code for s in body.subcategories if s.team_code}:
        if not await db.ticket_teams.find_one({"code": tc}):
            raise BusinessRuleError(f"Unknown team {tc}", code="VALIDATION_ERROR")
    if body.hr_private:
        tm = await db.ticket_teams.find_one({"code": body.team_code})
        if body.kind != "hr" or not tm.get("private"):
            raise BusinessRuleError("HR-private categories must be kind 'hr' routed to a private team",
                                    code="HR_PRIVATE_TEAM_REQUIRED")
    doc = {"_id": new_id(), **body.model_dump(), "code": code, "active": True, "created_by": p.user_id, "created_at": utcnow()}
    await db.ticket_categories.insert_one(doc)
    await audit("ticket_category.create", "ticket_category", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/admin/ticket-categories/{category_id}")
async def update_category(category_id: str, body: CategoryPatch, request: Request, p: Principal = Depends(require("masterdata.manage"))):
    before = await get_or_404(db.ticket_categories, category_id, "Category")
    changes = body.model_dump(exclude_none=True)
    merged = {**before, **changes}
    tm = await db.ticket_teams.find_one({"code": merged["team_code"]})
    if not tm:
        raise BusinessRuleError(f"Unknown team {merged['team_code']}", code="VALIDATION_ERROR")
    if merged.get("hr_private") and (merged["kind"] != "hr" or not tm.get("private")):
        raise BusinessRuleError("HR-private categories must route to a private team", code="HR_PRIVATE_TEAM_REQUIRED")
    await db.ticket_categories.update_one({"_id": category_id}, {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id}})
    await audit("ticket_category.update", "ticket_category", category_id, actor_id=p.user_id, before=before, after=changes,
                ip=client_ip(request))
    return out(await db.ticket_categories.find_one({"_id": category_id}))


@router.get("/admin/ticket-teams")
async def list_teams(_: Principal = Depends(require("masterdata.manage", "ticket.agent", "case.review", any_of=True))):
    return [out(t) for t in await db.ticket_teams.find({}).sort("code", 1).to_list(None)]


async def _check_members(ids: list[str]) -> None:
    found = {u["_id"] for u in await db.users.find({"_id": {"$in": ids}}, {"_id": 1}).to_list(None)}
    missing = set(ids) - found
    if missing:
        raise BusinessRuleError(f"Unknown users {sorted(missing)}", code="VALIDATION_ERROR")


@router.post("/admin/ticket-teams", status_code=201)
async def create_team(body: TeamIn, request: Request, p: Principal = Depends(require("masterdata.manage"))):
    if await db.ticket_teams.find_one({"code": body.code}):
        raise BusinessRuleError(f"Team {body.code} exists", code="DUPLICATE_CODE", status_code=409)
    await _check_members(body.member_user_ids)
    doc = {"_id": new_id(), **body.model_dump(), "active": True, "created_by": p.user_id, "created_at": utcnow()}
    await db.ticket_teams.insert_one(doc)
    await audit("ticket_team.create", "ticket_team", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/admin/ticket-teams/{team_id}")
async def update_team(team_id: str, body: TeamPatch, request: Request, p: Principal = Depends(require("masterdata.manage"))):
    before = await get_or_404(db.ticket_teams, team_id, "Team")
    changes = body.model_dump(exclude_none=True)
    if "member_user_ids" in changes:
        await _check_members(changes["member_user_ids"])
    if changes.get("private") is False and await db.tickets.find_one({"assigned_team": before["code"], "hr_private": True,
                                                                      "status": {"$in": list(svc.OPEN_STATES)}}):
        raise BusinessRuleError("Team holds open HR-private items; it must stay private", code="HR_PRIVATE_TEAM_REQUIRED")
    await db.ticket_teams.update_one({"_id": team_id}, {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id}})
    await audit("ticket_team.update", "ticket_team", team_id, actor_id=p.user_id, before=before, after=changes,
                ip=client_ip(request))
    return out(await db.ticket_teams.find_one({"_id": team_id}))


# ---- single ticket --------------------------------------------------------------------------------
@router.get("/tickets/{ticket_id}")
@router.get("/assistance-requests/{ticket_id}")
@router.get("/employee-cases/{ticket_id}")
async def get_ticket(ticket_id: str, p: Principal = Depends(get_principal)):
    t, _req, agent = await _load(p, ticket_id)
    cfg = await policy.value("helpdesk.general")
    d = await _present(t, p, as_agent=agent)
    if not agent and t["kind"] in svc.CASE_KINDS and not cfg.get("requester_sees_case_status", True):
        d = {k: d[k] for k in ("id", "ticket_no", "kind", "subject", "created_at", "view")}
    return d


@router.get("/tickets/{ticket_id}/timeline", summary="Immutable status / comment history")
@router.get("/assistance-requests/{ticket_id}/timeline")
@router.get("/employee-cases/{ticket_id}/timeline")
async def timeline(ticket_id: str, p: Principal = Depends(get_principal)):
    t, _req, agent = await _load(p, ticket_id)
    q: dict = {"ticket_id": ticket_id}
    if not agent:
        q["visibility"] = "public"
    events = await db.ticket_events.find(q).sort("timestamp", 1).to_list(None)
    names = await user_refs({e.get("actor_id") for e in events}
                            | {(e.get("new_value") or {}).get("assigned_to") for e in events if isinstance(e.get("new_value"), dict)})
    res = []
    for e in events:
        d = out(e)
        if t.get("anonymous") and e.get("actor_role") == "requester":
            d["actor_id"] = None
        d["actor_name"] = (names.get(d["actor_id"]) or {}).get("name") if d.get("actor_id") else \
            ("Submitter (anonymous)" if t.get("anonymous") and e.get("actor_role") == "requester" else "System")
        if isinstance(e.get("new_value"), dict) and e["new_value"].get("assigned_to"):
            d["assignee_name"] = (names.get(e["new_value"]["assigned_to"]) or {}).get("name")
        res.append(d)
    return res


@router.post("/tickets/{ticket_id}/assign")
@router.post("/assistance-requests/{ticket_id}/assign")
@router.post("/employee-cases/{ticket_id}/assign")
async def assign(ticket_id: str, body: AssignIn, request: Request, p: Principal = Depends(get_principal)):
    t, _req, agent = await _load(p, ticket_id)
    if not agent:
        raise Forbidden("Only agents / case reviewers can assign", code="FORBIDDEN")
    if t["status"] not in svc.OPEN_STATES:
        raise BusinessRuleError(f"Ticket is {t['status']}", code="INVALID_STATE")
    is_case = t["kind"] in svc.CASE_KINDS
    team = body.team_code or t["assigned_team"]
    tm = await db.ticket_teams.find_one({"code": team, "active": True})
    if not tm:
        raise BusinessRuleError(f"Unknown team {team}", code="VALIDATION_ERROR")
    if t.get("hr_private") and not tm.get("private"):
        raise BusinessRuleError("HR-private items can only move between private teams", code="HR_PRIVATE_TEAM_REQUIRED")
    assignee = body.assigned_to if body.assigned_to is not None else (None if body.team_code and body.team_code != t["assigned_team"] else p.user_id)
    if assignee:
        user = await db.users.find_one({"_id": assignee, "status": "active"})
        if not user:
            raise BusinessRuleError("Assignee not found or inactive", code="VALIDATION_ERROR")
        from app.core.rbac import load_principal
        ap = await load_principal(user)
        if is_case:
            if not ap.has("case.review") or await svc._excluded_reviewer(ap, {**t, "assigned_to": None}):
                raise BusinessRuleError("Assignee is not an eligible case reviewer for this case", code="INVALID_ASSIGNEE")
        elif not ap.has("ticket.agent") or (assignee not in tm.get("member_user_ids", []) and not ap.is_super):
            raise BusinessRuleError("Assignee must be an agent in the target team", code="INVALID_ASSIGNEE")
    sets = {"assigned_team": team, "assigned_to": assignee, "updated_at": utcnow()}
    if assignee and t["status"] in ("open", "reopened"):
        sets["status"] = "assigned"
    await db.tickets.update_one({"_id": ticket_id}, {"$set": sets})
    await svc.add_event(ticket_id, "assigned", actor_id=p.user_id, actor_role="agent", visibility="internal",
                        old={"team": t["assigned_team"], "assigned_to": t.get("assigned_to")},
                        new={"team": team, "assigned_to": assignee}, comment=body.note)
    if sets.get("status"):
        await svc.add_event(ticket_id, "status_changed", actor_id=p.user_id, actor_role="agent", old=t["status"], new="assigned")
    await audit("ticket.assign", "ticket", ticket_id, actor_id=p.user_id,
                before={"team": t["assigned_team"], "assigned_to": t.get("assigned_to")},
                after={"team": team, "assigned_to": assignee}, ip=client_ip(request))
    if assignee and assignee != p.user_id:
        await notify("ticket.assigned", user_ids=[assignee], title=f"{t['ticket_no']} assigned to you", body=t["subject"],
                     data={"ticket_id": ticket_id})
    elif not assignee and team != t["assigned_team"]:
        await notify("ticket.transferred", user_ids=list(tm.get("member_user_ids", [])), title=f"{t['ticket_no']} moved to {tm['name']}",
                     body=t["subject"] if not t.get("hr_private") else "Confidential HR item", data={"ticket_id": ticket_id})
    t = await db.tickets.find_one({"_id": ticket_id})
    return await _present(t, p, as_agent=await svc.agent_access(p, t))


@router.post("/tickets/{ticket_id}/comments", status_code=201)
@router.post("/assistance-requests/{ticket_id}/comments", status_code=201)
@router.post("/employee-cases/{ticket_id}/actions", status_code=201)
async def comment(ticket_id: str, body: CommentIn, _request: Request, p: Principal = Depends(get_principal)):
    t, _req, agent = await _load(p, ticket_id)
    if t["status"] in ("closed", "cancelled"):
        raise BusinessRuleError("Ticket is closed — reopen it first", code="INVALID_STATE")
    if not agent and body.visibility == "internal":
        raise Forbidden("Requesters can only post public comments", code="FORBIDDEN")
    role = "agent" if agent else "requester"
    actor = None if (role == "requester" and t.get("anonymous")) else p.user_id
    ev = await svc.add_event(ticket_id, "comment", actor_id=actor, actor_role=role, visibility=body.visibility,
                             comment=body.message)
    sets: dict = {"updated_at": utcnow()}
    if role == "requester" and t["status"] == "awaiting_info":
        sets["status"] = "in_progress"
        await svc.add_event(ticket_id, "status_changed", actor_id=actor, actor_role="requester", old="awaiting_info",
                            new="in_progress", comment="requester responded")
    await db.tickets.update_one({"_id": ticket_id}, {"$set": sets})
    await audit("ticket.comment", "ticket", ticket_id, actor_id=actor, after={"event_id": ev["_id"], "visibility": body.visibility})
    if role == "agent" and body.visibility == "public":
        await _notify_requester(t, f"Update on {t['ticket_no']}", body.message[:200])
    elif role == "requester" and t.get("assigned_to"):
        await notify("ticket.requester_replied", user_ids=[t["assigned_to"]], title=f"Reply on {t['ticket_no']}",
                     body="The requester responded", data={"ticket_id": ticket_id})
    d = out(ev)
    if actor is None:
        d["actor_id"] = None
    return d


async def _change_status(t: dict, new: str, note: str | None, p: Principal, req: bool, agent: bool, ip: str | None) -> dict:
    cur = t["status"]
    if agent and new in svc.AGENT_TRANSITIONS.get(cur, set()):
        role = "agent"
    elif req and new in svc.REQUESTER_TRANSITIONS.get(cur, set()):
        role = "requester"
    else:
        raise BusinessRuleError(f"Cannot move from {cur} to {new}", code="INVALID_TRANSITION",
                                details={"allowed": sorted(svc.AGENT_TRANSITIONS.get(cur, set()) if agent
                                                           else svc.REQUESTER_TRANSITIONS.get(cur, set()))})
    if new == "resolved" and not note:
        raise BusinessRuleError("A resolution note is required", code="REASON_REQUIRED")
    sets: dict = {"status": new, "updated_at": utcnow()}
    if new == "resolved":
        sets.update(resolved_at=utcnow(), resolution_note=note)
    if new in ("closed", "cancelled"):
        sets["closed_at"] = utcnow()
    res = await db.tickets.update_one({"_id": t["_id"], "status": cur}, {"$set": sets})
    if not res.modified_count:
        raise BusinessRuleError("Ticket changed concurrently; reload", code="CONFLICT", status_code=409)
    actor = None if (role == "requester" and t.get("anonymous")) else p.user_id
    await svc.add_event(t["_id"], "status_changed", actor_id=actor, actor_role=role, old=cur, new=new, comment=note)
    await audit("ticket.status", "ticket", t["_id"], actor_id=actor, before={"status": cur}, after={"status": new}, ip=ip)
    await publish("ticket.status_changed", {"ticket_id": t["_id"], "kind": t["kind"], "from": cur, "to": new})
    if role == "agent":
        await _notify_requester(t, f"{t['ticket_no']} is now {new.replace('_', ' ')}", note or "")
    return await db.tickets.find_one({"_id": t["_id"]})


@router.patch("/tickets/{ticket_id}/status")
@router.patch("/assistance-requests/{ticket_id}/status")
@router.patch("/employee-cases/{ticket_id}/status")
async def change_status(ticket_id: str, body: StatusIn, request: Request, p: Principal = Depends(get_principal)):
    t, req, agent = await _load(p, ticket_id)
    t = await _change_status(t, body.status, body.note, p, req, agent, client_ip(request))
    return await _present(t, p, as_agent=agent)


class CloseIn(BaseModel):
    action_note: str = Field(..., min_length=3, description="Action taken / outcome (recorded on the case)")


@router.patch("/employee-cases/{ticket_id}/close", summary="Reviewer closes a case with action notes")
async def close_case(ticket_id: str, body: CloseIn, request: Request, p: Principal = Depends(require("case.review"))):
    t, _req, agent = await _load(p, ticket_id)
    if not agent or t["kind"] not in svc.CASE_KINDS:
        raise Forbidden("Only an authorised case reviewer can close a case", code="FORBIDDEN")
    if t["status"] in svc.OPEN_STATES:
        t = await _change_status(t, "resolved", body.action_note, p, False, True, client_ip(request))
    t = await _change_status(t, "closed", body.action_note, p, False, True, client_ip(request))
    return await _present(t, p, as_agent=True)


@router.post("/tickets/{ticket_id}/reopen")
@router.post("/assistance-requests/{ticket_id}/reopen")
@router.post("/employee-cases/{ticket_id}/reopen")
async def reopen(ticket_id: str, body: ReopenIn, request: Request, p: Principal = Depends(get_principal)):
    t, req, agent = await _load(p, ticket_id)
    if t["status"] not in ("resolved", "closed"):
        raise BusinessRuleError("Only resolved / closed tickets can be reopened", code="INVALID_STATE")
    cfg = await policy.value("helpdesk.general")
    ref = t.get("resolved_at") or t.get("closed_at") or t["updated_at"]
    if not agent and (utcnow() - ref).days > int(cfg.get("reopen_days", 7)):
        raise BusinessRuleError(f"Reopen window of {cfg.get('reopen_days')} days has passed — raise a new request",
                                code="REOPEN_WINDOW_EXPIRED")
    cat = await db.ticket_categories.find_one({"code": t["category_code"]})
    now = utcnow()
    await db.tickets.update_one({"_id": ticket_id, "status": t["status"]}, {"$set": {
        "status": "reopened", "resolved_at": None, "closed_at": None, "updated_at": now, "sla_breached": False,
        "due_at": await svc.sla_due(t["kind"], t["priority"], cat, now)}, "$inc": {"reopen_count": 1}})
    role = "agent" if agent and not req else "requester"
    actor = None if (role == "requester" and t.get("anonymous")) else p.user_id
    await svc.add_event(ticket_id, "reopened", actor_id=actor, actor_role=role, old=t["status"], new="reopened",
                        comment=body.reason)
    await audit("ticket.reopen", "ticket", ticket_id, actor_id=actor, after={"reason": body.reason}, ip=client_ip(request))
    if t.get("assigned_to"):
        await notify("ticket.reopened", user_ids=[t["assigned_to"]], title=f"{t['ticket_no']} reopened", body=body.reason,
                     data={"ticket_id": ticket_id})
    t = await db.tickets.find_one({"_id": ticket_id})
    return await _present(t, p, as_agent=agent)


@router.post("/tickets/{ticket_id}/attachments", status_code=201)
@router.post("/assistance-requests/{ticket_id}/attachments", status_code=201)
@router.post("/employee-cases/{ticket_id}/attachments", status_code=201)
async def attach(ticket_id: str, _request: Request, file: UploadFile = File(...),
                 visibility: str = Query("public", pattern="^(public|internal)$"), p: Principal = Depends(get_principal)):
    t, _req, agent = await _load(p, ticket_id)
    if not agent and visibility == "internal":
        raise Forbidden("Requesters can only add public attachments", code="FORBIDDEN")
    if t["status"] in ("closed", "cancelled"):
        raise BusinessRuleError("Ticket is closed", code="INVALID_STATE")
    anon_req = t.get("anonymous") and not agent
    f = await files.save_upload(file, owner_type="ticket", owner_id=ticket_id, uploaded_by=None if anon_req else p.user_id)
    att = {"file_id": f["_id"], "filename": f["filename"], "content_type": f["content_type"], "size": f["size"],
           "visibility": visibility, "uploaded_by": None if anon_req else p.user_id, "uploaded_at": utcnow()}
    await db.tickets.update_one({"_id": ticket_id}, {"$push": {"attachments": att}, "$set": {"updated_at": utcnow()}})
    await svc.add_event(ticket_id, "attachment", actor_id=att["uploaded_by"], actor_role="agent" if agent else "requester",
                        visibility=visibility, file_ref=f["_id"], comment=f["filename"])
    await audit("ticket.attachment", "ticket", ticket_id, actor_id=att["uploaded_by"], after={"file_id": f["_id"], "visibility": visibility})
    return att


@router.get("/tickets/{ticket_id}/attachments/{file_id}", summary="Short-lived signed download URL (access checked)")
async def attachment_url(ticket_id: str, file_id: str, p: Principal = Depends(get_principal)):
    t, _req, agent = await _load(p, ticket_id)
    att = next((a for a in t.get("attachments", []) if a["file_id"] == file_id), None)
    if not att or (not agent and att["visibility"] != "public"):
        raise NotFound("Attachment not found", code="NOT_FOUND")
    await audit("ticket.attachment.download", "ticket", ticket_id, actor_id=p.user_id, after={"file_id": file_id})
    return {"url": files.signed_url(file_id), "filename": att["filename"]}


@router.post("/tickets/{ticket_id}/reveal-submitter", summary="Case reviewer reveals an anonymous submitter (audited)")
@router.post("/employee-cases/{ticket_id}/reveal-submitter")
async def reveal(ticket_id: str, body: RevealIn, request: Request, p: Principal = Depends(require("case.review"))):
    t, _req, agent = await _load(p, ticket_id)
    if not agent or t["kind"] not in svc.CASE_KINDS:
        raise Forbidden("Only an authorised case reviewer can reveal a submitter", code="FORBIDDEN")
    if not t.get("anonymous"):
        raise BusinessRuleError("This case is not anonymous", code="INVALID_STATE")
    emp_id = svc.submitter_employee_id(t)
    await audit("case.submitter_revealed", "ticket", ticket_id, actor_id=p.user_id,
                after={"reason": body.reason, "ticket_no": t["ticket_no"]}, ip=client_ip(request))
    await svc.add_event(ticket_id, "submitter_revealed", actor_id=p.user_id, actor_role="agent", visibility="internal",
                        comment=body.reason)
    await publish("case.submitter_revealed", {"ticket_id": ticket_id, "revealed_by": p.user_id})
    brief = (await employee_brief([emp_id])).get(emp_id) if emp_id else None
    return {"ticket_id": ticket_id, "employee_id": emp_id, "employee": brief}
