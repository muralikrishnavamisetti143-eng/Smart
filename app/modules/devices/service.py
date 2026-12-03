"""Module 4 — Attendance Devices & Kiosks: domain logic (the "capture layer").

Answers "how did the punch get in, from which device?".  Devices authenticate with their own
token (header ``X-Device-Token``) and only ever get capture rights.  Employees are identified at a
shared device by employee code + PIN, a short-lived single-use QR token, or an access card.
NO biometric data (fingerprint / face / any template) is captured or stored on any channel.

Ingestion pipeline (order-independent, idempotent):
  1 authenticate device -> 2 idempotency on ``client_punch_id`` -> 3 resolve employee (never guessed;
  unresolved -> quarantined) -> 4 de-dup via ``dedup_key`` -> 5 clock-skew check -> 6 persist the
  immutable capture log, forward clean captures to ``attendance.service.record_punch`` and emit events.

``capture_logs`` are insert-only for every capture field.  Two write-once sub-documents are added
afterwards: ``attendance`` (outcome of the hand-off to Module 3) and ``resolution`` (quarantine review).
"""
from __future__ import annotations

import datetime as dt
import logging
import math

from fastapi import Header, Request
from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.deps import client_ip
from app.core.errors import AppError, BusinessRuleError, Forbidden, Unauthorized
from app.core.ratelimit import check as rate_check
from app.core.security import hash_password, random_token, sha256, sign_payload, verify_password, verify_signed
from app.core.utils import new_id, org_tz, today_local, utcnow
from app.modules.core_hr.service import full_name
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish, subscribe

log = logging.getLogger("hrms.devices")

# ---- indexes ------------------------------------------------------------------------------
register_indexes("devices", [
    IndexModel([("facility_id", ASCENDING), ("status", ASCENDING)]),
    IndexModel([("token_hash", ASCENDING)], unique=True, partialFilterExpression={"token_hash": {"$type": "string"}}),
    IndexModel([("previous_token_hashes", ASCENDING)]),
    IndexModel([("employee_id", ASCENDING)]),
])
register_indexes("kiosks", [IndexModel([("device_id", ASCENDING)], unique=True)])
register_indexes("channel_enrollments", [
    IndexModel([("employee_id", ASCENDING), ("channel", ASCENDING)], unique=True,
               partialFilterExpression={"status": "active"}),
    IndexModel([("qr_token_hash", ASCENDING)], partialFilterExpression={"qr_token_hash": {"$type": "string"}}),
])
register_indexes("access_cards", [IndexModel([("card_uid", ASCENDING)], unique=True),
                                  IndexModel([("employee_id", ASCENDING)])])
register_indexes("capture_logs", [
    IndexModel([("client_punch_id", ASCENDING)], unique=True),
    IndexModel([("dedup_key", ASCENDING)]),
    IndexModel([("device_id", ASCENDING), ("server_time", DESCENDING)]),
    IndexModel([("status", ASCENDING), ("facility_id", ASCENDING)]),
    IndexModel([("attendance.outcome", ASCENDING)]),
])
register_indexes("device_sync_status", [IndexModel([("device_id", ASCENDING)], unique=True),
                                        IndexModel([("last_heartbeat", ASCENDING)])])
register_indexes("device_health_log", [IndexModel([("device_id", ASCENDING), ("at", DESCENDING)])])

# Placeholders pending IT/HR confirmation (spec Section "Confirm"); overridable via /admin/policies.
policy.DEFAULTS.setdefault("devices.config", {
    "offline_after_minutes": 10,          # missed heartbeats -> offline
    "escalate_before_shift_minutes": 60,  # kiosk offline within N min of a rostered shift start -> escalate
    "stale_sync_minutes": 30, "stale_pending_count": 200,
    "skew_threshold_seconds": 300,        # device clock vs server clock
    "dedup_window_seconds": 60,           # dedup_key time bucket
    "pin_min_length": 4, "pin_max_length": 6,
    "pin_max_failures": 5, "pin_lockout_minutes": 15,
    "qr_ttl_seconds": 60, "identify_ref_ttl_seconds": 120,
    "identify_rate_per_minute": 30,       # per device
    "token_rotation_days": 180, "token_rotation_lead_days": 14,
    "max_batch": 500, "min_app_version": None,
    "enrol_on_activation": False,         # auto-create a QR enrolment on employee.activated
})

