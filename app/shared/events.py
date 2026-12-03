"""Domain events with a transactional outbox.

`publish()` writes the event to `outbox` (inside the caller's transaction when a session is
passed) and dispatches it to in-process subscribers.  Consumers must be idempotent; the
`processed_events` collection records (event_id, handler) pairs so a retried event is not
handled twice.  A scheduler job re-dispatches events whose handlers failed.
"""
from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from typing import Any, Awaitable, Callable

from pymongo import ASCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.utils import new_id, utcnow

log = logging.getLogger("hrms.events")

register_indexes("outbox", [IndexModel([("status", ASCENDING), ("created_at", ASCENDING)]),
                            IndexModel([("event", ASCENDING), ("created_at", ASCENDING)])])
register_indexes("processed_events", [IndexModel([("event_id", ASCENDING), ("handler", ASCENDING)], unique=True)])

Handler = Callable[[dict], Awaitable[None]]
_subscribers: dict[str, list[Handler]] = defaultdict(list)


def subscribe(*events: str):
    def deco(fn: Handler) -> Handler:
        for e in events:
            _subscribers[e].append(fn)
        return fn
    return deco


async def publish(event: str, payload: dict[str, Any], *, session=None, dispatch: bool = True) -> str:
    event_id = new_id()
    doc = {"_id": event_id, "event": event, "payload": payload, "status": "pending", "attempts": 0,
           "created_at": utcnow()}
    await db.outbox.insert_one(doc, session=session)
    if dispatch and session is None:
        asyncio.get_running_loop().create_task(_dispatch(doc))
    return event_id


async def _dispatch(doc: dict) -> None:
    handlers = _subscribers.get(doc["event"], []) + _subscribers.get("*", [])
    failed = False
    for h in handlers:
        name = f"{h.__module__}.{h.__qualname__}"
        try:
            await db.processed_events.insert_one({"event_id": doc["_id"], "handler": name, "at": utcnow()})
        except DuplicateKeyError:
            continue
        try:
            await h({"id": doc["_id"], "event": doc["event"], **doc["payload"]})
        except Exception:
            failed = True
            log.exception("Event handler %s failed for %s", name, doc["event"])
            await db.processed_events.delete_one({"event_id": doc["_id"], "handler": name})
    await db.outbox.update_one({"_id": doc["_id"]}, {
        "$set": {"status": "failed" if failed else "delivered", "dispatched_at": utcnow()},
        "$inc": {"attempts": 1}})


async def relay_pending(max_attempts: int = 5) -> int:
    """Scheduler job: dispatch events never delivered (e.g. published inside a transaction) or failed."""
    n = 0
    cursor = db.outbox.find({"status": {"$in": ["pending", "failed"]}, "attempts": {"$lt": max_attempts}}).limit(200)
    async for doc in cursor:
        await _dispatch(doc)
        n += 1
    return n
