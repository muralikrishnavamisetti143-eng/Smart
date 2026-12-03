"""Account self-service for the web portal: signed-in devices / sessions and notification preferences.

Sessions are the caller's live auth refresh-token families (one family = one sign-in on one browser or app install);
revoking a session revokes its refresh tokens (and the bound app device, if any). Self-service only — no new
permission keys.
"""
from __future__ import annotations

import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.database import db
from app.core.deps import client_ip, get_principal
from app.core.errors import BusinessRuleError, NotFound
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.modules.ess import service as svc
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(prefix="/me", tags=["ESS & Mobile App"])


# ---- devices / sessions --------------------------------------------------------------------------
def _mask_ip(ip: str | None) -> str:
    if not ip:
        return "—"
    if ":" in ip and "." not in ip:
        parts = ip.split(":")
        return ":".join([*parts[:2], "•••"]) if len(parts) > 2 else "•••"
    parts = ip.split(".")
    return f"{parts[0]}.{parts[1]}.•••.{parts[3]}" if len(parts) == 4 else "•••"


def _parse_ua(ua: str | None) -> tuple[str, str]:
    """(device name, client) from a user-agent — display only."""
    ua = ua or ""
    if re.search(r"iPad", ua):
        dev = "iPad"
    elif re.search(r"iPhone", ua):
        dev = "iPhone"
    elif re.search(r"Android", ua):
        dev = "Android device"
    elif re.search(r"Windows", ua):
        dev = "Windows PC"
    elif re.search(r"Macintosh|Mac OS", ua):
        dev = "Mac"
    elif re.search(r"Linux", ua):
        dev = "Linux PC"
    else:
        dev = "Unknown device"
    for name, rx in (("Edge", r"Edg/(\d+)"), ("Chrome", r"Chrome/(\d+)"), ("Firefox", r"Firefox/(\d+)"),
                     ("Safari", r"Version/(\d+).*Safari"), ("HRMS app", r"okhttp|Dart|CFNetwork|python-httpx")):
        m = re.search(rx, ua)
        if m:
            return dev, f"{name} {m.group(1)}" if name != "HRMS app" else name
    return dev, (ua[:40] or "Unknown client")


async def _sessions(p: Principal, request: Request) -> list[dict]:
    now = utcnow()
    toks = await db.refresh_tokens.find({"user_id": p.user_id, "revoked": False, "expires_at": {"$gt": now}}
                                        ).sort("created_at", -1).to_list(500)
    fams: dict[str, dict] = {}
    for t in toks:  # newest first: the first token of a family is its latest rotation
        f = fams.setdefault(t["family_id"], {"latest": t, "first_at": t["created_at"]})
        f["first_at"] = min(f["first_at"], t["created_at"])
    first_seen = {d["_id"]: d["created_at"] for d in await (await db.refresh_tokens.aggregate([
        {"$match": {"family_id": {"$in": list(fams)}}}, {"$group": {"_id": "$family_id", "created_at": {"$min": "$created_at"}}}
    ])).to_list(None)}
    devices = {d["device_id"]: d for d in await db.app_devices.find(
        {"user_id": p.user_id, "device_id": {"$in": [f["latest"].get("device_id") for f in fams.values() if f["latest"].get("device_id")]}}
    ).to_list(None)}
    ua, ip = request.headers.get("user-agent"), client_ip(request)
    # the session making this request: newest family from the same browser (+ IP when known)
    current = next((fid for fid, f in fams.items() if f["latest"].get("user_agent") == ua and f["latest"].get("ip") == ip), None) \
        or next((fid for fid, f in fams.items() if f["latest"].get("user_agent") == ua), None)
    res = []
    for fid, f in fams.items():
        t = f["latest"]
        dev = devices.get(t.get("device_id") or "")
        name, client = _parse_ua(t.get("user_agent"))
        if dev and dev.get("status") == "revoked":
            continue
        res.append({"id": fid, "device_name": (dev or {}).get("device_name") or name,
                    "platform": (dev or {}).get("platform") or "web", "client": "HRMS app" if dev else client,
                    "app_version": (dev or {}).get("app_version"), "location": "—", "ip_masked": _mask_ip(t.get("ip")),
                    "last_seen": (dev or {}).get("last_seen") or t["created_at"], "created_at": first_seen.get(fid, f["first_at"]),
                    "current": fid == current, "status": "active"})
    return sorted(res, key=lambda d: (not d["current"], -d["last_seen"].timestamp()))