DEVICE_TYPES = ("kiosk", "reader", "app")
IDENT_METHODS = ("pin", "qr", "card")
ENROL_CHANNELS = ("kiosk_pin", "qr")
ACTIVE_STATES = ("probation", "confirmed", "on_notice")


async def cfg(facility_id: str | None = None) -> dict:
    return await policy.value("devices.config", facility_id=facility_id)


def _aware(ts: dt.datetime) -> dt.datetime:
    """Naive device times are interpreted in the organisation timezone (Confirm with vendor)."""
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=org_tz())
    return ts.astimezone(dt.timezone.utc)


def normalize_uid(uid: str) -> str:
    return "".join(uid.split()).upper().replace(":", "").replace("-", "")


def mask_uid(uid: str | None) -> str | None:
    if not uid:
        return uid
    return "*" * max(len(uid) - 4, 0) + uid[-4:]


# ---- device tokens ------------------------------------------------------------------------

def new_device_token() -> str:
    return "dev_" + random_token(32)


async def issue_token(device: dict, actor_id: str | None, ip: str | None) -> str:
    """Issue / rotate: the plaintext token is returned once; only its sha256 is stored."""
    token = new_device_token()
    prev = [h for h in ([device.get("token_hash")] + (device.get("previous_token_hashes") or [])) if h][:20]
    await db.devices.update_one({"_id": device["_id"]}, {"$set": {
        "token_hash": sha256(token), "token_ref": token[-4:], "token_status": "active", "token_issued_at": utcnow(),
        "previous_token_hashes": prev, "updated_at": utcnow(), "updated_by": actor_id}})
    await audit("device.token.issued" if not device.get("token_hash") else "device.token.rotated", "device", device["_id"],
                actor_id=actor_id, after={"token_ref": token[-4:]}, ip=ip)
    return token


async def device_auth(request: Request, x_device_token: str | None = Header(None, alias="X-Device-Token")) -> dict:
    """Dependency for device-authenticated routes. Devices are not users: grants only ``capture.submit``."""
    ip = client_ip(request)
    if not x_device_token:
        raise Unauthorized("Device token required", code="DEVICE_UNREGISTERED")
    h = sha256(x_device_token)
    dev = await db.devices.find_one({"token_hash": h})
    if not dev:
        old = await db.devices.find_one({"previous_token_hashes": h}, {"_id": 1})
        if old:
            await audit("device.auth.rejected", "device", old["_id"], after={"reason": "rotated_token"}, ip=ip)
            raise Forbidden("Device token has been rotated", code="DEVICE_REVOKED")
        rate_check(f"devauth-fail:{ip}", 30, 60)
        raise Unauthorized("Unknown device", code="DEVICE_UNREGISTERED")
    if dev.get("status") == "decommissioned" or dev.get("token_status") != "active":
        await audit("device.auth.rejected", "device", dev["_id"], after={"reason": dev.get("status")}, ip=ip)
        raise Forbidden("Device has been revoked", code="DEVICE_REVOKED")
    kiosk = await db.kiosks.find_one({"device_id": dev["_id"]}) if dev["type"] == "kiosk" else None
    ctx = {"device": dev, "kiosk": kiosk, "scopes": ["capture.submit"], "ip": ip}
    request.state.device = ctx
    return ctx


def require_assigned(device: dict) -> None:
    if not device.get("facility_id"):
        raise BusinessRuleError("Device is not assigned to a facility", code="DEVICE_UNASSIGNED")


