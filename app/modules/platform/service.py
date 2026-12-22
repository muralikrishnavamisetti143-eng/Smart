"""SaaS control plane: Super Admin accounts, company provisioning, subscription maths, platform audit.

Super Admins live in the platform database and receive a token of type `platform`. Company APIs reject that
token type, so a Super Admin manages companies but cannot read a company's employees, payroll or documents.
"""
from __future__ import annotations

import datetime as dt
import re
from decimal import Decimal

import jwt
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials
from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.config import settings
from app.core.crud import stamp_new
from app.core.database import db, ensure_indexes, get_client, platform_db
from app.core.deps import bearer
from app.core.errors import Conflict, Unauthorized
from app.core.permissions import SYSTEM_ROLES
from app.core.security import hash_password, random_token, sha256, verify_password
from app.core.tenancy import seats_used
from app.core.tenant_context import use_company
from app.core.utils import add_months, money, new_id, today_local, utcnow

DEFAULT_SETTINGS = {"gst_percent": "18.00", "trial_days": 30, "support_email": "", "support_phone": "", "currency": settings.DEFAULT_CURRENCY}


async def ensure_platform_indexes() -> None:
    p = platform_db()
    await p.companies.create_indexes([IndexModel([("code", ASCENDING)], unique=True), IndexModel([("db_name", ASCENDING)], unique=True)])
    await p.users.create_indexes([IndexModel([("email", ASCENDING)], unique=True)])
    await p.plans.create_indexes([IndexModel([("name", ASCENDING)], unique=True)])
    await p.payments.create_indexes([IndexModel([("company_id", ASCENDING), ("paid_on", DESCENDING)]), IndexModel([("invoice_no", ASCENDING)], unique=True)])
    await p.refresh_tokens.create_indexes([IndexModel([("token_hash", ASCENDING)], unique=True), IndexModel([("expires_at", ASCENDING)], expireAfterSeconds=0)])
    await p.audit.create_indexes([IndexModel([("at", DESCENDING)])])


async def platform_settings() -> dict:
    return DEFAULT_SETTINGS | {k: v for k, v in (await platform_db().settings.find_one({"_id": "settings"}) or {}).items() if k != "_id"}


async def log(action: str, actor: dict | None, *, company: dict | None = None, details: dict | None = None, ip: str | None = None) -> None:
    await platform_db().audit.insert_one({
        "_id": new_id(), "at": utcnow(), "action": action, "actor_id": (actor or {}).get("_id"), "actor": (actor or {}).get("name"),
        "company_id": (company or {}).get("_id"), "company": (company or {}).get("name"), "details": details or {}, "ip": ip})


# ---- Super Admin sessions ------------------------------------------------------------------
async def create_platform_user(*, email: str, name: str, password: str, must_change_password: bool) -> dict:
    email = email.lower().strip()
    if await platform_db().users.find_one({"email": email}):
        raise Conflict("A Super Admin with this e-mail already exists", code="DUPLICATE_EMAIL")
    doc = {"_id": new_id(), "email": email, "username": email.split("@")[0], "name": name, "password_hash": hash_password(password),
           "status": "active", "failed_logins": 0, "locked_until": None, "token_version": 0, "must_change_password": must_change_password,
           "created_at": utcnow(), "last_login_at": None}
    await platform_db().users.insert_one(doc)
    return doc


async def _tokens(user: dict, *, ip: str | None, user_agent: str | None) -> dict:
    now, ttl = utcnow(), settings.ACCESS_TOKEN_MINUTES * 60
    access = jwt.encode({"sub": user["_id"], "type": "platform", "jti": new_id(), "tv": user["token_version"], "iat": int(now.timestamp()),
                         "exp": int(now.timestamp()) + ttl}, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)
    refresh = "platform." + random_token(48)
    await platform_db().refresh_tokens.insert_one({
        "_id": new_id(), "user_id": user["_id"], "token_hash": sha256(refresh), "tv": user["token_version"], "ip": ip, "user_agent": user_agent,
        "created_at": now, "expires_at": now + dt.timedelta(days=settings.REFRESH_TOKEN_DAYS)})
    return {"access_token": access, "refresh_token": refresh, "token_type": "bearer", "expires_in": ttl, "platform": True,
            "must_change_password": user["must_change_password"]}


async def platform_login(ident: str, password: str, *, ip: str | None, user_agent: str | None) -> dict | None:
    """Tokens when the credentials belong to a Super Admin; None lets the normal company sign-in continue."""
    users = platform_db().users
    user = await users.find_one({"$or": [{"email": ident}, {"username": ident}], "status": "active"})
    if not user:
        return None
    if user.get("locked_until") and user["locked_until"] > utcnow():
        raise Unauthorized("Account locked after repeated failures. Try again later.", code="account_locked")
    if not verify_password(password, user["password_hash"]):
        fails = user["failed_logins"] + 1
        lock = fails >= settings.MAX_FAILED_LOGINS
        await users.update_one({"_id": user["_id"]}, {"$set": {"failed_logins": 0 if lock else fails, "locked_until": utcnow() + dt.timedelta(
            minutes=settings.LOCKOUT_MINUTES) if lock else None}})
        return None
    await users.update_one({"_id": user["_id"]}, {"$set": {"failed_logins": 0, "locked_until": None, "last_login_at": utcnow()}})
    await log("login", user, ip=ip)
    return await _tokens(user, ip=ip, user_agent=user_agent)


