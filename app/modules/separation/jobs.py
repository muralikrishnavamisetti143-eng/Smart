"""Separation jobs: revoke application access at the approved time; overdue clearance reminders."""
from __future__ import annotations

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import today_local
from app.modules.separation.service import revoke_due_access
from app.shared.notifications import notify


@job("separation.revoke_access", minutes=15)
async def revoke_access_job() -> int:
    return await revoke_due_access()


@job("separation.clearance_overdue", cron="0 9 * * *")
async def clearance_overdue() -> int:
    today = today_local().isoformat()
    n = 0
    async for t in db.separation_clearance_tasks.find({"status": {"$in": ["pending", "in_progress"]}, "due_date": {"$lt": today}}):
        n += await notify("separation.clearance_overdue", user_ids=t.get("owner_user_ids", []), channels=("in_app", "email"),
                          title=f"Overdue exit clearance: {t['department']}", body=f"{t['title']} was due {t['due_date']}",
                          data={"task_id": t["_id"], "separation_id": t["separation_id"]},
                          dedupe_key=f"clearance-overdue-{t['_id']}-{today}")
    return n
