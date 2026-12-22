"""Company Admin — permission catalogue, roles, users and role assignment (RBAC)."""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, EmailStr, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import ensure_unique, get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.permissions import ALL_PERMISSIONS, PERMISSIONS, SCOPES
from app.core.rbac import Principal
from app.core.security import random_token, sha256
from app.core.tenant_context import current_company, current_company_id
from app.core.utils import clean, new_id, out, utcnow
from app.modules.auth.service import create_user, revoke_all_sessions
from app.modules.core_hr.service import employee_brief, full_name
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(prefix="/admin", tags=["Company Admin — Users & Roles"])

register_indexes("roles", [IndexModel([("code", ASCENDING)], unique=True)])
register_indexes("user_roles", [IndexModel([("user_id", ASCENDING)]), IndexModel([("role_id", ASCENDING)])])


def _ensure_within_grantor(p: Principal, perms: list[str]) -> None:
    if p.is_super:
        return
    if "*" in perms:
        raise Forbidden("Only a Super Admin can grant all permissions", code="PERMISSION_EXCEEDS_GRANTOR")
    # A module that is off for the company hides the permission from everybody; the standard roles still contain it,
    # and HR must be able to hand those roles out.
    exceeding = [k for k in perms if not p.has(k) and k not in p.withheld]
    if exceeding:
        raise Forbidden(f"You cannot grant permissions you do not hold: {exceeding}", code="PERMISSION_EXCEEDS_GRANTOR")


@router.get("/permissions", summary="Permission catalogue grouped by module (+ the keys the caller may grant)")
async def permissions(p: Principal = Depends(require("role.manage", "user.manage", any_of=True))):
    return {"modules": PERMISSIONS, "scopes": list(SCOPES),
            "grantor_permissions": ["*"] if p.is_super else sorted(set(p.grants) | p.withheld)}


async def _role_by_ref(ref: str) -> dict:
    """Roles are addressed by id or (system roles) by code."""
    role = await db.roles.find_one({"$or": [{"_id": ref}, {"code": ref}]})
    if not role:
        raise NotFound("Role not found", code="NOT_FOUND")
    return role


async def _unique_code(name: str) -> str:
    base = (re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "role")[:30]
    if not base[0].isalpha():
        base = f"r_{base}"
    base = base if len(base) >= 3 else f"{base}_role"
    code, n = base, 1
    while await db.roles.find_one({"code": code}, {"_id": 1}):
        n += 1
        code = f"{base}_{n}"
    return code


# ---- roles ----------------------------------------------------------------------
class RoleIn(BaseModel):
    code: str | None = Field(None, pattern=r"^[a-z][a-z0-9_]{2,40}$", description="Generated from the name when omitted")
    name: str
    description: str | None = None
    permissions: list[str]
    data_scope: str = Field("self", pattern="^(self|department|facility|all)$")
    clone_from: str | None = None
    default_for_new_users: bool = Field(False, description="Granted to users created or invited without a role (one role only)")


class RolePatch(BaseModel):
    name: str | None = None
    description: str | None = None
    permissions: list[str] | None = None
    data_scope: str | None = Field(None, pattern="^(self|department|facility|all)$")
    active: bool | None = None
    default_for_new_users: bool | None = None
    version: int | None = None


async def _make_sole_default(role_id: str, actor_id: str) -> None:
    """Only one role is the default for new users: marking one clears the flag everywhere else."""
    await db.roles.update_many({"_id": {"$ne": role_id}, "default_for_new_users": True},
                               {"$set": {"default_for_new_users": False, "updated_at": utcnow(), "updated_by": actor_id},
                                "$inc": {"version": 1}})


def _role_out(r: dict, user_count: int) -> dict:
    return {**out(r), "default_for_new_users": bool(r.get("default_for_new_users")), "user_count": user_count}


def _validate_keys(perms: list[str]) -> None:
    bad = [k for k in perms if k != "*" and k not in ALL_PERMISSIONS]
    if bad:
        raise BusinessRuleError(f"Unknown permission keys: {bad}", code="UNKNOWN_PERMISSION")


@router.get("/roles")
async def list_roles(_: Principal = Depends(require("role.manage", "user.manage", any_of=True))):
    roles = await db.roles.find({}).sort("name", 1).to_list(None)
    counts = {r["_id"]: c for r in roles if (c := await db.user_roles.count_documents({"role_id": r["_id"]}))}
    return [_role_out(r, counts.get(r["_id"], 0)) for r in roles]


