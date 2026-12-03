from pymongo import ReturnDocument

from app.core.database import db


async def next_seq(name: str, session=None) -> int:
    doc = await db.counters.find_one_and_update(
        {"_id": name}, {"$inc": {"seq": 1}}, upsert=True, return_document=ReturnDocument.AFTER, session=session)
    return doc["seq"]


async def next_code(name: str, prefix: str, width: int = 5, session=None) -> str:
    return f"{prefix}{str(await next_seq(name, session=session)).zfill(width)}"