def allowed_methods(device: dict, kiosk: dict | None) -> list[str]:
    if device["type"] == "reader":
        return ["card"]
    if device["type"] == "kiosk":
        return list((kiosk or {}).get("identification_methods") or ["pin", "qr", "card"])
    return []


# ---- sync / health status -------------------------------------------------------------------

async def touch_status(device: dict, *, heartbeat: bool = False, sync: dict | None = None, extra: dict | None = None) -> None:
    now = utcnow()
    st = await db.device_sync_status.find_one({"device_id": device["_id"]}) or {}
    sets: dict = {"last_seen": now, "online": True, "facility_id": device.get("facility_id"), **(extra or {})}
    if heartbeat:
        sets["last_heartbeat"] = now
    if sync is not None:
        sets["last_sync"] = now
        sets["last_batch"] = sync
    await db.device_sync_status.update_one({"device_id": device["_id"]},
                                           {"$set": sets, "$setOnInsert": {"_id": new_id(), "created_at": now}}, upsert=True)
    if st and st.get("online") is False:
        await db.device_sync_status.update_one({"device_id": device["_id"]}, {"$set": {"offline_since": None}})
        await db.device_health_log.insert_one({"_id": new_id(), "device_id": device["_id"], "kind": "online", "at": now,
                                               "offline_since": st.get("offline_since")})
        await publish("device.online", {"device_id": device["_id"], "facility_id": device.get("facility_id"),
                                        "offline_since": st.get("offline_since")})


def last_seen(st: dict | None) -> dt.datetime | None:
    vals = [v for v in ((st or {}).get("last_heartbeat"), (st or {}).get("last_sync"), (st or {}).get("last_seen")) if v]
    return max(vals) if vals else None


# ---- identification ---------------------------------------------------------------------------

class IdentifyFailed(BusinessRuleError):
    status_code = 422
    code = "IDENTIFY_FAILED"


async def _pin_identify(code: str | None, pin: str | None, *, live: bool, c: dict) -> dict | None:
    if not code or not pin:
        return None
    emp = await db.employees.find_one({"employee_code": code.strip()})
    if not emp:
        return None
    enr = await db.channel_enrollments.find_one({"employee_id": emp["_id"], "channel": "kiosk_pin", "status": "active"})
    if not enr:
        return None
    now = utcnow()
    if live and enr.get("locked_until") and enr["locked_until"] > now:
        raise IdentifyFailed("PIN locked after repeated failures; try later or contact HR",
                             details={"locked": True, "locked_until": enr["locked_until"].isoformat()})
    if verify_password(pin, enr.get("pin_hash")):
        if enr.get("failed_attempts"):
            await db.channel_enrollments.update_one({"_id": enr["_id"]}, {"$set": {"failed_attempts": 0, "locked_until": None}})
        return emp
    if live:  # offline replays do not count towards lockout
        res = await db.channel_enrollments.find_one_and_update({"_id": enr["_id"]}, {"$inc": {"failed_attempts": 1}},
                                                               return_document=True)
        if res["failed_attempts"] >= int(c["pin_max_failures"]):
            until = now + dt.timedelta(minutes=int(c["pin_lockout_minutes"]))
            await db.channel_enrollments.update_one({"_id": enr["_id"]}, {"$set": {"locked_until": until, "failed_attempts": 0}})
            await audit("channel.pin.locked", "employee", emp["_id"], after={"locked_until": until})
    return None


async def _qr_identify(token: str | None, *, at: dt.datetime) -> dict | None:
    if not token:
        return None
    enr = await db.channel_enrollments.find_one_and_update(  # single use: consumed atomically
        {"qr_token_hash": sha256(token), "channel": "qr", "status": "active", "qr_expires_at": {"$gte": at}},
        {"$set": {"qr_token_hash": None, "qr_used_at": utcnow()}})
    if not enr:
        return None
    return await db.employees.find_one({"_id": enr["employee_id"]})


