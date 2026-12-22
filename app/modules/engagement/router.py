"""Engagement: birthday preferences / upcoming birthdays (31.6) and announcements with read receipts."""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, field_validator
from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.core_hr.service import employee_brief, full_name
from app.modules.engagement import service as svc
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
import contextlib

router = APIRouter(tags=["Engagement — Birthdays & Announcements"])

register_indexes("announcements", [IndexModel([("status", ASCENDING), ("publish_at", DESCENDING)])])
register_indexes("announcement_reads", [IndexModel([("announcement_id", ASCENDING), ("user_id", ASCENDING)], unique=True)])


# ---- birthdays ----------------------------------------------------------------------------
class BirthdayPrefIn(BaseModel):
    opt_out: bool | None = None
    visibility: str | None = Field(None, pattern="^(all|department|manager|none)$")
    notify_me: bool | None = Field(None, description="Receive colleagues' birthday reminders")


@router.get("/employees/me/birthday-preference")
async def get_birthday_pref(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise BusinessRuleError("No employee profile linked to this login", code="VALIDATION_ERROR")
    return await svc.preference(p.employee_id)


@router.patch("/employees/me/birthday-preference", summary="Opt out / choose who sees my birthday (day & month only)")
async def set_birthday_pref(body: BirthdayPrefIn, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise BusinessRuleError("No employee profile linked to this login", code="VALIDATION_ERROR")
    before = await svc.preference(p.employee_id)
    new = {**before, **body.model_dump(exclude_none=True)}
    await db.employee_preferences.update_one({"employee_id": p.employee_id}, {
        "$set": {"birthday": new, "updated_at": utcnow()}, "$setOnInsert": {"_id": new_id()}}, upsert=True)
    await audit("birthday.preference", "employee", p.employee_id, actor_id=p.user_id, before=before, after=new)
    return new


@router.get("/birthdays/upcoming", summary="Upcoming birthdays I may see — day/month only, never the year")
async def upcoming(days: int = Query(7, ge=0, le=31), p: Principal = Depends(get_principal)):
    return await _visible_birthdays(p, days)


_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


@router.get("/birthdays", summary="Portal widget: today / next 7 days (or the next upcoming one) — day/month only")
async def birthdays_widget(p: Principal = Depends(get_principal)):
    from app.modules.ess.refs import employee_refs
    cfg = await policy.value("engagement.birthday")
    today = utcnow().astimezone(svc.birthday_tz(cfg)).date()
    rows = await _visible_birthdays(p, 366)
    refs = await employee_refs([r["employee_id"] for r in rows])

    def entry(r: dict) -> dict:
        away = (dt.date.fromisoformat(r["date_this_year"]) - today).days
        ref = refs.get(r["employee_id"]) or {}
        return {"employee_id": r["employee_id"], "name": r["name"], "department": ref.get("department"),
                "designation": ref.get("designation"), "day_month": f"{r['day']:02d} {_MONTHS[r['month'] - 1]}",
                "days_away": away, "is_today": away == 0}

    entries = [entry(r) for r in rows]
    week = [e for e in entries if e["days_away"] <= 7]
    nxt = next((e for e in entries if e["days_away"] > 7), None)
    return {"today": [e for e in week if e["is_today"]], "upcoming": [e for e in week if not e["is_today"]],
            "next_upcoming": None if week else nxt}


async def _visible_birthdays(p: Principal, days: int) -> list[dict]:
    cfg = await policy.value("engagement.birthday")
    today = utcnow().astimezone(svc.birthday_tz(cfg)).date()
    window = [today + dt.timedelta(days=i) for i in range(days + 1)]
    me = await db.employees.find_one({"_id": p.employee_id}, {"employment": 1}) if p.employee_id else None
    my_dept = (me or {}).get("employment", {}).get("department_id")
    emps = await db.employees.find({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}, "identity.dob": {"$ne": None}},
                                   {"identity": 1, "employment": 1}).to_list(None)
    res = []
    for e in emps:
        hit = next((d for d in window if svc.is_birthday(e["identity"].get("dob"), d)), None)
        if not hit or e["_id"] == p.employee_id:
            continue
        aud = svc.effective_audience(cfg.get("audience", "department"), await svc.preference(e["_id"]))
        emp_ = e.get("employment", {})
        ok = (aud == "all" and p.employee_id) or (aud == "department" and my_dept and emp_.get("department_id") == my_dept) \
            or (aud == "manager" and p.employee_id and emp_.get("manager_id") == p.employee_id)
        if ok:
            res.append({"employee_id": e["_id"], "name": full_name(e), "day": hit.day, "month": hit.month,
                        "date_this_year": hit.isoformat(), "department_id": emp_.get("department_id"),
                        "designation_id": emp_.get("designation_id")})
    return sorted(res, key=lambda r: r["date_this_year"])


@router.post("/admin/birthdays/run", summary="Run the birthday job now (idempotent — dedupe per recipient per year)")
async def run_now(request: Request, date: dt.date | None = None,
                  p: Principal = Depends(require("announcement.manage"))):
    stats = await svc.run_birthdays(date)
    await audit("birthday.run", "job", "engagement.birthdays", actor_id=p.user_id, after=stats, ip=client_ip(request))
    return stats


# ---- announcements --------------------------------------------------------------------------
class Audience(BaseModel):
    type: str = Field("all", pattern="^(all|facility|department)$")
    ids: list[str] = Field(default_factory=list)


CATEGORIES: dict[str, str] = {
    "general": "General", "event": "Events", "hr": "HR Policy", "holiday": "Holiday", "celebration": "Celebration",
    "training": "Training", "safety": "Safety", "it": "IT", "clinical": "Clinical",
}
PRIORITIES: dict[str, str] = {"high": "High", "medium": "Medium", "low": "Low"}
# Earlier vocabulary, still accepted on input and mapped on output for old records.
_PRIORITY_ALIASES = {"urgent": "high", "important": "medium", "normal": "low"}
STATUS_LABELS = {"draft": "Draft", "scheduled": "Scheduled", "published": "Published", "unpublished": "Unpublished",
                 "archived": "Archived"}
_EDITABLE = ("draft", "scheduled", "published", "unpublished")


def _category(v: str | None) -> str | None:
    if v is None:
        return None
    key = v.strip().lower()
    key = next((k for k, label in CATEGORIES.items() if label.lower() == key), key)
    if key not in CATEGORIES:
        raise ValueError(f"category must be one of: {', '.join(CATEGORIES)}")
    return key


def _priority(v: str | None) -> str | None:
    if v is None:
        return None
    key = _PRIORITY_ALIASES.get(v.strip().lower(), v.strip().lower())
    if key not in PRIORITIES:
        raise ValueError("priority must be one of: high, medium, low")
    return key


class AnnouncementIn(BaseModel):
    title: str = Field(..., min_length=3, max_length=200)
    body: str = Field(..., min_length=1, max_length=20000)
    audience: Audience = Field(default_factory=Audience)
    publish_at: dt.datetime | None = Field(None, description="Future time = scheduled; default now on publish")
    expires_at: dt.datetime | None = None
    require_ack: bool = False
    priority: str = Field("low", description="high | medium | low (urgent/important/normal accepted)")
    channels: list[str] = Field(default_factory=lambda: ["in_app"])
    category: str = Field("general", description="See GET /announcements/categories")
    pinned: bool = False

    @field_validator("category")
    @classmethod
    def _v_cat(cls, v):
        return _category(v)

    @field_validator("priority")
    @classmethod
    def _v_pri(cls, v):
        return _priority(v)


class AnnouncementPatch(BaseModel):
    title: str | None = Field(None, min_length=3, max_length=200)
    body: str | None = Field(None, min_length=1, max_length=20000)
    audience: Audience | None = None
    publish_at: dt.datetime | None = None
    expires_at: dt.datetime | None = None
    require_ack: bool | None = None
    priority: str | None = None
    category: str | None = None
    pinned: bool | None = None
    version: int | None = None

    @field_validator("category")
    @classmethod
    def _v_cat(cls, v):
        return _category(v)

    @field_validator("priority")
    @classmethod
    def _v_pri(cls, v):
        return _priority(v)


async def _with_authors(rows: list[dict]) -> list[dict]:
    """Add `author_name` (the creator) for the portal; user ids themselves are not needed by readers."""
    from app.modules.ess.refs import user_refs
    names = await user_refs({r.get("created_by") for r in rows})
    for r in rows:
        r["author_name"] = (names.get(r.get("created_by")) or {}).get("name") or "HR"
    return rows


def _utc(ts: dt.datetime | None) -> dt.datetime | None:
    if ts is None:
        return None
    return ts if ts.tzinfo else ts.replace(tzinfo=dt.timezone.utc)


async def _check_audience(p: Principal, aud: Audience) -> None:
    if aud.type != "all" and not aud.ids:
        raise BusinessRuleError("audience.ids is required for facility/department audiences", code="VALIDATION_ERROR")
    coll = db.facilities if aud.type == "facility" else db.departments
    if aud.type != "all":
        found = await coll.find({"_id": {"$in": aud.ids}}, {"facility_id": 1}).to_list(None)
        if len(found) != len(set(aud.ids)):
            raise BusinessRuleError("Unknown audience ids", code="VALIDATION_ERROR")
    g = p.grant("announcement.manage")
    if g and g.scope != "all":
        if aud.type == "all":
            raise Forbidden("Your scope does not allow organisation-wide announcements", code="FORBIDDEN")
        if aud.type == "facility" and not set(aud.ids) <= g.facility_ids:
            raise Forbidden("Audience outside your facility scope", code="FORBIDDEN")
        if aud.type == "department":
            depts = await db.departments.find({"_id": {"$in": aud.ids}}, {"facility_id": 1}).to_list(None)
            if g.scope == "department" and not set(aud.ids) <= g.department_ids:
                raise Forbidden("Audience outside your department scope", code="FORBIDDEN")
            if g.scope == "facility" and not {d["facility_id"] for d in depts} <= g.facility_ids:
                raise Forbidden("Audience outside your facility scope", code="FORBIDDEN")


async def deliver(a: dict) -> int:
    """Notify the audience of a published announcement (deduped per announcement + recipient)."""
    emp_ids = await svc.announcement_audience_employees(a)
    return await notify("announcement.published", employee_ids=emp_ids, channels=tuple(a.get("channels") or ["in_app"]),
                        title=a["title"], body=a["body"][:500], data={"announcement_id": a["_id"]},
                        dedupe_key=f"announcement-{a['_id']}")


def _live(a: dict) -> bool:
    now = utcnow()
    return a["status"] == "published" and (not a.get("publish_at") or a["publish_at"] <= now) \
        and (not a.get("expires_at") or a["expires_at"] > now)



_NOT_FOUND = {"status": {"$ne": "deleted"}}


async def _get(ann_id: str) -> dict:
    """Fetch an announcement; deleted ones do not exist for anyone."""
    return await get_or_404(db.announcements, ann_id, "Announcement", _NOT_FOUND)


async def _present(rows: list[dict]) -> list[dict]:
    """Normalise category / priority of older records and add labels used by the admin list and the portal."""
    fac_ids = {i for r in rows if (r.get("audience") or {}).get("type") == "facility" for i in r["audience"].get("ids") or []}
    dep_ids = {i for r in rows if (r.get("audience") or {}).get("type") == "department" for i in r["audience"].get("ids") or []}
    facs = {f["_id"]: f["name"] for f in await db.facilities.find({"_id": {"$in": list(fac_ids)}}, {"name": 1}).to_list(None)} \
        if fac_ids else {}
    deps = {d["_id"]: d["name"] for d in await db.departments.find({"_id": {"$in": list(dep_ids)}}, {"name": 1}).to_list(None)} \
        if dep_ids else {}
    now = utcnow()
    for r in rows:
        r["priority"] = _PRIORITY_ALIASES.get(r.get("priority") or "low", r.get("priority") or "low")
        r["category"] = r.get("category") or "general"
        r["category_label"] = CATEGORIES.get(r["category"], r["category"].title())
        r["priority_label"] = PRIORITIES.get(r["priority"], r["priority"].title())
        r["status_label"] = STATUS_LABELS.get(r.get("status"), (r.get("status") or "").title())
        aud = r.get("audience") or {}
        names = {"facility": facs, "department": deps}.get(aud.get("type"), {})
        r["audience_names"] = [names.get(i, "Unknown") for i in aud.get("ids") or []]
        r["audience_label"] = ", ".join(r["audience_names"]) if aud.get("type") in ("facility", "department") \
            else "All Departments"
        exp = r.get("expires_at")
        r["expired"] = bool(exp and _utc(exp) <= now)
    return rows


@router.get("/announcements/categories", summary="Announcement categories, priorities and statuses (for forms and filters)")
async def announcement_categories(_: Principal = Depends(get_principal)):
    return {"categories": [{"key": k, "label": v} for k, v in CATEGORIES.items()],
            "priorities": [{"key": k, "label": v} for k, v in PRIORITIES.items()],
            "statuses": [{"key": k, "label": v} for k, v in STATUS_LABELS.items()]}


@router.post("/announcements", status_code=201, summary="Create a draft announcement")
async def create_announcement(body: AnnouncementIn, request: Request, p: Principal = Depends(require("announcement.manage"))):
    await _check_audience(p, body.audience)
    if body.expires_at and _utc(body.expires_at) <= (_utc(body.publish_at) or utcnow()):
        raise BusinessRuleError("expires_at must be after the publish time", code="INVALID_DATES")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "publish_at": _utc(body.publish_at),
                     "expires_at": _utc(body.expires_at), "status": "draft", "published_at": None}, p.user_id)
    await db.announcements.insert_one(doc)
    await audit("announcement.create", "announcement", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return (await _present([out(doc)]))[0]


@router.patch("/announcements/{ann_id}", summary="Edit an announcement (draft, scheduled, published or unpublished)")
async def update_announcement(ann_id: str, body: AnnouncementPatch, request: Request,
                              p: Principal = Depends(require("announcement.manage"))):
    before = await _get(ann_id)
    if before["status"] not in _EDITABLE:
        raise BusinessRuleError(f"An {before['status']} announcement cannot be edited", code="INVALID_STATE")
    # publish_at / expires_at may be cleared with an explicit null; other fields ignore null
    changes = {k: v for k, v in body.model_dump(exclude_unset=True, exclude={"version"}).items()
               if v is not None or k in ("publish_at", "expires_at")}
    if body.audience:
        await _check_audience(p, body.audience)
    for k in ("publish_at", "expires_at"):
        if k in changes:
            changes[k] = _utc(changes[k])
    pub = changes["publish_at"] if "publish_at" in changes else before.get("publish_at")
    exp = changes["expires_at"] if "expires_at" in changes else before.get("expires_at")
    if exp and (("expires_at" in changes) or ("publish_at" in changes)) and _utc(exp) <= (_utc(pub) or utcnow()):
        raise BusinessRuleError("expires_at must be after the publish time", code="INVALID_DATES")
    if before["status"] == "published" and pub and _utc(pub) > utcnow():
        changes["status"] = "scheduled"  # moved into the future: hidden until then, published by the job
    doc = await update_versioned(db.announcements, ann_id, changes, p.user_id, body.version)
    await audit("announcement.update", "announcement", ann_id, actor_id=p.user_id, before=before, after=changes,
                ip=client_ip(request))
    return (await _present([out(doc)]))[0]


@router.post("/announcements/{ann_id}/publish",
             summary="Publish now (also re-publishes an unpublished one), or schedule when publish_at is in the future")
async def publish_announcement(ann_id: str, request: Request, p: Principal = Depends(require("announcement.manage"))):
    a = await _get(ann_id)
    if a["status"] not in ("draft", "scheduled", "unpublished"):
        raise BusinessRuleError(f"Announcement is {a['status']}", code="INVALID_STATE")
    await _check_audience(p, Audience(**a["audience"]))
    future = a.get("publish_at") and _utc(a["publish_at"]) > utcnow()
    sets = {"status": "scheduled" if future else "published", "published_by": p.user_id, "unpublished_at": None}
    if not future:
        sets.update(published_at=utcnow(), publish_at=a.get("publish_at") or utcnow())
    await db.announcements.update_one({"_id": ann_id}, {"$set": sets, "$inc": {"version": 1}})
    await audit("announcement.publish", "announcement", ann_id, actor_id=p.user_id, after=sets, ip=client_ip(request))
    a = await db.announcements.find_one({"_id": ann_id})
    if not future:
        await deliver(a)  # deduped: re-publishing does not notify the same people twice
        await publish("announcement.published", {"announcement_id": ann_id, "audience": a["audience"]})
    return (await _present([out(a)]))[0]


@router.post("/announcements/{ann_id}/unpublish", summary="Take a published / scheduled announcement off the feed (kept for re-publishing)")
async def unpublish_announcement(ann_id: str, request: Request, p: Principal = Depends(require("announcement.manage"))):
    a = await _get(ann_id)
    if a["status"] not in ("published", "scheduled"):
        raise BusinessRuleError(f"Announcement is {a['status']}", code="INVALID_STATE")
    sets = {"status": "unpublished", "unpublished_at": utcnow(), "unpublished_by": p.user_id}
    await db.announcements.update_one({"_id": ann_id}, {"$set": sets, "$inc": {"version": 1}})
    await audit("announcement.unpublish", "announcement", ann_id, actor_id=p.user_id, before={"status": a["status"]},
                after=sets, ip=client_ip(request))
    return (await _present([out(await db.announcements.find_one({"_id": ann_id}))]))[0]


@router.post("/announcements/{ann_id}/archive")
async def archive_announcement(ann_id: str, request: Request, p: Principal = Depends(require("announcement.manage"))):
    a = await _get(ann_id)
    await db.announcements.update_one({"_id": ann_id}, {"$set": {"status": "archived", "archived_at": utcnow()},
                                                        "$inc": {"version": 1}})
    await audit("announcement.archive", "announcement", ann_id, actor_id=p.user_id, before={"status": a["status"]},
                ip=client_ip(request))
    return {"ok": True}


@router.delete("/announcements/{ann_id}", summary="Delete an announcement (soft delete: hidden everywhere, kept for audit)")
async def delete_announcement(ann_id: str, request: Request, p: Principal = Depends(require("announcement.manage"))):
    a = await _get(ann_id)
    sets = {"status": "deleted", "status_before_delete": a["status"], "deleted_at": utcnow(), "deleted_by": p.user_id}
    await db.announcements.update_one({"_id": ann_id}, {"$set": sets, "$inc": {"version": 1}})
    await audit("announcement.delete", "announcement", ann_id, actor_id=p.user_id, before={"status": a["status"]},
                ip=client_ip(request))
    return {"ok": True}


@router.get("/announcements", summary="My announcement feed (live, in my audience) with read flags")
async def feed(unread_only: bool = False, p: Principal = Depends(get_principal)):
    docs = await db.announcements.find({"status": "published"}).sort("publish_at", -1).to_list(500)
    reads = {r["announcement_id"] for r in await db.announcement_reads.find({"user_id": p.user_id}, {"announcement_id": 1}).to_list(None)}
    res = []
    live = [a for a in docs if _live(a) and svc.announcement_matches(a, p.facility_id, p.department_id)
            and not (unread_only and a["_id"] in reads)]
    await _with_authors(live)
    await _present(live)
    for a in live:
        d = out(a)
        for k in ("created_by", "updated_by", "published_by", "unpublished_by", "version"):
            d.pop(k, None)
        d["read"] = a["_id"] in reads
        res.append(d)
    return res


@router.get("/announcements/manage", summary="All announcements incl. drafts (managers): search, filter, paging")
async def manage_list(status: str | None = Query(None, description="Comma-separated: draft,scheduled,published,unpublished,archived"),
                      q: str | None = Query(None, description="Search title / message"),
                      category: str | None = None, priority: str | None = None,
                      department_id: str | None = Query(None, description="Announcements addressed to this department (or to all)"),
                      params: PageParams = Depends(page_params),
                      _: Principal = Depends(require("announcement.manage"))):
    filt: dict = {"status": {"$in": [s for s in status.split(",") if s and s != "deleted"]}} if status else dict(_NOT_FOUND)
    if q and q.strip():
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        filt["$or"] = [{"title": rx}, {"body": rx}]
    if category:
        filt["category"] = {"$in": category.split(",")}
    if priority:
        keys = [_PRIORITY_ALIASES.get(x, x) for x in priority.split(",")]
        filt["priority"] = {"$in": keys + [k for k, v in _PRIORITY_ALIASES.items() if v in keys]}
    if department_id:
        filt["$and"] = [{"$or": [{"audience.type": "all"}, {"audience.type": "department", "audience.ids": department_id}]}]
    page = await paginate(db.announcements, filt, params)
    await _with_authors(page["items"])
    await _present(page["items"])
    return page


@router.get("/announcements/{ann_id}")
async def get_announcement(ann_id: str, p: Principal = Depends(get_principal)):
    a = await _get(ann_id)
    if not p.has("announcement.manage") and not (_live(a) and svc.announcement_matches(a, p.facility_id, p.department_id)):
        raise NotFound("Announcement not found", code="NOT_FOUND")
    return (await _present(await _with_authors([out(a)])))[0]


@router.post("/announcements/{ann_id}/read", summary="Record my read receipt / acknowledgement")
async def mark_read(ann_id: str, p: Principal = Depends(get_principal)):
    a = await _get(ann_id)
    if not (_live(a) and svc.announcement_matches(a, p.facility_id, p.department_id)):
        raise NotFound("Announcement not found", code="NOT_FOUND")
    with contextlib.suppress(DuplicateKeyError):
        await db.announcement_reads.insert_one({"_id": new_id(), "announcement_id": ann_id, "user_id": p.user_id,
                                                "employee_id": p.employee_id, "read_at": utcnow(),
                                                "acknowledged": bool(a.get("require_ack"))})
    return {"ok": True}


@router.get("/announcements/{ann_id}/receipts", summary="Read receipts (managers)")
async def receipts(ann_id: str, _: Principal = Depends(require("announcement.manage"))):
    a = await _get(ann_id)
    audience = await svc.announcement_audience_employees(a)
    reads = await db.announcement_reads.find({"announcement_id": ann_id}).sort("read_at", 1).to_list(None)
    read_emp = [r["employee_id"] for r in reads if r.get("employee_id")]
    briefs = await employee_brief(read_emp)
    return {"announcement_id": ann_id, "audience_count": len(audience), "read_count": len(reads),
            "pending_count": len(set(audience) - set(read_emp)),
            "readers": [{"employee_id": r.get("employee_id"), "user_id": r["user_id"], "read_at": r["read_at"],
                         "name": briefs.get(r.get("employee_id"), {}).get("name")} for r in reads]}
