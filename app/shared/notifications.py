"""NotificationService — template + channel + locale selection, dedupe, delivery tracking.

Channels: in_app (stored in `notifications`), email (SMTP or console), sms / push / whatsapp
(provider adapters; console fallback until gateways are configured).
"""
from __future__ import annotations

import asyncio
import logging
import re
import smtplib
from email.message import EmailMessage
from typing import Iterable

from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.config import settings
from app.core.database import db, register_indexes
from app.core.utils import new_id, utcnow

log = logging.getLogger("hrms.notify")

register_indexes("notifications", [IndexModel([("user_id", ASCENDING), ("read", ASCENDING), ("created_at", DESCENDING)])])
register_indexes("notification_deliveries", [
    IndexModel([("dedupe_key", ASCENDING), ("user_id", ASCENDING), ("channel", ASCENDING)], unique=True,
               partialFilterExpression={"dedupe_key": {"$type": "string"}}),
    IndexModel([("status", ASCENDING), ("created_at", ASCENDING)]),
])

_FIELD = re.compile(r"{{\s*([\w.]+)\s*}}")
_push_adapter = None  # set by the mobile BFF (Module 10) to deliver "push" to registered devices


def register_push_adapter(fn) -> None:
    global _push_adapter
    _push_adapter = fn


def render(text: str, data: dict) -> tuple[str, list[str]]:
    missing: list[str] = []

    def sub(m):
        cur = data
        for part in m.group(1).split("."):
            if isinstance(cur, dict) and part in cur and cur[part] is not None:
                cur = cur[part]
            else:
                missing.append(m.group(1))
                return ""
        return str(cur)

    return _FIELD.sub(sub, text or ""), missing


async def _user_ids_for(employee_ids: Iterable[str]) -> list[str]:
    users = await db.users.find({"employee_id": {"$in": list(employee_ids)}, "status": "active"}, {"_id": 1}).to_list(None)
    return [u["_id"] for u in users]


async def notify(event: str, *, user_ids: Iterable[str] = (), employee_ids: Iterable[str] = (), data: dict | None = None,
                 channels: Iterable[str] = ("in_app",), title: str | None = None, body: str | None = None,
                 link: str | None = None, dedupe_key: str | None = None, system: bool = False) -> int:
    """Send `event` to recipients. `system=True` bypasses user opt-outs (e.g. fitness-to-work blocks)."""
    data = data or {}
    recipients = set(user_ids) | set(await _user_ids_for(employee_ids))
    sent = 0
    for uid in recipients:
        prefs = await db.notification_prefs.find_one({"user_id": uid}) or {}
        for channel in channels:
            if not system and event in prefs.get("muted_events", []) and channel != "in_app":
                continue
            tpl = await db.notification_templates.find_one({"event": event, "channel": channel, "locale": prefs.get("locale", "en"), "active": True}) \
                or await db.notification_templates.find_one({"event": event, "channel": channel, "active": True})
            subject, text = title or event, body or ""
            if tpl:
                subject, miss1 = render(tpl.get("subject") or subject, data)
                text, miss2 = render(tpl.get("body") or "", data)
                if miss1 or miss2:  # never send a blank / half-rendered message
                    await _record(event, uid, channel, dedupe_key, "failed", error=f"missing merge fields: {miss1 + miss2}")
                    continue
            delivery_id = await _record(event, uid, channel, dedupe_key, "queued")
            if delivery_id is None:
                continue  # duplicate
            try:
                await _send(channel, uid, subject, text, link, event, data)
                await db.notification_deliveries.update_one({"_id": delivery_id}, {"$set": {"status": "sent", "sent_at": utcnow()}, "$inc": {"attempts": 1}})
                sent += 1
            except Exception as exc:  # noqa: BLE001
                log.warning("Delivery failed %s/%s: %s", channel, uid, exc)
                await db.notification_deliveries.update_one({"_id": delivery_id}, {"$set": {"status": "failed", "error": str(exc)}, "$inc": {"attempts": 1}})
    return sent


async def _record(event, uid, channel, dedupe_key, status, error=None) -> str | None:
    doc = {"_id": new_id(), "event": event, "user_id": uid, "channel": channel, "dedupe_key": dedupe_key,
           "status": status, "error": error, "attempts": 0, "created_at": utcnow()}
    try:
        await db.notification_deliveries.insert_one(doc)
    except DuplicateKeyError:
        return None
    return doc["_id"]


async def _send(channel: str, uid: str, subject: str, text: str, link: str | None, event: str, data: dict) -> dict | None:
    if channel == "in_app":
        await db.notifications.insert_one({"_id": new_id(), "user_id": uid, "event": event, "title": subject,
                                           "body": text, "link": link, "data": data, "read": False, "created_at": utcnow()})
        return None
    user = await db.users.find_one({"_id": uid}, {"email": 1, "phone": 1})
    if channel == "email":
        to = (user or {}).get("email")
        if not to:
            raise RuntimeError("recipient has no email")
        await asyncio.to_thread(send_email, to, subject, text)
        return None
    if channel == "push" and _push_adapter:
        return await _push_adapter(uid, subject, text, link, event, data)
    # sms / push / whatsapp adapters — console until a provider is configured
    log.info("[%s] to=%s subject=%s body=%s", channel.upper(), uid, subject, text)
    return None


def send_email(to: str, subject: str, body: str) -> None:
    if not settings.SMTP_HOST:
        log.info("[EMAIL] to=%s subject=%s\n%s", to, subject, body)
        return
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = settings.SMTP_FROM, to, subject
    msg.set_content(body)
    with smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT, timeout=15) as s:
        if settings.SMTP_TLS:
            s.starttls()
        if settings.SMTP_USER:
            s.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
        s.send_message(msg)