async def resolve_identity(device: dict, kiosk: dict | None, ident: dict, *, live: bool,
                           at: dt.datetime | None = None) -> tuple[dict | None, str | None, dict]:
    """Return (employee, failure_code, info). Never guesses: any ambiguity -> (None, code).

    Live kiosk PIN/QR failures raise IDENTIFY_FAILED (no capture is created); card failures and
    offline (batch) failures return a code so the capture is quarantined."""
    c = await cfg(device.get("facility_id"))
    method = ident.get("method")
    info: dict = {"method": method}
    if method == "ref":
        if not live:
            return None, "IDENTIFY_FAILED", info
        try:
            data = verify_signed(ident.get("ref") or "")
        except AppError:
            raise IdentifyFailed("Identification has expired; identify again") from None
        if data.get("kind") != "kiosk_ident" or data.get("device_id") != device["_id"]:
            raise IdentifyFailed("Identification is not valid for this device")
        info["method"] = data.get("method", "pin")
        return await db.employees.find_one({"_id": data["employee_id"]}), None, info
    if method not in allowed_methods(device, kiosk):
        if live:
            raise Forbidden(f"Identification method '{method}' is not enabled on this device", code="FORBIDDEN")
        return None, "IDENTIFY_FAILED", info
    if method == "card":
        uid = normalize_uid(ident.get("card_uid") or "")
        info["card_uid"] = uid
        card = await db.access_cards.find_one({"card_uid": uid}) if uid else None
        if not card or card.get("status") != "active":
            return None, "UNMAPPED_CARD", info
        emp = await db.employees.find_one({"_id": card["employee_id"]})
        return (emp, None, info) if emp else (None, "UNMAPPED_CARD", info)
    if method == "pin":
        info["employee_code"] = ident.get("employee_code")
        emp = await _pin_identify(ident.get("employee_code"), ident.get("pin"), live=live, c=c)
    elif method == "qr":
        emp = await _qr_identify(ident.get("qr_token"), at=at or utcnow())
    else:
        emp = None
    if emp is None:
        if live:
            raise IdentifyFailed("Could not identify you. Check your code / PIN or QR")
        return None, "IDENTIFY_FAILED", info
    return emp, None, info


async def display_info(emp: dict, kiosk: dict | None) -> dict:
    """Minimal confirmation info for the kiosk screen — nothing sensitive."""
    today = today_local().isoformat()
    a = await db.roster_assignments.find_one({"employee_id": emp["_id"], "date": today, "status": "assigned"})
    shift = None
    if a:
        shift = {"date": a["date"], "type": a.get("type"), "shift_code": a.get("shift_code"),
                 "start_at": a.get("start_at"), "end_at": a.get("end_at")}
    show_photo = (kiosk or {}).get("display_photo", True)
    return {"name": full_name(emp), "employee_code": emp.get("employee_code"),
            "photo_file_id": (emp.get("identity") or {}).get("photo_file_id") if show_photo else None,
            "today_shift": shift}


async def identify_ref(device: dict, emp: dict, method: str) -> tuple[str, int]:
    ttl = int((await cfg(device.get("facility_id")))["identify_ref_ttl_seconds"])
    return sign_payload({"kind": "kiosk_ident", "device_id": device["_id"], "employee_id": emp["_id"], "method": method}, ttl), ttl


async def identify_rate_limit(device: dict) -> None:
    c = await cfg(device.get("facility_id"))
    rate_check(f"kiosk-identify:{device['_id']}", int(c["identify_rate_per_minute"]), 60)


# ---- ingestion ------------------------------------------------------------------------------

def dedup_key(employee_id: str, direction: str, ts: dt.datetime, window_s: int) -> str:
    bucket = math.floor(ts.timestamp() / max(1, window_s))
    return f"{employee_id}:{direction}:{bucket}"


