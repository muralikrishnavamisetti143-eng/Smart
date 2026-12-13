"""MongoDB access (PyMongo async API).

Conventions used across the backend:
* `_id` is a string (str(ObjectId())), exposed to clients as `id`.
* Calendar dates are stored as ISO strings "YYYY-MM-DD" (sortable, timezone-free).
* Timestamps are timezone-aware UTC datetimes.
* Money is stored as Decimal128 and surfaced as `decimal.Decimal` (never float).
"""
from __future__ import annotations

import datetime as dt
from contextlib import asynccontextmanager
from decimal import Decimal
from typing import Any, AsyncIterator

from bson.codec_options import CodecOptions, TypeCodec, TypeRegistry
from bson.decimal128 import Decimal128
from pymongo import AsyncMongoClient, IndexModel

from app.core.config import settings
from app.core.tenant_context import current_company


class DecimalCodec(TypeCodec):
    python_type = Decimal
    bson_type = Decimal128

    def transform_python(self, value: Decimal) -> Decimal128:
        return Decimal128(value)

    def transform_bson(self, value: Decimal128) -> Decimal:
        return value.to_decimal()


def _fallback_encoder(value: Any) -> Any:
    if isinstance(value, dt.date) and not isinstance(value, dt.datetime):
        return value.isoformat()
    if isinstance(value, set):
        return list(value)
    if hasattr(value, "value") and hasattr(value, "name"):  # Enum
        return value.value
    return value


CODEC_OPTIONS = CodecOptions(
    tz_aware=True,
    tzinfo=dt.timezone.utc,
    type_registry=TypeRegistry([DecimalCodec()], fallback_encoder=_fallback_encoder),
)

_client: AsyncMongoClient | None = None


def get_client() -> AsyncMongoClient:
    global _client
    if _client is None:
        _client = AsyncMongoClient(settings.MONGO_URI, tz_aware=True)
    return _client


def get_db():
    """Database of the current company (the default company when no company is set: CLI scripts, tests)."""
    company = current_company()
    return get_client().get_database(company["db_name"] if company else settings.MONGO_DB, codec_options=CODEC_OPTIONS)


def platform_db():
    """SaaS control plane: companies, plans, payments, Super Admins. Never holds employee data."""
    return get_client().get_database(f"{settings.MONGO_DB}_platform", codec_options=CODEC_OPTIONS)


class _DB:
    """Attribute access to collections: `db.employees.find_one(...)`."""

    def __getattr__(self, name: str):
        return get_db()[name]

    def __getitem__(self, name: str):
        return get_db()[name]


db = _DB()


async def close_client() -> None:
    global _client
    if _client is not None:
        await _client.close()
        _client = None


@asynccontextmanager
async def transaction() -> AsyncIterator[Any]:
    """Yield a session inside a multi-document transaction when the deployment supports it.

    Pass the yielded value as `session=` to every write. On a standalone mongod
    (MONGO_TRANSACTIONS=false) it yields None and writes run without a transaction.
    """
    if not settings.MONGO_TRANSACTIONS:
        yield None
        return
    async with get_client().start_session() as session, await session.start_transaction():
        yield session


# ---- index registry -------------------------------------------------------
_INDEXES: dict[str, list[IndexModel]] = {}


def register_indexes(collection: str, indexes: list[IndexModel]) -> None:
    _INDEXES.setdefault(collection, []).extend(indexes)


async def ensure_indexes() -> None:
    database = get_db()
    for name, models in _INDEXES.items():
        if models:
            await database[name].create_indexes(models)
