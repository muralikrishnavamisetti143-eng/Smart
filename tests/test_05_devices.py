"""Module 4 â€” Attendance Devices & Kiosks (no biometrics: PIN / QR / access card only)."""
import asyncio
import datetime as dt

from app.core.database import db
from app.core.utils import new_id, utcnow
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}


def iso(t: dt.datetime) -> str:
    return t.isoformat()


def dev_h(token: str) -> dict:
    return {"X-Device-Token": token}


async def wait_for(pred, timeout: float = 3.0):
    for _ in range(int(timeout / 0.05)):
        if await pred():
            return True
        await asyncio.sleep(0.05)
    return False


async def test_setup_register_and_token_auth(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["e"] = [await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name=f"Kiosk{i}") for i in range(3)]
    fence = await ok(await client.post("/attendance/geofences", headers=admin, json={
        "type": "facility", "name": "Main gate", "facility_id": org["facility"]["id"], "center": {"lat": 12.97, "lng": 77.59},
        "radius_m": 150, "effective_from": "2026-01-01"}), 201)
    S["fence"] = fence
    kiosk = await ok(await client.post("/devices", headers=admin, json={
        "name": "Main gate kiosk", "type": "kiosk", "facility_id": org["facility"]["id"], "entry_point": "Gate A",
        "department_id": org["icu"]["id"], "geo_fence_ids": [fence["id"]]}), 201)
    assert kiosk["device_token"].startswith("dev_") and "token_hash" not in kiosk
    stored = await db.devices.find_one({"_id": kiosk["id"]})
    assert stored["token_hash"] and kiosk["device_token"] not in str(stored)  # only the hash is stored
    S["kiosk"], S["tok"] = kiosk, kiosk["device_token"]

    cfg = await ok(await client.get("/capture/config", headers=dev_h(S["tok"])))
    assert cfg["device_id"] == kiosk["id"] and set(cfg["identification_methods"]) == {"pin", "qr", "card"}
    r = await client.get("/capture/config")
    assert r.status_code == 401 and r.json()["error"]["code"] == "DEVICE_UNREGISTERED"
    r = await client.get("/capture/config", headers=dev_h("dev_bogus"))
    assert r.json()["error"]["code"] == "DEVICE_UNREGISTERED"
    # a user JWT is not a device credential
    r = await client.get("/capture/config", headers=admin)
    assert r.json()["error"]["code"] == "DEVICE_UNREGISTERED"

    # rotate: old token -> DEVICE_REVOKED, new token works
    rot = await ok(await client.post(f"/devices/{kiosk['id']}/token", headers=admin))
    r = await client.get("/capture/config", headers=dev_h(S["tok"]))
    assert r.status_code == 403 and r.json()["error"]["code"] == "DEVICE_REVOKED"
    S["tok"] = rot["device_token"]
    await ok(await client.get("/capture/config", headers=dev_h(S["tok"])))

    # revoked + decommissioned devices are rejected
    other = await ok(await client.post("/devices", headers=admin, json={"name": "Spare kiosk", "type": "kiosk",
                                                                        "facility_id": org["facility"]["id"]}), 201)
    await ok(await client.post(f"/devices/{other['id']}/revoke-token", headers=admin, json={"reason": "lost tablet"}))
    r = await client.post("/attendance/devices/logs", headers=dev_h(other["device_token"]), json={"logs": [
        {"client_punch_id": "x-1", "direction": "in", "device_time": iso(utcnow()), "identify": {"method": "card", "card_uid": "AA"}}]})
    assert r.status_code == 403 and r.json()["error"]["code"] == "DEVICE_REVOKED"
    assert not await db.capture_logs.find_one({"client_punch_id": "x-1"})
    await ok(await client.post(f"/devices/{other['id']}/decommission", headers=admin, json={"reason": "retired"}))
    assert (await db.devices.find_one({"_id": other["id"]}))["status"] == "decommissioned"

    # list never exposes hashes; assignment validates the fence
    lst = await ok(await client.get("/devices", headers=admin))
    assert lst["items"] and all("token_hash" not in d for d in lst["items"])
    r = await client.put(f"/devices/{kiosk['id']}/assignment", headers=admin, json={
        "facility_id": org["facility"]["id"], "entry_point": "Gate A", "geo_fence_ids": ["nope"]})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_pin_enrol_identify_and_lockout(client, admin):
    e0, e1 = S["e"][0], S["e"][1]
    r = await client.post("/channel-enrollments", headers=admin, json={"employee_id": e0["id"], "channel": "kiosk_pin", "pin": "1111"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    enr = await ok(await client.post("/channel-enrollments", headers=admin, json={"employee_id": e0["id"], "channel": "kiosk_pin",
                                                                                  "pin": "4826"}), 201)
    assert "pin_hash" not in enr and enr["pin_set"] is True
    raw = await db.channel_enrollments.find_one({"_id": enr["id"]})
    assert raw["pin_hash"] and "4826" not in raw["pin_hash"]
    S["e1_enr"] = await ok(await client.post("/channel-enrollments", headers=admin, json={
        "employee_id": e1["id"], "channel": "kiosk_pin", "pin": "7391"}), 201)

    res = await ok(await client.post("/capture/identify", headers=dev_h(S["tok"]), json={
        "method": "pin", "employee_code": e0["employee_code"], "pin": "4826"}))
    assert res["employee"]["employee_code"] == e0["employee_code"] and res["ref"]
    assert set(res["employee"]) == {"name", "employee_code", "photo_file_id", "today_shift"}  # minimal, no sensitive data
    S["ref_e0"] = res["ref"]

    # lockout after repeated failures (configured 5)
    for _ in range(5):
        r = await client.post("/capture/identify", headers=dev_h(S["tok"]), json={
            "method": "pin", "employee_code": e1["employee_code"], "pin": "0000"})
        assert r.json()["error"]["code"] == "IDENTIFY_FAILED"
    r = await client.post("/capture/identify", headers=dev_h(S["tok"]), json={
        "method": "pin", "employee_code": e1["employee_code"], "pin": "7391"})
    assert r.json()["error"]["code"] == "IDENTIFY_FAILED" and r.json()["error"]["details"]["locked"] is True
    # unknown code gives the same answer (no enumeration)
    r = await client.post("/capture/identify", headers=dev_h(S["tok"]), json={"method": "pin", "employee_code": "NOPE-1", "pin": "4826"})
    assert r.json()["error"]["code"] == "IDENTIFY_FAILED"
    # HR reset clears the lockout
    await ok(await client.post(f"/channel-enrollments/{S['e1_enr']['id']}/reset-pin", headers=admin, json={"pin": "7392"}))
    await ok(await client.post("/capture/identify", headers=dev_h(S["tok"]), json={
        "method": "pin", "employee_code": e1["employee_code"], "pin": "7392"}))


async def test_kiosk_punch_forwarded_to_attendance(client, admin):
    e0 = S["e"][0]
    t = utcnow() - dt.timedelta(minutes=1)
    body = {"client_punch_id": "k1-0001", "direction": "in", "device_time": iso(t), "identify": {"method": "ref", "ref": S["ref_e0"]}}
    res = await ok(await client.post("/capture/punch", headers=dev_h(S["tok"]), json=body), 201)
    assert res["status"] == "ingested" and res["employee_id"] == e0["id"] and res["forwarded_to_attendance"] is True
    ev = await db.attendance_events.find_one({"capture_id": res["capture_id"]})
    assert ev and ev["source"] == "kiosk" and ev["device_id"] == S["kiosk"]["id"] and ev["employee_id"] == e0["id"]
    assert ev["inside_fence"] is True and ev["fence_id"] == S["fence"]["id"]
    cap = await db.capture_logs.find_one({"_id": res["capture_id"]})
    assert cap["attendance"]["event_id"] == ev["_id"] and cap["entry_point"] == "Gate A"
    assert "pin" not in cap and "ref" not in cap  # secrets never stored on the capture
    # idempotent replay
    again = await ok(await client.post("/capture/punch", headers=dev_h(S["tok"]), json=body), 201)
    assert again["capture_id"] == res["capture_id"] and again["replayed"] is True
    assert await db.attendance_events.count_documents({"capture_id": res["capture_id"]}) == 1
    # QR: short-lived single-use token from the employee app
    await ok(await client.post("/channel-enrollments", headers=admin, json={"employee_id": e0["id"], "channel": "qr"}), 201)
    h0 = await login_as(client, e0["id"])
    qr = await ok(await client.post("/me/kiosk-qr", headers=h0))
    await ok(await client.post("/capture/identify", headers=dev_h(S["tok"]), json={"method": "qr", "qr_token": qr["qr_token"]}))
    r = await client.post("/capture/identify", headers=dev_h(S["tok"]), json={"method": "qr", "qr_token": qr["qr_token"]})
    assert r.json()["error"]["code"] == "IDENTIFY_FAILED"  # single use


async def test_card_mapping_and_unmapped_quarantine(client, admin):
    e2 = S["e"][2]
    card = await ok(await client.post("/access-cards", headers=admin, json={"card_uid": "04:A1:B2:C3", "employee_id": e2["id"]}), 201)
    assert card["card_uid"].endswith("B2C3") and card["card_uid"].startswith("*")
    r = await client.post("/access-cards", headers=admin, json={"card_uid": "04a1b2c3", "employee_id": S["e"][0]["id"]})
    assert r.json()["error"]["code"] == "CARD_IN_USE"
    who = await ok(await client.post("/capture/identify", headers=dev_h(S["tok"]), json={"method": "card", "card_uid": "04A1B2C3"}))
    assert who["employee"]["employee_code"] == e2["employee_code"]
    r = await client.post("/capture/identify", headers=dev_h(S["tok"]), json={"method": "card", "card_uid": "DEADBEEF"})
    assert r.json()["error"]["code"] == "UNMAPPED_CARD"
    # a swipe with an unmapped card is kept, quarantined, never guessed
    q = await ok(await client.post("/capture/punch", headers=dev_h(S["tok"]), json={
        "client_punch_id": "k1-card-x", "direction": "in", "device_time": iso(utcnow() - dt.timedelta(minutes=2)),
        "identify": {"method": "card", "card_uid": "DEADBEEF"}}), 201)
    assert q["status"] == "quarantined" and q["reason"] == "UNMAPPED_CARD" and q["employee_id"] is None
    assert not await db.attendance_events.find_one({"capture_id": q["capture_id"]})
    lst = await ok(await client.get("/capture/quarantine", headers=admin))
    assert any(i["id"] == q["capture_id"] for i in lst["items"])
    # IT resolves it onto the right employee -> forwarded to attendance (audited)
    res = await ok(await client.post(f"/capture/quarantine/{q['capture_id']}/resolve", headers=admin, json={
        "action": "assign", "employee_id": e2["id"], "notes": "temporary card issued at front desk"}))
    assert res["resolution"]["status"] == "resolved" and res["attendance"]["outcome"] == "recorded"
    ev = await db.attendance_events.find_one({"capture_id": q["capture_id"]})
    assert ev and ev["employee_id"] == e2["id"] and ev["source"] == "card"
    assert await db.audit_logs.find_one({"action": "capture.quarantine.assign", "entity_id": q["capture_id"]})
    r = await client.post(f"/capture/quarantine/{q['capture_id']}/resolve", headers=admin, json={"action": "dismiss", "notes": "again"})
    assert r.json()["error"]["code"] == "ALREADY_RESOLVED"


async def test_batch_ingestion_idempotency_dedup_and_skew(client, admin):
    e0, e2 = S["e"][0], S["e"][2]
    t = utcnow() - dt.timedelta(hours=3)
    logs = [
        {"client_punch_id": "k1-b-1", "direction": "in", "device_time": iso(t), "identify": {"method": "card", "card_uid": "04A1B2C3"}},
        {"client_punch_id": "k1-b-2", "direction": "in", "device_time": iso(t + dt.timedelta(seconds=5)),
         "identify": {"method": "card", "card_uid": "04A1B2C3"}},  # rapid double tap -> duplicate
        {"client_punch_id": "k1-b-3", "direction": "in", "device_time": iso(t), "identify": {"method": "card", "card_uid": "FFFF0001"}},
        {"client_punch_id": "k1-b-4", "direction": "out", "device_time": iso(t), "identify": {
            "method": "pin", "employee_code": e0["employee_code"], "pin": "9999"}},  # offline wrong PIN -> quarantined
    ]
    # make sure the dedup bucket is shared by the double tap (bucket = 60 s)
    if int(t.timestamp()) // 60 != int((t + dt.timedelta(seconds=5)).timestamp()) // 60:
        logs[1]["device_time"] = logs[0]["device_time"]
    res = await ok(await client.post("/attendance/devices/logs", headers=dev_h(S["tok"]),
                                     json={"logs": logs, "sent_at": iso(utcnow()), "pending_count": 0}))
    st = {r["client_punch_id"]: r for r in res["results"]}
    assert st["k1-b-1"]["status"] == "ingested" and st["k1-b-1"]["forwarded_to_attendance"] is True
    assert st["k1-b-2"]["status"] == "duplicate" and st["k1-b-2"]["duplicate_of"] == st["k1-b-1"]["capture_id"]
    assert st["k1-b-3"]["status"] == "quarantined" and st["k1-b-3"]["reason"] == "UNMAPPED_CARD"
    assert st["k1-b-4"]["status"] == "quarantined" and st["k1-b-4"]["reason"] == "IDENTIFY_FAILED"
    assert res["summary"]["ingested"] == 1 and res["summary"]["duplicate"] == 1 and res["summary"]["quarantined"] == 2
    assert await db.attendance_events.count_documents({"employee_id": e2["id"], "capture_id": {"$in": [
        st["k1-b-1"]["capture_id"], st["k1-b-2"]["capture_id"]]}}) == 1
    n_caps = await db.capture_logs.count_documents({})
    # re-sent batch (network partition) converges: same results, nothing new
    again = await ok(await client.post("/capture/sync", headers=dev_h(S["tok"]), json={"punches": logs}))
    assert all(r["replayed"] for r in again["results"])
    assert {r["client_punch_id"]: r["capture_id"] for r in again["results"]} == {k: v["capture_id"] for k, v in st.items()}
    assert await db.capture_logs.count_documents({}) == n_caps
    assert await db.audit_logs.count_documents({"action": "device.sync", "entity_id": S["kiosk"]["id"]}) >= 2
    # device clock 1 h ahead -> CLOCK_SKEW, quarantined for review (not fed to attendance)
    sk = await ok(await client.post("/attendance/devices/logs", headers=dev_h(S["tok"]), json={
        "sent_at": iso(utcnow() + dt.timedelta(hours=1)),
        "logs": [{"client_punch_id": "k1-s-1", "direction": "out", "device_time": iso(utcnow() + dt.timedelta(minutes=59)),
                  "identify": {"method": "card", "card_uid": "04A1B2C3"}}]}))
    assert sk["clock_skew"] is True and sk["results"][0]["status"] == "quarantined" and sk["results"][0]["reason"] == "CLOCK_SKEW"
    assert "CLOCK_SKEW" in sk["results"][0]["flags"]
    # sync status / monitoring
    await ok(await client.post(f"/devices/{S['kiosk']['id']}/heartbeat", headers=dev_h(S["tok"]), json={"battery": 80, "app_version": "1.2.0"}))
    ss = await ok(await client.get(f"/devices/{S['kiosk']['id']}/sync-status", headers=admin))
    assert ss["last_sync"] and ss["last_heartbeat"] and ss["quarantine_backlog"] >= 3
    health = await ok(await client.get("/devices/health", headers=admin))
    me = next(i for i in health["items"] if i["id"] == S["kiosk"]["id"])
    assert me["health"]["online"] is True and me["health"]["quarantine_backlog"] >= 3


async def test_offline_monitor_escalates_before_shift(client, admin):
    from app.modules.devices.jobs import health_monitor
    kid = S["kiosk"]["id"]
    old = utcnow() - dt.timedelta(minutes=30)
    await db.device_sync_status.update_one({"device_id": kid}, {"$set": {"last_heartbeat": old, "last_sync": old, "last_seen": old}})
    start = utcnow() + dt.timedelta(minutes=30)
    await db.roster_assignments.insert_one({"_id": new_id(), "employee_id": S["e"][2]["id"], "department_id": S["org"]["icu"]["id"],
                                            "facility_id": S["org"]["facility"]["id"], "date": start.date().isoformat(),
                                            "type": "shift", "status": "assigned", "shift_code": "M", "start_at": start,
                                            "end_at": start + dt.timedelta(hours=8)})
    assert await health_monitor() >= 1
    st = await db.device_sync_status.find_one({"device_id": kid})
    assert st["online"] is False
    assert await db.outbox.find_one({"event": "device.offline", "payload.device_id": kid})
    assert await db.notification_deliveries.find_one({"event": "device.offline.shift_change"})
    await ok(await client.post(f"/devices/{kid}/heartbeat", headers=dev_h(S["tok"]), json={}))
    assert (await db.device_sync_status.find_one({"device_id": kid}))["online"] is True
    assert await db.outbox.find_one({"event": "device.online", "payload.device_id": kid})


async def test_deenrol_on_separation(client, admin):
    e1 = S["e"][1]
    await ok(await client.post("/access-cards", headers=admin, json={"card_uid": "CAFE0011", "employee_id": e1["id"]}), 201)
    await ok(await client.post(f"/employees/{e1['id']}/lifecycle", headers=admin, json={
        "action": "terminate", "effective_date": utcnow().date().isoformat(), "reason": "contract ended"}))

    async def revoked():
        n_enr = await db.channel_enrollments.count_documents({"employee_id": e1["id"], "status": "active"})
        n_card = await db.access_cards.count_documents({"employee_id": e1["id"], "status": "active"})
        return n_enr == 0 and n_card == 0
    assert await wait_for(revoked)
    enr = await db.channel_enrollments.find_one({"_id": S["e1_enr"]["id"]})
    assert enr["status"] == "revoked" and enr["pin_hash"] is None
    r = await client.post("/capture/identify", headers=dev_h(S["tok"]), json={
        "method": "pin", "employee_code": e1["employee_code"], "pin": "7392"})
    assert r.json()["error"]["code"] == "IDENTIFY_FAILED"
    r = await client.post("/capture/identify", headers=dev_h(S["tok"]), json={"method": "card", "card_uid": "CAFE0011"})
    assert r.json()["error"]["code"] == "UNMAPPED_CARD"


# ---- screens: registry health, alerts, coverage, enrichment, kiosk session extras ------------------------
async def test_device_list_health_and_alerts(client, admin):
    kid = S["kiosk"]["id"]
    lst = await ok(await client.get("/devices", headers=admin, params={"q": "main gate"}))
    me = next(d for d in lst["items"] if d["id"] == kid)
    assert me["health_state"] in ("online", "degraded") and me["kiosk"]["identification_methods"] and "token_hash" not in me
    never = await ok(await client.post("/devices", headers=admin, json={"name": "Lab reader", "type": "reader", "serial_no": "LAB-RDR-1",
                                                                        "facility_id": S["org"]["facility"]["id"]}), 201)
    lst = await ok(await client.get("/devices", headers=admin, params={"q": "LAB-RDR"}))
    assert [d["health_state"] for d in lst["items"]] == ["never_seen"]
    # low battery + large buffer -> alerts; acknowledge one
    await ok(await client.post(f"/devices/{kid}/heartbeat", headers=dev_h(S["tok"]), json={"battery": 9, "pending_count": 250}))
    alerts = await ok(await client.get("/devices/alerts", headers=admin))
    mine = {a["type"]: a for a in alerts if a["device_id"] == kid}
    assert {"low_battery", "large_buffer"} <= set(mine) and mine["large_buffer"]["severity"] == "critical"
    acked = await ok(await client.post(f"/devices/alerts/{mine['low_battery']['id']}/ack", headers=admin))
    assert acked["acknowledged"] is True
    open_ = await ok(await client.get("/devices/alerts", headers=admin, params={"acknowledged": False}))
    assert all(a["id"] != mine["low_battery"]["id"] for a in open_)
    r = await client.post(f"/devices/alerts/{never['id']}:offline/ack", headers=admin)
    assert r.status_code == 404
    health = await ok(await client.get("/devices/health", headers=admin))
    assert "channel_volume" in health and health["as_of"] and any(i["health_state"] == "degraded" for i in health["items"])
    await ok(await client.post(f"/devices/{kid}/heartbeat", headers=dev_h(S["tok"]), json={"battery": 90, "pending_count": 0}))
    # config push is picked up by the device on its next config pull
    await ok(await client.post(f"/devices/{kid}/push-config", headers=admin))
    hb = await ok(await client.post(f"/devices/{kid}/heartbeat", headers=dev_h(S["tok"]), json={}))
    assert hb["config_push_requested"] is True
    cfg = await ok(await client.get("/capture/config", headers=dev_h(S["tok"])))
    assert cfg["facility_name"] and cfg["org_name"] and "auto_reset_seconds" in cfg["kiosk"]
    assert (await db.devices.find_one({"_id": kid}))["config_push_requested"] is False
    head = await login_as(client, S["head"]["_id"])
    assert (await client.get("/devices/alerts", headers=head)).status_code == 403


async def test_enrolment_coverage_cards_and_captures(client, admin):
    e0, e2 = S["e"][0], S["e"][2]
    cov = await ok(await client.get("/channel-enrollments/coverage", headers=admin))
    pin = next(c for c in cov["channels"] if c["channel"] == "kiosk_pin")
    assert cov["headcount"] >= 2 and pin["enrolled"] >= 1 and any(m["id"] == e2["id"] for m in cov["missing_pin"])
    enr = await ok(await client.get("/channel-enrollments", headers=admin, params={"q": e0["employee_code"]}))
    assert enr["items"] and all(i["employee"]["id"] == e0["id"] for i in enr["items"]) and "pin_hash" not in enr["items"][0]
    rid = next(i["id"] for i in enr["items"] if i["channel"] == "kiosk_pin")
    res = await ok(await client.post(f"/channel-enrollments/{rid}/reset-pin", headers=admin, json={"pin": "5937"}))
    assert res["ok"] is True and res["pin_set"] is True and res["locked_until"] is None
    cards = await ok(await client.get("/access-cards", headers=admin, params={"q": e2["employee_code"]}))
    card = next(c for c in cards["items"] if c["status"] == "active")
    assert card["employee"]["id"] == e2["id"] and card["card_uid"].startswith("*")
    rv = await ok(await client.post(f"/access-cards/{card['id']}/revoke", headers=admin, json={"reason": "lost"}))  # by id (UID is masked)
    assert rv["status"] == "revoked"
    logs = await ok(await client.get("/capture/logs", headers=admin, params={"channel": "card"}))
    assert logs["items"] and all(i["channel"] == "card" for i in logs["items"])
    assert any(i["device_name"] == "Main gate kiosk" for i in logs["items"])
    done = await ok(await client.get("/capture/quarantine", headers=admin, params={"resolved": True}))
    item = next(i for i in done["items"] if i["client_punch_id"] == "k1-card-x")
    assert item["resolution"]["employee"]["id"] == e2["id"] and item["resolution"]["by_name"]


async def test_kiosk_identify_extras(client, admin):
    e0 = S["e"][0]
    who = await ok(await client.post("/capture/identify", headers=dev_h(S["tok"]), json={
        "method": "pin", "employee_code": e0["employee_code"], "pin": "5937"}))
    assert set(who["employee"]) == {"name", "employee_code", "photo_file_id", "today_shift"}
    assert who["next_direction"] == "out" and who["last_punch"]["direction"] == "in"  # checked in via kiosk earlier
    assert who["department"] == "ICU" and who["designation"]
