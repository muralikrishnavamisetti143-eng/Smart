"""Module 10 — ESS & Mobile BFF (device binding, offline punch, home aggregation, approvals inbox, push)."""
import datetime as dt
import uuid

from app.core.database import db
from app.core.utils import new_id, today_local, utcnow
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
PWD = "Passw0rd!x"
LAT, LNG = 12.9716, 77.5946


async def _app_login(client, email, device_id, *, app_version="2.1.0", platform="android", **extra):
    body = {"email": email, "password": PWD, "device_id": device_id, "platform": platform, "app_version": app_version,
            "device_name": "Pixel", **extra}
    return await ok(await client.post("/app/auth/login", json=body))


def _h(tokens, device_id=None):
    h = {"Authorization": f"Bearer {tokens['access_token']}"}
    if device_id:
        h["X-Device-Id"] = device_id
    return h


def _punch(direction, at=None, **kw):
    body = {"client_punch_id": str(uuid.uuid4()), "direction": direction, "lat": LAT, "lng": LNG, "accuracy_m": 10, **kw}
    if at:
        body["captured_at"] = at.isoformat()
    return body


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["emp"] = await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name="Appuser")
    # "anywhere" work mode: the punch pipeline (owned by Attendance) accepts any location
    await db.employee_work_mode.insert_one({"_id": new_id(), "employee_id": S["emp"]["id"], "mode": "anywhere",
                                            "effective_from": "2026-01-01"})
    await login_as(client, S["emp"]["id"], PWD)
    await login_as(client, S["head"]["_id"], PWD)
    S["emp_user"] = await db.users.find_one({"employee_id": S["emp"]["id"]})
    S["head_user"] = await db.users.find_one({"employee_id": S["head"]["_id"]})


async def test_login_registers_device_and_force_update(client, admin):
    await ok(await client.put("/app/config", headers=admin, json={"min_version": {"android": "2.0.0"},
                                                                    "support_contacts": {"email": "it@kmh.in"}}))
    old = await _app_login(client, S["emp_user"]["email"], "dev-emp-0001", app_version="1.5.0",
                           biometric_template="AAAA")  # must never be stored
    assert old["access_token"] and old["refresh_token"] and old["force_update"] is True
    assert old["config"]["support_contacts"]["email"] == "it@kmh.in"
    dev = await db.app_devices.find_one({"device_id": "dev-emp-0001"})
    assert dev["status"] == "active" and dev["user_id"] == S["emp_user"]["_id"] and dev["platform"] == "android"
    assert not any("biometric" in k for k in dev)
    assert await db.app_sessions.find_one({"device_id": "dev-emp-0001", "revoked": False})
    assert await db.outbox.find_one({"event": "app.device.registered", "payload.device_id": "dev-emp-0001"})

    new = await _app_login(client, S["emp_user"]["email"], "dev-emp-0001", app_version="2.1.0")
    assert new["force_update"] is False
    S["t1"] = new
    pub = await ok(await client.get("/app/config", params={"platform": "android", "app_version": "1.9.9"}))
    assert pub["force_update"] is True and pub["min_version"]["android"] == "2.0.0"
    devices = await ok(await client.get("/app/devices", headers=_h(new)))
    assert [d["device_id"] for d in devices] == ["dev-emp-0001"] and devices[0]["app_version"] == "2.1.0"
    # bad password -> no tokens, no device
    r = await client.post("/app/auth/login", json={"email": S["emp_user"]["email"], "password": "nope", "device_id": "dev-x-0001",
                                                   "platform": "ios"})
    assert r.status_code == 401 and not await db.app_devices.find_one({"device_id": "dev-x-0001"})


