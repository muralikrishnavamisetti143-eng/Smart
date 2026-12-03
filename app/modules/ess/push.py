"""PushService: delivers the shared NotificationService's "push" channel to every active device of a recipient.

`notify(..., channels=("push", ...))` stays the only way to send a push. This module plugs a push adapter into
`app.shared.notifications`. The adapter looks up the user's active devices and push tokens, honours quiet hours
(critical events bypass them), prunes tokens the provider rejects, and emits `push.delivered`.
Templates, opt-outs (muted_events) and dedupe stay with notify(), so it is still one push per recipient per event.

Provider: console log only (no FCM/APNs credentials configured). It never logs the message body.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Awaitable, Callable

from app.core.database import db
from app.core.utils import org_tz, utcnow
from app.shared import notifications
from app.shared.events import publish

log = logging.getLogger("hrms.push")

PushAdapter = Callable[[str, str, str, "str | None", str, dict], Awaitable[None]]


class ConsolePushProvider:
    """Stand-in for FCM / APNs. `send` returns False when the provider reports the token invalid."""
    name = "console"

    async def send(self, token: dict, title: str, event: str, _data: dict) -> bool:
        log.info("[PUSH:%s] device=%s event=%s title=%s", token.get("provider"), token.get("device_id"), event, title)
        return True


provider = ConsolePushProvider()


def _in_quiet_hours(quiet: dict | None, now_local: dt.datetime) -> bool:
    if not quiet or not quiet.get("start") or not quiet.get("end") or quiet.get("enabled") is False:
        return False
    cur = now_local.strftime("%H:%M")
    start, end = quiet["start"], quiet["end"]
    return start <= cur < end if start <= end else (cur >= start or cur < end)  # window may cross midnight


async def deliver_push(user_id: str, title: str, _text: str, link: str | None, event: str, data: dict) -> dict:
    """Push to every active device of `user_id`. Returns {"delivered", "suppressed", "pruned"}."""
    from app.modules.ess.service import get_config
    cfg = await get_config()
    prefs = await db.notification_prefs.find_one({"user_id": user_id}) or {}
    if event not in (cfg.get("critical_push_events") or []) and _in_quiet_hours(prefs.get("quiet_hours"),
                                                                                utcnow().astimezone(org_tz())):
        log.info("[PUSH] suppressed by quiet hours user=%s event=%s", user_id, event)
        return {"delivered": 0, "suppressed": True, "pruned": 0}
    devices = await db.app_devices.find({"user_id": user_id, "status": "active"}, {"device_id": 1}).to_list(None)
    tokens = await db.push_tokens.find({"device_id": {"$in": [d["device_id"] for d in devices]}, "user_id": user_id,
                                        "status": "active"}).to_list(None)
    delivered = pruned = 0
    for t in tokens:
        payload = {**(data or {}), "event": event, "link": link}
        if await provider.send(t, title, event, payload):
            delivered += 1
            await db.push_tokens.update_one({"_id": t["_id"]}, {"$set": {"last_delivered_at": utcnow()}})
        else:
            pruned += 1
            await db.push_tokens.update_one({"_id": t["_id"]}, {"$set": {"status": "invalid", "updated_at": utcnow()}})
    if delivered:
        await publish("push.delivered", {"user_id": user_id, "event": event, "devices": delivered})
    return {"delivered": delivered, "suppressed": False, "pruned": pruned}


async def _adapter(user_id: str, title: str, text: str, link: str | None, event: str, data: dict) -> None:
    await deliver_push(user_id, title, text, link, event, data)


def register_push_adapter(adapter: PushAdapter = _adapter) -> None:
    """Install the push adapter into the shared NotificationService.

    Preferred: once `app.shared.notifications` exposes `register_push_adapter`, use it. Until then the
    module-level `_send` is wrapped so the "push" channel routes here; every other channel is untouched.
    """
    native = getattr(notifications, "register_push_adapter", None)
    if callable(native):
        native(adapter)
        return
    current = notifications._send
    original = getattr(current, "__ess_original__", current)

    async def _send(channel: str, uid: str, subject: str, text: str, link: str | None, event: str, data: dict) -> None:
        if channel == "push":
            await adapter(uid, subject, text, link, event, data)
            return
        await original(channel, uid, subject, text, link, event, data)

    _send.__ess_original__ = original  # type: ignore[attr-defined]  (idempotent re-registration)
    notifications._send = _send