async def _revoke_family(p: Principal, family_id: str, request: Request, reason: str) -> None:
    toks = await db.refresh_tokens.find({"family_id": family_id, "user_id": p.user_id}, {"device_id": 1}).to_list(None)
    await db.refresh_tokens.update_many({"family_id": family_id, "user_id": p.user_id}, {"$set": {"revoked": True}})
    await db.app_sessions.update_many({"refresh_token_ref": family_id, "user_id": p.user_id, "revoked": False},
                                      {"$set": {"revoked": True, "revoked_at": utcnow(), "revoke_reason": reason}})
    for device_id in {t.get("device_id") for t in toks if t.get("device_id")}:
        dev = await db.app_devices.find_one({"device_id": device_id, "user_id": p.user_id, "status": "active"})
        if dev:
            await svc.revoke_device(dev, actor_id=p.user_id, reason=reason, wipe=True, ip=client_ip(request))
    await audit("app.session.revoked", "user", p.user_id, actor_id=p.user_id, after={"session": family_id, "reason": reason},
                ip=client_ip(request))
    await publish("app.session.revoked", {"user_id": p.user_id, "session": family_id, "reason": reason, "wipe": False})


@router.get("/devices", summary="My signed-in sessions (browsers and app installs)")
async def my_sessions(request: Request, p: Principal = Depends(get_principal)):
    return await _sessions(p, request)


@router.delete("/devices/{session_id}", summary="Sign out one of my other sessions remotely")
async def revoke_session(session_id: str, request: Request, p: Principal = Depends(get_principal)):
    sessions = {s["id"]: s for s in await _sessions(p, request)}
    s = sessions.get(session_id)
    if not s:
        raise NotFound("Session not found", code="NOT_FOUND")
    if s["current"]:
        raise BusinessRuleError("Use “Sign out” to end the session you are using now", code="CURRENT_SESSION",
                                status_code=409)
    await _revoke_family(p, session_id, request, "self_revoked")
    return {"ok": True}


@router.post("/devices/revoke-others", summary="Sign out every other session")
async def revoke_others(request: Request, p: Principal = Depends(get_principal)):
    others = [s for s in await _sessions(p, request) if not s["current"]]
    for s in others:
        await _revoke_family(p, s["id"], request, "self_revoked_all")
    return {"revoked": len(others)}


# ---- notification preferences ----------------------------------------------------------------------
CHANNELS = ("in_app", "email", "push", "sms")
# category -> (label, description, mandatory, defaults, events).  Placeholders pending HR / IT confirmation.
CATEGORIES: list[dict] = [
    {"category": "approvals", "label": "Approvals", "description": "Requests awaiting your decision and decisions on your requests",
     "mandatory": False, "defaults": (1, 1, 1, 0), "events": ["approval.pending", "approval.escalated", "workflow.decided"]},
    {"category": "roster", "label": "Roster & shifts", "description": "Roster published, shift changes, swaps and open shifts",
     "mandatory": True, "defaults": (1, 0, 1, 0), "events": ["roster.published", "shift.changed", "swap.requested", "swap.decided", "open_shift.posted"]},
    {"category": "attendance", "label": "Attendance", "description": "Missed-punch reminders and regularisation updates",
     "mandatory": False, "defaults": (1, 0, 1, 0), "events": ["attendance.missed_punch", "attendance.regularization.decided"]},
    {"category": "leave", "label": "Leave", "description": "Leave approvals, rejections and balance alerts",
     "mandatory": False, "defaults": (1, 1, 1, 0), "events": ["leave.approved", "leave.rejected", "leave.cancelled", "leave.balance_low"]},
    {"category": "payroll", "label": "Payroll", "description": "Payslip available, reimbursements and tax documents",
     "mandatory": False, "defaults": (1, 1, 0, 0), "events": ["payslip.published", "reimbursement.decided", "reimbursement.paid"]},
    {"category": "compliance", "label": "Documents & credentials", "description": "Licence, certification and document expiry reminders",
     "mandatory": True, "defaults": (1, 1, 1, 0), "events": ["credential.expiring", "credential.expired", "document.expiring", "fitness_block.raised"]},
    {"category": "performance", "label": "Performance & training", "description": "Appraisal tasks, goals and mandatory training",
     "mandatory": False, "defaults": (1, 1, 0, 0), "events": ["appraisal.task", "training.assigned"]},
    {"category": "helpdesk", "label": "Help desk & requests", "description": "Updates on your IT/HR requests and cases",
     "mandatory": False, "defaults": (1, 1, 1, 0), "events": ["ticket.created", "ticket.updated", "ticket.assigned", "ticket.transferred",
                                                             "ticket.requester_replied", "ticket.reopened", "separation.clearance_assigned"]},
    {"category": "announcements", "label": "Announcements", "description": "Hospital notices and broadcasts",
     "mandatory": False, "defaults": (1, 0, 1, 0), "events": ["announcement.published"]},
    {"category": "birthdays", "label": "Birthdays", "description": "Colleagues' birthday reminders",
     "mandatory": False, "defaults": (1, 0, 0, 0), "events": ["birthday.reminder", "birthday.greeting"]},
    {"category": "security", "label": "Account security", "description": "New sign-ins, password and MFA changes",
     "mandatory": True, "defaults": (1, 1, 0, 1), "events": ["auth.otp", "auth.password_changed", "auth.mfa_changed"]},
]
_BY_CAT = {c["category"]: c for c in CATEGORIES}
_ALL_EVENTS = {e for c in CATEGORIES for e in c["events"]}


