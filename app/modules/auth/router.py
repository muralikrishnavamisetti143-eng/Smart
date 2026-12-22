from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from app.core.deps import client_ip, get_principal
from app.core.ratelimit import limit
from app.core.rbac import Principal
from app.modules.auth import service
from app.modules.auth.schemas import (AcceptInviteIn, ChangePasswordIn,ForgotPasswordIn, LoginIn, MfaToggleIn, MfaVerifyIn,
                                      RefreshIn, ResetPasswordIn)

router = APIRouter(prefix="/auth", tags=["Auth"])


@router.post("/login", dependencies=[Depends(limit("login", 10, 60))],
             summary="Login; returns tokens, or an MFA challenge when MFA is enabled")
async def login(body: LoginIn, request: Request):
    return await service.login(body.email, body.password, ip=client_ip(request),
                               user_agent=request.headers.get("user-agent"), device_id=body.device_id, company_code=body.company_code)


@router.post("/mfa/verify", dependencies=[Depends(limit("mfa", 10, 60))])
async def mfa_verify(body: MfaVerifyIn, request: Request):
    return await service.verify_mfa(body.mfa_token, body.otp, ip=client_ip(request), user_agent=request.headers.get("user-agent"))


@router.post("/refresh", dependencies=[Depends(limit("refresh", 30, 60))])
async def refresh(body: RefreshIn, request: Request):
    return await service.refresh(body.refresh_token, ip=client_ip(request), user_agent=request.headers.get("user-agent"))


@router.post("/logout")
async def logout(request: Request, body: RefreshIn | None = None, p: Principal = Depends(get_principal)):
    await service.logout(body.refresh_token if body else None, p.user_id, client_ip(request))
    return {"ok": True}


@router.post("/logout-all", summary="Revoke every session/device of the current user")
async def logout_all(request: Request, p: Principal = Depends(get_principal)):
    await service.revoke_all_sessions(p.user_id, ip=client_ip(request))
    return {"ok": True}


@router.get("/me", summary="Current user, roles, effective permissions with scope, landing dashboard")
async def me(p: Principal = Depends(get_principal)):
    return await service.me(p.user_id)


@router.post("/change-password")
async def change_password(body: ChangePasswordIn, request: Request, p: Principal = Depends(get_principal)):
    await service.change_password(p.user_id, body.current_password, body.new_password, client_ip(request))
    return {"ok": True}


@router.post("/forgot-password", dependencies=[Depends(limit("forgot", 5, 300))])
async def forgot_password(body: ForgotPasswordIn, request: Request):
    await service.forgot_password(body.email, client_ip(request))
    return {"ok": True, "message": "If the account exists, a reset code has been sent."}


@router.post("/reset-password", dependencies=[Depends(limit("reset", 10, 300))])
async def reset_password(body: ResetPasswordIn, request: Request):
    await service.reset_password(body.email, body.otp, body.new_password, client_ip(request))
    return {"ok": True}


@router.get("/invite/{token}", dependencies=[Depends(limit("invite", 20, 300))],
            summary="Public: who an invitation is for (shown on the set-password page)")
async def invite_info(token: str):
    return await service.invite_info(token)


@router.post("/accept-invite", dependencies=[Depends(limit("invite", 20, 300))],
             summary="Public: set the first password from an invitation link; activates the account")
async def accept_invite(body: AcceptInviteIn, request: Request):
    return await service.accept_invite(body.token, body.password, client_ip(request))


@router.post("/mfa", summary="Enable / disable OTP multi-factor authentication")
async def toggle_mfa(body: MfaToggleIn, request: Request, p: Principal = Depends(get_principal)):
    await service.set_mfa(p.user_id, body.enable, body.method, body.password, client_ip(request))
    return {"ok": True}
