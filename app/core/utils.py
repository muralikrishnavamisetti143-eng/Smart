from __future__ import annotations

import datetime as dt
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from zoneinfo import ZoneInfo

from bson import ObjectId

from app.core.config import settings


def new_id() -> str:
    return str(ObjectId())


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def org_tz() -> ZoneInfo:
    return ZoneInfo(settings.ORG_TIMEZONE)


def today_local() -> dt.date:
    return utcnow().astimezone(org_tz()).date()


def to_date_str(value: dt.date | str | None) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return dt.date.fromisoformat(value).isoformat()
    return value.isoformat()


def parse_date(value: str | dt.date) -> dt.date:
    return value if isinstance(value, dt.date) else dt.date.fromisoformat(value)


def daterange(start: dt.date, end: dt.date):
    d = start
    while d <= end:
        yield d
        d += dt.timedelta(days=1)


def add_months(d: dt.date, months: int) -> dt.date:
    """Calendar month arithmetic, clamping the day (31 Jan + 1 month -> 28/29 Feb)."""
    import calendar
    m = d.month - 1 + months
    y, m = d.year + m // 12, m % 12 + 1
    return dt.date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def money(value: Any) -> Decimal:
    """Round to 2 dp, half-up (standard payroll rounding)."""
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def out(doc: dict | None) -> dict | None:
    """Mongo document -> API dict (`_id` -> `id`)."""
    if doc is None:
        return None
    d = dict(doc)
    if "_id" in d:
        d["id"] = d.pop("_id")
    return d


def outs(docs: list[dict]) -> list[dict]:
    return [out(d) for d in docs]


def clean(data: dict) -> dict:
    """Drop keys whose value is None (for partial updates)."""
    return {k: v for k, v in data.items() if v is not None}
