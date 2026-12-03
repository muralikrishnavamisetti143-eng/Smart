"""Module 10 — ESS & Mobile BFF: the only data this module owns.

Collections (artefacts of *using* the system, never domain records):
  app_devices         {device_id (unique), user_id, employee_id, platform, app_version, os_version, device_name,
                       status: active|revoked, last_seen, registered_at, revoked_at, revoked_by, revoke_reason,
                       wipe_requested}
  app_sessions        {user_id, employee_id, device_id, refresh_token_ref (auth refresh-token family), issued_at,
                       expires_at, last_refreshed_at, revoked, revoked_at, revoke_reason}
  push_tokens         {device_id, user_id, provider: fcm|apns, token (unique), status: active|revoked|invalid,
                       last_delivered_at}
  notification_prefs  shared shape {user_id, locale, muted_events} (+ quiet_hours {start, end} added here)
  app_config          {key: "mobile", value: {...}, version}

Device biometrics only unlock the app locally: no biometric field exists anywhere in this module, and request
models ignore unknown fields, so nothing biometric can be stored even if a client sends it.
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Any

from pymongo import ASCENDING, IndexModel, ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.errors import Forbidden
from app.core.security import sha256
from app.core.utils import new_id, utcnow
from app.shared.audit import audit
from app.shared.events import publish

register_indexes("app_devices", [
    IndexModel([("device_id", ASCENDING)], unique=True),
    IndexModel([("user_id", ASCENDING), ("status", ASCENDING)]),
    IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)]),
])
register_indexes("push_tokens", [
    IndexModel([("device_id", ASCENDING)]),
    IndexModel([("token", ASCENDING)], unique=True),
    IndexModel([("user_id", ASCENDING), ("status", ASCENDING)]),
])
register_indexes("app_sessions", [
    IndexModel([("user_id", ASCENDING), ("revoked", ASCENDING)]),
    IndexModel([("device_id", ASCENDING)]),
    IndexModel([("refresh_token_ref", ASCENDING)]),
    IndexModel([("expires_at", ASCENDING)], expireAfterSeconds=30 * 86400),  # keep 30 days of history after expiry
])
register_indexes("app_config", [IndexModel([("key", ASCENDING)], unique=True)])
register_indexes("notification_prefs", [IndexModel([("user_id", ASCENDING)])])

PLATFORMS = ("android", "ios", "web")
CONFIG_KEY = "mobile"
# Placeholders pending HR / IT confirmation (spec open questions: platforms, device cap, mandatory categories).
DEFAULT_CONFIG: dict[str, Any] = {
    "min_version": {"android": "1.0.0", "ios": "1.0.0", "web": "0.0.0"},
    "latest_version": {"android": "1.0.0", "ios": "1.0.0", "web": "0.0.0"},
    "feature_flags": {"offline_punch": True, "selfie_punch": False, "payslip_download": True,
                      "require_unlock_for_payslip": True, "sso": False, "team_views": True},
    "support_contacts": {"email": None, "phone": None, "helpdesk_path": "/tickets"},
    "branding": {},
    "max_active_devices": 5,
    "offline_retention_hours": 72,
    "critical_push_events": ["roster.published", "shift.changed", "fitness_block.raised", "auth.otp"],
    "stale_device_days": 180,
}
_DICT_KEYS = [k for k, v in DEFAULT_CONFIG.items() if isinstance(v, dict)]
_DEVICE_FIELDS = ("device_id", "platform", "app_version", "os_version", "device_name", "status", "last_seen",
                  "registered_at", "last_login_at", "revoked_at", "revoke_reason", "wipe_requested")


# ---- app config ------------------------------------------------------------------------------------
async def get_config() -> dict:
    doc = await db.app_config.find_one({"key": CONFIG_KEY}) or {}
    stored = doc.get("value") or {}
    cfg = {**DEFAULT_CONFIG, **stored}
    for k in _DICT_KEYS:
        cfg[k] = {**DEFAULT_CONFIG[k], **(stored.get(k) or {})}
    cfg["version"] = doc.get("version", 0)
    return cfg


async def update_config(changes: dict, actor_id: str, ip: str | None) -> dict:
    before = await get_config()
    doc = await db.app_config.find_one({"key": CONFIG_KEY}) or {}
    value = dict(doc.get("value") or {})
    for k, v in changes.items():
        value[k] = {**(value.get(k) or {}), **v} if k in _DICT_KEYS and isinstance(v, dict) else v
    await db.app_config.update_one({"key": CONFIG_KEY}, {"$set": {"value": value, "updated_at": utcnow(), "updated_by": actor_id},
                                                         "$inc": {"version": 1}, "$setOnInsert": {"_id": new_id()}}, upsert=True)
    after = await get_config()
    await audit("app.config.update", "app_config", CONFIG_KEY, actor_id=actor_id,
                before={k: before.get(k) for k in changes}, after={k: after.get(k) for k in changes}, ip=ip)
    return after


def parse_version(v: str | None) -> tuple[int, ...]:
    nums = [int(x) for x in re.findall(r"\d+", v or "")[:4]]
    return tuple(nums + [0] * (4 - len(nums)))


def needs_update(cfg: dict, platform: str | None, app_version: str | None) -> bool:
    """Below min_version for the platform -> forced update (hard block on the client)."""
    if not platform or not app_version:
        return False
    minimum = (cfg.get("min_version") or {}).get(platform)
    return bool(minimum) and parse_version(app_version) < parse_version(minimum)


def public_config(cfg: dict, platform: str | None = None, app_version: str | None = None) -> dict:
    latest = (cfg.get("latest_version") or {}).get(platform or "")
    return {
        "min_version": cfg["min_version"], "latest_version": cfg["latest_version"],
        "feature_flags": cfg["feature_flags"], "support_contacts": cfg["support_contacts"], "branding": cfg["branding"],
        "offline_retention_hours": cfg["offline_retention_hours"], "max_active_devices": cfg["max_active_devices"],
        "force_update": needs_update(cfg, platform, app_version),
        "update_available": bool(latest and app_version and parse_version(app_version) < parse_version(latest)),
        "config_version": cfg.get("version", 0),
    }


# ---- devices -----------------------------------------------------------------------------------------
def device_out(d: dict | None) -> dict | None:
    return {k: d.get(k) for k in _DEVICE_FIELDS} if d else None


async def _revoke_device_access(device_id: str, user_id: str | None, reason: str) -> None:
    """Cut every credential tied to the device: auth refresh tokens, app sessions, push tokens."""
    q: dict = {"device_id": device_id}
    if user_id:
        q["user_id"] = user_id
    await db.refresh_tokens.update_many({**q, "revoked": False}, {"$set": {"revoked": True}})
    await db.app_sessions.update_many({**q, "revoked": False}, {"$set": {"revoked": True, "revoked_at": utcnow(),
                                                                          "revoke_reason": reason}})
    await db.push_tokens.update_many({"device_id": device_id, "status": "active"},
                                     {"$set": {"status": "revoked", "updated_at": utcnow()}})


async def bind_device(user: dict, *, device_id: str, platform: str, app_version: str | None, os_version: str | None,
                      device_name: str | None, ip: str | None) -> dict:
    """Register (or re-bind after re-authentication) a device to the user. Only call after a successful login."""
    now = utcnow()
    existing = await db.app_devices.find_one({"device_id": device_id})
    if existing and existing.get("user_id") != user["_id"]:
        # shared handset: the previous user's credentials on it are cut before re-binding
        await _revoke_device_access(device_id, existing.get("user_id"), "rebound")
        await audit("app.device.rebound", "app_device", existing["_id"], actor_id=user["_id"],
                    before={"user_id": existing.get("user_id")}, after={"user_id": user["_id"]}, ip=ip)
    sets = {"user_id": user["_id"], "employee_id": user.get("employee_id"), "platform": platform, "app_version": app_version,
            "os_version": os_version, "device_name": device_name, "status": "active", "last_seen": now,
            "last_login_at": now, "wipe_requested": False, "revoked_at": None, "revoked_by": None, "revoke_reason": None}
    upd = {"$set": sets, "$setOnInsert": {"_id": new_id(), "registered_at": now}}
    try:
        dev = await db.app_devices.find_one_and_update({"device_id": device_id}, upd, upsert=True,
                                                       return_document=ReturnDocument.AFTER)
    except DuplicateKeyError:  # concurrent first registration of the same device
        dev = await db.app_devices.find_one_and_update({"device_id": device_id}, {"$set": sets},
                                                       return_document=ReturnDocument.AFTER)
    if not existing or existing.get("user_id") != user["_id"] or existing.get("status") != "active":
        await audit("app.device.register", "app_device", dev["_id"], actor_id=user["_id"], after=device_out(dev), ip=ip)
        await publish("app.device.registered", {"device_id": device_id, "user_id": user["_id"],
                                                "employee_id": user.get("employee_id"), "platform": platform})
    await enforce_device_limit(user["_id"], keep_device_id=device_id)
    return dev


async def enforce_device_limit(user_id: str, keep_device_id: str) -> list[str]:
    """Limited active devices per user: the least recently seen devices beyond the cap are revoked (no wipe)."""
    cap = int((await get_config()).get("max_active_devices") or 0)
    if cap <= 0:
        return []
    active = await db.app_devices.find({"user_id": user_id, "status": "active"}).sort("last_seen", -1).to_list(None)
    extra = [d for d in active if d["device_id"] != keep_device_id][max(cap - 1, 0):]
    for d in extra:
        await revoke_device(d, actor_id=None, reason="device_limit", wipe=False)
    return [d["device_id"] for d in extra]


async def revoke_device(dev: dict, *, actor_id: str | None, reason: str, wipe: bool, ip: str | None = None) -> dict:
    if dev.get("status") != "revoked":
        await db.app_devices.update_one({"_id": dev["_id"]}, {"$set": {
            "status": "revoked", "revoked_at": utcnow(), "revoked_by": actor_id, "revoke_reason": reason,
            "wipe_requested": wipe}})
    elif wipe and not dev.get("wipe_requested"):
        await db.app_devices.update_one({"_id": dev["_id"]}, {"$set": {"wipe_requested": True}})
    await _revoke_device_access(dev["device_id"], dev.get("user_id"), reason)
    await audit("app.device.revoke", "app_device", dev["_id"], actor_id=actor_id,
                after={"device_id": dev["device_id"], "user_id": dev.get("user_id"), "reason": reason, "wipe": wipe}, ip=ip)
    await publish("app.session.revoked", {"device_id": dev["device_id"], "user_id": dev.get("user_id"), "reason": reason,
                                          "wipe": wipe})
    return await db.app_devices.find_one({"_id": dev["_id"]})


async def revoke_user_devices(user_id: str, *, actor_id: str | None, reason: str, wipe: bool) -> int:
    devs = await db.app_devices.find({"user_id": user_id, "status": "active"}).to_list(None)
    for d in devs:
        await revoke_device(d, actor_id=actor_id, reason=reason, wipe=wipe)
    return len(devs)


async def check_device(device_id: str | None, user_id: str, *, required: bool) -> dict | None:
    """Device binding gate for app actions. A revoked device cannot act (DEVICE_REVOKED)."""
    if not device_id:
        if required:
            raise Forbidden("This action must come from a registered device", code="DEVICE_NOT_REGISTERED")
        return None
    dev = await db.app_devices.find_one({"device_id": device_id})
    if not dev or dev.get("user_id") != user_id:
        raise Forbidden("This device is not registered to you; sign in again", code="DEVICE_NOT_REGISTERED")
    if dev.get("status") != "active":
        raise Forbidden("This device has been revoked", code="DEVICE_REVOKED",
                        details={"wipe": bool(dev.get("wipe_requested"))})
    last = dev.get("last_seen")
    if last is not None and last.tzinfo is None:
        last = last.replace(tzinfo=dt.timezone.utc)
    if not last or utcnow() - last > dt.timedelta(seconds=60):
        await db.app_devices.update_one({"_id": dev["_id"]}, {"$set": {"last_seen": utcnow()}})
    return dev


# ---- sessions ------------------------------------------------------------------------------------------
async def open_session(user: dict, device_id: str, refresh_token: str) -> dict:
    rec = await db.refresh_tokens.find_one({"token_hash": sha256(refresh_token)})
    doc = {"_id": new_id(), "user_id": user["_id"], "employee_id": user.get("employee_id"), "device_id": device_id,
           "refresh_token_ref": (rec or {}).get("family_id"), "issued_at": utcnow(), "last_refreshed_at": None,
           "expires_at": (rec or {}).get("expires_at") or utcnow() + dt.timedelta(days=30), "revoked": False}
    await db.app_sessions.insert_one(doc)
    return doc


async def user_for_refresh(refresh_token: str) -> tuple[dict | None, dict | None]:
    """(refresh-token record, user) — read-only lookup used to tie tokens to a device."""
    rec = await db.refresh_tokens.find_one({"token_hash": sha256(refresh_token)})
    if not rec:
        return None, None
    return rec, await db.users.find_one({"_id": rec["user_id"]})