def _prefs_view(doc: dict) -> dict:
    stored = doc.get("category_channels") or {}
    cats = []
    for c in CATEGORIES:
        ch = {k: bool(v) for k, v in zip(CHANNELS, c["defaults"], strict=False)} | {k: bool(v) for k, v in (stored.get(c["category"]) or {}).items()
                                                                         if k in CHANNELS}
        if c["mandatory"]:
            ch["in_app"] = True
        cats.append({"category": c["category"], "label": c["label"], "description": c["description"],
                     "mandatory": c["mandatory"], "channels": ch})
    qh = doc.get("quiet_hours") or {}
    return {"categories": cats, "quiet_hours": {"enabled": bool(qh.get("enabled", False)) if qh else False,
                                                "start": qh.get("start", "22:00"), "end": qh.get("end", "07:00")}}


class PrefCategoryIn(BaseModel):
    category: str
    channels: dict[str, bool] = Field(default_factory=dict)


class QuietHoursIn(BaseModel):
    enabled: bool = False
    start: str = Field("22:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field("07:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")


class PortalPrefsIn(BaseModel):
    categories: list[PrefCategoryIn] = Field(default_factory=list)
    quiet_hours: QuietHoursIn = Field(default_factory=QuietHoursIn)


@router.get("/notification-preferences", summary="My notification preferences per category and channel")
async def get_portal_prefs(p: Principal = Depends(get_principal)):
    return _prefs_view(await db.notification_prefs.find_one({"user_id": p.user_id}) or {})


@router.put("/notification-preferences", summary="Save per-category channels + quiet hours (mandatory categories stay in-app)")
async def put_portal_prefs(body: PortalPrefsIn, request: Request, p: Principal = Depends(get_principal)):
    doc = await db.notification_prefs.find_one({"user_id": p.user_id}) or {}
    channels: dict = dict(doc.get("category_channels") or {})
    for item in body.categories:
        c = _BY_CAT.get(item.category)
        if not c:
            continue
        if c["mandatory"] and item.channels.get("in_app") is False:
            raise BusinessRuleError(f"{c['label']} notifications are mandatory by policy and cannot be turned off in-app",
                                    code="MANDATORY_CATEGORY")
        channels[c["category"]] = {k: bool(item.channels.get(k, False)) for k in CHANNELS}
    # the shared NotificationService mutes an event on every non-in-app channel: mute a category's events
    # only when all of its external channels are off (in-app is always delivered)
    muted = {e for e in doc.get("muted_events", []) if e not in _ALL_EVENTS}
    for cat, ch in channels.items():
        if cat in _BY_CAT and not _BY_CAT[cat]["mandatory"] and not any(ch.get(k) for k in ("email", "push", "sms")):
            muted |= set(_BY_CAT[cat]["events"])
    sets = {"user_id": p.user_id, "category_channels": channels, "muted_events": sorted(muted),
            "quiet_hours": body.quiet_hours.model_dump(), "updated_at": utcnow()}
    await db.notification_prefs.update_one({"user_id": p.user_id}, {"$set": sets, "$setOnInsert": {"_id": new_id()}}, upsert=True)
    await audit("notification_prefs.update", "user", p.user_id, actor_id=p.user_id,
                before={"muted_events": doc.get("muted_events", []), "quiet_hours": doc.get("quiet_hours")},
                after={"muted_events": sets["muted_events"], "quiet_hours": sets["quiet_hours"]}, ip=client_ip(request))
    return _prefs_view(sets)
