from __future__ import annotations

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.config import settings
from app.core.database import db
from app.core.errors import Forbidden, Unauthorized
from app.core.rbac import Principal, load_principal
from app.core.tenancy import access_rules
from app.core.saas_modules import module_for_path
from app.core.security import decode_access_token

bearer = HTTPBearer(auto_error=False)

# Routes a user may call while a password change is pending.
_PWD_CHANGE_ALLOWED = ("/auth/change-password", "/auth/me", "/auth/logout")


async def get_principal(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(bearer)) -> Principal:
    if creds is None or creds.scheme.lower() != "bearer":
        raise Unauthorized("Authentication required")
    payload = decode_access_token(creds.credentials)
    user = await db.users.find_one({"_id": payload["sub"]})
    if not user or user.get("status") != "active":
        raise Unauthorized("Account is not active", code="account_inactive")
    if payload.get("tv") != user.get("token_version", 0):
        raise Unauthorized("Session has been revoked", code="session_revoked")
    if user.get("must_change_password") and not request.url.path.endswith(_PWD_CHANGE_ALLOWED):
        raise Forbidden("Password change required", code="password_change_required")
    principal = await load_principal(user)
    if not principal.is_super and principal.lifecycle_state:
        rules = await access_rules()
        if principal.lifecycle_state in rules["blocked_states"]:
            raise Unauthorized("Your employment status does not allow sign-in", code="account_inactive")
    mod = module_for_path(request.url.path.removeprefix(settings.API_PREFIX))
    if mod and mod in principal.blocked_modules:
        raise Forbidden("This module is turned off by your company administrator.", code="MODULE_DISABLED", details={"module": mod})
    request.state.principal = principal
    return principal


def require(*perms: str, any_of: bool = False):
    """Dependency: caller must hold all (or any, with any_of=True) of the given permissions."""

    async def _dep(principal: Principal = Depends(get_principal)) -> Principal:
        ok = principal.has_any(*perms) if any_of else all(principal.has(p) for p in perms)
        if not ok:
            raise Forbidden(f"Missing permission: {', '.join(perms)}", code="FORBIDDEN")
        return principal

    return _dep


def client_ip(request: Request) -> str | None:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else None
