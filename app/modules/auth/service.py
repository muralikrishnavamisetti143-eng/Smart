from __future__ import annotations

from datetime import timedelta

from pymongo import ASCENDING, IndexModel

from app.core.config import settings
from app.core.database import db, register_indexes
from app.core.errors import BusinessRuleError, Unauthorized
from app.core.rbac import load_principal
from app.core.security import (create_access_token, hash_password, random_otp, random_token, sha256,
                               sign_payload, validate_password_policy, verify_password, verify_signed)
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
    refresh = random_token(48)
    await db.refresh_tokens.insert_one({
        "_id": new_id(), "user_id": user["_id"], "token_hash": sha256(refresh), "family_id": family_id or new_id(),
        "revoked": False, "replaced_by": None, "ip": ip, "user_agent": user_agent, "device_id": device_id,
        "created_at": utcnow(), "expires_at": utcnow() + timedelta(days=settings.REFRESH_TOKEN_DAYS)})
    return {"access_token": access, "refresh_token": refresh, "token_type": "bearer", "expires_in": expires_in,
            "must_change_password": bool(user.get("must_change_password"))}


async def login(identifier: str, password: str, *, ip: str | None, user_agent: str | None, device_id: str | None) -> dict:
    ident = identifier.lower().strip()
    user = await db.users.find_one({"$or": [{"email": ident}, {"username": ident}]})
    generic = Unauthorized("Invalid email or password", code="invalid_credentials")
    if not user:
        raise generic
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
    await _consume_otp(data["u"], "mfa", otp)
    user = await db.users.find_one({"_id": data["u"], "status": "active"})
    if not user:
        raise Unauthorized("Account is not active")
    return await _complete_login(user, ip=ip, user_agent=user_agent, device_id=data.get("d"))


async def refresh(refresh_token: str, *, ip, user_agent) -> dict:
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
    user = await db.users.find_one({"email": email.lower(), "status": "active"})
    if not user:
        raise Unauthorized("Code expired or invalid", code="otp_invalid")
    await _consume_otp(user["_id"], "reset", otp)
    validate_password_policy(new)
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"password_hash": hash_password(new), "must_change_password": False,
                                                              "password_changed_at": utcnow(), "failed_logins": 0, "locked_until": None}})
    await revoke_all_sessions(user["_id"], ip=ip)
    await audit("auth.reset_password", "user", user["_id"], actor_id=user["_id"], ip=ip)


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
    return {"id": user["_id"], "email": user["email"], "phone": user.get("phone"), "roles": principal.role_codes,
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