@router.get("/roles/{role_ref}", summary="Role (by id or code) with its assigned users")
async def get_role(role_ref: str, _: Principal = Depends(require("role.manage", "user.manage", any_of=True))):
    role = await _role_by_ref(role_ref)
    assigns = await db.user_roles.find({"role_id": role["_id"]}).to_list(None)
    users = await db.users.find({"_id": {"$in": [a["user_id"] for a in assigns]}},
                                {"email": 1, "username": 1, "employee_id": 1, "status": 1, "locked_until": 1}).to_list(None)
    briefs = await employee_brief([u["employee_id"] for u in users if u.get("employee_id")])
    return {**_role_out(role, len(assigns)), "users": [
        {"id": u["_id"], "username": u.get("username") or u["email"], "status": _status_of(u),
         "name": (briefs.get(u.get("employee_id")) or {}).get("name") or u.get("username") or u["email"]} for u in users]}


@router.post("/roles", status_code=201)
async def create_role(body: RoleIn, request: Request, p: Principal = Depends(require("role.manage"))):
    perms = list(body.permissions)
    clone_src = None
    if body.clone_from:
        clone_src = await _role_by_ref(body.clone_from)
        perms = sorted(set(perms) | {k for k in clone_src["permissions"] if k != "*"})
    _validate_keys(perms)
    _ensure_within_grantor(p, perms)
    code = body.code or await _unique_code(body.name)
    await ensure_unique(db.roles, {"code": code}, f"Role code {code} exists")
    await ensure_unique(db.roles, {"name": {"$regex": f"^{re.escape(body.name.strip())}$", "$options": "i"}},
                        "A role with this name already exists")
    doc = stamp_new({"_id": new_id(), "code": code, "name": body.name.strip(), "description": body.description,
                     "permissions": sorted(set(perms)), "data_scope": body.data_scope, "system": False, "active": True,
                     "cloned_from": clone_src["code"] if clone_src else None,
                     "default_for_new_users": body.default_for_new_users}, p.user_id)
    await db.roles.insert_one(doc)
    if body.default_for_new_users:
        await _make_sole_default(doc["_id"], p.user_id)
    await audit("role.create", "role", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("role.changed", {"role_id": doc["_id"]})
    return _role_out(doc, 0)


@router.patch("/roles/{role_id}")
async def update_role(role_id: str, body: RolePatch, request: Request, p: Principal = Depends(require("role.manage"))):
    before = await _role_by_ref(role_id)
    role_id = before["_id"]
    if before.get("code") == "super_admin" and not p.is_super:
        raise Forbidden("Only a Super Admin can edit the Super Admin role")
    changes = clean(body.model_dump(exclude={"version"}))
    if "permissions" in changes:
        _validate_keys(changes["permissions"])
        _ensure_within_grantor(p, changes["permissions"])
        changes["permissions"] = sorted(set(changes["permissions"]))
    if changes.get("active") is False and "default_for_new_users" not in changes:
        changes["default_for_new_users"] = False          # a deactivated role stops being handed out by default
    becomes_default = changes.get("default_for_new_users", before.get("default_for_new_users", False))
    if becomes_default and not changes.get("active", before.get("active", True)):
        raise BusinessRuleError("A deactivated role cannot be the default for new users", code="DEFAULT_ROLE_INACTIVE")
    if changes.get("default_for_new_users") and before.get("code") == "super_admin":
        raise BusinessRuleError("Super Admin cannot be the default role for new users", code="DEFAULT_ROLE_FORBIDDEN")
    if changes.get("default_for_new_users"):
        _ensure_within_grantor(p, before.get("permissions", []))
    doc = await update_versioned(db.roles, role_id, changes, p.user_id, body.version)
    if changes.get("default_for_new_users"):
        await _make_sole_default(role_id, p.user_id)
    await audit("role.update", "role", role_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    await publish("role.changed", {"role_id": role_id})
    return _role_out(doc, await db.user_roles.count_documents({"role_id": role_id}))


@router.delete("/roles/{role_id}", status_code=204)
async def delete_role(role_id: str, request: Request, p: Principal = Depends(require("role.manage"))):
    role = await _role_by_ref(role_id)
    role_id = role["_id"]
    if role.get("system"):
        raise BusinessRuleError("System roles cannot be deleted; deactivate instead", code="SYSTEM_ROLE")
    if await db.user_roles.count_documents({"role_id": role_id}):
        raise BusinessRuleError("Role is assigned to users; reassign them first", code="REFERENCED_CANNOT_DELETE")
    await db.roles.delete_one({"_id": role_id})
    await audit("role.delete", "role", role_id, actor_id=p.user_id, before=role, ip=client_ip(request))


# ---- users -----------------------------------------------------------------------
class RoleAssignment(BaseModel):
    role_id: str = Field(..., description="Role id (or role code)")
    data_scope: str | None = Field(None, pattern="^(self|department|facility|all)$",
                                   description="Override the role's default scope for this user")
    facility_ids: list[str] = Field(default_factory=list)
    department_ids: list[str] = Field(default_factory=list)


class UserIn(BaseModel):
    email: EmailStr
    username: str | None = Field(None, pattern=r"^[a-z][a-z0-9._-]{2,31}$")
    phone: str | None = None
    employee_id: str | None = None
    password: str | None = Field(None, description="Leave empty to generate a temporary password")
    mfa_enabled: bool = False
    roles: list[RoleAssignment] = Field(default_factory=list)


async def _role_rows(user_id: str, roles: list[RoleAssignment], p: Principal) -> list[dict]:
    """Validated assignments; raises before anything is written."""
    refs = [a.role_id for a in roles]
    found = await db.roles.find({"$or": [{"_id": {"$in": refs}}, {"code": {"$in": refs}}]}).to_list(None)
    by_ref = {**{r["code"]: r for r in found}, **{r["_id"]: r for r in found}}
    prev = {a["role_id"] for a in await db.user_roles.find({"user_id": user_id}).to_list(None)}
    rows = []
    for a in roles:
        role = by_ref.get(a.role_id)
        # an inactive role the user already holds may be kept, but never newly granted
        if not role or (not role.get("active", True) and role["_id"] not in prev):
            raise BusinessRuleError(f"Role {a.role_id} not found or inactive", code="ROLE_INVALID")
        _ensure_within_grantor(p, role["permissions"])
        rows.append({"_id": new_id(), "user_id": user_id, "role_id": role["_id"], "assigned_by": p.user_id,
                     "scope": {"data_scope": a.data_scope, "facility_ids": a.facility_ids, "department_ids": a.department_ids}})
    return rows


async def _assign_roles(user_id: str, roles: list[RoleAssignment], p: Principal) -> None:
    rows = await _role_rows(user_id, roles, p)
    await db.user_roles.delete_many({"user_id": user_id})
    if rows:
        await db.user_roles.insert_many(rows)


async def default_role() -> dict | None:
    """The active role marked "Default for new users?", if any."""
    return await db.roles.find_one({"default_for_new_users": True, "active": {"$ne": False}})


async def _default_assignments() -> list[RoleAssignment]:
    role = await default_role()
    return [RoleAssignment(role_id=role["_id"])] if role else []


def _expired(inv: dict) -> bool:
    exp = inv["expires_at"]
    return (exp if exp.tzinfo else exp.replace(tzinfo=dt.timezone.utc)) <= utcnow()


def _status_of(u: dict) -> str:
    """active | pending (invited, password not set yet) | locked (admin lock or failed-login lockout) | disabled."""
    if u.get("status") == "inactive":
        return "disabled"
    if u.get("status") == "pending":
        return "pending"
    lu = u.get("locked_until")
    if lu is not None:
        if lu.tzinfo is None:
            lu = lu.replace(tzinfo=dt.timezone.utc)
        if lu > utcnow():
            return "locked"
    return "active"


async def _user_out(u: dict) -> dict:
    assigns = await db.user_roles.find({"user_id": u["_id"]}).to_list(None)
    roles = {r["_id"]: r for r in await db.roles.find({"_id": {"$in": [a["role_id"] for a in assigns]}}).to_list(None)}
    d = out(u)
    for k in ("password_hash", "token_version", "mfa_secret", "otp_hash"):
        d.pop(k, None)
    d["roles"] = [{"role_id": a["role_id"], "code": roles.get(a["role_id"], {}).get("code"),
                   "name": roles.get(a["role_id"], {}).get("name"), "system": bool(roles.get(a["role_id"], {}).get("system")),
                   "data_scope": roles.get(a["role_id"], {}).get("data_scope"), "scope": a.get("scope")} for a in assigns]
    d["account_status"] = _status_of(u)
    d["name"] = u.get("display_name")
    d["invite"] = None
    if u.get("status") == "pending" and (inv := await db.user_invites.find_one(
            {"user_id": u["_id"], "status": "pending"}, sort=[("created_at", -1)])):
        d["invite"] = {"id": inv["_id"], "expires_at": inv["expires_at"], "expired": _expired(inv),
                       "last_sent_at": inv.get("last_sent_at")}
    d["employee"] = None
    if u.get("employee_id"):
        emp = await db.employees.find_one({"_id": u["employee_id"]}, {"employee_code": 1, "identity": 1, "employment": 1,
                                                                       "lifecycle_state": 1})
        if emp:
            e = emp.get("employment", {})
            dept = await db.departments.find_one({"_id": e.get("department_id")}, {"name": 1}) if e.get("department_id") else None
            desig = await db.designations.find_one({"_id": e.get("designation_id")}, {"name": 1}) if e.get("designation_id") else None
            d["employee"] = {"id": emp["_id"], "employee_code": emp.get("employee_code"), "name": full_name(emp),
                             "department": (dept or {}).get("name"), "designation": (desig or {}).get("name"),
                             "facility_id": e.get("facility_id"), "status": emp.get("lifecycle_state")}
            d["name"] = d["name"] or d["employee"]["name"]
    return d


def _employee_emails(emp: dict) -> list[dict]:
    """The addresses an employee can be invited on: official first, then personal."""
    c = emp.get("contact") or {}
    found = [{"kind": k, "email": c[f].lower()} for k, f in (("official", "official_email"), ("personal", "personal_email")) if c.get(f)]
    return [x for i, x in enumerate(found) if x["email"] not in {y["email"] for y in found[:i]}]


@router.get("/users/eligible-employees", summary="Employees without a login (for 'create user')")
async def eligible_employees(q: str | None = None, _: Principal = Depends(require("user.manage"))):
    linked = [u["employee_id"] for u in await db.users.find({"employee_id": {"$ne": None}}, {"employee_id": 1}).to_list(None)]
    filt: dict = {"_id": {"$nin": linked}, "lifecycle_state": {"$nin": ["separated", "rejected", "withdrawn"]}}
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        filt["$or"] = [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]
    emps = await db.employees.find(filt).sort("identity.first_name", 1).limit(50).to_list(None)
    depts = {d["_id"]: d["name"] for d in await db.departments.find({}, {"name": 1}).to_list(None)}
    desigs = {d["_id"]: d["name"] for d in await db.designations.find({}, {"name": 1}).to_list(None)}
    return [{"id": e["_id"], "employee_code": e.get("employee_code") or "", "name": full_name(e),
             "department": depts.get(e.get("employment", {}).get("department_id")),
             "designation": desigs.get(e.get("employment", {}).get("designation_id")),
             "work_email": (e.get("contact") or {}).get("official_email") or (e.get("contact") or {}).get("personal_email") or "",
             "emails": _employee_emails(e),
             "status": e.get("lifecycle_state"), "facility_id": e.get("employment", {}).get("facility_id")} for e in emps]


@router.get("/users")
async def list_users(q: str | None = None, status: str | None = None, role_id: str | None = None, role: str | None = None,
                     facility_id: str | None = None, params: PageParams = Depends(page_params),
                     _p: Principal = Depends(require("user.manage"))):
    """status: active | pending | locked | disabled (or raw inactive); role / role_id: role id or code."""
    conds: list[dict] = []
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        emp_ids = [e["_id"] for e in await db.employees.find(
            {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]}, {"_id": 1}).to_list(None)]
        conds.append({"$or": [{"email": rx}, {"username": rx}, {"display_name": rx}, {"employee_id": {"$in": emp_ids}}]})
    now = utcnow()
    if status in ("disabled", "inactive"):
        conds.append({"status": "inactive"})
    elif status == "pending":
        conds.append({"status": "pending"})
    elif status == "locked":
        conds.append({"status": {"$ne": "inactive"}, "locked_until": {"$gt": now}})
    elif status == "active":
        conds.append({"status": "active", "$or": [{"locked_until": None}, {"locked_until": {"$lte": now}}]})
    if role_id or role:
        r = await _role_by_ref(role_id or role)
        conds.append({"_id": {"$in": [a["user_id"] for a in await db.user_roles.find({"role_id": r["_id"]}).to_list(None)]}})
    if facility_id:
        emp_ids = [e["_id"] for e in await db.employees.find({"employment.facility_id": facility_id}, {"_id": 1}).to_list(None)]
        scoped = [a["user_id"] for a in await db.user_roles.find({"scope.facility_ids": facility_id}).to_list(None)]
        conds.append({"$or": [{"employee_id": {"$in": emp_ids}}, {"_id": {"$in": scoped}}]})
    filt = {"$and": conds} if conds else {}
    page = await paginate(db.users, filt, params, default_sort="email", projection={"password_hash": 0})
    page["items"] = [await _user_out({**i, "_id": i.pop("id")}) for i in page["items"]]
    return page


# ---- invitations -----------------------------------------------------------------
INVITE_TTL = dt.timedelta(days=7)
register_indexes("user_invites", [IndexModel([("token_hash", ASCENDING)], unique=True),
                                  IndexModel([("user_id", ASCENDING)]), IndexModel([("status", ASCENDING)])])


class InviteIn(BaseModel):
    employee_id: str | None = Field(None, description="Employee to invite; omit to invite a user who is not an employee")
    email: EmailStr
    name: str | None = Field(None, max_length=120, description="Required when inviting a non-employee")
    role_id: str | None = Field(None, description="Role id or code; omitted = the role marked default for new users")
    roles: list[RoleAssignment] = Field(default_factory=list, description="Several roles / scoped assignments (overrides role_id)")
    mfa_enabled: bool = False


def _invite_status(inv: dict) -> str:
    return "expired" if inv["status"] == "pending" and _expired(inv) else inv["status"]


async def _invite_out(inv: dict) -> dict:
    assigns = await db.user_roles.find({"user_id": inv["user_id"]}).to_list(None)
    roles = await db.roles.find({"_id": {"$in": [a["role_id"] for a in assigns]}}, {"name": 1, "code": 1}).to_list(None)
    emp = await db.employees.find_one({"_id": inv["employee_id"]}, {"employee_code": 1}) if inv.get("employee_id") else None
    inviter = await db.users.find_one({"_id": inv.get("created_by")}, {"email": 1, "display_name": 1, "employee_id": 1}) \
        if inv.get("created_by") else None
    inviter_name = None
    if inviter:
        if inviter.get("employee_id"):
            inviter_name = (await employee_brief([inviter["employee_id"]])).get(inviter["employee_id"], {}).get("name")
        inviter_name = inviter_name or inviter.get("display_name") or inviter["email"]
    return {"id": inv["_id"], "user_id": inv["user_id"], "email": inv["email"], "name": inv.get("name"),
            "kind": "employee" if inv.get("employee_id") else "user", "employee_id": inv.get("employee_id"),
            "employee_code": (emp or {}).get("employee_code"), "status": _invite_status(inv),
            "roles": [{"role_id": r["_id"], "code": r.get("code"), "name": r.get("name")} for r in roles],
            "expires_at": inv["expires_at"], "created_at": inv.get("created_at"), "last_sent_at": inv.get("last_sent_at"),
            "sent_count": inv.get("sent_count", 1), "accepted_at": inv.get("accepted_at"), "revoked_at": inv.get("revoked_at"),
            "invited_by": inviter_name}


def _portal_origin(request: Request) -> str:
    origin = (request.headers.get("origin") or "").rstrip("/")
    return origin if origin.startswith(("http://", "https://")) else ""


async def _send_invite(user: dict, inv: dict | None, request: Request, p: Principal) -> tuple[dict, str]:
    """(Re)issue the secure set-password link and email it. Only the hash of the token is stored."""
    cid = current_company_id()
    token = (f"{cid}." if cid else "") + random_token(32)   # the prefix tells /auth/accept-invite which company to open
    now = utcnow()
    fields = {"token_hash": sha256(token), "status": "pending", "expires_at": now + INVITE_TTL, "last_sent_at": now}
    if inv:
        await db.user_invites.update_one({"_id": inv["_id"]}, {"$set": fields, "$inc": {"sent_count": 1}})
        inv = await db.user_invites.find_one({"_id": inv["_id"]})
    else:
        inv = {"_id": new_id(), "user_id": user["_id"], "email": user["email"], "name": user.get("display_name"),
               "employee_id": user.get("employee_id"), "created_by": p.user_id, "created_at": now, "sent_count": 1, **fields}
        await db.user_invites.insert_one(inv)
    link = f"{_portal_origin(request)}/accept-invite/{token}"
    company = (current_company() or {}).get("name") or "HRMS"
    await notify("user.invite", user_ids=[user["_id"]], channels=("email",), system=True, link=link,
                 title=f"You're invited to {company}",
                 body=(f"Hello {inv.get('name') or ''},\n\nYou have been invited to {company}. Open the link below to set your "
                       f"password and activate your account:\n\n{link}\n\nThe link expires on "
                       f"{inv['expires_at']:%d %b %Y %H:%M} UTC and can be used once.\nYour login: {user['email']}"))
    return inv, link


@router.post("/users/invite", status_code=201, summary="Invite an employee (or a non-employee user): creates a pending login "
             "and emails a set-password link")
async def invite_user(body: InviteIn, request: Request, p: Principal = Depends(require("user.manage"))):
    email = body.email.lower()
    await ensure_unique(db.users, {"email": email}, "A user with this email exists", code="DUPLICATE_EMAIL")
    name = (body.name or "").strip() or None
    if body.employee_id:
        emp = await get_or_404(db.employees, body.employee_id, "Employee")
        await ensure_unique(db.users, {"employee_id": body.employee_id}, "Employee already has a login", code="DUPLICATE_LOGIN")
        if emp.get("lifecycle_state") in ("separated", "rejected", "withdrawn"):
            raise BusinessRuleError("This employee can no longer be given a login", code="EMPLOYEE_INELIGIBLE")
        if email not in {x["email"] for x in _employee_emails(emp)}:
            raise BusinessRuleError("Choose one of the employee's own email addresses", code="EMAIL_NOT_OF_EMPLOYEE")
        name = name or full_name(emp)
    elif not name:
        raise BusinessRuleError("Enter the name of the person you are inviting", code="NAME_REQUIRED")
    roles = body.roles or ([RoleAssignment(role_id=body.role_id)] if body.role_id else await _default_assignments())
    if not roles:
        raise BusinessRuleError("Select a role (no role is marked default for new users)", code="ROLE_REQUIRED")
    chosen = {r["role_id"] for r in await _role_rows("", roles, p)}   # validate before anything is written
    user = await create_user(email=email, password=None, employee_id=body.employee_id, created_by=p.user_id)
    extra = {"status": "pending", "display_name": name, "invited_at": utcnow(), "mfa_enabled": body.mfa_enabled}
    await db.users.update_one({"_id": user["_id"]}, {"$set": extra})
    user.update(extra)
    await _assign_roles(user["_id"], roles, p)
    if body.employee_id:   # staff keep their self-service on top of the chosen role, as at activation
        base = await db.roles.find_one({"code": "employee", "active": {"$ne": False}}, {"_id": 1})
        if base and base["_id"] not in chosen:
            await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": base["_id"],
                                            "assigned_by": p.user_id, "scope": {}})
    inv, link = await _send_invite(user, None, request, p)
    await audit("user.invite", "user", user["_id"], actor_id=p.user_id, ip=client_ip(request),
                after={"email": email, "employee_id": body.employee_id, "roles": [r.role_id for r in roles]})
    await publish("user.role.assigned", {"user_id": user["_id"]})
    res = {"user": await _user_out(await db.users.find_one({"_id": user["_id"]})), "invite": await _invite_out(inv)}
    if p.is_super:     # as with one-time passwords, only the Company Admin may see the link itself
        res["invite_link"] = link
    return res