def capture_result(cap: dict, *, replay: bool = False) -> dict:
    att = cap.get("attendance") or {}
    return {"client_punch_id": cap["client_punch_id"], "capture_id": cap["_id"], "status": cap["status"],
            "employee_id": cap.get("employee_id"), "reason": cap.get("reason"), "flags": cap.get("flags", []),
            "duplicate_of": cap.get("duplicate_of"),
            "forwarded_to_attendance": att.get("outcome") in ("recorded", "duplicate"),
            "attendance": {k: v for k, v in att.items() if k != "at"} or None, "replayed": replay}


async def ingest_capture(ctx: dict, item: dict, *, live: bool, skew_seconds: float | None = None,
                         batch_id: str | None = None) -> dict:
    device, kiosk, ip = ctx["device"], ctx.get("kiosk"), ctx.get("ip")
    require_assigned(device)
    cpid = item["client_punch_id"]
    existing = await db.capture_logs.find_one({"client_punch_id": cpid})
    if existing:  # idempotent replay: same result, nothing re-processed
        if existing["device_id"] != device["_id"]:
            return {"client_punch_id": cpid, "status": "rejected", "code": "CLIENT_PUNCH_ID_CONFLICT",
                    "message": "client_punch_id already used by another device"}
        return capture_result(existing, replay=True)

    c = await cfg(device.get("facility_id"))
    now = utcnow()
    device_time = _aware(item["device_time"])
    ident = item.get("identify") or {}
    emp, reason, info = await resolve_identity(device, kiosk, ident, live=live, at=device_time)
    method = info.get("method")
    channel = "card" if method == "card" else ("kiosk" if device["type"] in ("kiosk", "reader") else "app")
    status, flags = "ingested", []
    if emp is None:
        status = "quarantined"
    dkey, dup = None, None
    if emp is not None:
        dkey = dedup_key(emp["_id"], item["direction"], device_time, int(c["dedup_window_seconds"]))
        dup = await db.capture_logs.find_one({"dedup_key": dkey, "status": "ingested"}, {"_id": 1})
        if dup:
            status = "duplicate"
    thr = float(c["skew_threshold_seconds"])
    if (skew_seconds is not None and abs(skew_seconds) > thr) or (device_time - now).total_seconds() > thr:
        flags.append("CLOCK_SKEW")
        if status == "ingested":  # flagged for review instead of feeding a wrong time to attendance
            status, reason = "quarantined", "CLOCK_SKEW"

    doc = {"_id": new_id(), "client_punch_id": cpid, "device_id": device["_id"], "channel": channel,
           "identify_method": method, "employee_id": emp["_id"] if emp else None,
           "attempted_employee_code": info.get("employee_code") if emp is None else None,
           "card_uid": info.get("card_uid"), "direction": item["direction"], "device_time": device_time,
           "server_time": now, "skew_seconds": skew_seconds, "flags": flags, "location": None,
           "facility_id": device.get("facility_id"), "department_id": device.get("department_id"),
           "entry_point": device.get("entry_point"), "dedup_key": dkey, "status": status, "reason": reason,
           "duplicate_of": dup["_id"] if dup else None, "batch_id": batch_id, "attendance": None, "resolution": None}
    doc["capture_id"] = doc["_id"]
    try:
        await db.capture_logs.insert_one(doc)
    except DuplicateKeyError:  # concurrent replay of the same client_punch_id
        return capture_result(await db.capture_logs.find_one({"client_punch_id": cpid}), replay=True)

    if status == "ingested":
        await forward_capture(doc, emp, device, ip=ip)
        doc = await db.capture_logs.find_one({"_id": doc["_id"]})
        await publish("capture.ingested", {"capture_id": doc["_id"], "employee_id": doc["employee_id"], "device_id": device["_id"],
                                           "channel": channel, "direction": doc["direction"], "device_time": device_time.isoformat(),
                                           "attendance": {k: v for k, v in (doc.get("attendance") or {}).items() if k != "at"}})
    elif status == "quarantined":
        await publish("capture.quarantined", {"capture_id": doc["_id"], "device_id": device["_id"],
                                              "facility_id": device.get("facility_id"), "reason": reason})
    else:
        await publish("capture.duplicate", {"capture_id": doc["_id"], "duplicate_of": doc["duplicate_of"], "device_id": device["_id"]})
    return capture_result(doc)


