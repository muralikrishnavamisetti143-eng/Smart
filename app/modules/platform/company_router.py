"""Company-side SaaS API (`/company/*`): account info, branding and the access rules the Company Admin sets."""
from __future__ import annotations

import base64
import binascii
import ipaddress
import re
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator

from app.core.database import db, platform_db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, NotFound
from app.core.rbac import Principal
from app.core.saas_modules import MODULES, OPTIONAL_MODULES, granted_modules
from app.core.tenancy import (DEFAULT_RULES, RESTRICTABLE, access_rules, company_by_code, enabled_modules, refresh_current,
                              seats_used)
from app.core.tenant_context import current_company
from app.core.utils import clean, new_id, outs, today_local, utcnow
from app.modules.platform import service as svc
from app.shared.audit import audit

router = APIRouter(prefix="/company", tags=["SaaS — Company account & rules"])

EMPLOYED = ["probation", "confirmed", "on_notice", "suspended"]


@router.get("/public", summary="Name and branding for the sign-in and careers pages (no login)")
async def public(code: str | None = None):
    """Without `code`: the company this public page belongs to (`X-Company` header, else the default company)."""
    c = await company_by_code(code) if code else current_company()
    if not c or c["status"] != "active":
        raise NotFound("Company not found", code="COMPANY_NOT_FOUND")
    return {"code": c["code"], "name": c["name"], "branding": c.get("branding") or {}}


# ---- account info -------------------------------------------------------------------------------------
@router.get("/overview", summary="Today's counters shown to everybody in the company")
async def overview(p: Principal = Depends(get_principal)):
    today = today_local()
    md, month = today.isoformat()[5:], today.isoformat()[:7]
    people = await db.employees.find({"lifecycle_state": {"$in": EMPLOYED}}, {"identity.first_name": 1, "identity.last_name": 1, "identity.dob": 1,
                                                                              "employment.doj": 1, "employment.department_id": 1}).to_list(None)
    depts = {d["_id"]: d["name"] for d in await db.departments.find({}, {"name": 1}).to_list(None)}
    # Only birthdays the employee shares with everybody.
    hidden = {d["employee_id"] for d in await db.employee_preferences.find({"$or": [{"birthday.opt_out": True}, {"birthday.visibility": {"$in": ["department", "manager", "none"]}}]},
                                                                {"employee_id": 1}).to_list(None)}

    def row(e: dict, **extra) -> dict:
        i = e["identity"]
        return {"id": e["_id"], "name": f"{i.get('first_name', '')} {i.get('last_name') or ''}".strip(),
                "department": depts.get(e["employment"].get("department_id")), **extra}

    joined = [(e, e["employment"].get("doj") or "") for e in people]
    res = {"birthdays": [row(e) for e in people if (e["identity"].get("dob") or "")[5:] == md and e["_id"] not in hidden],
           "anniversaries": [row(e, years=today.year - int(d[:4])) for e, d in joined if d[5:] == md and d[:4] < str(today.year)],
           "new_joiners": [row(e, joined_on=d) for e, d in joined if d[:7] == month]}
    if "leave" not in p.blocked_modules:
        ids = await db.leave_requests.distinct("employee_id", {"status": "approved", "from_date": {"$lte": today.isoformat()}, "to_date": {"$gte": today.isoformat()}})
        away = [e for e in people if e["_id"] in set(ids)]
        res["on_leave_count"] = len(away)
        # Who is away is shown only to people who may see other employees' leave (never the reason).
        if p.has("leave.view") and p.scope_of("leave.view") != "self":
            g = p.grant("leave.view")
            res["on_leave"] = [row(e) for e in away if g.scope != "department" or e["employment"].get("department_id") in g.department_ids]
    return res