@router.get("/users/invites", summary="Invitations (default: open ones, i.e. pending or expired)")
async def list_invites(status: str | None = None, q: str | None = None, _p: Principal = Depends(require("user.manage"))):
    """status: open (default) | pending | expired | accepted | revoked | all."""
    status = status or "open"
    filt: dict = {}
    now = utcnow()
    if status in ("open", "pending", "expired"):
        filt["status"] = "pending"
        if status == "pending":
            filt["expires_at"] = {"$gt": now}
        elif status == "expired":
            filt["expires_at"] = {"$lte": now}
    elif status in ("accepted", "revoked"):
        filt["status"] = status
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        filt["$or"] = [{"email": rx}, {"name": rx}]
    invites = await db.user_invites.find(filt).sort("created_at", -1).limit(500).to_list(None)
    return [await _invite_out(i) for i in invites]


async def _open_invite(invite_id: str) -> tuple[dict, dict]:
    inv = await get_or_404(db.user_invites, invite_id, "Invitation")
    if inv["status"] != "pending":
        raise Conflict(f"This invitation is already {inv['status']}", code="INVITE_CLOSED")
    user = await db.users.find_one({"_id": inv["user_id"]})
    if not user or user.get("status") != "pending":
        raise Conflict("The user has already activated the account", code="INVITE_CLOSED")
    return inv, user