async def test_revoked_device_cannot_punch_or_refresh(client, admin):
    t = await _app_login(client, S["emp_user"]["email"], "dev-emp-0002")
    ev = await ok(await client.post("/app/punch", headers=_h(t, "dev-emp-0002"), json=_punch("in")), 201)
    assert ev["validation"] in ("accepted", "flagged") and ev["duplicate"] is False
    # punching needs a registered device
    r = await client.post("/app/punch", headers=_h(t), json=_punch("out"))
    assert r.status_code == 403 and r.json()["error"]["code"] == "DEVICE_NOT_REGISTERED"

    # another employee cannot revoke (or even see) my device; IT (user.manage) can, with remote wipe
    th = await _app_login(client, S["head_user"]["email"], "dev-head-0001")
    assert (await client.delete("/app/devices/dev-emp-0002", headers=_h(th))).status_code == 404
    rv = await ok(await client.request("DELETE", "/app/devices/dev-emp-0002", headers=admin, json={"reason": "lost phone"}))
    assert rv["status"] == "revoked" and rv["wipe_requested"] is True

    r = await client.post("/app/punch", headers=_h(t, "dev-emp-0002"), json=_punch("out"))
    assert r.status_code == 403 and r.json()["error"]["code"] == "DEVICE_REVOKED"
    r = await client.post("/app/auth/refresh", json={"refresh_token": t["refresh_token"]})
    assert r.status_code == 403 and r.json()["error"]["code"] == "DEVICE_REVOKED"
    # any app call carrying the revoked device id is refused; heartbeat tells the app to wipe
    r = await client.get("/app/home", headers=_h(t, "dev-emp-0002"))
    assert r.json()["error"]["code"] == "DEVICE_REVOKED"
    hb = await ok(await client.post("/app/devices/heartbeat", headers=_h(S["t1"]), json={"device_id": "dev-emp-0002"}))
    assert hb["status"] == "revoked" and hb["wipe"] is True
    assert await db.app_sessions.count_documents({"device_id": "dev-emp-0002", "revoked": False}) == 0
    # the still-active device keeps working: refresh rotates
    t1 = await ok(await client.post("/app/auth/refresh", json={"refresh_token": S["t1"]["refresh_token"]}))
    S["t1"] = {**S["t1"], **t1}


async def test_offline_punch_sync_idempotent(client, admin):
    t = S["t1"]
    now = utcnow()
    batch = {"device_id": "dev-emp-0001", "items": [
        _punch("in", now - dt.timedelta(hours=3)),
        _punch("out", now - dt.timedelta(hours=2)),
        {"client_punch_id": str(uuid.uuid4()), "direction": "in", "captured_at": (now - dt.timedelta(hours=1)).isoformat()},
    ]}
    res = await ok(await client.post("/app/punch/sync", headers=_h(t), json=batch))
    r = res["results"]
    assert [x["status"] for x in r[:2]] in (["accepted", "accepted"], ["accepted", "flagged"], ["flagged", "flagged"],
                                            ["flagged", "accepted"])
    assert r[2]["status"] == "rejected" and r[2]["code"] == "LOCATION_REQUIRED" and r[2]["ack"] is True
    assert all(x["ack"] for x in r) and len(res["acknowledged"]) == 3
    again = await ok(await client.post("/app/punch/sync", headers=_h(t), json=batch))
    r2 = again["results"]
    assert [x["status"] for x in r2[:2]] == ["duplicate", "duplicate"]
    assert [x["event_id"] for x in r2[:2]] == [x["event_id"] for x in r[:2]]
    assert r2[2]["code"] == "LOCATION_REQUIRED"
    ids = [i["client_punch_id"] for i in batch["items"][:2]]
    assert await db.attendance_events.count_documents({"client_punch_id": {"$in": ids}}) == 2


async def test_home_aggregation_fail_soft(client, admin, monkeypatch):
    from app.modules.ess import views

    async def broken(p):
        raise RuntimeError("payroll is down")

    monkeypatch.setitem(views.HOME_SECTIONS, "payslip", broken)
    home = await ok(await client.get("/app/home", headers=_h(S["t1"], "dev-emp-0001")))
    errs = {e["section"]: e for e in home["errors"]}
    assert set(errs) == {"payslip"}, home["errors"]  # only the failing card degrades
    assert errs["payslip"]["code"] == "SECTION_UNAVAILABLE" and "payroll" not in errs["payslip"]["message"]
    secs = home["sections"]
    assert secs["payslip"] is None
    assert secs["today"]["punch_state"] in ("checked_in", "checked_out") and secs["today"]["date"] == today_local().isoformat()
    assert "notifications" not in errs and secs["notifications"]["unread_count"] >= 0
    assert "approvals" not in errs and secs["approvals"]["pending_count"] == 0
    assert set(secs) >= {"leave_balances", "compliance", "announcements", "birthdays", "tickets"}