@router.get("/account", summary="Subscription, usage and payments (Company Admin)")
async def account(_: Principal = Depends(require("settings.manage"))):
    c = await refresh_current()
    cfg = await svc.platform_settings()
    v = await svc.company_view(c, gst_percent=cfg["gst_percent"])
    return {**{k: v[k] for k in ("id", "code", "name", "contact", "branding", "subscription", "subscription_state", "employees")},
            "support": {"email": cfg["support_email"], "phone": cfg["support_phone"]},
            "payments": outs(await platform_db().payments.find({"company_id": c["_id"]}, {"recorded_by": 0}).sort("paid_on", -1).to_list(50)),
            "requests": outs(await platform_db().requests.find({"company_id": c["_id"]}).sort("created_at", -1).to_list(10))}


class SeatRequest(BaseModel):
    employee_limit: int = Field(..., ge=1, le=1_000_000)
    note: str | None = Field(None, max_length=300)


@router.post("/seat-requests", status_code=201, summary="Ask the provider to raise the employee limit")
async def request_seats(body: SeatRequest, request: Request, p: Principal = Depends(require("settings.manage"))):
    c = await refresh_current()
    limit = c["subscription"].get("employee_limit")
    if limit is None or body.employee_limit <= limit:
        raise BusinessRuleError("Ask for more than your current limit", code="VALIDATION_ERROR")
    if await platform_db().requests.find_one({"company_id": c["_id"], "status": "open"}):
        raise Conflict("You already have an open request", code="REQUEST_OPEN")
    doc = {"_id": new_id(), "company_id": c["_id"], "company": c["name"], "type": "employee_limit", "current_limit": limit, "employee_limit": body.employee_limit,
           "company_note": body.note, "status": "open", "requested_by": p.email, "created_at": utcnow()}
    await platform_db().requests.insert_one(doc)
    await audit("company.seat_request", "company", c["_id"], actor_id=p.user_id, after={"employee_limit": body.employee_limit}, ip=client_ip(request))
    return {"id": doc["_id"], "status": "open"}


# ---- branding -----------------------------------------------------------------------------------------------
class ProfileIn(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=120)
    color: str | None = Field(None, pattern=r"^#[0-9a-fA-F]{6}$")
    secondary_color: str | None = Field(None, pattern=r"^#[0-9a-fA-F]{6}$")
    app_name: str | None = Field(None, max_length=40, description="Name shown in the portal instead of the product name ('' = default)")
    logo: str | None = Field(None, max_length=280_000, description="data:image/png|jpeg;base64,... (max 200 KB) or empty to remove")

    @field_validator("logo")
    @classmethod
    def _logo(cls, v: str | None) -> str | None:
        if not v:
            return v
        m = re.fullmatch(r"data:image/(png|jpeg);base64,([A-Za-z0-9+/=]+)", v)
        if not m:
            raise ValueError("Logo must be a PNG or JPEG image")
        try:
            raw = base64.b64decode(m[2], validate=True)
        except binascii.Error as exc:
            raise ValueError("Logo is not a valid image") from exc
        if len(raw) > 200 * 1024:
            raise ValueError("Logo must be smaller than 200 KB")
        if not raw.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
            raise ValueError("Logo must be a PNG or JPEG image")
        return v


@router.put("/profile")
async def update_profile(body: ProfileIn, request: Request, p: Principal = Depends(require("settings.manage"))):
    c = await refresh_current()
    sets = clean({"name": body.name, "branding.color": body.color, "branding.logo": body.logo,
                  "branding.secondary_color": body.secondary_color})
    if body.app_name is not None:
        sets["branding.app_name"] = body.app_name.strip() or None
    if sets:
        await platform_db().companies.update_one({"_id": c["_id"]}, {"$set": sets | {"updated_at": utcnow()}, "$inc": {"version": 1}})
    if body.name:
        await db.groups.update_one({}, {"$set": {"name": body.name}})
    await audit("company.profile.update", "company", c["_id"], actor_id=p.user_id, after={"fields": sorted(sets)}, ip=client_ip(request))
    c = await refresh_current()
    return {"code": c["code"], "name": c["name"], "branding": c["branding"]}