@router.post("/users/invites/{invite_id}/resend", summary="Email a fresh link (the previous one stops working)")
async def resend_invite(invite_id: str, request: Request, p: Principal = Depends(require("user.manage"))):
    inv, user = await _open_invite(invite_id)
    inv, link = await _send_invite(user, inv, request, p)
    await audit("user.invite.resend", "user", user["_id"], actor_id=p.user_id, ip=client_ip(request))
    res = {"ok": True, "invite": await _invite_out(inv)}
    if p.is_super:
        res["invite_link"] = link
    return res


@router.post("/users/invites/{invite_id}/revoke", summary="Withdraw an invitation and remove the pending login")
async def revoke_invite(invite_id: str, request: Request, p: Principal = Depends(require("user.manage"))):
    inv, user = await _open_invite(invite_id)
    await db.user_invites.update_one({"_id": inv["_id"]}, {"$set": {"status": "revoked", "revoked_at": utcnow(),
                                                                    "revoked_by": p.user_id}})
    # the login was never used: remove it so the employee is free to be invited again
    await db.user_roles.delete_many({"user_id": user["_id"]})
    await db.users.delete_one({"_id": user["_id"], "status": "pending"})
    await audit("user.invite.revoke", "user", user["_id"], actor_id=p.user_id, before={"email": user["email"]},
                ip=client_ip(request))
    return {"ok": True}


