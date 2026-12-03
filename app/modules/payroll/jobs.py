"""Payroll background jobs."""
from __future__ import annotations

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import utcnow


@job("payroll.payslip_pdfs", minutes=10)
async def render_pending_payslips() -> int:
    """Retry PDF rendering for locked runs whose payslips have no PDF yet."""
    from app.modules.payroll.runs import generate_payslip_pdfs
    n = 0
    run_ids = await db.payslips.distinct("run_id", {"pdf_file_id": None})
    for rid in run_ids:
        run = await db.payroll_runs.find_one({"_id": rid}, {"status": 1})
        if run and run["status"] in ("locked", "disbursed"):
            n += await generate_payslip_pdfs(rid, None)
    return n


@job("payroll.fnf_drafts", cron="30 2 * * *")
async def fnf_drafts_for_separated() -> int:
    """Safety net: separated employees whose event was missed still get an F&F draft."""
    from app.modules.payroll.fnf import create_draft
    n = 0
    async for emp in db.employees.find({"lifecycle_state": "separated", "separation.separation_date": {"$exists": True}},
                                       {"separation": 1}):
        sdate = (emp.get("separation") or {}).get("separation_date")
        if sdate and not await db.fnf_settlements.find_one({"employee_id": emp["_id"], "separation_date": sdate}):
            await create_draft(emp["_id"], sdate)
            n += 1
    return n


@job("payroll.stale_runs", cron="0 3 * * *")
async def flag_stale_runs() -> int:
    """Runs stuck in 'creating' (crashed mid-freeze) are marked failed so the period/scope can be re-run."""
    res = await db.payroll_runs.update_many({"status": "creating", "created_at": {"$lt": utcnow().replace(hour=0, minute=0)}},
                                            {"$set": {"status": "cancelled", "active_key": None, "cancel_reason": "stale create"}})
    return res.modified_count
