"""SaaS tenancy: company registry, request -> company resolution, status / module / seat / login rules.

Resolution order for a request:
  1. signed-in user         -> `tid` claim of the access token (signature checked; cannot be changed by the caller)
  2. kiosk / card reader    -> the company that owns the X-Device-Token
  3. signed link            -> company id embedded in the signed token (file downloads, offers, pre-boarding)
  4. public pages           -> `X-Company` header or `?company=` (careers portal)
  5. own domain / subdomain -> `X-Company-Host` header (the portal's host name)
  6. otherwise              -> the default company
"""
from __future__ import annotations

import datetime as dt
import ipaddress
from urllib.parse import parse_qs

import jwt
from fastapi.responses import JSONResponse

from app.core.config import settings
from app.core.database import db, platform_db
from app.core.errors import AppError, BusinessRuleError, Conflict, Forbidden, Unauthorized
from app.core.saas_modules import ALL_MODULES, OPTIONAL_MODULES, granted_modules, module_for_path
from app.core.security import peek_signed, sha256
from app.core.tenant_context import current_company, reset_company, set_company, use_company
from app.core.utils import new_id, today_local, utcnow

GRACE_DAYS = 7   # days a company keeps working after its subscription end date


# ---- registry ---------------------------------------------------------------------------
async def default_company() -> dict:
    """The company that owns the original database (created on first use, so upgrades need no migration)."""
    pdb = platform_db()
    c = await pdb.companies.find_one({"is_default": True})
    if c:
        return c
    g = await db.groups.find_one({}, {"name": 1}) if current_company() is None else None
    doc = {"_id": new_id(), "is_default": True, "code": "main", "name": (g or {}).get("name") or "Main company",
           "db_name": settings.MONGO_DB, "status": "active", "modules": list(ALL_MODULES), "branding": {}, "contact": {},
           "subscription": {"plan_id": None, "plan_name": "Internal", "billing_cycle": "monthly", "price_per_employee": "0.00",
                            "employee_limit": None, "status": "active", "starts_on": None, "ends_on": None},
           "created_at": utcnow(), "created_by": None, "version": 1}
    await pdb.companies.update_one({"is_default": True}, {"$setOnInsert": doc}, upsert=True)
    return await pdb.companies.find_one({"is_default": True})


async def company_by_code(code: str) -> dict | None:
    return await platform_db().companies.find_one({"code": code.strip().lower()})


async def company_by_host(host: str) -> dict | None:
    """Company whose verified own domain, or whose subdomain of APP_BASE_DOMAIN, is `host`."""
    host = host.strip().lower().split(":")[0].rstrip(".")
    if not host:
        return None
    c = await platform_db().companies.find_one({"domain.domain": host, "domain.status": "verified"})
    base = "." + settings.APP_BASE_DOMAIN.lower()
    if not c and host.endswith(base):
        c = await platform_db().companies.find_one({"domain.subdomain": host[: -len(base)]})
    return c


async def company_by_id(cid: str) -> dict | None:
    return await platform_db().companies.find_one({"_id": cid})


async def live_companies() -> list[dict]:
    """Companies whose databases exist (including suspended ones)."""
    await default_company()
    return await platform_db().companies.find({"status": {"$ne": "provisioning"}}).sort("created_at", 1).to_list(None)


async def refresh_current() -> dict | None:
    c = current_company()
    return await company_by_id(c["_id"]) if c else await default_company()


# ---- subscription status ------------------------------------------------------------------
def access_problem(company: dict) -> tuple[str, str] | None:
    """(code, message) when the company may not use the system right now."""
    if company.get("status") == "suspended":
        return "COMPANY_SUSPENDED", "Your company's account is suspended. Please contact your HRMS provider."
    ends = (company.get("subscription") or {}).get("ends_on")
    if ends and today_local() > dt.date.fromisoformat(ends) + dt.timedelta(days=GRACE_DAYS):
        return "SUBSCRIPTION_EXPIRED", "Your company's subscription has expired. Please contact your HRMS provider."
    return None