@router.get("/users/{user_id}")
async def get_user(user_id: str, _p: Principal = Depends(require("user.manage"))):
    return await _user_out(await get_or_404(db.users, user_id, "User"))


@router.post("/users", status_code=201)
async def create_user_ep(body: UserIn, request: Request, p: Principal = Depends(require("user.manage"))):
    await ensure_unique(db.users, {"email": body.email.lower()}, "A user with this email exists", code="DUPLICATE_EMAIL")
    if body.username:
        await ensure_unique(db.users, {"username": body.username}, "That username is taken", code="DUPLICATE_USERNAME")
    if body.employee_id:
        await get_or_404(db.employees, body.employee_id, "Employee")
        await ensure_unique(db.users, {"employee_id": body.employee_id}, "Employee already has a login", code="DUPLICATE_LOGIN")
    roles = body.roles or await _default_assignments()
    await _role_rows("", roles, p)  # check the roles first, so a refusal leaves no half-created login behind
    user = await create_user(email=body.email, password=body.password, employee_id=body.employee_id, phone=body.phone,
                             created_by=p.user_id)
    extra = {k: v for k, v in (("username", body.username), ("mfa_enabled", body.mfa_enabled or None)) if v}
    if extra:
        await db.users.update_one({"_id": user["_id"]}, {"$set": extra})
        user.update(extra)
    await _assign_roles(user["_id"], roles, p)
    await audit("user.create", "user", user["_id"], actor_id=p.user_id, after={"email": user["email"], "username": body.username,
                "roles": [r.role_id for r in roles], "mfa_enabled": body.mfa_enabled}, ip=client_ip(request))
    if user.get("_temp_password"):
        await notify("user.welcome", user_ids=[user["_id"]], channels=("email",), system=True,
                     title="Your HRMS account", body=f"Login: {user['email']}\nTemporary password: {user['_temp_password']}\nYou must change it at first login.")
    await publish("user.role.assigned", {"user_id": user["_id"]})
    return await _user_out(await db.users.find_one({"_id": user["_id"]}))


