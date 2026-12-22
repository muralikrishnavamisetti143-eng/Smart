from __future__ import annotations

from datetime import timedelta

from pymongo import ASCENDING, IndexModel

from app.core.config import settings
from app.core.database import db, register_indexes
from app.core.errors import AppError, BusinessRuleError, Conflict, Unauthorized
from app.core.rbac import load_principal
from app.core.security import (create_access_token, hash_password, random_otp, random_token, sha256,
                               sign_payload, validate_password_policy, verify_password, verify_signed)
from app.core.tenancy import (access_rules, check_login_rules, company_by_code, company_by_id, default_company,
                              enabled_modules, ensure_usable, live_companies, refresh_current)
from app.core.tenant_context import current_company_id, use_company
from app.core.utils import new_id, utcnow
from app.shared.audit import audit
from app.shared.notifications import notify

register_indexes("users", [
    IndexModel([("email", ASCENDING)], unique=True),
    IndexModel([("username", ASCENDING)], unique=True, partialFilterExpression={"username": {"$type": "string"}}),
    IndexModel([("employee_id", ASCENDING)], unique=True, partialFilterExpression={"employee_id": {"$type": "string"}}),
])
register_indexes("refresh_tokens", [
    IndexModel([("token_hash", ASCENDING)], unique=True),
    IndexModel([("family_id", ASCENDING)]),
    IndexModel([("expires_at", ASCENDING)], expireAfterSeconds=0),
])
register_indexes("otp_codes", [IndexModel([("user_id", ASCENDING), ("purpose", ASCENDING)]),
                               IndexModel([("expires_at", ASCENDING)], expireAfterSeconds=0)])


async def create_user(*, email: str, password: str | None, employee_id: str | None = None, phone: str | None = None,
                      must_change_password: bool = True, created_by: str | None = None, session=None) -> dict:
    """Create a login. Without a password a random one is set and the user must reset it."""
    temp = password or (random_token(9) + "A1!")
    user = {"_id": new_id(), "email": email.lower().strip(), "phone": phone, "employee_id": employee_id,
            "password_hash": hash_password(temp), "status": "active", "failed_logins": 0, "locked_until": None,
            "must_change_password": must_change_password, "mfa_enabled": False, "mfa_method": "email",
            "token_version": 0, "last_login_at": None, "password_changed_at": utcnow(), "created_at": utcnow(),
            "created_by": created_by}
    await db.users.insert_one(user, session=session)
    user["_temp_password"] = None if password else temp
    return user


async def _issue_tokens(user: dict, *, ip: str | None, user_agent: str | None, device_id: str | None,
                        family_id: str | None = None) -> dict:
    access, expires_in = create_access_token(user["_id"], extra={"tv": user.get("token_version", 0)})
    cid = current_company_id()
    refresh = (f"{cid}." if cid else "") + random_token(48)   # the prefix tells /auth/refresh which company to open
    await db.refresh_tokens.insert_one({
        "_id": new_id(), "user_id": user["_id"], "token_hash": sha256(refresh), "family_id": family_id or new_id(),
        "revoked": False, "replaced_by": None, "ip": ip, "user_agent": user_agent, "device_id": device_id,
        "created_at": utcnow(), "expires_at": utcnow() + timedelta(days=settings.REFRESH_TOKEN_DAYS)})
    return {"access_token": access, "refresh_token": refresh, "token_type": "bearer", "expires_in": expires_in,
            "must_change_password": bool(user.get("must_change_password"))}


async def _companies_with(filt: dict, company_code: str | None) -> list[dict]:
    """Companies (one when a code is given) that have a matching login."""
    if company_code:
        c = await company_by_code(company_code)
        companies = [c] if c else []
    else:
        companies = await live_companies()
    found = []
    for c in companies:
        with use_company(c):
            if user := await db.users.find_one(filt):
                found.append({**c, "_user": user})
    return found