async def forward_capture(cap: dict, emp: dict, device: dict | None, *, timestamp: dt.datetime | None = None,
                          ip: str | None = None) -> dict:
    """Hand a clean capture to Attendance (single validation entry point) and keep the outcome."""
    from app.modules.attendance.service import GeoFix, PunchRejected, record_punch
    device = device or await db.devices.find_one({"_id": cap["device_id"]}) or {}
    fences = device.get("geo_fence_ids") or None
    try:
        ev = await record_punch(emp, direction=cap["direction"], source="card" if cap["channel"] == "card" else "kiosk",
                                timestamp=timestamp or cap["device_time"], geo=GeoFix(),
                                client_punch_id=cap["client_punch_id"], device_id=cap["device_id"],
                                capture_id=cap["_id"], fence_override_ids=fences, ip=ip)
        outcome = {"outcome": "duplicate" if ev.get("duplicate") else "recorded", "event_id": ev["_id"],
                   "validation": ev.get("validation"), "flags": ev.get("flags", []), "work_date": ev.get("work_date")}
    except PunchRejected as exc:
        outcome = {"outcome": "rejected", "code": exc.code, "message": exc.message}
    except Exception as exc:
        log.exception("forward to attendance failed for capture %s", cap["_id"])
        outcome = {"outcome": "pending_retry", "error": str(exc)[:200], "attempts": (cap.get("attendance") or {}).get("attempts", 0) + 1}
    outcome["at"] = utcnow()
    await db.capture_logs.update_one({"_id": cap["_id"]}, {"$set": {"attendance": outcome}})
    return outcome


async def record_sync(ctx: dict, results: list[dict], *, pending_count: int | None, batch_id: str) -> dict:
    counts = {s: sum(1 for r in results if r["status"] == s) for s in ("ingested", "duplicate", "quarantined", "rejected")}
    counts["received"] = len(results)
    counts["replayed"] = sum(1 for r in results if r.get("replayed"))
    device = ctx["device"]
    await touch_status(device, sync={**counts, "batch_id": batch_id, "at": utcnow()},
                       extra={"pending_count": pending_count} if pending_count is not None else None)
    await db.device_health_log.insert_one({"_id": new_id(), "device_id": device["_id"], "kind": "sync", "at": utcnow(),
                                           "batch_id": batch_id, **counts})
    await audit("device.sync", "device", device["_id"], after={"batch_id": batch_id, **counts}, ip=ctx.get("ip"))
    await publish("device.synced", {"device_id": device["_id"], "batch_id": batch_id, **counts})
    return counts


# ---- quarantine resolution --------------------------------------------------------------------

async def resolve_quarantine(cap: dict, *, action: str, employee: dict | None, corrected_time: dt.datetime | None,
                             notes: str, actor_id: str, ip: str | None) -> dict:
    resolution = {"status": "dismissed" if action == "dismiss" else "resolved", "action": action,
                  "employee_id": employee["_id"] if employee else None, "corrected_time": corrected_time,
                  "notes": notes, "by": actor_id, "at": utcnow()}
    claimed = await db.capture_logs.find_one_and_update({"_id": cap["_id"], "status": "quarantined", "resolution": None},
                                                        {"$set": {"resolution": resolution}}, return_document=True)
    if not claimed:
        raise BusinessRuleError("Capture is not awaiting resolution", code="ALREADY_RESOLVED")
    outcome = None
    if action == "assign" and employee:
        outcome = await forward_capture({**claimed, "employee_id": employee["_id"]}, employee, None,
                                        timestamp=_aware(corrected_time) if corrected_time else None, ip=ip)
    await audit(f"capture.quarantine.{action}", "capture_log", cap["_id"], actor_id=actor_id,
                before={"status": "quarantined", "reason": cap.get("reason")},
                after={**resolution, "attendance": outcome}, ip=ip)
    await publish("capture.resolved", {"capture_id": cap["_id"], "action": action,
                                       "employee_id": resolution["employee_id"]})
    return await db.capture_logs.find_one({"_id": cap["_id"]})