async def _other_active_super_admins(user_id: str) -> int:
    sa = await db.roles.find_one({"code": "super_admin"})
    if not sa:
        return 0
    ids = [a["user_id"] for a in await db.user_roles.find({"role_id": sa["_id"], "user_id": {"$ne": user_id}}).to_list(None)]
    return await db.users.count_documents({"_id": {"$in": ids}, "status": "active"})


async def _is_super_admin(user_id: str) -> bool:
    sa = await db.roles.find_one({"code": "super_admin"})
    return bool(sa and await db.user_roles.find_one({"user_id": user_id, "role_id": sa["_id"]}))


@router.put("/users/{user_id}/roles")
async def set_user_roles(user_id: str, roles: list[RoleAssignment], request: Request, p: Principal = Depends(require("user.manage"))):
    await get_or_404(db.users, user_id, "User")
    if user_id == p.user_id:
        raise Forbidden("You cannot change your own roles. Ask another administrator.", code="SELF_ROLE_CHANGE")
    before = await db.user_roles.find({"user_id": user_id}).to_list(None)
    if await _is_super_admin(user_id) and not any(r.role_id == "super_admin" for r in roles):
        sa = await db.roles.find_one({"code": "super_admin"})
        if not any(r.role_id == sa["_id"] for r in roles) and not await _other_active_super_admins(user_id):
            raise Conflict("This is the last active Super Admin. Assign another Super Admin first.", code="LAST_SUPER_ADMIN")
    await _assign_roles(user_id, roles, p)
    await audit("user.roles.set", "user", user_id, actor_id=p.user_id, before=before, after=[r.model_dump() for r in roles],
                ip=client_ip(request))
    await publish("user.role.assigned", {"user_id": user_id})
    return await _user_out(await db.users.find_one({"_id": user_id}))


