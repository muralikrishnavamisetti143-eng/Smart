"""Performance background jobs: probation overdue escalation + safety scan, training expiry, KPI refresh, reminders."""
from __future__ import annotations

from app.core.database import db
from app.core.scheduler import job
from app.modules.performance import goals, probation, training
from app.shared.notifications import notify


@job("performance.probation_overdue", cron="45 1 * * *")
async def probation_overdue() -> dict:
    created = await probation.scan_due()
    escalated = await probation.escalate_overdue()
    return {"created": created, "escalated": escalated}


@job("performance.training_expiry", cron="20 2 * * *")
async def training_expiry() -> dict:
    return await training.expiry_scan()


@job("performance.kpi_refresh", cron="40 2 * * *")
async def kpi_refresh() -> int:
    return await goals.refresh_kpis()


@job("performance.reminders", cron="0 9 * * *")
async def reminders() -> int:
    """Pending self-assessments, manager reviews and 360 non-responders in open cycles."""
    n = 0
    open_ids = [c["_id"] for c in await db.appraisal_cycles.find({"status": "open"}, {"_id": 1}).to_list(None)]
    async for a in db.appraisals.find({"cycle_id": {"$in": open_ids}, "stage": {"$in": ["self_assessment", "manager_review", "feedback"]}}):
        if a["stage"] == "self_assessment":
            n += await notify("appraisal.self_due", employee_ids=[a["employee_id"]], title="Self-assessment pending",
                              data={"appraisal_id": a["_id"]}, dedupe_key=f"perf-rem-self-{a['_id']}")
        elif a["stage"] == "manager_review" and a.get("manager_id"):
            n += await notify("appraisal.review_pending", employee_ids=[a["manager_id"]], title="Manager review pending",
                              data={"appraisal_id": a["_id"]}, dedupe_key=f"perf-rem-review-{a['_id']}")
        else:
            pending = [r["reviewer_id"] for r in a.get("feedback_requests", []) if r["status"] != "submitted"]
            if pending:
                n += await notify("feedback.reminder", employee_ids=pending, title="360 feedback pending",
                                  data={"appraisal_id": a["_id"]}, dedupe_key=f"perf-rem-360-{a['_id']}")
    return n