async def login(identifier: str, password: str, *, ip: str | None, user_agent: str | None, device_id: str | None,
                company_code: str | None = None) -> dict:
    """Sign in to whichever company the login belongs to. The same e-mail may exist in several companies: the
    password decides, and only when it fits more than one is the user asked to choose (so nothing is revealed
    to somebody who does not know the password)."""
    from app.modules.platform.service import platform_login
    ident = identifier.lower().strip()
    if not company_code and (res := await platform_login(ident, password, ip=ip, user_agent=user_agent)):
        return res
    found = await _companies_with({"$or": [{"email": ident}, {"username": ident}]}, company_code)
    if len(found) > 1:
        matching = [c for c in found if verify_password(password, c["_user"].get("password_hash"))]
        if len(matching) > 1:
            raise Conflict("Your login exists in more than one company. Choose the company to open.", code="COMPANY_REQUIRED",
                           details={"companies": [{"code": c["code"], "name": c["name"]} for c in matching]})
        found = matching or found
    for c in found[:-1]:   # wrong password everywhere: count the failure in each company
        with use_company(c):
            try:
                await _login_here(ident, password, c, ip=ip, user_agent=user_agent, device_id=device_id)
            except AppError:
                continue
    if not found:
        raise Unauthorized("Invalid email or password", code="invalid_credentials")
    with use_company(found[-1]):
        return await _login_here(ident, password, found[-1], ip=ip, user_agent=user_agent, device_id=device_id)


async def _login_here(ident: str, password: str, company: dict, *, ip: str | None, user_agent: str | None, device_id: str | None) -> dict:
    user = await db.users.find_one({"$or": [{"email": ident}, {"username": ident}]})
    generic = Unauthorized("Invalid email or password", code="invalid_credentials")
    if not user:
        raise generic
    if user.get("status") == "pending":
        raise Unauthorized("Set your password with the link in your invitation email first.", code="account_pending")
    if user.get("status") != "active":
        raise Unauthorized("Account is deactivated", code="account_inactive")
    locked_until = user.get("locked_until")
    if locked_until and locked_until > utcnow():
        raise Unauthorized("Account locked after repeated failures. Try again later.", code="account_locked")
    if not verify_password(password, user.get("password_hash")):
        fails = user.get("failed_logins", 0) + 1
        update = {"failed_logins": fails}
        if fails >= settings.MAX_FAILED_LOGINS:
            update.update(failed_logins=0, locked_until=utcnow() + timedelta(minutes=settings.LOCKOUT_MINUTES))
            await audit("auth.lockout", "user", user["_id"], actor_id=user["_id"], ip=ip)
        await db.users.update_one({"_id": user["_id"]}, {"$set": update})
        raise generic
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"failed_logins": 0, "locked_until": None}})
    ensure_usable(company)                       # suspended / expired company
    await check_login_rules(user, ip=ip)         # rules set by the Company Admin

    if user.get("mfa_enabled"):
        otp = random_otp()
        await db.otp_codes.insert_one({"_id": new_id(), "user_id": user["_id"], "purpose": "mfa", "code_hash": sha256(otp),
                                       "attempts": 0, "expires_at": utcnow() + timedelta(minutes=settings.OTP_TTL_MINUTES)})
        await notify("auth.otp", user_ids=[user["_id"]], channels=(user.get("mfa_method", "email"),), system=True,
                     title="Your login code", body=f"Your one-time login code is {otp}. It expires in {settings.OTP_TTL_MINUTES} minutes.")
        token = sign_payload({"u": user["_id"], "p": "mfa", "d": device_id}, settings.OTP_TTL_MINUTES * 60)
        return {"mfa_required": True, "mfa_token": token, "channel": user.get("mfa_method", "email")}

    return await _complete_login(user, ip=ip, user_agent=user_agent, device_id=device_id)


async def _complete_login(user: dict, *, ip, user_agent, device_id) -> dict:
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"last_login_at": utcnow()}})
    await audit("auth.login", "user", user["_id"], actor_id=user["_id"], ip=ip, meta={"device_id": device_id})
    return await _issue_tokens(user, ip=ip, user_agent=user_agent, device_id=device_id)


