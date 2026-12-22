"""Geo Policies: versioned drafts / publish, automatic assignment by work preference (+ override), the punch engine
(inside/outside rules, device restriction), multi-session worked time, out-of-location time, location-ping auto
punch-out and the end-of-day auto punch-out job."""
import datetime as dt
import uuid

import pytest

from app.core.database import db
from app.core.utils import new_id, org_tz, today_local, utcnow
from app.modules.attendance import geo_policies
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
OFFICE = {"lat": 17.4400, "lng": 78.3800}
INSIDE = {"lat": 17.4401, "lng": 78.3801}
FAR = {"lat": 17.5000, "lng": 78.5000}


def _early_morning() -> bool:
    """Punch scenarios use times up to an hour ago; just after midnight they would land on yesterday."""
    return dt.datetime.now(org_tz()).hour < 2


def _ago(minutes: float) -> str:
    return (utcnow() - dt.timedelta(minutes=minutes)).isoformat()


async def _punch(h: dict, direction: str, where: dict | None, minutes_ago: float, source: str = "mobile"):
    body = {"client_punch_id": str(uuid.uuid4()), "direction": direction, "source": source, "timestamp": _ago(minutes_ago)}
    if where:
        body.update(where, accuracy_m=10)
    return await S["client"].post("/attendance/punch", headers=h, json=body)


async def test_setup(client, admin):
    S["client"] = client
    org = S["org"] = await make_org(client, admin)
    head = await head_of(client, admin, org)
    S["fence"] = await ok(await client.post("/attendance/geofences", headers=admin, json={
        "type": "facility", "name": "HYD Office", "facility_id": org["facility"]["id"], "center": OFFICE, "radius_m": 100,
        "effective_from": "2026-01-01"}), 201)
    for key, pref in (("off", "office"), ("rem", "remote"), ("hyb", "hybrid"), ("none", None)):
        e = await make_active_employee(client, admin, org, first_name=f"Geo{key.title()}", manager_id=head["_id"])
        await db.employees.update_one({"_id": e["id"]}, {"$set": {"employment.work_preference": pref}})
        S[key] = e["id"]
    S["home"] = await ok(await client.post("/attendance/geofences", headers=admin, json={
        "type": "home", "name": "Home - GeoRem", "employee_id": S["rem"], "center": {"lat": 17.39, "lng": 78.47}, "radius_m": 80,
        "effective_from": "2026-01-01"}), 201)