async def test_approvals_inbox_and_decide(client, admin):
    y = (today_local() - dt.timedelta(days=1)).isoformat()
    emp_h = _h(S["t1"])
    reg = await ok(await client.post("/attendance/regularizations", headers=emp_h, json={
        "work_date": y, "requested_in": f"{y}T03:00:00+00:00", "requested_out": f"{y}T11:00:00+00:00",
        "reason": "phone battery died"}), 201)
    th = await _app_login(client, S["head_user"]["email"], "dev-head-0001")
    inbox = await ok(await client.get("/app/approvals", headers=_h(th, "dev-head-0001")))
    item = next(i for i in inbox["items"] if i["record_id"] == reg["id"])
    assert item["kind"] == "regularization" and item["instance_id"] == reg["workflow_instance_id"]
    assert item["requester"]["name"].startswith("Appuser") and item["deep_link"]["kind"] == "regularization"
    # the requester cannot decide their own item
    r = await client.post(f"/app/approvals/{item['instance_id']}/decide", headers=emp_h, json={"decision": "approve"})
    assert r.status_code == 403
    home = await ok(await client.get("/app/home", headers=_h(th)))
    assert home["sections"]["approvals"]["pending_count"] >= 1

    res = await ok(await client.post(f"/app/approvals/{item['instance_id']}/decide", headers=_h(th, "dev-head-0001"),
                                     json={"decision": "approve", "comment": "ok"}))
    assert res["status"] == "approved" and res["record"]["status"] == "approved"
    assert (await db.regularizations.find_one({"_id": reg["id"]}))["status"] == "approved"
    again = await ok(await client.post(f"/app/approvals/{item['instance_id']}/decide", headers=_h(th),
                                       json={"decision": "approve"}))
    assert again["already_actioned"] is True and again["status"] == "approved"
    inbox = await ok(await client.get("/app/approvals", headers=_h(th)))
    assert not any(i["record_id"] == reg["id"] for i in inbox["items"])


async def test_push_token_and_adapter(client, admin):
    from app.shared.notifications import notify
    t = S["t1"]
    await ok(await client.put("/app/push-token", headers=_h(t), json={"device_id": "dev-emp-0001", "token": "fcm-token-abc123",
                                                                     "provider": "fcm"}))
    # a revoked device cannot register a token
    r = await client.put("/app/push-token", headers=_h(t), json={"device_id": "dev-emp-0002", "token": "fcm-token-zzz999"})
    assert r.json()["error"]["code"] == "DEVICE_REVOKED"
    uid = S["emp_user"]["_id"]
    await notify("test.ping", user_ids=[uid], channels=("push",), title="Hello", body="secret body", dedupe_key="ess-ping-1")
    tok = await db.push_tokens.find_one({"token": "fcm-token-abc123"})
    assert tok["status"] == "active" and tok["last_delivered_at"] is not None
    assert await db.outbox.find_one({"event": "push.delivered", "payload.user_id": uid, "payload.event": "test.ping"})
    # quiet hours suppress non-critical pushes; critical events still go through
    await ok(await client.put("/app/notification-prefs", headers=_h(t), json={"quiet_hours": {"start": "00:00", "end": "23:59"}}))
    prefs = await db.notification_prefs.find_one({"user_id": uid})
    assert prefs["quiet_hours"]["start"] == "00:00"
    before = await db.outbox.count_documents({"event": "push.delivered", "payload.user_id": uid})
    await notify("test.ping", user_ids=[uid], channels=("push",), title="Quiet", dedupe_key="ess-ping-2")
    assert await db.outbox.count_documents({"event": "push.delivered", "payload.user_id": uid}) == before
    await notify("roster.published", user_ids=[uid], channels=("push",), title="Roster out", dedupe_key="ess-ping-3")
    assert await db.outbox.count_documents({"event": "push.delivered", "payload.user_id": uid}) == before + 1
    # logout deregisters the device's push token and revokes its session
    await ok(await client.post("/app/auth/logout", headers=_h(t), json={"refresh_token": t["refresh_token"],
                                                                       "device_id": "dev-emp-0001"}))
    assert (await db.push_tokens.find_one({"token": "fcm-token-abc123"}))["status"] == "revoked"
    assert await db.app_sessions.count_documents({"device_id": "dev-emp-0001", "revoked": False}) == 0


