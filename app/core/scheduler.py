"""In-process background scheduler (APScheduler).

Modules register jobs with `job(...)`; they start with the API when SCHEDULER_ENABLED=true.
Swap for Celery beat + workers when Redis is available (same job functions).
"""
from __future__ import annotations

import logging
from typing import Awaitable, Callable

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.core.config import settings
from app.core.tenancy import access_problem, live_companies
from app.core.tenant_context import use_company

log = logging.getLogger("hrms.jobs")
_jobs: list[tuple[Callable[[], Awaitable], dict, str]] = []
scheduler: AsyncIOScheduler | None = None


def job(name: str, **trigger):
    """Register a job. Examples: job("x", minutes=5)  |  job("y", cron="0 2 * * *")."""
    def deco(fn):
        _jobs.append((fn, trigger, name))
        return fn
    return deco


def _wrap(fn, name):
    async def run():
        # Every job runs once per company, inside that company's database; one failing company never stops the rest.
        for company in await live_companies():
            if access_problem(company):
                continue
            try:
                with use_company(company):
                    res = await fn()
                log.info("job %s [%s] done: %s", name, company["code"], res)
            except Exception:
                log.exception("job %s [%s] failed", name, company["code"])
    return run


def start() -> None:
    global scheduler
    if not settings.SCHEDULER_ENABLED:
        return
    scheduler = AsyncIOScheduler(timezone=settings.ORG_TIMEZONE)
    for fn, trigger, name in _jobs:
        trig = dict(trigger)
        if "cron" in trig:
            minute, hour, day, month, dow = trig.pop("cron").split()
            scheduler.add_job(_wrap(fn, name), "cron", minute=minute, hour=hour, day=day, month=month,
                              day_of_week=dow, id=name, replace_existing=True, max_instances=1, coalesce=True)
        else:
            scheduler.add_job(_wrap(fn, name), "interval", id=name, replace_existing=True, max_instances=1,
                              coalesce=True, **trig)
    scheduler.start()
    log.info("scheduler started with %d jobs", len(_jobs))


def stop() -> None:
    if scheduler:
        scheduler.shutdown(wait=False)


def registered() -> list[str]:
    return [n for _, _, n in _jobs]