async def test_create_draft_publish_versions(client, admin):
    fid = S["fence"]["id"]
    cfg = {"location_ids": [fid], "punch_in_rule": "inside_only", "punch_out_rule": "anywhere", "device": "both",
           "gps_accuracy_m": 100, "auto_punch_out": {"enabled": True, "outside_minutes": 5}}
    pol = await ok(await client.post("/attendance/geo-policies", headers=admin, json={
        "name": "Office Policy", "description": "HQ staff", "mode": "office", "effective_from": "2026-01-01", "config": cfg}), 201)
    assert pol["current_version"] is None and pol["draft_version"] == 1 and pol["version_label"] == "draft v1"
    assert pol["mode_label"] == "Office" and pol["locations"] == [{"id": fid, "name": "HYD Office", "radius_m": 100}]
    pid = S["office_policy"] = pol["id"]
    # no published version yet: nobody is on it, punching stays on the legacy pipeline
    emp = await db.employees.find_one({"_id": S["off"]})
    assert await geo_policies.policy_for(emp, today_local().isoformat()) == (None, None)

    pub = await ok(await client.post(f"/attendance/geo-policies/{pid}/publish", headers=admin))
    assert pub["current_version"] == 1 and pub["draft_version"] is None and pub["version_label"] == "v1 (published)"
    r = await client.post(f"/attendance/geo-policies/{pid}/publish", headers=admin)
    assert r.status_code == 422 and r.json()["error"]["code"] == "NO_DRAFT"

    d2 = await ok(await client.put(f"/attendance/geo-policies/{pid}/draft", headers=admin, json={
        "config": {**cfg, "gps_accuracy_m": 80}, "name": "Office Policy HQ"}))
    assert d2["current_version"] == 1 and d2["draft_version"] == 2 and d2["version_label"] == "v1 (published) · draft v2"
    assert d2["name"] == "Office Policy HQ"
    assert d2["current"]["config"]["gps_accuracy_m"] == 100 and d2["draft"]["config"]["gps_accuracy_m"] == 80
    r = await client.put(f"/attendance/geo-policies/{pid}/draft", headers=admin, json={"mode": "hybrid"})
    assert r.json()["error"]["code"] == "MODE_LOCKED"
    lst = await ok(await client.get("/attendance/geo-policies", headers=admin))
    row = next(x for x in lst if x["id"] == pid)
    assert row["version_label"] == "v1 (published) · draft v2" and row["status"] == "active"

    pub2 = await ok(await client.post(f"/attendance/geo-policies/{pid}/publish", headers=admin))
    assert pub2["current_version"] == 2 and pub2["draft_version"] is None
    v = {x["version"]: x for x in pub2["versions"]}
    assert v[1]["status"] == v[2]["status"] == "published" and v[1]["config"]["gps_accuracy_m"] == 100  # v1 untouched
    assert v[2]["published_by"] and v[2]["published_at"]

    # publishing an office policy without locations is refused; a draft may be incomplete
    bad = await ok(await client.post("/attendance/geo-policies", headers=admin, json={
        "name": "Empty office", "mode": "office", "effective_from": "2026-01-01"}), 201)
    r = await client.post(f"/attendance/geo-policies/{bad['id']}/publish", headers=admin)
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"
    await ok(await client.delete(f"/attendance/geo-policies/{bad['id']}", headers=admin))
    assert bad["id"] not in [x["id"] for x in await ok(await client.get("/attendance/geo-policies", headers=admin))]
    h = await login_as(client, S["none"])
    assert (await client.post("/attendance/geo-policies", headers=h, json={
        "name": "Nope", "mode": "office", "effective_from": "2026-01-01"})).status_code == 403


async def test_assignment_by_work_preference_and_override(client, admin):
    today = today_local().isoformat()
    wfh = await ok(await client.post("/attendance/geo-policies", headers=admin, json={
        "name": "WFH mobile only", "mode": "work_from_home", "effective_from": "2026-01-01",
        "config": {"device": "mobile", "home_radius_m": 150}}), 201)
    await ok(await client.post(f"/attendance/geo-policies/{wfh['id']}/publish", headers=admin))
    S["wfh_policy"] = wfh["id"]
    hyb = await ok(await client.post("/attendance/geo-policies", headers=admin, json={
        "name": "Hybrid all week", "mode": "hybrid", "effective_from": "2026-01-01",
        "config": {"location_ids": [S["fence"]["id"]], "hybrid": {"office_days": [0, 1, 2, 3, 4, 5, 6]}}}), 201)
    await ok(await client.post(f"/attendance/geo-policies/{hyb['id']}/publish", headers=admin))
    S["hyb_policy"] = hyb["id"]

    async def on(emp_key):
        pol, cfg = await geo_policies.policy_for(await db.employees.find_one({"_id": S[emp_key]}), today)
        return pol["_id"] if pol else None

    assert await on("off") == S["office_policy"] and await on("hyb") == hyb["id"]
    assert await on("rem") == wfh["id"]  # remote -> work from home while no "anywhere" policy exists
    assert await on("none") is None

    # device restriction: the WFH policy allows mobile only
    if not _early_morning():
        hr = await login_as(client, S["rem"])
        r = await _punch(hr, "in", None, 1, source="web")
        assert r.status_code == 422 and r.json()["error"]["code"] == "DEVICE_NOT_ALLOWED"

    anyw = await ok(await client.post("/attendance/geo-policies", headers=admin, json={
        "name": "Anywhere", "mode": "anywhere", "effective_from": "2026-01-01",
        "config": {"location_ids": [S["fence"]["id"]], "punch_in_rule": "inside_only"}}), 201)
    assert anyw["draft"]["config"]["punch_in_rule"] == "anywhere"  # anywhere mode never restricts the punch
    await ok(await client.post(f"/attendance/geo-policies/{anyw['id']}/publish", headers=admin))
    S["any_policy"] = anyw["id"]
    assert await on("rem") == anyw["id"]  # remote prefers an "anywhere" policy when one exists

    await ok(await client.put("/attendance/geo-policies/overrides", headers=admin, json={"employee_ids": [S["none"]], "policy_id": wfh["id"]}))
    assert await on("none") == wfh["id"]
    emps = await ok(await client.get(f"/attendance/geo-policies/{wfh['id']}/employees", headers=admin))
    assert [(x["employee"]["id"], x["via"]) for x in emps] == [(S["none"], "override")]
    lst = {x["id"]: x for x in await ok(await client.get("/attendance/geo-policies", headers=admin))}
    assert lst[wfh["id"]]["employee_count"] == 1 and lst[S["office_policy"]]["employee_count"] >= 1
    await ok(await client.put("/attendance/geo-policies/overrides", headers=admin, json={"employee_ids": [S["none"]], "policy_id": None}))
    assert await on("none") is None
    # soft delete: an overridden employee falls back to the automatic policy
    await ok(await client.put("/attendance/geo-policies/overrides", headers=admin, json={"employee_ids": [S["off"]], "policy_id": wfh["id"]}))
    assert await on("off") == wfh["id"]
    await ok(await client.delete(f"/attendance/geo-policies/{wfh['id']}", headers=admin))
    assert await on("off") == S["office_policy"]
    assert (await client.get(f"/attendance/geo-policies/{wfh['id']}", headers=admin)).status_code == 404


