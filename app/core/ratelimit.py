"""Small in-memory sliding-window rate limiter (per process).

Used on auth and punch endpoints. Replace with a Redis-backed limiter when running
multiple API instances.
"""
from __future__ import annotations

import time
from collections import defaultdict, deque

from fastapi import Request

from app.core.errors import AppError

_hits: dict[str, deque] = defaultdict(deque)


def check(key: str, limit: int, window_seconds: int) -> None:
    from app.core.config import settings
    if not settings.RATE_LIMIT_ENABLED:
        return
    now = time.monotonic()
    q = _hits[key]
    while q and now - q[0] > window_seconds:
        q.popleft()
    if len(q) >= limit:
        raise AppError("Too many requests, slow down", code="rate_limited", status_code=429)
    q.append(now)


def limit(name: str, limit_: int, window_seconds: int):
    """FastAPI dependency: limit by client IP."""
    async def _dep(request: Request) -> None:
        ip = request.client.host if request.client else "unknown"
        check(f"{name}:{ip}", limit_, window_seconds)
    return _dep
