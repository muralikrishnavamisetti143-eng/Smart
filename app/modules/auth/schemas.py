from __future__ import annotations

from pydantic import BaseModel, EmailStr, Field


class LoginIn(BaseModel):
    email: str = Field(..., description="Email or username")
    password: str
    device_id: str | None = None
    company_code: str | None = Field(None, max_length=40, description="Only needed when the login exists in several companies")


class TokenOut(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"  # noqa: S105 - OAuth2 token scheme name, not a secret
    expires_in: int
    must_change_password: bool = False


class MfaChallengeOut(BaseModel):
    mfa_required: bool = True
    mfa_token: str
    channel: str


class MfaVerifyIn(BaseModel):
    mfa_token: str
    otp: str = Field(..., min_length=4, max_length=8)


class RefreshIn(BaseModel):
    refresh_token: str


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: str


class ForgotPasswordIn(BaseModel):
    email: EmailStr


class ResetPasswordIn(BaseModel):
    email: EmailStr
    otp: str
    new_password: str


class AcceptInviteIn(BaseModel):
    token: str = Field(..., min_length=10, max_length=200)
    password: str


class MfaToggleIn(BaseModel):
    enable: bool
    method: str = Field("email", pattern="^(email|sms)$")
    password: str
