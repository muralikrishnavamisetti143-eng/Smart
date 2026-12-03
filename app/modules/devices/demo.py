"""Devices & Kiosks demo plug-in (ORDER 45, after attendance): the mock's 9 devices with mixed health, kiosk
configs, PIN / QR enrolments, access cards and a few captures (ingested, quarantined) through the device API.

Direct DB writes (no API exists), kept minimal:
  * the ICU-ENTRY-01 kiosk gets the fixed demo token DEMO_KIOSK_TOKEN (only its sha256 is stored), so the public
    /kiosk page can be paired in the demo; every other device keeps a random token (rotated through the API);
  * device_sync_status for devices that should look offline / stale (heartbeats cannot be back-dated via the API).
Health decays like production: a device with no heartbeat for 10 minutes shows offline.
"""
from __future__ import annotations

import datetime as dt

ORDER = 45
DEMO_KIOSK_TOKEN = "dev_DEMO-KIOSK-ICU-ENTRY-01"  # noqa: S105 - public demo kiosk identifier (demo database only)

KIOSK = ["pin", "qr", "card"]
DEVICES = [  # serial, name, type, facility, entry point, department, methods, health
    ("ICU-ENTRY-01", "ICU Main Entrance Kiosk", "kiosk", "fac_main", "ICU Main Entrance", "dep_icu", KIOSK,
     {"battery": 88, "app_version": "3.4.2"}),
    ("ICU-ENTRY-02", "ICU Back Corridor Kiosk", "kiosk", "fac_main", "ICU Back Corridor", "dep_icu", KIOSK,
     {"battery": 54, "app_version": "3.4.2", "ago": 25, "sync_ago": 27, "pending_count": 14}),
    ("ER-ENTRY-01", "Emergency Bay Kiosk", "kiosk", "fac_main", "Emergency Bay", "dep_er", ["pin", "card"],
     {"battery": 71, "app_version": "3.4.2", "sync_ago": 48, "pending_count": 63}),
    ("OT-ENTRY-01", "OT Complex Kiosk", "kiosk", "fac_main", "OT Complex", "dep_ot", KIOSK, {"battery": 92, "app_version": "3.2.0"}),
    ("NWC-MAIN-01", "Northside Lobby Kiosk", "kiosk", "fac_north", "Main Lobby", None, ["pin", "qr"],
     {"battery": 14, "app_version": "3.4.2"}),
    ("CGH-GATE-RDR1", "Staff Gate A Card Reader", "reader", "fac_main", "Staff Gate A", None, None, {"app_version": "2.8.1"}),
    ("WFC-RDR-01", "Whitefield Clinic Card Reader", "reader", "fac_clinic", "Clinic Entrance", None, None, None),  # never seen
    ("APP-CGH0008", "Mobile app — Priya Nair", "app", None, None, None, None, {"battery": 63, "app_version": "3.4.2"}),
    ("WARD-ENTRY-01", "General Ward Kiosk (old)", "kiosk", "fac_main", "General Ward", "dep_ward", KIOSK, "decommission"),
]
PIN_STAFF = ["emp_002", "emp_003", "emp_004", "emp_005", "emp_008", "emp_009", "emp_011", "emp_012", "emp_013", "emp_017",
             "emp_021", "emp_023", "emp_029"]   # PIN = last 4 digits of the employee code (as in the mock)
QR_STAFF = ["emp_008", "emp_011", "emp_015", "emp_019", "emp_026"]
CARDS = [("emp_014", "04A1B2C3D401"), ("emp_016", "04A1B2C3D402"), ("emp_028", "04A1B2C3D403"), ("emp_008", "04A1B2C3D404"),
         ("emp_012", "04A1B2C3D405"), ("emp_029", "04A1B2C3D406")]


async def _device(ctx, serial, name, typ, fac, entry, dept, methods) -> dict:
    key = f"device:{serial}"
    if key in ctx.ids and (dev := await ctx.db.devices.find_one({"_id": ctx.ids[key]})):
        return dev
    dev = await ctx.db.devices.find_one({"serial_no": serial})
    if not dev:
        body = {"name": name, "type": typ, "serial_no": serial}
        if fac:
            fence = ctx.ids.get(f"{fac}:geofence")
            body.update(facility_id=ctx.id(fac), entry_point=entry, geo_fence_ids=[fence] if fence else [])
            if dept:
                body["department_id"] = ctx.id(dept)
        if typ == "app":
            body["employee_id"] = ctx.id("emp_008")
        created = ctx.ok(await ctx.client.post("/devices", json=body), 201)
        if methods:
            ctx.ok(await ctx.client.put(f"/devices/{created['id']}/kiosk", json={
                "identification_methods": methods, "lockdown": True, "display_photo": True, "require_confirmation": True,
                "assigned_entry_point": entry, "auto_reset_seconds": 6}))
        dev = await ctx.db.devices.find_one({"_id": created["id"]})
    await ctx.remember(key, dev["_id"], kind="device", serial=serial)
    return dev