async def platform_refresh(token: str, *, ip: str | None, user_agent: str | None) -> dict:
    rec = await platform_db().refresh_tokens.find_one_and_delete({"token_hash": sha256(token), "expires_at": {"$gt": utcnow()}})   # single use
    user = rec and await platform_db().users.find_one({"_id": rec["user_id"], "status": "active"})
    if not user or user["token_version"] != rec["tv"]:
        raise Unauthorized("Refresh token invalid or expired", code="refresh_invalid")
    return await _tokens(user, ip=ip, user_agent=user_agent)


async def get_platform_admin(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(bearer)) -> dict:
    if creds is None:
        raise Unauthorized("Authentication required")
    try:
        claims = jwt.decode(creds.credentials, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise Unauthorized("Access token expired", code="token_expired") from exc
    except jwt.PyJWTError as exc:
        raise Unauthorized("Invalid access token", code="token_invalid") from exc
    if claims.get("type") != "platform":
        raise Unauthorized("Super Admin sign-in required", code="token_invalid")
    user = await platform_db().users.find_one({"_id": claims["sub"], "status": "active"})
    if not user or claims.get("tv") != user["token_version"]:
        raise Unauthorized("Session has been revoked", code="session_revoked")
    if user["must_change_password"] and not request.url.path.endswith(("/platform/me", "/platform/change-password")):
        raise Unauthorized("Password change required", code="password_change_required")
    return user


# ---- subscription -----------------------------------------------------------------------------
def subscription_amount(sub: dict, gst_percent: str) -> dict:
    """Price per billing period. Money is Decimal throughout; strings on the wire."""
    seats = sub.get("employee_limit") or 0
    months = 12 if sub.get("billing_cycle") == "yearly" else 1
    net = money(Decimal(str(sub.get("price_per_employee") or "0")) * seats * months)
    gst = money(net * Decimal(str(gst_percent)) / 100)
    return {"net": str(net), "gst_percent": str(gst_percent), "gst": str(gst), "total": str(money(net + gst))}


def period_end(start: dt.date, cycle: str) -> dt.date:
    return add_months(start, 12 if cycle == "yearly" else 1) - dt.timedelta(days=1)


def subscription_state(company: dict) -> str:
    sub = company.get("subscription") or {}
    if company["status"] == "suspended":
        return "suspended"
    ends = sub.get("ends_on")
    if ends and dt.date.fromisoformat(ends) < today_local():
        return "expired"
    return sub.get("status") or "active"


async def company_view(c: dict, *, gst_percent: str) -> dict:
    with use_company(c):
        used = await seats_used()
    sub = c.get("subscription") or {}
    limit = sub.get("employee_limit")
    return {"id": c["_id"], "code": c["code"], "name": c["name"], "status": c["status"], "is_default": c.get("is_default", False),
            "contact": c.get("contact") or {}, "branding": c.get("branding") or {}, "modules": c.get("modules") or [], "created_at": c["created_at"],
            "admin_email": c.get("admin_email"), "version": c.get("version", 1), "subscription_state": subscription_state(c),
            "subscription": {**sub, "amount": subscription_amount(sub, gst_percent)},
            "employees": {"limit": limit, "used": used, "available": None if limit is None else max(limit - used, 0)},
            "domain": {k: (c.get("domain") or {}).get(k) for k in ("domain", "subdomain", "status")},
            "support_access": _support_state(c)}


def _support_state(c: dict) -> dict:
    """Support access the company granted the provider (shown on the provider's company page)."""
    import datetime as _dt
    s = c.get("support_access") or {}
    until = s.get("until")
    if until and until.tzinfo is None:
        until = until.replace(tzinfo=_dt.UTC)
    active = bool(s.get("enabled") and until and until > utcnow())
    return {"enabled": active, "until": until if active else None, "reason": s.get("reason") if active else None,
            "granted_by": s.get("granted_by") if active else None}


# ---- provisioning -------------------------------------------------------------------------------
async def seed_roles() -> None:
    """Create / refresh the system roles in the current company's database."""
    for r in SYSTEM_ROLES:
        data = {"name": r["name"], "permissions": sorted(r["permissions"]), "data_scope": r["data_scope"], "system": True}
        if existing := await db.roles.find_one({"code": r["code"]}):
            await db.roles.update_one({"_id": existing["_id"]}, {"$set": data})
        else:
            await db.roles.insert_one({"_id": new_id(), "code": r["code"], **data, "active": True, "version": 1, "created_at": utcnow()})


async def seed_document_types(uid: str | None = None) -> None:
    """Without document types nobody can upload a document. Added only while the company has none of its own."""
    from app.modules.compliance.catalog import DEFAULT_DOCUMENT_TYPES
    if await db.master_values.find_one({"type": "document_type"}):
        return
    await db.master_values.insert_many([stamp_new({
        "_id": new_id(), "type": "document_type", "code": code, "label": label, "attributes": attrs, "sort_order": i, "active": True, "deleted": False}, uid)
        for i, (code, label, attrs) in enumerate(DEFAULT_DOCUMENT_TYPES)])


DEPARTMENTS = [("ADMIN", "Administration", "admin"), ("HR", "Human Resources", "admin"), ("FIN", "Finance", "admin"), ("IT", "Information Technology", "support"),
               ("NURS", "Nursing", "nursing"), ("MED", "Medical", "medical"), ("LAB", "Laboratory", "lab"), ("HK", "Housekeeping", "support")]
DESIGNATIONS = [("HRMGR", "HR Manager", "admin", False, "hr_manager"), ("HREXE", "HR Executive", "admin", False, "hr_executive"),
                ("PAYOFF", "Payroll Officer", "admin", False, "payroll_officer"), ("FINAPP", "Finance Manager", "admin", False, "finance_approver"),
                ("HOD", "Department Head", "admin", False, "department_head"), ("DOC", "Doctor", "doctor", True, "doctor"),
                ("SN", "Staff Nurse", "nurse", True, "nurse"), ("LT", "Lab Technician", "technician", True, "technician"),
                ("EXE", "Executive", "non_clinical", False, None), ("ATT", "Attendant", "support", False, None)]
GRADES = [("G1", "Grade 1 (entry)", 1), ("G2", "Grade 2", 2), ("G3", "Grade 3", 3), ("G4", "Grade 4 (senior)", 4)]
SHIFTS = [("GEN", "General", "general", "09:00", "18:00", 60), ("MOR", "Morning", "morning", "07:00", "14:00", 0),
          ("EVE", "Evening", "evening", "14:00", "21:00", 0), ("NGT", "Night", "night", "21:00", "07:00", 0)]


async def _starter_setup(company: dict, uid: str, address: dict) -> None:
    """Enough structure for the Company Admin to add the first employee; everything can be edited or deactivated."""
    from app.modules.leave import service as leave_svc
    from app.modules.shifts.router import ShiftIn, _shift_data
    gid = new_id()
    await db.groups.insert_one(stamp_new({"_id": gid, "name": company["name"], "legal_name": company["name"], "branding": {}, "settings": {}}, uid))
    fid = new_id()
    await db.facilities.insert_one(stamp_new({
        "_id": fid, "group_id": gid, "name": f"{company['name']} – Main", "code": re.sub(r"[^A-Z0-9]", "", company["code"].upper())[:8] or "MAIN",
        "type": "hospital", "address": address, "phone": None, "email": None, "timezone": settings.ORG_TIMEZONE, "parent_facility_id": None, "active": True}, uid))
    await db.departments.insert_many([stamp_new({
        "_id": new_id(), "name": n, "code": c, "facility_id": fid, "type": t, "parent_department_id": None, "head_employee_id": None, "cost_center": None,
        "bed_count": None, "active": True}, uid) for c, n, t in DEPARTMENTS])
    await db.designations.insert_many([stamp_new({
        "_id": new_id(), "name": n, "code": c, "category": cat, "is_clinical": clin, "default_role_code": role, "skills": [], "active": True}, uid)
        for c, n, cat, clin, role in DESIGNATIONS])
    await db.grades.insert_many([stamp_new({"_id": new_id(), "name": n, "code": c, "rank": r, "band": c, "active": True}, uid) for c, n, r in GRADES])
    await leave_svc.seed_default_types(uid)
    await seed_document_types(uid)
    start = today_local().replace(month=1, day=1).isoformat()
    for code, name, typ, s, e, brk in SHIFTS:
        data = _shift_data(ShiftIn(code=code, name=name, type=typ, blocks=[{"start": s, "end": e}], break_minutes=brk, effective_from=start))
        await db.shifts.insert_one(stamp_new({"_id": new_id(), **data, "active": True}, uid))


async def provision(company: dict, *, admin_name: str, admin_email: str, address: dict) -> dict:
    """Create the company's database, roles, starter setup and first Company Admin. Returns the one-time password."""
    from app.modules.auth.service import create_user
    try:
        with use_company(company):
            await ensure_indexes()
            await seed_roles()
            user = await create_user(email=admin_email, password=None)
            await db.users.update_one({"_id": user["_id"]}, {"$set": {"display_name": admin_name}})
            role = await db.roles.find_one({"code": "super_admin"})
            await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"], "assigned_by": None, "scope": {}})
            await _starter_setup(company, user["_id"], address)
        await platform_db().companies.update_one({"_id": company["_id"]}, {"$set": {"status": "active"}})
    except Exception:
        # Never leave a half-created company behind. This database was created a moment ago by this very call.
        await get_client().drop_database(company["db_name"])
        await platform_db().companies.delete_one({"_id": company["_id"]})
        raise
    return {"email": user["email"], "temporary_password": user["_temp_password"]}