async def test_punch_rules_and_sessions(client, admin):
    if _early_morning():
        pytest.skip("punch scenario needs an hour of today behind us")
    h = await login_as(client, S["off"])
    r = await _punch(h, "in", FAR, 55)
    assert r.status_code == 422 and r.json()["error"]["code"] == "OUTSIDE_GEOFENCE"  # inside_only punch-in
    ev = await ok(await _punch(h, "in", INSIDE, 50), 201)
    assert ev["inside_fence"] is True and ev["validation"] == "accepted" and ev["geo_policy_id"] == S["office_policy"]
    assert ev["geo_policy_version"] == 2 and ev["auto"] is False
    out_far = await ok(await _punch(h, "out", FAR, 40), 201)  # punch-out rule: anywhere
    assert out_far["validation"] == "accepted" and out_far["inside_fence"] is False
    await ok(await _punch(h, "in", INSIDE, 30), 201)
    await ok(await _punch(h, "out", INSIDE, 20), 201)
    await ok(await _punch(h, "in", INSIDE, 10), 201)
    stored = await db.attendance_events.find_one({"_id": ev["id"]})
    assert "selfie_file_id" not in stored
    d = await db.attendance_daily.find_one({"employee_id": S["off"], "work_date": ev["work_date"]})
    # 2 closed sessions of 10 min each (not first-in -> last-out = 30), third session still open
    assert d["worked_minutes"] == 20 and len(d["sessions"]) == 3 and d["sessions"][2]["out_at"] is None
    assert d["punch_in_count"] == 3 and d["punch_out_count"] == 2
    assert d["in_progress"] is True and d["status"] == "in_progress" and d["geo_policy_id"] == S["office_policy"]
    assert d["sessions"][0]["in_inside"] is True and d["sessions"][0]["out_inside"] is False
    assert d["out_of_location_minutes"] == 0
    S["work_date"] = ev["work_date"]

    # anywhere: an outside punch is accepted and counted as out-of-location time
    hr = await login_as(client, S["rem"])
    a_in = await ok(await _punch(hr, "in", FAR, 30), 201)
    assert a_in["validation"] == "accepted" and a_in["inside_fence"] is False
    await ok(await _punch(hr, "out", FAR, 20), 201)
    d = await db.attendance_daily.find_one({"employee_id": S["rem"], "work_date": a_in["work_date"]})
    assert d["worked_minutes"] == 10 and d["out_of_location_minutes"] == 10 and d["in_progress"] is False

    # hybrid: office day -> schedule office, inside the office fence
    hh = await login_as(client, S["hyb"])
    hev = await ok(await _punch(hh, "in", INSIDE, 15), 201)
    assert hev["inside_fence"] is True
    d = await db.attendance_daily.find_one({"employee_id": S["hyb"], "work_date": hev["work_date"]})
    assert d["schedule"] == "office" and d["geo_policy_id"] == S["hyb_policy"]

    # no geo policy: exactly the legacy behaviour (web punch without location is flagged)
    hn = await login_as(client, S["none"])
    lev = await ok(await _punch(hn, "in", None, 5, source="web"), 201)
    assert lev["validation"] == "flagged" and lev["reason_code"] == "WEB_NO_LOCATION" and lev["geo_policy_id"] is None


