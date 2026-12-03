"""Devices & Kiosks background jobs: health / offline monitor (+ shift-start escalation), stale sync,
quarantine alerts, token rotation reminders, attendance forward retry."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import new_id, today_local, utcnow
from app.modules.devices import service as svc
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role


async def it_users(facility_id: str | None) -> list[str]:
    ids = set(await users_with_role("system_admin", facility_id)) | set(await users_with_role("super_admin"))
    return sorted(ids)


async def shift_starts_soon(dev: dict, now: dt.datetime, minutes: int) -> list[dict]:
    """Rostered shifts at the device's facility (and department, if the device is bound to one) starting soon."""
    q: dict = {"facility_id": dev.get("facility_id"), "status": "assigned", "type": "shift",
               "start_at": {"$gte": now - dt.timedelta(minutes=5), "$lte": now + dt.timedelta(minutes=minutes)}}
    if dev.get("department_id"):
        q["department_id"] = dev["department_id"]
    return await db.roster_assignments.find(q, {"department_id": 1, "start_at": 1, "shift_code": 1}).to_list(500)


@job("devices.health_monitor", minutes=5)
async def health_monitor() -> int:
    now = utcnow()
    n = 0
    async for dev in db.devices.find({"status": "active", "facility_id": {"$ne": None}}, {"token_hash": 0, "previous_token_hashes": 0}):
        c = await svc.cfg(dev.get("facility_id"))
        st = await db.device_sync_status.find_one({"device_id": dev["_id"]})
        seen = svc.last_seen(st)
        if not st or not seen:
            continue  # never connected yet
        offline = now - seen > dt.timedelta(minutes=int(c["offline_after_minutes"]))
        it = await it_users(dev.get("facility_id"))
        if offline:
            if st.get("online") is not False:
                await db.device_sync_status.update_one({"_id": st["_id"]}, {"$set": {"online": False, "offline_since": seen}})
                await db.device_health_log.insert_one({"_id": new_id(), "device_id": dev["_id"], "kind": "offline", "at": now,
                                                       "last_seen": seen})
                await publish("device.offline", {"device_id": dev["_id"], "facility_id": dev.get("facility_id"),
                                                 "last_seen": seen.isoformat(), "type": dev["type"]})
                await notify("device.offline", user_ids=it, channels=("in_app", "email", "sms"), title="Device offline",
                             body=f"{dev['name']} ({dev.get('entry_point') or 'no entry point'}) has not reported since {seen:%H:%M} UTC",
                             data={"device_id": dev["_id"]}, dedupe_key=f"dev-offline-{dev['_id']}-{seen.isoformat()}")
                n += 1
            if dev["type"] in ("kiosk", "reader"):
                upcoming = await shift_starts_soon(dev, now, int(c["escalate_before_shift_minutes"]))
                if upcoming:
                    first = min(a["start_at"] for a in upcoming)
                    dept_ids = list({a["department_id"] for a in upcoming if a.get("department_id")})
                    heads = [d["head_employee_id"] for d in await db.departments.find(
                        {"_id": {"$in": dept_ids}, "head_employee_id": {"$ne": None}}, {"head_employee_id": 1}).to_list(None)]
                    await notify("device.offline.shift_change", user_ids=it, employee_ids=heads, channels=("in_app", "sms"),
                                 title="Kiosk offline before shift start",
                                 body=f"{dev['name']} is offline; {len(upcoming)} rostered staff start at {first:%H:%M} UTC. "
                                      "Staff can punch via the mobile app.",
                                 data={"device_id": dev["_id"], "shift_start": first.isoformat()},
                                 dedupe_key=f"dev-offline-shift-{dev['_id']}-{first.isoformat()}", system=True)
        else:
            stale = st.get("last_sync") is None or now - st["last_sync"] > dt.timedelta(minutes=int(c["stale_sync_minutes"]))
            if stale and int(st.get("pending_count") or 0) >= int(c["stale_pending_count"]):
                await notify("device.sync_stale", user_ids=it, channels=("in_app", "email"), title="Device buffer not syncing",
                             body=f"{dev['name']} holds {st.get('pending_count')} unsynced punches",
                             data={"device_id": dev["_id"]}, dedupe_key=f"dev-stale-{dev['_id']}-{now:%Y%m%d%H}")
    return n


@job("devices.quarantine_alerts", minutes=30)
async def quarantine_alerts() -> int:
    rows = await (await db.capture_logs.aggregate([
        {"$match": {"status": "quarantined", "resolution": None}},
        {"$group": {"_id": "$facility_id", "n": {"$sum": 1}}}])).to_list(None)
    sent = 0
    for r in rows:
        users = set(await it_users(r["_id"])) | set(await users_with_role("hr_manager", r["_id"]))
        sent += await notify("capture.quarantined", user_ids=sorted(users), channels=("in_app",), title="Captures awaiting review",
                             body=f"{r['n']} quarantined punch(es) need resolution", data={"facility_id": r["_id"], "count": r["n"]},
                             dedupe_key=f"devq-{r['_id']}-{today_local()}-{r['n']}")
    return sent


@job("devices.token_rotation_reminder", cron="0 9 * * *")
async def token_rotation_reminder() -> int:
    c = await svc.cfg()
    due = utcnow() - dt.timedelta(days=int(c["token_rotation_days"]) - int(c["token_rotation_lead_days"]))
    n = 0
    async for dev in db.devices.find({"status": "active", "token_status": "active", "token_issued_at": {"$lte": due}},
                                     {"name": 1, "facility_id": 1, "token_issued_at": 1}):
        n += await notify("device.token_expiring", user_ids=await it_users(dev.get("facility_id")), channels=("in_app", "email"),
                          title="Device token rotation due", body=f"Rotate the token of {dev['name']} (issued {dev['token_issued_at']:%Y-%m-%d})",
                          data={"device_id": dev["_id"]}, dedupe_key=f"devtok-{dev['_id']}-{dev['token_issued_at']:%Y%m%d}")
    return n


@job("devices.forward_retry", minutes=10)
async def forward_retry() -> int:
    """Captures stored but not yet handed to attendance (transient failure) are retried; record_punch is idempotent."""
    n = 0
    async for cap in db.capture_logs.find({"attendance.outcome": "pending_retry", "attendance.attempts": {"$lt": 10}}).limit(200):
        emp = await db.employees.find_one({"_id": cap.get("employee_id")})
        if emp:
            await svc.forward_capture(cap, emp, None)
            n += 1
    return n
