"""AuditService — the single writer of `audit_logs`.

Append-only and tamper-evident: each entry stores `prev_hash` and `hash` where
hash = sha256(prev_hash + canonical(entry)).  `verify_chain()` recomputes the chain.
Note: the chain lock is per process; run a single API writer or move to a DB-side
sequence when scaling horizontally.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.utils import new_id, utcnow

register_indexes("audit_logs", [
    IndexModel([("seq", ASCENDING)], unique=True),
    IndexModel([("entity_type", ASCENDING), ("entity_id", ASCENDING), ("timestamp", DESCENDING)]),
    IndexModel([("actor_id", ASCENDING), ("timestamp", DESCENDING)]),
    IndexModel([("timestamp", DESCENDING)]),
])

_SENSITIVE = ("password", "password_hash", "token", "secret", "otp", "account_number", "national_id",
              "_enc", "pan", "bank_account")
_lock = asyncio.Lock()


def _redact(value: Any) -> Any:
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            if any(s in k.lower() for s in _SENSITIVE):
                out[k] = "***redacted***" if v not in (None, "") else v
            else:
                out[k] = _redact(v)
        return out
    if isinstance(value, list):
        return [_redact(v) for v in value]
    return value


def _plain(value: Any) -> Any:
    return json.loads(json.dumps(value, default=str)) if value is not None else None


def _canonical(entry: dict) -> str:
    return json.dumps(entry, sort_keys=True, default=str, separators=(",", ":"))


async def audit(action: str, entity_type: str, entity_id: str | None, *, actor_id: str | None = None,
                before: Any = None, after: Any = None, ip: str | None = None, meta: dict | None = None,
                session=None) -> dict:
    async with _lock:
        last = await db.audit_logs.find_one({}, sort=[("seq", DESCENDING)], projection={"seq": 1, "hash": 1})
        seq = (last or {}).get("seq", 0) + 1
        prev_hash = (last or {}).get("hash", "GENESIS")
        now = utcnow()
        entry = {
            "_id": new_id(),
            "seq": seq,
            "actor_id": actor_id,
            "action": action,
            "entity_type": entity_type,
            "entity_id": entity_id,
            # JSON round-trip: stored values are plain strings/numbers so the hash is reproducible
            "before": _plain(_redact(before)),
            "after": _plain(_redact(after)),
            "ip": ip,
            "meta": _plain(meta or {}),
            # Mongo keeps millisecond precision; truncate so the re-computed hash matches
            "timestamp": now.replace(microsecond=(now.microsecond // 1000) * 1000),
            "prev_hash": prev_hash,
        }
        entry["hash"] = hashlib.sha256((prev_hash + _canonical({k: v for k, v in entry.items() if k != "hash"})).encode()).hexdigest()
        await db.audit_logs.insert_one(entry, session=session)
        return entry


async def verify_chain(limit: int | None = None) -> dict:
    prev = "GENESIS"
    checked = 0
    cursor = db.audit_logs.find({}).sort("seq", ASCENDING)
    if limit:
        cursor = cursor.limit(limit)
    async for e in cursor:
        stored = e.pop("hash")
        if e.get("prev_hash") != prev:
            return {"valid": False, "broken_at_seq": e["seq"], "checked": checked}
        # timestamps come back tz-aware; canonical form must match what was hashed at write time
        calc = hashlib.sha256((prev + _canonical(e)).encode()).hexdigest()
        if calc != stored:
            return {"valid": False, "broken_at_seq": e["seq"], "checked": checked}
        prev = stored
        checked += 1
    return {"valid": True, "checked": checked}