async def _consume_otp(user_id: str, purpose: str, otp: str) -> None:
    rec = await db.otp_codes.find_one({"user_id": user_id, "purpose": purpose, "expires_at": {"$gt": utcnow()}},
                                      sort=[("expires_at", -1)])
    if not rec or rec.get("attempts", 0) >= 5:
        raise Unauthorized("Code expired or invalid", code="otp_invalid")
    if rec["code_hash"] != sha256(otp):
        await db.otp_codes.update_one({"_id": rec["_id"]}, {"$inc": {"attempts": 1}})
        raise Unauthorized("Code expired or invalid", code="otp_invalid")
    await db.otp_codes.delete_many({"user_id": user_id, "purpose": purpose})


async def verify_mfa(mfa_token: str, otp: str, *, ip, user_agent) -> dict:
    data = verify_signed(mfa_token)
    if data.get("p") != "mfa":
        raise Unauthorized("Invalid MFA token")
    with use_company(await _company_or_default(data.get("t"))):
        await _consume_otp(data["u"], "mfa", otp)
        user = await db.users.find_one({"_id": data["u"], "status": "active"})
        if not user:
            raise Unauthorized("Account is not active")
        return await _complete_login(user, ip=ip, user_agent=user_agent, device_id=data.get("d"))


async def _company_or_default(company_id: str | None) -> dict:
    c = await company_by_id(company_id) if company_id else await default_company()
    if not c:
        raise Unauthorized("Company account no longer exists", code="company_missing")
    return c


async def refresh(refresh_token: str, *, ip, user_agent) -> dict:
    prefix = refresh_token.split(".", 1)[0] if "." in refresh_token else None
    if prefix == "platform":
        from app.modules.platform.service import platform_refresh
        return await platform_refresh(refresh_token, ip=ip, user_agent=user_agent)
    company = await _company_or_default(prefix)
    ensure_usable(company)
    with use_company(company):
        return await _refresh_here(refresh_token, ip=ip, user_agent=user_agent)


async def _refresh_here(refresh_token: str, *, ip, user_agent) -> dict:
    rec = await db.refresh_tokens.find_one({"token_hash": sha256(refresh_token)})
    if not rec or rec["expires_at"] < utcnow():
        raise Unauthorized("Refresh token invalid or expired", code="refresh_invalid")
    if rec["revoked"]:
        # Reuse of a rotated token => likely theft: revoke the whole family.
        await db.refresh_tokens.update_many({"family_id": rec["family_id"]}, {"$set": {"revoked": True}})
        await audit("auth.refresh_reuse", "user", rec["user_id"], actor_id=rec["user_id"], ip=ip)
        raise Unauthorized("Refresh token reuse detected; please log in again", code="refresh_reused")
    user = await db.users.find_one({"_id": rec["user_id"], "status": "active"})
    if not user:
        raise Unauthorized("Account is not active", code="account_inactive")
    await check_login_rules(user, ip=ip)
    tokens = await _issue_tokens(user, ip=ip, user_agent=user_agent, device_id=rec.get("device_id"), family_id=rec["family_id"])
    await db.refresh_tokens.update_one({"_id": rec["_id"]}, {"$set": {"revoked": True, "replaced_by": sha256(tokens["refresh_token"])}})
    return tokens


async def logout(refresh_token: str | None, user_id: str, ip: str | None) -> None:
    if refresh_token:
        rec = await db.refresh_tokens.find_one({"token_hash": sha256(refresh_token), "user_id": user_id})
        if rec:
            await db.refresh_tokens.update_many({"family_id": rec["family_id"]}, {"$set": {"revoked": True}})
    await audit("auth.logout", "user", user_id, actor_id=user_id, ip=ip)


async def revoke_all_sessions(user_id: str, actor_id: str | None = None, ip: str | None = None) -> None:
    await db.users.update_one({"_id": user_id}, {"$inc": {"token_version": 1}})
    await db.refresh_tokens.update_many({"user_id": user_id}, {"$set": {"revoked": True}})
    await audit("auth.revoke_all", "user", user_id, actor_id=actor_id or user_id, ip=ip)