async def test_pass_through_views(client, admin):
    t = await _app_login(client, S["emp_user"]["email"], "dev-emp-0001")
    h = _h(t, "dev-emp-0001")
    prof = await ok(await client.get("/app/profile", headers=h))
    nid = prof["identity"].get("national_id")
    assert nid is None or nid.startswith("X")
    att = await ok(await client.get("/app/attendance", headers=h))
    assert "dailies" in att and all("location" not in e for e in att["events"])
    assert isinstance(await ok(await client.get("/app/roster", headers=h)), list)
    assert isinstance(await ok(await client.get("/app/payslips", headers=h)), list)
    notes = await ok(await client.get("/app/notifications", headers=h))
    assert "unread_count" in notes
    docs = await ok(await client.get("/app/documents", headers=h))
    assert "documents" in docs and "acknowledgements" in docs


# ---- web portal: shared approvals inbox, sessions, notification preferences, My Requests ----------------
async def test_web_inbox_display_fields_and_history(client, admin):
    emp_h = await login_as(client, S["emp"]["id"], PWD)
    head_h = await login_as(client, S["head"]["_id"], PWD)
    y = (today_local() - dt.timedelta(days=2)).isoformat()
    reg = await ok(await client.post("/attendance/regularizations", headers=emp_h, json={
        "work_date": y, "requested_in": f"{y}T03:00:00+00:00", "requested_out": f"{y}T11:00:00+00:00",
        "reason": "forgot to punch"}), 201)
    inbox = await ok(await client.get("/app/approvals", headers=head_h))
    item = next(i for i in inbox["items"] if i["record_id"] == reg["id"])
    assert item["module"] == "attendance" and item["link"] == "/attendance/regularizations" and item["status"] == "pending"
    assert item["step_no"] == 1 and item["total_steps"] >= 1 and item["title"].startswith("Attendance regularisation — Appuser")
    assert item["requester_ref"]["id"] == S["emp"]["id"] and item["requester_ref"]["department"]
    mine = await ok(await client.get("/approvals/mine", headers=head_h))
    m = next(i for i in mine["items"] if i["id"] == item["instance_id"])
    assert m["requester"]["name"].startswith("Appuser") and m["module"] == "attendance"
    await ok(await client.post(f"/app/approvals/{item['instance_id']}/decide", headers=head_h,
                               json={"decision": "reject", "comment": "no evidence"}))
    assert (await db.regularizations.find_one({"_id": reg["id"]}))["status"] == "rejected"  # source record updated
    decided = await ok(await client.get("/approvals/mine", headers=head_h, params={"status": "decided"}))
    d = next(i for i in decided["items"] if i["id"] == item["instance_id"])
    assert d["status"] == "rejected" and d["decision_comment"] == "no evidence"
    assert d["decided_by_employee_id"] == S["head"]["_id"] and d["decided_at"]
    assert not any(i["id"] == item["instance_id"] for i in (await ok(await client.get("/approvals/mine", headers=head_h)))["items"])
    req = await ok(await client.get("/approvals/requested", headers=emp_h))
    assert next(i for i in req["items"] if i["id"] == item["instance_id"])["title"].startswith("Attendance")
    assert (await client.get("/approvals/mine", headers=head_h, params={"status": "bogus"})).status_code == 422