class UserStatusIn(BaseModel):
    status: str = Field(..., pattern="^(active|inactive|disabled|locked)$",
                        description="active (also unlocks) | locked (admin lock) | inactive / disabled")
    reason: str | None = None


ADMIN_LOCK = dt.timedelta(days=36500)


@router.post("/users/{user_id}/status")
async def set_user_status(user_id: str, body: UserStatusIn, request: Request, p: Principal = Depends(require("user.manage"))):
    if user_id == p.user_id:
        raise BusinessRuleError("You cannot change your own account status", code="SELF_ACTION")
    before = await get_or_404(db.users, user_id, "User")
    target = "inactive" if body.status in ("inactive", "disabled") else body.status
    if target != "active" and await _is_super_admin(user_id) and not await _other_active_super_admins(user_id):
        raise Conflict("This is the last active Super Admin and cannot be locked or disabled.", code="LAST_SUPER_ADMIN")
    if target == "active":
        changes = {"status": "active", "locked_until": None, "failed_logins": 0}
    elif target == "locked":
        changes = {"locked_until": utcnow() + ADMIN_LOCK, "admin_locked": True}
    else:
        changes = {"status": "inactive"}
    if target == "active":
        changes["admin_locked"] = False
    await update_versioned(db.users, user_id, changes, p.user_id)
    if target != "active":
        await revoke_all_sessions(user_id, actor_id=p.user_id, ip=client_ip(request))
    await audit("user.status", "user", user_id, actor_id=p.user_id, before={"status": _status_of(before)},
                after={"status": target, "reason": body.reason}, ip=client_ip(request))
    return {"ok": True, "user": await _user_out(await db.users.find_one({"_id": user_id}))}


