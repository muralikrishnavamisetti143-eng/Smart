"""Idempotency keys for create / import / punch endpoints.

Clients send `Idempotency-Key`; the first successful response is stored and replayed
for repeats from the same user + route within 24h.
"""
from __future__ import annotations

from datetime import timedelta
from typing import Any

from pymongo import ASCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.utils import utcnow

register_indexes("idempotency_keys", [
    IndexModel([("key", ASCENDING), ("user_id", ASCENDING), ("route", ASCENDING)], unique=True),
    IndexModel([("expires_at", ASCENDING)], expireAfterSeconds=0),
])


async def get_cached(key: str | None, user_id: str, route: str) -> Any | None:
    if not key:
        return None
    doc = await db.idempotency_keys.find_one({"key": key, "user_id": user_id, "route": route})
    return doc["response"] if doc else None


async def store(key: str | None, user_id: str, route: str, response: Any) -> None:
    if not key:
        return
    await db.idempotency_keys.update_one(
        {"key": key, "user_id": user_id, "route": route},
        {"$setOnInsert": {"response": response, "created_at": utcnow(), "expires_at": utcnow() + timedelta(hours=24)}},
        upsert=True)