# ---- access rules ---------------------------------------------------------------------------------------------
class LoginWindow(BaseModel):
    enabled: bool
    start: str = Field(..., pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(..., pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    days: list[int] = Field(..., description="0 = Monday ... 6 = Sunday")


class RulesIn(BaseModel):
    disabled_modules: list[str]
    role_blocks: dict[str, list[str]]
    employee_restrictions: list[str]
    blocked_states: list[Literal["probation", "on_notice", "suspended", "separated"]]
    login_window: LoginWindow
    allowed_ips: list[str] = Field(..., max_length=50)
    version: int


async def _rules_view() -> dict:
    rules = await access_rules()
    roles = await db.roles.find({"active": True, "code": {"$ne": "super_admin"}}, {"code": 1, "name": 1}).sort("name", 1).to_list(None)
    granted = granted_modules(await refresh_current())
    return {"rules": rules, "modules": [{"key": k, "name": n, "description": d, "always_on": core, "subscribed": k in granted} for k, (n, d, core) in MODULES.items()],
            "roles": [{"code": r["code"], "name": r["name"]} for r in roles], "restrictable": [{"key": k, "label": v} for k, v in RESTRICTABLE.items()]}


@router.get("/access-rules")
async def get_rules(_: Principal = Depends(require("settings.manage"))):
    return await _rules_view()


@router.put("/access-rules", summary="Applies to every request from now on (signed-in users included)")
async def put_rules(body: RulesIn, request: Request, p: Principal = Depends(require("settings.manage"))):
    role_codes = {r["code"] for r in await db.roles.find({}, {"code": 1}).to_list(None)}
    bad = [m for m in [*body.disabled_modules, *(m for ms in body.role_blocks.values() for m in ms)] if m not in OPTIONAL_MODULES]
    if bad:
        raise BusinessRuleError(f"These modules cannot be switched off: {sorted(set(bad))}", code="VALIDATION_ERROR")
    if unknown := [r for r in body.role_blocks if r not in role_codes]:
        raise BusinessRuleError(f"Unknown roles: {unknown}", code="VALIDATION_ERROR")
    if "super_admin" in body.role_blocks:
        raise BusinessRuleError("Company Admins cannot be restricted", code="VALIDATION_ERROR")
    if unknown := [k for k in body.employee_restrictions if k not in RESTRICTABLE]:
        raise BusinessRuleError(f"Unknown actions: {unknown}", code="VALIDATION_ERROR")
    if body.login_window.enabled and (not body.login_window.days or any(d not in range(7) for d in body.login_window.days)):
        raise BusinessRuleError("Choose at least one day for the sign-in window", code="VALIDATION_ERROR")
    for ip in body.allowed_ips:
        try:
            ipaddress.ip_network(ip, strict=False)
        except ValueError:
            raise BusinessRuleError(f"'{ip}' is not a valid IP address or range", code="VALIDATION_ERROR") from None
    before = await access_rules()
    if body.version != before["version"]:
        raise Conflict("The rules were changed by someone else; reload and try again", code="VERSION_CONFLICT")
    new = body.model_dump(exclude={"version"})
    new["role_blocks"] = {r: sorted(set(m)) for r, m in new["role_blocks"].items() if m}
    assert set(new) == set(DEFAULT_RULES)
    await db.access_rules.update_one({"_id": "rules"}, {"$set": new | {"version": before["version"] + 1, "updated_at": utcnow(), "updated_by": p.user_id}}, upsert=True)
    await audit("company.access_rules.update", "company", (await refresh_current())["_id"], actor_id=p.user_id, before=before, after=new, ip=client_ip(request))
    return await _rules_view()


@router.get("/usage", summary="Employee seats, for anybody who can add employees")
async def usage(_: Principal = Depends(require("employee.create"))):
    limit = (await refresh_current())["subscription"].get("employee_limit")
    used = await seats_used()
    return {"limit": limit, "used": used, "available": None if limit is None else max(limit - used, 0), "modules": sorted(enabled_modules(await access_rules()))}


# ---- custom domain ------------------------------------------------------------------------------------------
_HOST = r"^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"
_SUB = r"^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$"
_RESERVED_SUBS = {"www", "app", "api", "admin", "mail", "platform", "support", "static", "assets"}


class DomainIn(BaseModel):
    domain: str | None = Field(None, max_length=253, description="Own domain, e.g. hr.yourcompany.com ('' = remove)")
    subdomain: str | None = Field(None, max_length=32, description="<subdomain>.<APP_BASE_DOMAIN> ('' = remove)")


def _domain_view(c: dict) -> dict:
    from app.core.config import settings
    d = c.get("domain") or {}
    host = d.get("domain")
    return {"domain": host, "subdomain": d.get("subdomain"), "status": d.get("status") or ("not_set" if not host else "pending"),
            "verified_at": d.get("verified_at"), "last_check": d.get("last_check"), "last_error": d.get("last_error"),
            "base_domain": settings.APP_BASE_DOMAIN,
            "subdomain_url": f"{d['subdomain']}.{settings.APP_BASE_DOMAIN}" if d.get("subdomain") else None,
            "records": [{"type": "CNAME", "name": host, "value": settings.APP_CNAME_TARGET},
                        {"type": "TXT", "name": f"_hrms-verify.{host}", "value": d.get("token")}] if host else []}


@router.get("/domain", summary="Custom domain and subdomain of the company portal")
async def get_domain(_: Principal = Depends(require("settings.manage"))):
    return _domain_view(await refresh_current())


@router.put("/domain", summary="Set the own domain (needs DNS verification) and/or the subdomain (works at once)")
async def put_domain(body: DomainIn, request: Request, p: Principal = Depends(require("settings.manage"))):
    import secrets
    c = await refresh_current()
    cur = dict(c.get("domain") or {})
    if body.domain is not None:
        host = body.domain.strip().lower().rstrip(".")
        host = re.sub(r"^https?://", "", host).split("/")[0]
        if host and not re.fullmatch(_HOST, host):
            raise BusinessRuleError("Enter a domain like hr.yourcompany.com", code="VALIDATION_ERROR",
                                    details={"field_errors": {"domain": "Not a valid domain"}})
        from app.core.config import settings
        if host and (host == settings.APP_BASE_DOMAIN or host.endswith("." + settings.APP_BASE_DOMAIN)):
            raise BusinessRuleError("Use the subdomain field for addresses on our domain", code="VALIDATION_ERROR",
                                    details={"field_errors": {"domain": "Use the subdomain field"}})
        if host and await platform_db().companies.find_one({"domain.domain": host, "_id": {"$ne": c["_id"]}}):
            raise Conflict("Another company already uses this domain", code="DOMAIN_TAKEN")
        if host != cur.get("domain"):
            cur.update({"domain": host or None, "status": "pending" if host else "not_set", "verified_at": None,
                        "token": secrets.token_hex(16) if host else None, "last_check": None, "last_error": None})
    if body.subdomain is not None:
        sub = body.subdomain.strip().lower()
        if sub and (not re.fullmatch(_SUB, sub) or sub in _RESERVED_SUBS):
            raise BusinessRuleError("Use 2-32 letters, numbers or hyphens (some names are reserved)", code="VALIDATION_ERROR",
                                    details={"field_errors": {"subdomain": "Not available"}})
        if sub and await platform_db().companies.find_one({"domain.subdomain": sub, "_id": {"$ne": c["_id"]}}):
            raise Conflict("This subdomain is already taken", code="SUBDOMAIN_TAKEN")
        cur["subdomain"] = sub or None
    await platform_db().companies.update_one({"_id": c["_id"]}, {"$set": {"domain": cur, "updated_at": utcnow()}})
    await audit("company.domain.update", "company", c["_id"], actor_id=p.user_id,
                after={"domain": cur.get("domain"), "subdomain": cur.get("subdomain")}, ip=client_ip(request))
    return _domain_view(await refresh_current())


@router.post("/domain/verify", summary="Check the DNS TXT record and mark the domain verified")
async def verify_domain(request: Request, p: Principal = Depends(require("settings.manage"))):
    import asyncio

    import dns.exception
    import dns.resolver
    c = await refresh_current()
    d = dict(c.get("domain") or {})
    if not d.get("domain"):
        raise BusinessRuleError("Enter a domain first", code="VALIDATION_ERROR")

    def lookup() -> list[str]:
        ans = dns.resolver.resolve(f"_hrms-verify.{d['domain']}", "TXT", lifetime=5)
        return [b"".join(r.strings).decode(errors="ignore") for r in ans]
    try:
        values = await asyncio.to_thread(lookup)
        ok, err = d.get("token") in values, None if d.get("token") in values else "The TXT record was found but its value does not match"
    except (dns.exception.DNSException, OSError):
        ok, err = False, "The TXT record was not found yet. DNS changes can take up to a few hours."
    d.update({"status": "verified" if ok else "pending", "last_check": utcnow(), "last_error": err,
              "verified_at": utcnow() if ok else None})
    await platform_db().companies.update_one({"_id": c["_id"]}, {"$set": {"domain": d}})
    await audit("company.domain.verify", "company", c["_id"], actor_id=p.user_id, after={"domain": d["domain"], "ok": ok}, ip=client_ip(request))
    return _domain_view(await refresh_current())


# ---- support access ---------------------------------------------------------------------------------------
class SupportAccessIn(BaseModel):
    enabled: bool
    days: int = Field(3, ge=1, le=30, description="Access ends automatically after this many days")
    reason: str | None = Field(None, max_length=300)


def _support_view(c: dict) -> dict:
    import datetime as _dt
    s = c.get("support_access") or {}
    until = s.get("until")
    if until and until.tzinfo is None:
        until = until.replace(tzinfo=_dt.UTC)
    active = bool(s.get("enabled") and until and until > utcnow())
    return {"enabled": active, "until": until if active else None, "reason": s.get("reason") if active else None,
            "granted_by": s.get("granted_by") if active else None, "granted_at": s.get("granted_at") if active else None,
            "history": s.get("history", [])[-10:][::-1]}


@router.get("/support-access", summary="Whether the provider's support team may look into this company")
async def get_support_access(_: Principal = Depends(require("settings.manage"))):
    return _support_view(await refresh_current())


@router.put("/support-access", summary="Grant (for a limited time) or revoke support access")
async def put_support_access(body: SupportAccessIn, request: Request, p: Principal = Depends(require("settings.manage"))):
    import datetime as _dt
    c = await refresh_current()
    now = utcnow()
    entry = {"action": "granted" if body.enabled else "revoked", "by": p.email, "at": now,
             "days": body.days if body.enabled else None, "reason": body.reason}
    sets = {"support_access.enabled": body.enabled, "support_access.until": now + _dt.timedelta(days=body.days) if body.enabled else None,
            "support_access.reason": body.reason if body.enabled else None, "support_access.granted_by": p.email if body.enabled else None,
            "support_access.granted_at": now if body.enabled else None}
    await platform_db().companies.update_one({"_id": c["_id"]}, {"$set": sets, "$push": {"support_access.history": {"$each": [entry], "$slice": -50}}})
    await audit("company.support_access." + entry["action"], "company", c["_id"], actor_id=p.user_id,
                after={"days": entry["days"], "reason": body.reason}, ip=client_ip(request))
    return _support_view(await refresh_current())