"""Module 11 background jobs: catalogue seed, due schedules, retention purge, reconciliation, period-end snapshots."""
from __future__ import annotations

import logging

from app.core.database import db
from app.core.scheduler import job
from app.shared.events import subscribe

log = logging.getLogger("hrms.reports")


@job("reports.catalog_seed", minutes=60)
async def seed_catalog():
    from app.modules.reports.service import ensure_catalog
    return {"seeded": await ensure_catalog()}


@job("reports.run_due_schedules", minutes=5)
async def run_due_schedules():
    from app.modules.reports.schedules import run_due
    return {"fired": await run_due()}


@job("reports.retention_purge", cron="30 2 * * *")
async def retention_purge():
    from app.modules.reports.service import purge_outputs
    return {"purged": await purge_outputs()}


@job("reports.reconciliation", cron="0 3 * * *")
async def reconciliation():
    from app.modules.reports.snapshots import run_reconciliation
    res = await run_reconciliation()
    return {"checks": res["checks"], "drift": res["drift"]}


@subscribe("payroll.run.locked")
async def snapshot_statutory_on_payroll_lock(evt: dict) -> None:
    """Period close: freeze the statutory registers for a locked regular run (system snapshot, pending sign-off)."""
    if evt.get("run_type") != "regular" or not evt.get("period") or evt.get("facility_id"):
        return  # only a group-wide regular run closes the whole period
    from app.core.errors import AppError
    from app.modules.reports import snapshots
    from app.modules.reports.service import ensure_catalog, system_principal
    await ensure_catalog()
    for code in ("statutory.pf", "statutory.esi", "statutory.pt", "statutory.tds"):
        defn = await db.report_definitions.find_one({"code": code})
        if not defn or await db.report_snapshots.find_one({"report_id": defn["_id"], "period": evt["period"]}, {"_id": 1}):
            continue
        try:
            await snapshots.create_snapshot(code, evt["period"], {}, system_principal(), None)
        except AppError as exc:
            log.warning("statutory snapshot %s %s skipped: %s", code, evt["period"], exc.message)
