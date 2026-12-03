"""ESS housekeeping: expired app sessions, stale devices, dead push tokens."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import utcnow


@job("ess.housekeeping", cron="40 2 * * *")
async def housekeeping() -> dict:
    from app.modules.ess import service as svc
    now = utcnow()
    expired = await db.app_sessions.update_many({"revoked": False, "expires_at": {"$lt": now}},
                                                {"$set": {"revoked": True, "revoked_at": now, "revoke_reason": "expired"}})
    cfg = await svc.get_config()
    cutoff = now - dt.timedelta(days=int(cfg.get("stale_device_days") or 180))
    stale = await db.app_devices.find({"status": "active", "last_seen": {"$lt": cutoff}}).to_list(None)
    for d in stale:  # long-unused install: revoke (no wipe flag needed; it must sign in again anyway)
        await svc.revoke_device(d, actor_id=None, reason="stale", wipe=False)
    # push tokens are technical artefacts, not business records: drop dead ones after 30 days
    pruned = await db.push_tokens.delete_many({"status": {"$in": ["invalid", "revoked"]},
                                               "updated_at": {"$lt": now - dt.timedelta(days=30)}})
    return {"sessions_expired": expired.modified_count, "devices_stale": len(stale), "tokens_pruned": pruned.deleted_count}