def ensure_usable(company: dict) -> None:
    if problem := access_problem(company):
        raise Forbidden(problem[1], code=problem[0])


# ---- rules set by the Company Admin ----------------------------------------------------------
DEFAULT_RULES: dict = {
    "disabled_modules": [],          # switched off for the whole company
    "role_blocks": {},               # role code -> modules that role may not open
    "employee_restrictions": [],     # self-service actions (permission keys) employees may not do
    "blocked_states": ["suspended"],  # employment states that cannot sign in; leavers lose access at the time approved in their separation
    "login_window": {"enabled": False, "start": "06:00", "end": "22:00", "days": [0, 1, 2, 3, 4, 5, 6]},   # 0 = Monday
    "allowed_ips": [],               # empty = any network
}
# Self-service actions the Company Admin can turn off for employees (permission key -> label).
RESTRICTABLE: dict[str, str] = {
    "attendance.punch.self": "Punch in / out from the web or app",
    "leave.apply.self": "Apply for leave",
    "swap.request": "Request shift swaps and open shifts",
    "reimbursement.submit": "Submit expense claims",
    "travel.request": "Request travel",
    "ticket.create": "Raise help-desk tickets",
    "case.submit": "Submit complaints and feedback",
    "separation.initiate": "Submit a resignation",
    "document.upload": "Upload their own documents",
    "payslip.view": "View payslips",
    "directory.view": "View the directors' contact book",
}


async def access_rules() -> dict:
    doc = await db.access_rules.find_one({"_id": "rules"}) or {}
    return {k: doc.get(k, v) for k, v in DEFAULT_RULES.items()} | {"version": doc.get("version", 0)}


def enabled_modules(rules: dict) -> set[str]:
    return granted_modules(current_company()) - (set(rules["disabled_modules"]) & set(OPTIONAL_MODULES))


def role_blocked_modules(rules: dict, role_codes: list[str]) -> set[str]:
    """Modules blocked for a user. `employee` is everyone's base role, so it counts only when it is the user's only
    role; with several roles a module is blocked only if every one of them blocks it. Company Admins are never blocked."""
    if "super_admin" in role_codes:
        return set()
    roles = [r for r in role_codes if r != "employee"] or role_codes
    if not roles:
        return set()
    sets = [set(rules["role_blocks"].get(r, [])) & set(OPTIONAL_MODULES) for r in roles]
    return set.intersection(*sets)


def _ip_allowed(ip: str | None, allowed: list[str]) -> bool:
    try:
        addr = ipaddress.ip_address(ip or "")
        return any(addr in ipaddress.ip_network(a, strict=False) for a in allowed)
    except ValueError:
        return False


def _in_window(w: dict) -> bool:
    from app.core.utils import org_tz
    now = utcnow().astimezone(org_tz())
    start, end, t = w["start"], w["end"], now.strftime("%H:%M")
    if start <= end:
        return now.weekday() in w["days"] and start <= t <= end
    # Overnight window (e.g. 20:00-06:00): the early-morning part belongs to the previous day.
    day = now.weekday() if t >= start else (now.weekday() - 1) % 7
    return day in w["days"] and (t >= start or t <= end)


async def check_login_rules(user: dict, *, ip: str | None) -> None:
    """Applied at sign-in and whenever the session is refreshed. Company Admins are exempt (no self lock-out)."""
    from app.core.rbac import load_principal
    p = await load_principal(user)
    if p.is_super:
        return
    rules = await access_rules()
    if p.lifecycle_state in rules["blocked_states"]:
        raise Forbidden("Your employment status does not allow sign-in. Please contact HR.", code="LOGIN_BLOCKED_STATUS")
    w = rules["login_window"]
    if w.get("enabled") and not _in_window(w):
        raise Forbidden(f"Your company allows sign-in only between {w['start']} and {w['end']} on working days.", code="LOGIN_OUTSIDE_HOURS")
    if rules["allowed_ips"] and not _ip_allowed(ip, rules["allowed_ips"]):
        raise Forbidden("Your company allows sign-in only from approved networks.", code="LOGIN_NETWORK_BLOCKED")


