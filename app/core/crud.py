"""Small helpers shared by routers: fetch-or-404, uniqueness, optimistic-concurrency updates."""
from __future__ import annotations

from typing import Any

from app.core.errors import Conflict, NotFound
from app.core.utils import utcnow


async def get_or_404(collection, _id: str, what: str = "Record", filt: dict | None = None) -> dict:
    doc = await collection.find_one({"_id": _id, **(filt or {})})
    if not doc:
        raise NotFound(f"{what} not found", code="NOT_FOUND")
    return doc


async def ensure_unique(collection, filt: dict, message: str, exclude_id: str | None = None,
                        code: str = "DUPLICATE_CODE") -> None:
    q = dict(filt)
    if exclude_id:
        q["_id"] = {"$ne": exclude_id}
    if await collection.find_one(q, {"_id": 1}):
        raise Conflict(message, code=code)


def stamp_new(doc: dict, user_id: str | None) -> dict:
    now = utcnow()
    doc.setdefault("created_at", now)
    doc.setdefault("created_by", user_id)
    doc["updated_at"] = now
    doc["updated_by"] = user_id
    doc.setdefault("version", 1)
    return doc


async def update_versioned(collection, _id: str, changes: dict[str, Any], user_id: str | None,
                           expected_version: int | None = None, session=None) -> dict:
    """Apply $set changes with optimistic concurrency on `version`."""
    filt: dict[str, Any] = {"_id": _id}
    if expected_version is not None:
        filt["version"] = expected_version
    changes = {**changes, "updated_at": utcnow(), "updated_by": user_id}
    res = await collection.find_one_and_update(filt, {"$set": changes, "$inc": {"version": 1}},
                                               return_document=True, session=session)
    if res is None:
        if await collection.find_one({"_id": _id}, {"_id": 1}):
            raise Conflict("Record was modified by someone else; reload and retry", code="VERSION_CONFLICT")
        raise NotFound("Record not found", code="NOT_FOUND")
    return res
