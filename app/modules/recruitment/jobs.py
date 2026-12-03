"""Recruitment background jobs: posting auto-close, offer expiry/reminders, onboarding task overdue reminders."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import today_local, utcnow
from app.modules.recruitment.common import email_candidate
from app.shared.notifications import notify


@job("recruitment.close_postings", cron="10 0 * * *")
async def close_expired_postings() -> int:
    res = await db.job_postings.update_many({"status": "published", "closing_at": {"$ne": None, "$lt": today_local().isoformat()}},
                                            {"$set": {"status": "closed", "closed_at": utcnow(), "close_reason": "closing date passed"}})
    return res.modified_count


@job("recruitment.offers", cron="20 0 * * *")
async def offer_expiry_and_reminders() -> dict:
    today = today_local()
    expired = await db.offers.update_many({"status": "sent", "expires_on": {"$lt": today.isoformat()}},
                                          {"$set": {"status": "expired", "expired_at": utcnow()}})
    reminded = 0
    soon = (today + dt.timedelta(days=2)).isoformat()
    async for o in db.offers.find({"status": "sent", "expires_on": {"$gte": today.isoformat(), "$lte": soon},
                                   "reminded_on": {"$ne": today.isoformat()}}):
        cand = await db.candidates.find_one({"_id": o["candidate_id"]}, {"email": 1, "name": 1}) or {}
        await email_candidate(cand.get("email"), f"Reminder: your offer for {o['role']}",
                              f"Dear {cand.get('name')},\nYour offer is valid until {o['expires_on']}. Please respond using your secure link.")
        await db.offers.update_one({"_id": o["_id"]}, {"$set": {"reminded_on": today.isoformat()}})
        reminded += 1
    return {"expired": expired.modified_count, "reminded": reminded}


@job("recruitment.onboarding_overdue", cron="40 1 * * *")
async def overdue_tasks() -> int:
    today = today_local().isoformat()
    n = 0
    async for t in db.onboarding_tasks.find({"status": "open", "due_date": {"$lt": today}}):
        users = [t["owner_user_id"]] if t.get("owner_user_id") else []
        emps = [t["owner_employee_id"]] if t.get("owner_employee_id") else []
        if not users and not emps:
            from app.shared.workflow import users_with_role
            users = await users_with_role("hr_manager")
        n += await notify("onboarding.task.overdue", user_ids=users, employee_ids=emps, channels=("in_app", "email"),
                          title=f"Overdue onboarding task: {t['name']}", body=f"Was due {t['due_date']}",
                          data={"task_id": t["_id"], "onboarding_id": t["onboarding_id"]},
                          dedupe_key=f"obtask-overdue-{t['_id']}-{today}")
    return n