async def _health(ctx, dev: dict, spec: dict | None) -> None:
    from app.core.utils import new_id, utcnow
    from app.core.security import sha256
    if spec is None:
        return None
    if dev["serial_no"] == "ICU-ENTRY-01":  # fixed demo token (see docstring)
        await ctx.db.devices.update_one({"_id": dev["_id"]}, {"$set": {"token_hash": sha256(DEMO_KIOSK_TOKEN), "token_ref": DEMO_KIOSK_TOKEN[-4:],
                                                                       "token_status": "active"}})
        token = DEMO_KIOSK_TOKEN
    else:
        token = ctx.ok(await ctx.client.post(f"/devices/{dev['_id']}/token"))["device_token"]
    hb = {k: spec[k] for k in ("battery", "app_version") if k in spec}
    ctx.ok(await ctx.client.post(f"/devices/{dev['_id']}/heartbeat", headers={"X-Device-Token": token, "Authorization": ""},
                                 json={**hb, "pending_count": spec.get("pending_count", 0)}))
    now = utcnow()
    sets: dict = {}
    if "ago" in spec:
        t = now - dt.timedelta(minutes=spec["ago"])
        sets.update(last_heartbeat=t, last_seen=t, online=False, offline_since=t)
    if "sync_ago" in spec:
        sets["last_sync"] = now - dt.timedelta(minutes=spec["sync_ago"])
        sets.setdefault("last_seen", now)
    if sets:
        await ctx.db.device_sync_status.update_one({"device_id": dev["_id"]}, {"$set": sets, "$setOnInsert": {"_id": new_id()}}, upsert=True)
    return token


async def _enrolments(ctx) -> None:
    for key in PIN_STAFF:
        eid = ctx.id(key)
        if await ctx.db.channel_enrollments.find_one({"employee_id": eid, "channel": "kiosk_pin", "status": "active"}):
            continue
        emp = await ctx.db.employees.find_one({"_id": eid}, {"employee_code": 1, "lifecycle_state": 1})
        if emp["lifecycle_state"] not in ("probation", "confirmed", "on_notice"):
            continue
        r = await ctx.client.post("/channel-enrollments", json={"employee_id": eid, "channel": "kiosk_pin", "pin": emp["employee_code"][-4:]})
        if r.status_code != 201:
            ctx.log(f"PIN enrolment {key} skipped: {r.text[:100]}")
    for key in QR_STAFF:
        eid = ctx.id(key)
        if not await ctx.db.channel_enrollments.find_one({"employee_id": eid, "channel": "qr", "status": "active"}):
            await ctx.client.post("/channel-enrollments", json={"employee_id": eid, "channel": "qr"})
    for key, uid in CARDS:
        if not await ctx.db.access_cards.find_one({"card_uid": uid}):
            await ctx.client.post("/access-cards", json={"card_uid": uid, "employee_id": ctx.id(key)})


async def _captures(ctx, token: str) -> None:
    from app.core.utils import utcnow
    h = {"X-Device-Token": token, "Authorization": ""}
    now = utcnow()
    day = now.strftime("%Y%m%d")
    live = [("04A1B2C3D401", "in", 95), ("04A1B2C3D402", "in", 80), ("DEADBEEF0042", "in", 40)]   # last one: unmapped card
    for uid, direction, mins in live:
        r = await ctx.client.post("/capture/punch", headers=h, json={
            "client_punch_id": f"demo-cap-{day}-{uid}", "direction": direction,
            "device_time": (now - dt.timedelta(minutes=mins)).isoformat(), "identify": {"method": "card", "card_uid": uid}})
        if r.status_code not in (200, 201):
            ctx.log(f"capture {uid}: {r.text[:100]}")
    code = (await ctx.db.employees.find_one({"_id": ctx.id("emp_011")}, {"employee_code": 1}))["employee_code"]
    await ctx.client.post("/capture/sync", headers=h, json={"sent_at": now.isoformat(), "pending_count": 0, "logs": [
        {"client_punch_id": f"demo-cap-{day}-offline-pin", "direction": "out", "device_time": (now - dt.timedelta(hours=2)).isoformat(),
         "identify": {"method": "pin", "employee_code": code, "pin": "9999"}}]})   # wrong PIN offline -> quarantined


async def seed_demo(ctx) -> None:
    kiosk_token = None
    for serial, name, typ, fac, entry, dept, methods, health in DEVICES:
        dev = await _device(ctx, serial, name, typ, fac, entry, dept, methods)
        if health == "decommission":
            if dev.get("status") != "decommissioned":
                ctx.ok(await ctx.client.post(f"/devices/{dev['_id']}/decommission", json={"reason": "Replaced by ICU-ENTRY-01"}))
            continue
        if dev.get("status") == "decommissioned":
            continue
        tok = await _health(ctx, dev, health)
        if serial == "ICU-ENTRY-01":
            kiosk_token = tok
    await _enrolments(ctx)
    if kiosk_token:
        await _captures(ctx, kiosk_token)
    ctx.log(f"9 devices, enrolments, cards and captures ready; demo kiosk token: {DEMO_KIOSK_TOKEN}")