async def change_password(user_id: str, current: str, new: str, ip: str | None) -> None:
    user = await db.users.find_one({"_id": user_id})
    if not verify_password(current, user.get("password_hash")):
        raise Unauthorized("Current password is incorrect", code="invalid_credentials")
    if current == new:
        raise BusinessRuleError("New password must differ from the current one", code="password_reused")
    validate_password_policy(new)
    await db.users.update_one({"_id": user_id}, {"$set": {"password_hash": hash_password(new), "must_change_password": False,
                                                          "password_changed_at": utcnow()}})
    await audit("auth.change_password", "user", user_id, actor_id=user_id, ip=ip)


async def forgot_password(email: str, ip: str | None) -> None:
    for c in await _companies_with({"email": email.lower(), "status": "active"}, None):
        with use_company(c):
            await _forgot_here(email, ip)


async def _forgot_here(email: str, ip: str | None) -> None:
    user = await db.users.find_one({"email": email.lower(), "status": "active"})
    if not user:
        return  # do not reveal whether the account exists
    otp = random_otp()
    await db.otp_codes.insert_one({"_id": new_id(), "user_id": user["_id"], "purpose": "reset", "code_hash": sha256(otp),
                                   "attempts": 0, "expires_at": utcnow() + timedelta(minutes=settings.OTP_TTL_MINUTES)})
    await notify("auth.password_reset", user_ids=[user["_id"]], channels=("email",), system=True,
                 title="Password reset code", body=f"Your password reset code is {otp}. It expires in {settings.OTP_TTL_MINUTES} minutes.")
    await audit("auth.forgot_password", "user", user["_id"], actor_id=user["_id"], ip=ip)


async def reset_password(email: str, otp: str, new: str, ip: str | None) -> None:
    """Each company that knows the e-mail sent its own code; the code decides which password changes."""
    error: AppError = Unauthorized("Code expired or invalid", code="otp_invalid")
    for c in await _companies_with({"email": email.lower(), "status": "active"}, None):
        with use_company(c):
            try:
                return await _reset_here(email, otp, new, ip)
            except AppError as exc:
                if exc.code != "otp_invalid":
                    raise
                error = exc
    raise error


async def _reset_here(email: str, otp: str, new: str, ip: str | None) -> None:
    user = await db.users.find_one({"email": email.lower(), "status": "active"})
    if not user:
        raise Unauthorized("Code expired or invalid", code="otp_invalid")
    validate_password_policy(new)
    await _consume_otp(user["_id"], "reset", otp)
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"password_hash": hash_password(new), "must_change_password": False,
                                                              "password_changed_at": utcnow(), "failed_logins": 0, "locked_until": None}})
    await revoke_all_sessions(user["_id"], ip=ip)
    await audit("auth.reset_password", "user", user["_id"], actor_id=user["_id"], ip=ip)


# ---- invitations (created by Company Admin → Users → Invite) ---------------------------------------
async def _invite_company(token: str) -> dict:
    prefix = token.split(".", 1)[0] if "." in token else None
    try:
        return await _company_or_default(prefix)
    except Unauthorized as exc:
        raise Unauthorized("This invitation link is invalid or has been withdrawn.", code="invite_invalid") from exc


async def _pending_invite(token: str) -> tuple[dict, dict]:
    inv = await db.user_invites.find_one({"token_hash": sha256(token)})
    invalid = Unauthorized("This invitation link is invalid or has been withdrawn.", code="invite_invalid")
    if not inv or inv.get("status") != "pending":
        raise invalid
    user = await db.users.find_one({"_id": inv["user_id"]})
    if not user or user.get("status") != "pending":
        raise invalid
    if inv["expires_at"] <= utcnow():
        raise Unauthorized("This invitation has expired. Ask your administrator to send a new one.", code="invite_expired")
    return inv, user


