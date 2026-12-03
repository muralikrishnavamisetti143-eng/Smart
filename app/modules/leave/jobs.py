"""Leave background jobs: monthly accrual, year-end carry-forward/lapse, comp-off expiry,
pending-approval reminders and "leave starts tomorrow" notices. All idempotent."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import today_local, utcnow
from app.modules.leave import service as svc
from app.shared import policy
from app.shared.notifications import notify


@job("leave.monthly_accrual", cron="30 0 1 * *")
async def monthly_accrual() -> dict:
    """1st of the month: credit the month just ended (idempotent via accrual_runs + ledger idem keys)."""
    prev = today_local().replace(day=1) - dt.timedelta(days=1)
    return await svc.run_accrual(prev.strftime("%Y-%m"))


@job("leave.year_end", cron="0 1 1 1 *")
async def year_end() -> dict:
    return await svc.run_year_end(today_local().year - 1)


@job("leave.compoff_expiry", cron="10 1 * * *")
async def compoff_expiry() -> int:
    return await svc.expire_comp_offs()


@job("leave.pending_reminders", cron="0 9 * * *")
async def pending_reminders() -> int:
    """Nudge approvers of leave requests pending longer than the configured threshold (once per day)."""
    hours = float((await policy.value("leave.reminders")).get("pending_after_hours", 24))
    cutoff = utcnow() - dt.timedelta(hours=hours)
    today = today_local().isoformat()
    n = 0
    async for inst in db.workflow_instances.find({"key": "leave.approval", "status": "pending", "created_at": {"$lte": cutoff}}):
        if not inst.get("pending_approver_ids"):
            continue
        n += await notify("leave.approval_reminder", user_ids=inst["pending_approver_ids"], channels=("in_app", "email", "push"),
                          title="Leave request awaiting your approval", body=inst.get("summary") or "Leave request",
                          data={"record_id": inst["record_id"], "instance_id": inst["_id"]},
                          dedupe_key=f"leave-remind-{inst['_id']}-{today}")
    return n


@job("leave.starts_tomorrow", cron="0 18 * * *")
async def starts_tomorrow() -> int:
    tomorrow = (today_local() + dt.timedelta(days=1)).isoformat()
    n = 0
    async for r in db.leave_requests.find({"status": "approved", "from_date": tomorrow}):
        emp = await db.employees.find_one({"_id": r["employee_id"]}, {"employment.manager_id": 1})
        ids = [r["employee_id"]] + ([emp["employment"]["manager_id"]] if emp and emp["employment"].get("manager_id") else [])
        n += await notify("leave.starts_tomorrow", employee_ids=ids, channels=("push", "in_app"),
                          title="Leave starts tomorrow", body=f"{r['from_date']} to {r['to_date']}",
                          dedupe_key=f"leave-start-{r['_id']}")
    return n