async def test_web_sessions_list_and_revoke(client, admin):
    email = S["emp_user"]["email"]
    a = await ok(await client.post("/auth/login", json={"email": email, "password": PWD},
                                   headers={"user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0"}))
    b = await ok(await client.post("/auth/login", json={"email": email, "password": PWD},
                                   headers={"user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17) Version/17.0 Safari/604"}))
    ha = {"Authorization": f"Bearer {a['access_token']}", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0"}
    sessions = await ok(await client.get("/me/devices", headers=ha))
    cur = [s for s in sessions if s["current"]]
    assert len(cur) == 1 and cur[0]["device_name"] == "Windows PC" and cur[0]["client"].startswith("Chrome")
    phone = next(s for s in sessions if s["device_name"] == "iPhone")
    assert "•••" in phone["ip_masked"] or phone["ip_masked"] == "—"
    r = await client.delete(f"/me/devices/{cur[0]['id']}", headers=ha)
    assert r.status_code == 409 and r.json()["error"]["code"] == "CURRENT_SESSION"
    await ok(await client.delete(f"/me/devices/{phone['id']}", headers=ha))
    r = await client.post("/auth/refresh", json={"refresh_token": b["refresh_token"]})
    assert r.status_code == 401  # the remote session is signed out
    assert (await client.delete("/me/devices/not-mine", headers=ha)).status_code == 404
    out_ = await ok(await client.post("/me/devices/revoke-others", headers=ha))
    assert out_["revoked"] >= 0
    assert [s for s in await ok(await client.get("/me/devices", headers=ha)) if not s["current"]] == []


async def test_notification_preferences(client, admin):
    h = await login_as(client, S["emp"]["id"], PWD)
    prefs = await ok(await client.get("/me/notification-preferences", headers=h))
    cats = {c["category"]: c for c in prefs["categories"]}
    assert cats["roster"]["mandatory"] is True and cats["roster"]["channels"]["in_app"] is True
    r = await client.put("/me/notification-preferences", headers=h, json={
        "categories": [{"category": "roster", "channels": {"in_app": False}}]})
    assert r.json()["error"]["code"] == "MANDATORY_CATEGORY"
    saved = await ok(await client.put("/me/notification-preferences", headers=h, json={
        "categories": [{"category": "birthdays", "channels": {"in_app": True, "email": False, "push": False, "sms": False}},
                       {"category": "leave", "channels": {"in_app": True, "email": True, "push": False, "sms": False}}],
        "quiet_hours": {"enabled": True, "start": "22:00", "end": "06:00"}}))
    assert {c["category"]: c for c in saved["categories"]}["leave"]["channels"]["push"] is False
    doc = await db.notification_prefs.find_one({"user_id": S["emp_user"]["_id"]})
    assert "birthday.reminder" in doc["muted_events"] and "leave.approved" not in doc["muted_events"]
    assert doc["quiet_hours"] == {"enabled": True, "start": "22:00", "end": "06:00"}
    # the app view of the same shared document still works
    assert (await ok(await client.get("/app/notification-prefs", headers=h)))["quiet_hours"]["start"] == "22:00"


async def test_notifications_have_portal_links(client, admin):
    from app.shared.notifications import notify
    uid = S["emp_user"]["_id"]
    await notify("approval.pending", user_ids=[uid], title="Approval pending", data={"instance_id": "x"}, dedupe_key="ess-l-1")
    await notify("announcement.published", user_ids=[uid], title="News", data={"announcement_id": "a1"}, dedupe_key="ess-l-2")
    h = await login_as(client, S["emp"]["id"], PWD)
    res = await ok(await client.get("/notifications", headers=h, params={"page_size": 50}))
    links = {n["title"]: n["link"] for n in res["items"]}
    assert links["Approval pending"] == "/approvals" and links["News"] == "/announcements/a1"
    assert res["unread"] == res["unread_count"] >= 2


async def test_my_requests_hub(client, admin):
    h = await login_as(client, S["emp"]["id"], PWD)
    if not await db.ticket_teams.find_one({"code": "ess_it"}):
        await ok(await client.post("/admin/ticket-teams", headers=admin, json={"code": "ess_it", "name": "IT", "member_user_ids": []}), 201)
        await ok(await client.post("/admin/ticket-categories", headers=admin, json={
            "code": "ESS-IT", "name": "IT", "kind": "it", "team_code": "ess_it", "subcategories": [{"code": "Printer", "name": "Printer"}]}), 201)
    t = await ok(await client.post("/assistance-requests", headers=h, json={
        "category_code": "ESS-IT", "subcategory_code": "Printer", "subject": "Printer jam", "description": "jams often"}), 201)
    hub = await ok(await client.get("/app/requests", headers=h))
    item = next(i for i in hub["items"] if i["id"] == t["id"])
    assert item["kind"] == "helpdesk" and item["link"] == f"/helpdesk/{t['id']}" and item["category"] == "IT · Printer"
    assert item["timeline"][0]["title"] == "Request raised"
    assert t["id"] in {i["id"] for i in (await ok(await client.get("/app/requests", headers=h, params={"status": "open"})))["items"]}
    assert t["id"] not in {i["id"] for i in (await ok(await client.get("/app/requests", headers=h, params={"status": "closed"})))["items"]}
    assert (await ok(await client.get("/app/requests", headers=h, params={"kind": "separation"})))["total"] == 0
