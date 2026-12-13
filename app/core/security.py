"""Password hashing, JWT, field encryption, masking and HMAC-signed tokens."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from datetime import timedelta

import bcrypt
import jwt
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings
from app.core.errors import Unauthorized, ValidationFailed
from app.core.tenant_context import current_company_id
from app.core.utils import new_id, utcnow

# ---- passwords --------------------------------------------------------------

def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, hashed: str | None) -> bool:
    if not hashed:
        return False
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except ValueError:
        return False


def validate_password_policy(password: str) -> None:
    problems = []
    if len(password) < settings.PASSWORD_MIN_LENGTH:
        problems.append(f"at least {settings.PASSWORD_MIN_LENGTH} characters")
    if not re.search(r"[A-Z]", password):
        problems.append("an uppercase letter")
    if not re.search(r"[a-z]", password):
        problems.append("a lowercase letter")
    if not re.search(r"\d", password):
        problems.append("a digit")
    if not re.search(r"[^A-Za-z0-9]", password):
        problems.append("a special character")
    if problems:
        raise ValidationFailed("Password must contain " + ", ".join(problems), code="weak_password")


# ---- JWT access tokens ------------------------------------------------------

def create_access_token(user_id: str, *, extra: dict | None = None) -> tuple[str, int]:
    expires_in = settings.ACCESS_TOKEN_MINUTES * 60
    now = utcnow()
    payload = {
        "sub": user_id,
        "type": "access",
        "jti": new_id(),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=expires_in)).timestamp()),
        **(extra or {}),
    }
    if tid := current_company_id():
        payload["tid"] = tid   # the company this session belongs to
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM), expires_in


def decode_access_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise Unauthorized("Access token expired", code="token_expired") from exc
    except jwt.PyJWTError as exc:
        raise Unauthorized("Invalid access token", code="token_invalid") from exc
    if payload.get("type") != "access":
        raise Unauthorized("Invalid token type", code="token_invalid")
    return payload


# ---- opaque tokens (refresh, reset, OTP) -----------------------------------

def random_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def random_otp(digits: int = 6) -> str:
    return "".join(secrets.choice("0123456789") for _ in range(digits))


# ---- field encryption -------------------------------------------------------
_fernet = Fernet(settings.FIELD_ENCRYPTION_KEY.encode())


def encrypt(value: str | None) -> str | None:
    if value in (None, ""):
        return value
    return _fernet.encrypt(value.encode()).decode()


def decrypt(value: str | None) -> str | None:
    if value in (None, ""):
        return value
    try:
        return _fernet.decrypt(value.encode()).decode()
    except InvalidToken:
        return None


def mask(value: str | None, visible: int = 4) -> str | None:
    if not value:
        return value
    return "X" * max(len(value) - visible, 0) + value[-visible:]


# ---- HMAC-signed short-lived tokens (file URLs etc.) ------------------------

def sign_payload(data: dict, ttl_seconds: int) -> str:
    body = dict(data, exp=int(time.time()) + ttl_seconds)
    if tid := current_company_id():
        body["t"] = tid   # links open in the company that issued them
    raw = base64.urlsafe_b64encode(json.dumps(body, separators=(",", ":")).encode()).decode().rstrip("=")
    sig = hmac.new(settings.SIGNING_SECRET.encode(), raw.encode(), hashlib.sha256).hexdigest()
    return f"{raw}.{sig}"


def peek_signed(token: str) -> dict | None:
    """Payload of an authentic token even if expired (used only to find its company); None when forged."""
    try:
        raw, sig = token.rsplit(".", 1)
        expected = hmac.new(settings.SIGNING_SECRET.encode(), raw.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        return json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
    except (ValueError, TypeError):
        return None


def verify_signed(token: str) -> dict:
    try:
        raw, sig = token.rsplit(".", 1)
    except ValueError as exc:
        raise Unauthorized("Malformed signed token") from exc
    expected = hmac.new(settings.SIGNING_SECRET.encode(), raw.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        raise Unauthorized("Bad signature")
    data = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
    if data.get("exp", 0) < time.time():
        raise Unauthorized("Signed link expired", code="link_expired")
    return data