async def test_location_ping_auto_punch_out(client, admin):
    if _early_morning() or "work_date" not in S:
        pytest.skip("needs the open session from the punch scenario")
    h = await login_as(client, S["off"])

    async def ping(where, minutes_ago):
        return await ok(await client.post("/attendance/location-ping", headers=h, json={**where, "accuracy_m": 10, "timestamp": _ago(minutes_ago)}))

    p = await ping(FAR, 9)
    assert p["tracking"] is True and p["inside"] is False
    assert (await ping(INSIDE, 7))["inside"] is True  # back inside: 2 minutes outside
    await ping(FAR, 6)
    p = await ping(FAR, 3)
    assert p["tracking"] is True and not p.get("auto_punched_out")  # 3 of the allowed 5 minutes
    p = await ping(FAR, 0.5)
    assert p["auto_punched_out"] is True and p["punched_in"] is False
    auto = await db.attendance_events.find_one({"employee_id": S["off"], "work_date": S["work_date"], "auto": True})
    assert auto["direction"] == "out" and auto["auto_reason"] == "outside_area" and auto["location"] is None
    assert abs((utcnow() - auto["timestamp"]).total_seconds() - 6 * 60) < 30  # at the moment the employee left
    d = await db.attendance_daily.find_one({"employee_id": S["off"], "work_date": S["work_date"]})
    assert d["in_progress"] is False and d["sessions"][-1]["auto_out"] is True and "AUTO_PUNCH_OUT" in d["exceptions"]
    assert d["worked_minutes"] == 24 and d["out_of_location_minutes"] == 2
    user = await db.users.find_one({"employee_id": S["off"]})
    note = await db.notifications.find_one({"user_id": user["_id"], "event": "attendance.auto_punch_out"})
    assert note and note["title"] == "You are outside the permitted area"
    # not punched in any more: pings are not stored; punching in again must be inside
    assert (await ping(FAR, 0))["tracking"] is False
    r = await _punch(h, "in", FAR, 0)
    assert r.json()["error"]["code"] == "OUTSIDE_GEOFENCE"
    assert await db.attendance_location_pings.count_documents({"employee_id": S["off"]}) == 5


async def test_end_of_day_auto_punch_out_job(client, admin):
    from app.modules.attendance.jobs import end_of_day_auto_out
    y = (today_local() - dt.timedelta(days=1)).isoformat()
    t_in = dt.datetime.combine(dt.date.fromisoformat(y), dt.time(9, 0), org_tz()).astimezone(dt.UTC)
    await db.attendance_events.insert_one({"_id": new_id(), "employee_id": S["hyb"], "work_date": y, "direction": "in",
                                           "timestamp": t_in, "validation": "accepted", "source": "mobile", "inside_fence": True,
                                           "geo_policy_id": S["hyb_policy"], "geo_policy_version": 1, "auto": False})
    assert await end_of_day_auto_out(now=t_in + dt.timedelta(hours=1)) == 0  # too early: the day is not over
    assert await end_of_day_auto_out() >= 1
    auto = await db.attendance_events.find_one({"employee_id": S["hyb"], "work_date": y, "auto": True})
    assert auto["auto_reason"] == "end_of_day" and t_in < auto["timestamp"] <= geo_policies.local_day_end(y)
    d = await db.attendance_daily.find_one({"employee_id": S["hyb"], "work_date": y})
    assert d["sessions"][0]["auto_out"] is True and "AUTO_PUNCH_OUT" in d["exceptions"] and d["worked_minutes"] > 0
    await end_of_day_auto_out()  # idempotent: the session is closed now
    assert await db.attendance_events.count_documents({"employee_id": S["hyb"], "work_date": y, "auto": True}) == 1
    user = await db.users.find_one({"employee_id": S["hyb"]})
    assert await db.notifications.find_one({"user_id": user["_id"], "event": "attendance.auto_punch_out"})
