"""Shared-service background jobs."""
from app.core.scheduler import job
from app.shared.events import relay_pending
from app.shared.workflow import escalate_overdue


@job("outbox.relay", minutes=1)
async def _relay():
    return await relay_pending()


@job("workflow.escalation", minutes=15)
async def _escalate():
    return await escalate_overdue()