# ---- enrolment helpers ----------------------------------------------------------------------------

async def validate_pin(pin: str, facility_id: str | None) -> None:
    c = await cfg(facility_id)
    lo, hi = int(c["pin_min_length"]), int(c["pin_max_length"])
    if not pin.isdigit() or not lo <= len(pin) <= hi:
        raise BusinessRuleError(f"PIN must be {lo}-{hi} digits", code="VALIDATION_ERROR")
    if len(set(pin)) == 1 or pin in "0123456789" or pin in "9876543210":
        raise BusinessRuleError("PIN is too easy to guess", code="VALIDATION_ERROR")


def hash_pin(pin: str) -> str:
    return hash_password(pin)


async def issue_qr_token(enrollment: dict, facility_id: str | None) -> tuple[str, dt.datetime]:
    """Short-lived, single-use, rotating: issuing a new token invalidates the previous one."""
    ttl = int((await cfg(facility_id))["qr_ttl_seconds"])
    token = "qr_" + random_token(18)
    exp = utcnow() + dt.timedelta(seconds=ttl)
    await db.channel_enrollments.update_one({"_id": enrollment["_id"]}, {"$set": {"qr_token_hash": sha256(token), "qr_expires_at": exp}})
    return token, exp


async def deenrol_employee(employee_id: str, reason: str, actor_id: str | None = None) -> dict:
    now = utcnow()
    r1 = await db.channel_enrollments.update_many({"employee_id": employee_id, "status": "active"},
                                                  {"$set": {"status": "revoked", "revoked_at": now, "revoked_reason": reason,
                                                            "qr_token_hash": None, "pin_hash": None}})
    r2 = await db.access_cards.update_many({"employee_id": employee_id, "status": "active"},
                                           {"$set": {"status": "revoked", "revoked_at": now, "revoked_reason": reason}})
    res = {"enrollments_revoked": r1.modified_count, "cards_revoked": r2.modified_count}
    if r1.modified_count or r2.modified_count:
        await audit("channel.deenrol", "employee", employee_id, actor_id=actor_id, after={"reason": reason, **res})
    return res


# ---- Core HR event consumers (idempotent) ------------------------------------------------------------

@subscribe("employee.separated", "employee.suspended")
async def _on_employee_exit(evt: dict) -> None:
    await deenrol_employee(evt["employee_id"], evt["event"])


@subscribe("employee.activated")
async def _on_employee_activated(evt: dict) -> None:
    emp = await db.employees.find_one({"_id": evt["employee_id"]})
    if not emp:
        return
    c = await cfg((emp.get("employment") or {}).get("facility_id"))
    if not c.get("enrol_on_activation"):
        return
    if await db.channel_enrollments.find_one({"employee_id": emp["_id"], "channel": "qr", "status": "active"}):
        return
    try:
        await db.channel_enrollments.insert_one({"_id": new_id(), "employee_id": emp["_id"], "channel": "qr", "status": "active",
                                                 "facility_id": (emp.get("employment") or {}).get("facility_id"),
                                                 "auto": True, "created_at": utcnow()})
        await audit("channel.enrol", "employee", emp["_id"], after={"channel": "qr", "auto": True})
    except DuplicateKeyError:
        pass