# ---- seats -------------------------------------------------------------------------------
async def seats_used() -> int:
    return await db.employees.count_documents({"lifecycle_state": {"$ne": "separated"}})


async def ensure_seat() -> None:
    """Call before adding an employee: the subscription's employee limit may not be exceeded."""
    company = await refresh_current()
    limit = ((company or {}).get("subscription") or {}).get("employee_limit")
    if limit is not None and await seats_used() >= limit:
        raise Conflict(f"Your subscription covers {limit} employees and all are in use. Ask for more from Account Info, or separate "
                       "employees who have left.", code="EMPLOYEE_LIMIT_REACHED", details={"limit": limit})


# ---- request middleware ---------------------------------------------------------------------
_device_owner: dict[str, str] = {}   # sha256(device token) -> company id (tokens never move between companies)


async def _company_of_device(token: str) -> dict | None:
    h = sha256(token)
    if (cid := _device_owner.get(h)) and (c := await company_by_id(cid)):
        return c
    for c in await live_companies():
        with use_company(c):
            if await db.devices.find_one({"$or": [{"token_hash": h}, {"previous_token_hashes": h}]}, {"_id": 1}):
                _device_owner[h] = c["_id"]
                return c
    return None


async def resolve_company(path: str, headers: dict[str, str], query: str) -> dict:
    auth = headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        try:
            claims = jwt.decode(auth[7:].strip(), settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM],
                                options={"verify_exp": False})   # expiry is reported by get_principal
        except jwt.PyJWTError:
            claims = {}
        if tid := claims.get("tid"):
            c = await company_by_id(tid)
            if not c:
                raise Unauthorized("Company account no longer exists", code="company_missing")
            return c
        if claims:
            return await default_company()
    if token := headers.get("x-device-token"):
        return await _company_of_device(token) or await default_company()
    params = parse_qs(query)
    if path.startswith(("/files/", "/portal/")):
        for candidate in [*params.get("token", []), *path.split("/")]:
            if "." in candidate and (data := peek_signed(candidate)) and data.get("t"):
                if c := await company_by_id(data["t"]):
                    return c
    if code := headers.get("x-company") or (params.get("company") or [None])[0]:
        c = await company_by_code(code)
        if not c:
            raise BusinessRuleError("Unknown company code", code="COMPANY_NOT_FOUND", status_code=404)
        return c
    if (host := headers.get("x-company-host")) and (c := await company_by_host(host)):
        return c  # portal opened on a company's own domain / subdomain
    return await default_company()


class CompanyMiddleware:
    """Selects the company database for every API request, then applies company status and module access."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        prefix = settings.API_PREFIX
        if scope["type"] != "http" or not scope["path"].startswith(prefix + "/"):
            return await self.app(scope, receive, send)
        path = scope["path"][len(prefix):]
        if path.startswith("/platform"):   # Super Admin API: no company context
            return await self.app(scope, receive, send)
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        try:
            company = await resolve_company(path, headers, scope.get("query_string", b"").decode("latin-1"))
            if not path.startswith(("/auth/", "/company/public")):   # sign-in reports these itself, after the password check
                ensure_usable(company)
            mod = module_for_path(path)
            if mod and mod not in granted_modules(company):
                raise Forbidden("This module is not part of your company's subscription.", code="MODULE_NOT_SUBSCRIBED", details={"module": mod})
            token = set_company(company)
        except AppError as exc:
            return await JSONResponse(status_code=exc.status_code, content={
                "error": {"code": exc.code, "message": exc.message, "details": exc.details}})(scope, receive, send)
        try:
            await self.app(scope, receive, send)
        finally:
            reset_company(token)