@router.post("/users/{user_id}/unlock")
async def unlock_user(user_id: str, request: Request, p: Principal = Depends(require("user.manage"))):
    await get_or_404(db.users, user_id, "User")
    await db.users.update_one({"_id": user_id}, {"$set": {"failed_logins": 0, "locked_until": None, "admin_locked": False}})
    await audit("user.unlock", "user", user_id, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}


@router.post("/users/{user_id}/reset-password", summary="Issue a temporary password (forced change at next login)")
async def admin_reset_password(user_id: str, request: Request, p: Principal = Depends(require("user.manage"))):
    from app.core.security import hash_password, random_token
    user = await get_or_404(db.users, user_id, "User")
    if user.get("status") == "inactive":
        raise Conflict("Enable the account before resetting its password.", code="ACCOUNT_DISABLED")
    temp = random_token(9) + "A1!"
    await db.users.update_one({"_id": user_id}, {"$set": {"password_hash": hash_password(temp), "must_change_password": True,
                                                         "password_reset_sent_at": utcnow()}})
    await revoke_all_sessions(user_id, actor_id=p.user_id, ip=client_ip(request))
    await notify("user.password_reset_admin", user_ids=[user_id], channels=("email",), system=True,
                 title="Your password was reset", body=f"Temporary password: {temp}\nYou must change it at next login.")
    await audit("user.reset_password", "user", user_id, actor_id=p.user_id, ip=client_ip(request))
    out = {"ok": True, "delivered_to": user["email"]}
    if p.is_super:                               # only the Company Admin may see it: others could take over an account
        out["one_time_login"] = {"email": user["email"], "temporary_password": temp}
    return out


class MfaIn(BaseModel):
    enabled: bool
    version: int | None = None


@router.post("/users/{user_id}/mfa", summary="Require (enable) or remove (disable) MFA for a user")
async def set_user_mfa(user_id: str, body: MfaIn, request: Request, p: Principal = Depends(require("user.manage"))):
    before = await get_or_404(db.users, user_id, "User")
    if not body.enabled:
        mfa_policy = ((await db.system_settings.find_one({"key": "security"})) or {}).get("value", {}).get("mfa", {}).get("policy")
        is_admin = await _is_super_admin(user_id)
        if mfa_policy == "required_all" or (mfa_policy == "required_admins" and is_admin):
            raise BusinessRuleError("Security policy requires MFA for this user. Change the policy in Settings first.",
                                    code="MFA_REQUIRED_BY_POLICY")
    await update_versioned(db.users, user_id, {"mfa_enabled": body.enabled,
                                               "mfa_method": before.get("mfa_method") or "email"}, p.user_id)
    await audit("user.mfa_enabled" if body.enabled else "user.mfa_disabled", "user", user_id, actor_id=p.user_id,
                before={"mfa_enabled": bool(before.get("mfa_enabled"))}, after={"mfa_enabled": body.enabled},
                ip=client_ip(request))
    return await _user_out(await db.users.find_one({"_id": user_id}))