async def invite_info(token: str) -> dict:
    """What the set-password page shows before the password is chosen."""
    company = await _invite_company(token)
    with use_company(company):
        inv, user = await _pending_invite(token)
        return {"email": user["email"], "name": inv.get("name") or user.get("display_name"), "expires_at": inv["expires_at"],
                "company": {"code": company.get("code"), "name": company.get("name")}}


async def accept_invite(token: str, password: str, ip: str | None) -> dict:
    """First password for an invited login: the account becomes active and the link is spent."""
    company = await _invite_company(token)
    with use_company(company):
        inv, user = await _pending_invite(token)
        validate_password_policy(password)
        now = utcnow()
        res = await db.users.update_one({"_id": user["_id"], "status": "pending"}, {"$set": {
            "password_hash": hash_password(password), "must_change_password": False, "status": "active",
            "password_changed_at": now, "activated_at": now, "failed_logins": 0, "locked_until": None}})
        if not res.modified_count:
            raise Unauthorized("This invitation link is invalid or has been withdrawn.", code="invite_invalid")
        await db.user_invites.update_one({"_id": inv["_id"]}, {"$set": {"status": "accepted", "accepted_at": now}})
        await audit("auth.accept_invite", "user", user["_id"], actor_id=user["_id"], ip=ip)
        return {"ok": True, "email": user["email"], "company_code": company.get("code")}


async def me(user_id: str) -> dict:
    user = await db.users.find_one({"_id": user_id})
    principal = await load_principal(user)
    employee = None
    if user.get("employee_id"):
        e = await db.employees.find_one({"_id": user["employee_id"]},
                                        {"employee_code": 1, "identity.first_name": 1, "identity.last_name": 1,
                                         "employment": 1, "lifecycle_state": 1, "identity.photo_file_id": 1})
        if e:
            employee = {"id": e["_id"], "employee_code": e.get("employee_code"),
                        "name": " ".join(filter(None, [e.get("identity", {}).get("first_name"), e.get("identity", {}).get("last_name")])),
                        "facility_id": e.get("employment", {}).get("facility_id"),
                        "department_id": e.get("employment", {}).get("department_id"),
                        "designation_id": e.get("employment", {}).get("designation_id"),
                        "lifecycle_state": e.get("lifecycle_state")}
    perms = {"*": "all"} if principal.is_super else {k: g.scope for k, g in principal.grants.items()}
    company = await refresh_current()
    modules = sorted(enabled_modules(await access_rules()) - principal.blocked_modules)
    return {"company": {"id": company["_id"], "code": company["code"], "name": company["name"],
                        "branding": company.get("branding") or {}},
            "modules": modules, "is_company_admin": principal.is_super,
            "id": user["_id"], "email": user["email"], "name": user.get("display_name"), "phone": user.get("phone"), "roles": principal.role_codes,
            "permissions": perms, "employee": employee, "mfa_enabled": user.get("mfa_enabled", False),
            "must_change_password": user.get("must_change_password", False), "last_login_at": user.get("last_login_at"),
            "home": _home_for(principal.role_codes)}


def _home_for(codes: list[str]) -> str:
    """Role-appropriate landing dashboard for the frontend router."""
    for code, home in (("super_admin", "admin"), ("system_admin", "admin"), ("hr_manager", "hr"), ("hr_executive", "hr"),
                       ("payroll_officer", "payroll"), ("finance_approver", "payroll"), ("department_head", "manager")):
        if code in codes:
            return home
    return "employee"


async def set_mfa(user_id: str, enable: bool, method: str, password: str, ip: str | None) -> None:
    user = await db.users.find_one({"_id": user_id})
    if not verify_password(password, user.get("password_hash")):
        raise Unauthorized("Password is incorrect", code="invalid_credentials")
    await db.users.update_one({"_id": user_id}, {"$set": {"mfa_enabled": enable, "mfa_method": method}})
    await audit("auth.mfa_" + ("enable" if enable else "disable"), "user", user_id, actor_id=user_id, ip=ip)
