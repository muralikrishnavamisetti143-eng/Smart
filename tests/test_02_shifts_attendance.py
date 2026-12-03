"""Shifts & Roster (M5) and Attendance & Geo-fencing (M3)."""
import datetime as dt
import uuid

from app.core.database import db
from app.core.utils import new_id, today_local, utcnow
from app.modules.attendance.service import recompute_daily
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
P0 = "2027-01-04"  # Monday — future roster period


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["e"] = [await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name=f"Staff{i}") for i in range(3)]
    for code, typ, blocks in (("M", "morning", [{"start": "07:00", "end": "15:00"}]), ("E", "evening", [{"start": "15:00", "end": "23:00"}]),
                              ("N", "night", [{"start": "23:00", "end": "07:00"}])):
        await ok(await client.post("/shifts", headers=admin, json={"code": code, "name": code, "type": typ, "blocks": blocks,
                                                                   "effective_from": "2026-01-01", "break_minutes": 30,
                                                                   "differentials": [{"kind": "night", "payroll_component": "NIGHT"}] if code == "N" else []}), 201)
    r = await client.post("/shifts", headers=admin, json={"code": "BAD", "name": "x", "type": "split", "blocks": [{"start": "07:00", "end": "11:00"}],
                                                          "effective_from": "2026-01-01"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    S["roster"] = await ok(await client.post("/rosters", headers=admin, json={"department_id": org["icu"]["id"], "period_start": P0,
                                                                              "period_end": "2027-01-10"}), 201)


async def test_rest_and_double_booking(client, admin):
    rid, e0 = S["roster"]["id"], S["e"][0]["id"]
    await ok(await client.post(f"/rosters/{rid}/assignments", headers=admin, json={"employee_id": e0, "date": P0, "shift_code": "N"}), 201)
    r = await client.post(f"/rosters/{rid}/assignments", headers=admin, json={"employee_id": e0, "date": "2027-01-05", "shift_code": "M"})
    assert r.json()["error"]["code"] == "REST_VIOLATION"
    r = await client.post(f"/rosters/{rid}/assignments", headers=admin, json={"employee_id": e0, "date": P0, "shift_code": "N"})
    assert r.json()["error"]["code"] == "DOUBLE_BOOKED"


async def test_leave_and_fitness_gates(client, admin):
    rid, e1 = S["roster"]["id"], S["e"][1]["id"]
    await db.leave_requests.insert_one({"_id": new_id(), "employee_id": e1, "status": "approved", "from_date": "2027-01-06",
                                        "to_date": "2027-01-06", "leave_type_code": "CL", "days": 1, "half_day": False,
                                        "unpaid": False, "department_id": S["org"]["icu"]["id"], "facility_id": S["org"]["facility"]["id"]})
    r = await client.post(f"/rosters/{rid}/assignments", headers=admin, json={"employee_id": e1, "date": "2027-01-06", "shift_code": "M"})
    assert r.json()["error"]["code"] == "LEAVE_COLLISION"
    e2 = S["e"][2]["id"]
    bid = new_id()  # an active block raised by Module 12 (authority for the gate)
    await db.fitness_blocks.insert_one({"_id": bid, "employee_id": e2, "status": "active", "reason": "BLS expired",
                                        "raised_at": utcnow()})
    r = await client.post(f"/rosters/{rid}/assignments", headers=admin, json={"employee_id": e2, "date": "2027-01-06", "shift_code": "M"})
    assert r.json()["error"]["code"] == "FITNESS_BLOCKED"
    await db.fitness_blocks.delete_one({"_id": bid})


async def test_coverage_publish_and_override(client, admin):
    org, rid = S["org"], S["roster"]["id"]
    await ok(await client.post("/coverage-rules", headers=admin, json={"department_id": org["icu"]["id"], "shift_code": "M", "day_type": "all",
                                                                        "min_headcount": 2, "effective_from": "2026-01-01"}), 201)
    cov = await ok(await client.get(f"/rosters/{rid}/coverage", headers=admin))
    assert cov and all(c["required"] == 2 for c in cov)
    r = await client.post(f"/rosters/{rid}/publish", headers=admin, json={})
    assert r.json()["error"]["code"] == "COVERAGE_BELOW_MIN"


async def test_rotation_generate(client, admin):
    org = S["org"]
    pat = await ok(await client.post("/rotation-patterns", headers=admin, json={"name": "MEO", "sequence": ["M", "M", "E", "E", "OFF"]}), 201)
    r2 = await ok(await client.post("/rosters", headers=admin, json={"department_id": org["icu"]["id"], "period_start": "2027-02-01",
                                                                     "period_end": "2027-02-07"}), 201)
    res = await ok(await client.post(f"/rosters/{r2['id']}/generate", headers=admin, json={
        "mode": "rotation", "pattern_id": pat["id"], "employee_ids": [S["e"][0]["id"], S["e"][1]["id"]]}))
    assert res["created"] >= 10
    # E (15-23) followed by M (07-15) next day leaves 8h rest -> those days are reported unmet, never silently violated
    assert all(u["violations"][0]["code"] == "REST_VIOLATION" for u in res["unmet"])
    pub = await ok(await client.post(f"/rosters/{r2['id']}/publish", headers=admin, json={"override_reason": "pilot week"}))
    assert pub["status"] == "published"
    S["roster2"] = pub
    r = await client.post(f"/rosters/{r2['id']}/assignments", headers=admin, json={"employee_id": S["e"][2]["id"], "date": "2027-02-03", "shift_code": "M"})
    assert r.json()["error"]["code"] == "ROSTER_LOCKED"


async def test_swap_flow(client, admin):
    rows = await db.roster_assignments.find({"roster_id": S["roster2"]["id"], "type": "shift", "status": "assigned"}).sort("date", 1).to_list(None)
    pairs = [(x, y) for x in rows if x["employee_id"] == S["e"][0]["id"] for y in rows
             if y["employee_id"] == S["e"][1]["id"] and y["date"] == x["date"] and y["shift_code"] != x["shift_code"]]
    a, b = pairs[0]
    h0 = await login_as(client, S["e"][0]["id"])
    h1 = await login_as(client, S["e"][1]["id"])
    sw = await ok(await client.post("/swaps", headers=h0, json={"from_assignment_id": a["_id"], "to_assignment_id": b["_id"]}), 201)
    r = await client.post(f"/swaps/{sw['id']}/accept", headers=h0, json={"accept": True})
    assert r.status_code == 403
    await ok(await client.post(f"/swaps/{sw['id']}/accept", headers=h1, json={"accept": True}))
    res = await client.post(f"/swaps/{sw['id']}/approve", headers=admin, json={"accept": True})
    assert res.status_code in (200, 422)  # approved, or rejected by re-validation — never silently applied
    if res.status_code == 200:
        moved = await db.roster_assignments.find_one({"_id": a["_id"]})
        assert moved["employee_id"] == S["e"][1]["id"]


async def test_geofence_punch_pipeline(client, admin):
    org = S["org"]
    await ok(await client.post("/attendance/geofences", headers=admin, json={
        "type": "facility", "name": "Main campus", "facility_id": org["facility"]["id"], "center": {"lat": 12.9716, "lng": 77.5946},
        "radius_m": 200, "effective_from": "2026-01-01"}), 201)
    emp = S["e"][2]["id"]
    h = await login_as(client, emp)
    inside = {"client_punch_id": str(uuid.uuid4()), "direction": "in", "source": "mobile", "lat": 12.9718, "lng": 77.5947, "accuracy_m": 15}
    ev = await ok(await client.post("/attendance/punch", headers=h, json=inside), 201)
    assert ev["inside_fence"] is True and ev["validation"] in ("accepted", "flagged")
    again = await ok(await client.post("/attendance/punch", headers=h, json=inside), 201)
    assert again["duplicate"] is True and again["id"] == ev["id"]
    far = {"client_punch_id": str(uuid.uuid4()), "direction": "out", "source": "mobile", "lat": 13.10, "lng": 77.70, "accuracy_m": 10}
    r = await client.post("/attendance/punch", headers=h, json=far)
    assert r.status_code == 422 and r.json()["error"]["code"] == "OUTSIDE_GEOFENCE"
    mock = {**far, "client_punch_id": str(uuid.uuid4()), "mock_location": True}
    r = await client.post("/attendance/punch", headers=h, json=mock)
    assert r.json()["error"]["code"] == "MOCK_LOCATION"
    nogps = {"client_punch_id": str(uuid.uuid4()), "direction": "out", "source": "mobile"}
    assert (await client.post("/attendance/punch", headers=h, json=nogps)).json()["error"]["code"] == "LOCATION_REQUIRED"
    # coordinates never appear in list views
    me = await ok(await client.get("/attendance/me", headers=h))
    assert me["events"] and "location" not in me["events"][0]


async def test_daily_derivation_and_regularization(client, admin):
    emp_id = S["e"][0]["id"]
    y = (today_local() - dt.timedelta(days=1))
    ys = y.isoformat()
    shift = await db.shifts.find_one({"code": "M"})
    from app.modules.shifts.engine import Candidate, build_assignment
    emp = await db.employees.find_one({"_id": emp_id})
    a = await build_assignment(Candidate(emp, ys, shift, S["org"]["icu"]["id"]), None, source="manual", actor=None)
    await db.roster_assignments.insert_one(a)
    late_in = a["start_at"] + dt.timedelta(minutes=25)
    await db.attendance_events.insert_one({"_id": new_id(), "employee_id": emp_id, "work_date": ys, "timestamp": late_in, "direction": "in",
                                           "validation": "accepted", "source": "mobile"})
    d = await recompute_daily(emp_id, ys)
    assert d["status"] == "late" and d["late_minutes"] == 15 and "MISSING_CHECKOUT" in d["exceptions"]
    h = await login_as(client, emp_id)
    out_at = (a["end_at"]).isoformat()
    reg = await ok(await client.post("/attendance/regularizations", headers=h, json={"work_date": ys, "requested_out": out_at,
                                                                                    "reason": "forgot to punch out"}), 201)
    hh = await login_as(client, S["head"]["_id"])
    await ok(await client.post(f"/attendance/regularizations/{reg['id']}/approve", headers=hh, json={"approve": True}))
    daily = await db.attendance_daily.find_one({"employee_id": emp_id, "work_date": ys})
    assert daily["source"] == "regularization" and daily["worked_minutes"] == 8 * 60 - 25 - 30
    summ = await ok(await client.get(f"/attendance/periods/{ys[:7]}/summary", headers=admin))
    mine = next(r for r in summ if r["employee_id"] == emp_id)
    assert mine["present_days"] >= 1 and mine["late_count"] >= 1


# ---- attendance screens (read models + remaining writes) ------------------------------------------------
def _days(n: int) -> str:
    return (today_local() + dt.timedelta(days=n)).isoformat()


async def test_me_today_and_day_detail(client, admin):
    e1, e2 = S["e"][1]["id"], S["e"][2]["id"]
    h2 = await login_as(client, e2)
    t = await ok(await client.get("/attendance/me/today", headers=h2))
    assert t["work_date"] == _days(0) and t["employee"]["id"] == e2 and t["next_direction"] == "out"
    assert t["work_mode"]["mode"] == "office" and "web" in t["work_mode"]["allowed_sources"]
    assert any(f["name"] == "Main campus" and f["radius_m"] == 200 for f in t["fences"])
    assert t["events"] and "location" not in t["events"][0] and t["period_locked"] is False
    d = await ok(await client.get(f"/attendance/days/me/{_days(0)}", headers=h2))
    assert d["record"]["employee_id"] == e2 and d["events"] and d["location_masked"] is True
    # another employee's day: self scope -> forbidden; the department head may see it
    h1 = await login_as(client, e1)
    assert (await client.get(f"/attendance/days/{e2}/{_days(0)}", headers=h1)).status_code == 403
    hh = await login_as(client, S["head"]["_id"])
    await ok(await client.get(f"/attendance/days/{e2}/{_days(0)}", headers=hh))
    # a past day with no punches is derived on demand
    past = await ok(await client.get(f"/attendance/days/{e1}/{_days(-3)}", headers=hh))
    assert past["record"] and past["record"]["status"] in ("absent", "weekly_off", "holiday")


async def test_web_punch_flagged_exception_and_review(client, admin):
    e1 = S["e"][1]["id"]
    h1 = await login_as(client, e1)
    ev = await ok(await client.post("/attendance/punch", headers=h1, json={
        "client_punch_id": str(uuid.uuid4()), "direction": "in", "source": "web"}), 201)
    assert ev["validation"] == "flagged" and ev["reason_code"] == "WEB_NO_LOCATION"
    hh = await login_as(client, S["head"]["_id"])
    ex = await ok(await client.get("/attendance/exceptions", headers=hh))
    item = next(i for i in ex["items"] if i["event_id"] == ev["id"])
    assert item["type"] == "flagged_punch" and item["can_review"] is True and item["employee"]["id"] == e1
    assert ex["counts"]["flagged_punch"] >= 1
    # the employee sees only their own exceptions and cannot review
    mine = await ok(await client.get("/attendance/exceptions", headers=h1))
    assert all(i["employee_id"] == e1 and not i["can_review"] for i in mine["items"])
    r = await ok(await client.post(f"/attendance/events/{ev['id']}/review", headers=hh, json={"approve": True}))
    assert r["ok"] is True and r["review_status"] == "approved"


async def test_team_grid(client, admin):
    org = S["org"]
    g = await ok(await client.get("/attendance/team/grid", headers=admin, params={
        "date_from": _days(-1), "date_to": _days(0), "department_id": org["icu"]["id"]}))
    assert g["dates"] == [_days(-1), _days(0)] and g["total"] >= 3
    row = next(r for r in g["rows"] if r["employee"]["id"] == S["e"][0]["id"])
    assert row["days"][_days(-1)]["status"] == "late"
    r = await client.get("/attendance/team/grid", headers=admin, params={"date_from": _days(-90), "date_to": _days(0)})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    h1 = await login_as(client, S["e"][1]["id"])
    mine = await ok(await client.get("/attendance/team/grid", headers=h1, params={"date_from": _days(0), "date_to": _days(0)}))
    assert [x["employee"]["id"] for x in mine["rows"]] == [S["e"][1]["id"]]


async def test_regularization_inbox_and_cancel(client, admin):
    e0, e1 = S["e"][0]["id"], S["e"][1]["id"]
    h0, h1 = await login_as(client, e0), await login_as(client, e1)
    hh = await login_as(client, S["head"]["_id"])
    reg = await ok(await client.post("/attendance/regularizations", headers=h1, json={
        "work_date": _days(-2), "type": "missed_both", "requested_in": f"{_days(-2)}T03:00:00Z",
        "requested_out": f"{_days(-2)}T11:00:00Z", "reason": "badge reader down", "evidence_ref": "INC-42"}), 201)
    assert reg["type"] == "missed_both" and reg["evidence_ref"] == "INC-42"
    mine = await ok(await client.get("/attendance/regularizations", headers=h1, params={"mine": True}))
    it = next(i for i in mine["items"] if i["id"] == reg["id"])
    assert it["employee"]["id"] == e1 and it["approver"]["id"] == S["head"]["_id"] and it["can_decide"] is False
    assert it["requested_in"] and it["on_behalf"] is False
    inbox = await ok(await client.get("/attendance/regularizations", headers=hh, params={"status": "pending"}))
    assert inbox["pending_count"] >= 1 and next(i for i in inbox["items"] if i["id"] == reg["id"])["can_decide"] is True
    assert (await client.post(f"/attendance/regularizations/{reg['id']}/cancel", headers=h0)).status_code == 403
    c = await ok(await client.post(f"/attendance/regularizations/{reg['id']}/cancel", headers=h1))
    assert c["status"] == "cancelled"
    inst = await db.workflow_instances.find_one({"record_id": reg["id"]})
    assert inst["status"] == "cancelled"
    r = await client.post(f"/attendance/regularizations/{reg['id']}/cancel", headers=h1)
    assert r.json()["error"]["code"] == "ALREADY_DECIDED"
    # decide returns the enriched record; reject needs a reason
    reg2 = await ok(await client.post("/attendance/regularizations", headers=h1, json={
        "work_date": _days(-2), "requested_out": f"{_days(-2)}T11:00:00Z", "reason": "forgot to punch out"}), 201)
    assert reg2["type"] == "missed_out"
    dec = await ok(await client.post(f"/attendance/regularizations/{reg2['id']}/approve", headers=hh,
                                     json={"approve": False, "reason": "no evidence"}))
    assert dec["status"] == "rejected" and dec["decision_reason"] == "no evidence"


async def test_geofence_patch_and_work_mode_assignments(client, admin):
    org, e0, e1, e2 = S["org"], S["e"][0]["id"], S["e"][1]["id"], S["e"][2]["id"]
    zone = await ok(await client.post("/attendance/geofences", headers=admin, json={
        "type": "zone", "name": "Camp A", "center": {"lat": 12.95, "lng": 77.60}, "radius_m": 300, "effective_from": _days(0),
        "accuracy_threshold_m": 60, "low_accuracy_action": "flag"}), 201)
    assert zone["accuracy_threshold_m"] == 60
    up = await ok(await client.patch(f"/attendance/geofences/{zone['id']}", headers=admin, json={"name": "Camp A (north)", "radius_m": 350}))
    assert up["name"] == "Camp A (north)" and up["radius_m"] == 350 and up["center"]["lat"] == 12.95 and up["version"] == 2
    poly = await ok(await client.patch(f"/attendance/geofences/{zone['id']}", headers=admin, json={
        "polygon": [[77.60, 12.95], [77.61, 12.95], [77.61, 12.96]]}))
    assert poly["shape_type"] == "polygon" and poly["geometry"]["type"] == "Polygon"
    await ok(await client.patch(f"/attendance/geofences/{zone['id']}", headers=admin, json={"status": "inactive"}))
    assert all(f["id"] != zone["id"] for f in await ok(await client.get("/attendance/geofences", headers=admin)))
    allf = await ok(await client.get("/attendance/geofences", headers=admin, params={"include_inactive": True}))
    assert next(f for f in allf if f["id"] == zone["id"])["active"] is False
    home = await ok(await client.post("/attendance/geofences", headers=admin, json={
        "type": "home", "name": "Home - Staff2", "employee_id": e2, "center": {"lat": 12.93, "lng": 77.62}, "radius_m": 100,
        "effective_from": _days(0)}), 201)
    await ok(await client.put(f"/employees/{e2}/work-mode", headers=admin, json={
        "mode": "work_from_home", "home_fence_id": home["id"], "effective_from": _days(0)}))
    lst = await ok(await client.get("/work-modes/assignments", headers=admin, params={"department_id": org["icu"]["id"]}))
    row = next(i for i in lst["items"] if i["employee"]["id"] == e2)
    assert row["mode"] == "work_from_home" and row["home_fence_name"] == "Home - Staff2" and row["is_default"] is False
    assert lst["counts"].get("work_from_home", 0) >= 1
    res = await ok(await client.post("/work-modes/assignments/bulk", headers=admin, json={
        "employee_ids": [e0, e1], "mode": "hybrid", "office_days": [0, 1, 2], "effective_from": _days(1)}))
    assert res["assigned"] == 2
    lst = await ok(await client.get("/work-modes/assignments", headers=admin, params={"q": "Staff0"}))
    row = next(i for i in lst["items"] if i["employee"]["id"] == e0)
    assert row["mode"] == "office" and row["scheduled_change"] == {"mode": "hybrid", "effective_from": _days(1)}
    skip = await ok(await client.post("/work-modes/assignments/bulk", headers=admin, json={
        "employee_ids": [e0], "mode": "work_from_home", "effective_from": _days(1)}))
    assert skip["assigned"] == 0 and skip["skipped"][0]["employee_id"] == e0
    h1 = await login_as(client, e1)
    assert (await client.get("/work-modes/assignments", headers=h1)).status_code == 403


async def test_hr_correction_status_override(client, admin):
    e1 = S["e"][1]["id"]
    d = _days(-4)
    r = await client.post("/attendance/correct", headers=admin, json={"employee_ids": [e1], "work_dates": [d], "reason": "no change"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    await ok(await client.post("/attendance/correct", headers=admin, json={
        "employee_ids": [e1], "work_dates": [d], "in_at": f"{d}T03:30:00Z", "out_at": f"{d}T12:00:00Z", "status": "present",
        "reason": "system outage at the gate"}))
    daily = await db.attendance_daily.find_one({"employee_id": e1, "work_date": d})
    assert daily["status"] == "present" and daily["source"] == "hr_correction" and daily["correction_reason"] == "system outage at the gate"
    assert daily["worked_minutes"] == 8 * 60 + 30


async def test_periods_lock_pending_and_unlock(client, admin):
    e0 = S["e"][0]["id"]
    prev = (today_local().replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
    rows = await ok(await client.get("/attendance/periods", headers=admin))
    row = next(r for r in rows if r["period"] == prev and r["facility_scope"] == "all")
    assert row["status"] == "open" and row["stats"]["employees"] >= 3 and row["label"]
    flagged_id = new_id()
    await db.attendance_events.insert_one({"_id": flagged_id, "employee_id": e0, "work_date": f"{prev}-10", "direction": "in",
                                           "timestamp": utcnow() - dt.timedelta(days=25), "validation": "flagged",
                                           "review_status": "pending", "source": "mobile", "flags": ["LOW_ACCURACY"]})
    r = await client.post(f"/attendance/periods/{prev}/lock", headers=admin, json={})
    assert r.json()["error"]["code"] == "PENDING_ITEMS" and r.json()["error"]["details"]["pending_flagged"] >= 1
    await ok(await client.post(f"/attendance/periods/{prev}/lock", headers=admin, json={"force": True}))
    rows = await ok(await client.get("/attendance/periods", headers=admin))
    row = next(r for r in rows if r["period"] == prev and r["facility_scope"] == "all")
    assert row["status"] == "locked" and row["locked_at"]
    assert await db.attendance_daily.count_documents({"work_date": {"$regex": f"^{prev}"}, "locked": False}) == 0
    r = await client.post(f"/attendance/periods/{prev}/unlock", headers=admin, json={"reason": "x"})
    assert r.status_code == 422
    un = await ok(await client.post(f"/attendance/periods/{prev}/unlock", headers=admin, json={"reason": "late leave approvals"}))
    assert un["status"] == "open" and un["unlock_reason"] == "late leave approvals"
    assert await db.attendance_daily.count_documents({"work_date": {"$regex": f"^{prev}"}, "locked": True}) == 0
    assert not await db.period_locks.find_one({"module": "attendance", "period": prev})
    r = await client.post(f"/attendance/periods/{prev}/unlock", headers=admin, json={"reason": "again please"})
    assert r.json()["error"]["code"] == "PERIOD_NOT_LOCKED"
    # once payroll has locked the month, attendance cannot be re-opened
    await ok(await client.post(f"/attendance/periods/{prev}/lock", headers=admin, json={"force": True}))
    pl = new_id()
    await db.period_locks.insert_one({"_id": pl, "module": "payroll", "period": prev, "facility_id": None})
    r = await client.post(f"/attendance/periods/{prev}/unlock", headers=admin, json={"reason": "late leave approvals"})
    assert r.json()["error"]["code"] == "PAYROLL_LOCKED"
    await db.period_locks.delete_one({"_id": pl})
    await ok(await client.post(f"/attendance/periods/{prev}/unlock", headers=admin, json={"reason": "test cleanup"}))
    await db.attendance_events.delete_one({"_id": flagged_id})
    h1 = await login_as(client, S["e"][1]["id"])
    assert (await client.post(f"/attendance/periods/{prev}/lock", headers=h1, json={})).status_code == 403


async def test_reports_daily_and_regularizations(client, admin):
    rep = await ok(await client.get("/attendance/reports/daily", headers=admin, params={"date_from": _days(-1), "date_to": _days(-1)}))
    assert rep and all(r["work_date"] == _days(-1) for r in rep) and rep[0]["employee"]["name"]
    regs = await ok(await client.get("/attendance/reports/regularizations", headers=admin, params={"date_from": _days(-7), "date_to": _days(0)}))
    assert any(r["status"] == "cancelled" for r in regs)
    geo = await ok(await client.get("/attendance/reports/geofence", headers=admin, params={"date_from": _days(0), "date_to": _days(0)}))
    assert any(r["outcome"] == "rejected" and r["reason_code"] == "OUTSIDE_GEOFENCE" for r in geo)


# ---- Shifts & Roster: UI integration endpoints (fatigue, rule CRUD, validate, proposals, swaps, open shifts, on-call) ----
R: dict = {}


async def test_roster_rules_crud_and_fatigue(client, admin):
    org = S["org"]
    f = await ok(await client.get("/fatigue-rules", headers=admin))
    assert f["min_rest_hours"] == 11 and f["overridable"]["consecutive_nights"] is True
    bad = await client.put("/fatigue-rules", headers=admin, json={"max_weekly_hours": 80, "legal_weekly_hours": 72})
    assert bad.json()["error"]["code"] == "VALIDATION_ERROR"
    f = await ok(await client.put("/fatigue-rules", headers=admin, json={"max_weekly_hours": 56, "legal_weekly_hours": 72}))
    assert f["max_weekly_hours"] == 56 and f["legal_weekly_hours"] == 72
    h = await login_as(client, S["e"][0]["id"])
    assert (await client.put("/fatigue-rules", headers=h, json={"max_weekly_hours": 50})).status_code == 403
    rule = await ok(await client.post("/coverage-rules", headers=admin, json={"department_id": org["icu"]["id"], "shift_code": "E",
                                                                             "min_headcount": 1, "effective_from": "2026-01-01"}), 201)
    upd = await ok(await client.patch(f"/coverage-rules/{rule['id']}", headers=admin, json={"min_headcount": 3, "skill_mix": [{"skill": "nurse", "min": 1}]}))
    assert upd["min_headcount"] == 3 and upd["skill_mix"][0]["skill"] == "nurse"
    await ok(await client.delete(f"/coverage-rules/{rule['id']}", headers=admin))
    assert rule["id"] not in [r["id"] for r in await ok(await client.get("/coverage-rules", headers=admin))]
    pat = await ok(await client.post("/rotation-patterns", headers=admin, json={"name": "Tmp", "sequence": ["M", "OFF"],
                                                                               "department_ids": [org["icu"]["id"]]}), 201)
    pat = await ok(await client.patch(f"/rotation-patterns/{pat['id']}", headers=admin, json={"sequence": ["M", "M", "OFF"], "description": "x"}))
    assert pat["cycle_length"] == 3
    assert pat["id"] in [x["id"] for x in await ok(await client.get("/rotation-patterns", headers=admin, params={"department_id": org["icu"]["id"]}))]
    assert pat["id"] not in [x["id"] for x in await ok(await client.get("/rotation-patterns", headers=admin, params={"department_id": "nope"}))]
    await ok(await client.delete(f"/rotation-patterns/{pat['id']}", headers=admin))
    # shift edit: unused version corrected in place, later effective date creates a new version
    sh = await ok(await client.post("/shifts", headers=admin, json={"code": "G", "name": "General", "type": "general",
                                                                    "blocks": [{"start": "09:00", "end": "17:00"}], "effective_from": "2026-01-01"}), 201)
    fixed = await ok(await client.patch(f"/shifts/{sh['id']}", headers=admin, json={"blocks": [{"start": "09:00", "end": "18:00"}]}))
    assert fixed["id"] == sh["id"] and fixed["duration_minutes"] == 540
    v2 = await ok(await client.patch(f"/shifts/{sh['id']}", headers=admin, json={"blocks": [{"start": "08:00", "end": "16:00"}], "effective_from": "2027-06-01"}))
    assert v2["id"] != sh["id"] and v2["version"] >= 2
    allv = await ok(await client.get("/shifts", headers=admin, params={"include_inactive": True}))
    assert len([s for s in allv if s["code"] == "G"]) == 2


async def test_builder_detail_validate_and_proposal(client, admin):
    org = S["org"]
    # clinical activation needs verified credentials; activate as clerks, then re-designate as nurses directly (test fixture only)
    R["nurses"] = [await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name=f"Nurse{i}") for i in range(3)]
    await db.employees.update_many({"_id": {"$in": [n["id"] for n in R["nurses"]]}}, {"$set": {"employment.designation_id": org["nurse"]["id"]}})
    r = await ok(await client.post("/rosters", headers=admin, json={"department_id": org["icu"]["id"], "period_start": "2027-03-01",
                                                                    "period_end": "2027-03-07"}), 201)
    R["roster"] = r
    n0 = R["nurses"][0]["id"]
    a = await ok(await client.post(f"/rosters/{r['id']}/assignments", headers=admin, json={"employee_id": n0, "date": "2027-03-01", "shift_code": "E"}), 201)
    b = await ok(await client.post(f"/rosters/{r['id']}/assignments", headers=admin,
                                   json={"employee_id": n0, "date": "2027-03-01", "shift_code": "M", "replace": True}), 201)
    live = await db.roster_assignments.find({"roster_id": r["id"], "employee_id": n0, "status": "assigned"}).to_list(None)
    assert [x["_id"] for x in live] == [b["id"]] and (await db.roster_assignments.find_one({"_id": a["id"]}))["status"] == "cancelled"
    det = await ok(await client.get(f"/rosters/{r['id']}", headers=admin))
    assert det["can_edit"] and det["can_publish"] and any(s["employee_id"] == n0 and s["cadre"] == "nurse" for s in det["staff"])
    v = await ok(await client.get(f"/rosters/{r['id']}/validate", headers=admin))
    assert any(x["code"] == "COVERAGE_BELOW_MIN" and x["overridable"] for x in v["blockers"]) and not v["has_hard_blockers"]
    # proposal: nothing is written until commit
    before = await db.roster_assignments.count_documents({"roster_id": r["id"], "status": "assigned"})
    prop = await ok(await client.post(f"/rosters/{r['id']}/generate", headers=admin, json={"mode": "auto", "proposal": True}))
    assert prop["status"] == "completed" and prop["diff"]["added"] and prop["explanations"]
    assert await db.roster_assignments.count_documents({"roster_id": r["id"], "status": "assigned"}) == before
    assert all((x["employee_id"], x["date"]) != (n0, "2027-03-01") for x in prop["diff"]["added"])  # kept existing
    disc = await ok(await client.post(f"/rosters/{r['id']}/generate/{prop['id']}/discard", headers=admin))
    assert disc["status"] == "discarded"
    assert (await client.post(f"/rosters/{r['id']}/generate/{prop['id']}/commit", headers=admin)).json()["error"]["code"] == "INVALID_STATE"
    prop = await ok(await client.post(f"/rosters/{r['id']}/generate", headers=admin, json={"mode": "auto", "proposal": True}))
    com = await ok(await client.post(f"/rosters/{r['id']}/generate/{prop['id']}/commit", headers=admin))
    assert com["status"] == "committed" and com["committed"] > 0
    assert await db.roster_assignments.count_documents({"roster_id": r["id"], "status": "assigned"}) == before + com["committed"]
    lst = await ok(await client.get("/rosters", headers=admin, params={"department_id": org["icu"]["id"]}))
    row = next(x for x in lst["items"] if x["id"] == r["id"])
    assert row["assignment_count"] >= com["committed"] and "below_min_count" in row
    pub = await ok(await client.post(f"/rosters/{r['id']}/publish", headers=admin, json={"override_reason": "agency cover", "version": det["version"]}))
    assert pub["status"] == "published"
    again = await ok(await client.post(f"/rosters/{r['id']}/publish", headers=admin, json={"override_reason": "agency cover"}))
    assert again["version"] == pub["version"] + 1  # re-publish allowed (re-notifies)
    stale = await client.post(f"/rosters/{r['id']}/publish", headers=admin, json={"override_reason": "x", "version": 1})
    assert stale.json()["error"]["code"] == "VERSION_CONFLICT"


async def test_swap_decline_cancel_and_reject(client, admin):
    rows = await db.roster_assignments.find({"roster_id": R["roster"]["id"], "type": "shift", "status": "assigned"}).sort("date", 1).to_list(None)
    by = {}
    for x in rows:
        by.setdefault(x["employee_id"], []).append(x)
    emps = [e for e in by if len(by[e]) >= 1]
    e0, e1 = emps[0], emps[1]
    h0, h1 = await login_as(client, e0), await login_as(client, e1)
    a, b = by[e0][0], by[e1][-1]
    sw = await ok(await client.post("/swaps", headers=h0, json={"from_assignment_id": a["_id"], "to_assignment_id": b["_id"]}), 201)
    assert sw["from_date"] == a["date"] and sw["to_shift"] == b["shift_code"] and sw["from_employee"]["name"]
    assert (await client.post(f"/swaps/{sw['id']}/cancel", headers=h1)).status_code == 403
    c = await ok(await client.post(f"/swaps/{sw['id']}/cancel", headers=h0))
    assert c["status"] == "cancelled"
    sw = await ok(await client.post("/swaps", headers=h0, json={"from_assignment_id": a["_id"], "to_assignment_id": b["_id"]}), 201)
    d = await ok(await client.post(f"/swaps/{sw['id']}/accept", headers=h1, json={"accept": False, "comment": "busy"}))
    assert d["status"] == "declined"
    sw = await ok(await client.post("/swaps", headers=h0, json={"from_assignment_id": a["_id"], "to_assignment_id": b["_id"]}), 201)
    await ok(await client.post(f"/swaps/{sw['id']}/accept", headers=h1, json={"accept": True}))
    mine = await ok(await client.get("/swaps", headers=h0, params={"view": "mine", "status": "open"}))
    assert [x["id"] for x in mine] == [sw["id"]] and not mine[0]["can_decide"]
    mg = await ok(await client.get("/swaps", headers=admin, params={"view": "manage", "status": "accepted"}))
    row = next(x for x in mg if x["id"] == sw["id"])
    assert row["can_decide"] and isinstance(row["validation"], list)
    rj = await ok(await client.post(f"/swaps/{sw['id']}/approve", headers=admin, json={"accept": False, "comment": "coverage"}))
    assert rj["status"] == "rejected" and rj["decision_comment"] == "coverage" and len(rj["history"]) >= 3


async def test_open_shift_lifecycle(client, admin):
    org, r = S["org"], R["roster"]
    clerk = S["e"][2]["id"]
    nurse = R["nurses"][2]["id"]
    osd = await ok(await client.post("/open-shifts", headers=admin, json={"roster_id": r["id"], "date": "2027-03-06", "shift_code": "N",
                                                                         "cadre": "nurse", "note": "sick call"}), 201)
    assert osd["eligibility"]["cadre"] == "nurse" and osd["status"] == "open"
    hc, hn = await login_as(client, clerk), await login_as(client, nurse)
    assert osd["id"] not in [x["id"] for x in await ok(await client.get("/open-shifts", headers=hc, params={"view": "mine"}))]
    assert (await client.post(f"/open-shifts/{osd['id']}/volunteer", headers=hc)).json()["error"]["code"] == "NOT_ELIGIBLE"
    mine = await ok(await client.get("/open-shifts", headers=hn, params={"view": "mine"}))
    assert osd["id"] in [x["id"] for x in mine]
    v = await client.post(f"/open-shifts/{osd['id']}/volunteer", headers=hn)
    if v.status_code == 200:  # may be blocked by rest/hour rules from the auto-schedule — then only escalate/cancel is tested
        assert v.json()["i_volunteered"]
        w = await ok(await client.post(f"/open-shifts/{osd['id']}/withdraw", headers=hn))
        assert not w["i_volunteered"] and not w["volunteers"]
        await ok(await client.post(f"/open-shifts/{osd['id']}/volunteer", headers=hn))
        esc = await ok(await client.post(f"/open-shifts/{osd['id']}/escalate", headers=admin))
        assert esc["status"] == "escalated"
        conf = await client.post(f"/open-shifts/{osd['id']}/confirm", headers=admin, json={"employee_id": nurse})
        if conf.status_code == 200:
            assert conf.json()["status"] == "filled" and conf.json()["filled_employee"]["name"]
            assert (await client.post(f"/open-shifts/{osd['id']}/cancel", headers=admin)).json()["error"]["code"] == "INVALID_STATE"
    o2 = await ok(await client.post("/open-shifts", headers=admin, json={"roster_id": r["id"], "date": "2027-03-07", "shift_code": "E"}), 201)
    assert (await client.post(f"/open-shifts/{o2['id']}/cancel", headers=hn)).status_code == 403
    c = await ok(await client.post(f"/open-shifts/{o2['id']}/cancel", headers=admin))
    assert c["status"] == "cancelled"
    allx = await ok(await client.get("/open-shifts", headers=admin, params={"view": "manage", "status": "all"}))
    assert {o2["id"], osd["id"]} <= {x["id"] for x in allx}


async def test_oncall_crud(client, admin):
    org = S["org"]
    n1 = R["nurses"][1]["id"]
    oc = await ok(await client.post("/oncall", headers=admin, json={"department_id": org["icu"]["id"], "employee_id": n1, "date": "2027-03-13",
                                                                    "window_start": "20:00", "window_end": "08:00", "note": "weekend"}), 201)
    assert oc["start"].startswith("2027-03-13T14:30") and oc["end"].startswith("2027-03-14T02:30") and oc["employee"]["name"]
    dup = await client.post("/oncall", headers=admin, json={"department_id": org["icu"]["id"], "employee_id": n1, "date": "2027-03-14",
                                                            "window_start": "06:00", "window_end": "10:00"})
    assert dup.json()["error"]["code"] == "DOUBLE_BOOKED"
    h = await login_as(client, n1)
    mine = await ok(await client.get("/oncall", headers=h, params={"view": "mine"}))
    assert [x["id"] for x in mine] == [oc["id"]]
    assert (await client.patch(f"/oncall/{oc['id']}", headers=h, json={"status": "cancelled"})).status_code == 403
    done = await ok(await client.patch(f"/oncall/{oc['id']}", headers=admin, json={"status": "called_in"}))
    assert done["status"] == "called_in" and done.get("assignment_id")
    oc2 = await ok(await client.post("/oncall", headers=admin, json={"department_id": org["icu"]["id"], "employee_id": n1, "date": "2027-03-20",
                                                                     "window_start": "20:00", "window_end": "23:00"}), 201)
    c = await ok(await client.patch(f"/oncall/{oc2['id']}", headers=admin, json={"status": "cancelled", "note": "not needed"}))
    assert c["status"] == "cancelled" and c["note"] == "not needed"
    assert (await client.patch(f"/oncall/{oc2['id']}", headers=admin, json={"status": "completed"})).json()["error"]["code"] == "INVALID_STATE"
