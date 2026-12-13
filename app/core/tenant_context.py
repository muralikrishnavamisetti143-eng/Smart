"""Which company (tenant) the current request / job is working for.

Every company has its OWN MongoDB database. `app.core.database.db` reads this context variable and
returns collections from that company's database, so module code never filters by company and cannot
forget to. No dependencies here on purpose (imported by database.py).

Context variables are copied into tasks and threads, so `create_task` / `to_thread` keep the company.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator

_company: ContextVar[dict | None] = ContextVar("hrms_company", default=None)


def current_company() -> dict | None:
    """The company document, or None for the default company (CLI scripts and tests)."""
    return _company.get()


def current_company_id() -> str | None:
    c = _company.get()
    return c["_id"] if c else None


def set_company(company: dict | None):
    return _company.set(company)


def reset_company(token) -> None:
    _company.reset(token)


@contextmanager
def use_company(company: dict | None) -> Iterator[None]:
    """Run a block inside one company's database."""
    token = _company.set(company)
    try:
        yield
    finally:
        _company.reset(token)
