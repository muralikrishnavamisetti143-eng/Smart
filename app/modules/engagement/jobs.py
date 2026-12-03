"""Engagement jobs: daily birthday notifications and scheduled announcement publishing."""
from __future__ import annotations

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import utcnow
from app.modules.engagement.service import run_birthdays
from app.shared.events import publish


@job("engagement.birthdays", cron="0 8 * * *")
async def birthdays() -> dict:
    # Scheduler runs in ORG_TIMEZONE; run_birthdays resolves "today" in the configured birthday timezone.
    return await run_birthdays()


@job("engagement.scheduled_announcements", minutes=5)
async def scheduled_announcements() -> int:
    from app.modules.engagement.router import deliver
    n = 0
    async for a in db.announcements.find({"status": "scheduled", "publish_at": {"$lte": utcnow()}}):
        res = await db.announcements.update_one({"_id": a["_id"], "status": "scheduled"},
                                                {"$set": {"status": "published", "published_at": utcnow()}})
        if res.modified_count:
            await deliver(a)
            await publish("announcement.published", {"announcement_id": a["_id"], "audience": a.get("audience")})
            n += 1
    return n
