"""Geo attendance screens: Policy Attendance (day view + punch sessions), Geo Reports (json + Excel), Monthly
Attendance (codes, day changes with reasons, Calculate LOP, total overrides) and Payroll reading the monthly LOP."""
import datetime as dt
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.core.database import db
from app.core.utils import new_id, today_local
from app.modules.attendance.service import recompute_daily
from tests.helpers import head_of, make_active_employee, make_org, ok

S: dict = {}
IST = ZoneInfo("Asia/Kolkata")
DAY = "2026-11-04"  # a Wednesday
MONTH = "2026-10"


async def _events(emp_id: str, day: str, punches: list[tuple[str, str, bool | None]]) -> dict:
    await db.attendance_events.delete_many({"employee_id": emp_id, "work_date": day})
    for direction, t, inside in punches:
        ts = dt.datetime.fromisoformat(f"{day}T{t}").replace(tzinfo=IST).astimezone(dt.UTC)
        await db.attendance_events.insert_one({"_id": new_id(), "employee_id": emp_id, "work_date": day, "direction": direction,
                                               "timestamp": ts, "validation": "accepted", "source": "mobile", "inside_fence": inside,
                                               "distance_m": 20.0 if inside else 850.0,
                                               "location": {"type": "Point", "coordinates": [77.6, 12.9]}})
    return await recompute_daily(emp_id, day, force=True)


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    head = await head_of(client, admin, org)
    S["e1"] = await make_active_employee(client, admin, org, first_name="GvOne", dept="adm", manager_id=head["_id"])
    S["e2"] = await make_active_employee(client, admin, org, first_name="GvTwo", dept="adm", manager_id=head["_id"])
    await _events(S["e1"]["id"], DAY, [("in", "09:00:00", True), ("out", "11:00:00", True),
                                       ("in", "11:30:00", False), ("out", "13:30:00", True)])


async def test_policy_options_and_attendance(client, admin):
    opts = await ok(await client.get("/attendance/geo/policy-options", headers=admin))
    assert opts and all({"id", "name", "mode"} <= set(o) for o in opts)
    pid = "office"
    if opts[0]["kind"] == "geo":  # punch-engine policies exist: use the office one if any
        pid = next((o["id"] for o in opts if o["mode"] == "office"), pid)
    S["pid"] = pid
    r = await ok(await client.get("/attendance/geo/policy-attendance", headers=admin,
                                  params={"policy_id": "office", "date": DAY, "department_id": S["org"]["adm"]["id"]}))
    assert r["policy"]["mode"] == "office" and "locations" in r["policy"]
    rows = {i["employee_id"]: i for i in r["items"]}
    one, two = rows[S["e1"]["id"]], rows[S["e2"]["id"]]
    assert one["punch_in_count"] == 2 and one["punch_out_count"] == 2
    assert one["worked_minutes"] == 240 and one["out_of_location_minutes"] == 120
    assert one["status"] in ("present", "late") and one["code"]
    assert two["status"] == "absent" and two["punch_in_count"] == 0
    r = await client.get("/attendance/geo/policy-attendance", headers=admin, params={"policy_id": "nope", "date": DAY})
    assert r.status_code == 404


async def test_day_detail_sessions(client, admin):
    d = await ok(await client.get(f"/attendance/geo/day/{S['e1']['id']}/{DAY}", headers=admin))
    assert d["punches"] == "2 in / 2 out" and d["hours"] == 270 and d["worked_minutes"] == 240
    assert d["in_location"] == {"inside": True, "distance_m": 20.0} and d["out_location"]["inside"] is True
    assert [s["n"] for s in d["sessions"]] == [1, 2] and [s["minutes"] for s in d["sessions"]] == [120, 120]
    assert d["sessions"][1]["in_inside"] is False and d["out_auto"] is False
    assert "coordinates" not in str(d) and "selfie" not in str(d)


async def test_geo_report_json_and_xlsx(client, admin):
    params = {"policy_id": "office", "from": "2026-11-02", "to": DAY, "department_id": S["org"]["adm"]["id"]}
    r = await ok(await client.get("/attendance/geo/report", headers=admin, params=params))
    rows = [x for x in r["items"] if x["employee_id"] == S["e1"]["id"]]
    assert [x["date"] for x in rows] == ["2026-11-02", "2026-11-03", DAY]
    last = rows[-1]
    assert last["day"] == "Wed" and last["records"] == "2 / 2" and last["first_in"] == "09:00" and last["last_out"] == "13:30"
    assert last["worked"] == "04:00" and last["out_of_location"] == "02:00"
    x = await client.get("/attendance/geo/report", headers=admin, params={**params, "format": "xlsx"})
    assert x.status_code == 200 and "spreadsheetml" in x.headers["content-type"]
    assert "attachment" in x.headers["content-disposition"] and x.content[:2] == b"PK"
    r = await client.get("/attendance/geo/report", headers=admin, params={**params, "from": "2026-01-01"})
    assert r.status_code == 422


async def _leave(emp_id: str, code: str, day: str, applied: str, unpaid: bool = False):
    await db.leave_requests.insert_one({"_id": new_id(), "employee_id": emp_id, "leave_type_code": code, "from_date": day, "to_date": day,
                                        "days": 1, "half_day": False, "unpaid": unpaid, "status": "approved",
                                        "created_at": dt.datetime.fromisoformat(f"{applied}T10:00:00+05:30")})


async def test_monthly_codes(client, admin):
    for code, paid, planned in (("GVPL", True, True), ("GVLWP", False, True), ("GVUL", False, False)):
        await ok(await client.post("/leave/types", headers=admin, json={"code": code, "name": f"{code} leave", "paid": paid,
                                                                        "planned": planned}), 201)
    types = {t["code"]: t for t in await ok(await client.get("/leave/types", headers=admin))}
    assert types["GVUL"]["planned"] is False and types["GVPL"]["planned"] is True
    e1 = S["e1"]["id"]
    await _leave(e1, "GVPL", "2026-10-05", "2026-09-20")
    await _leave(e1, "GVLWP", "2026-10-06", "2026-09-20", unpaid=True)
    await _leave(e1, "GVUL", "2026-10-07", "2026-10-07", unpaid=True)
    await db.holiday_calendars.insert_one({"_id": new_id(), "facility_id": None, "active": True, "name": "GV",
                                           "holidays": [{"date": "2026-10-02", "name": "Gandhi Jayanti"}]})
    await _events(e1, "2026-10-08", [("in", "09:00:00", True), ("out", "12:00:00", True)])   # 3 h -> half day
    await _events(e1, "2026-10-09", [("in", "09:00:00", True), ("out", "18:00:00", True)])   # full day
    # today: punched in, not yet out -> in progress
    today = today_local().isoformat()
    S["today"] = today
    await db.attendance_events.insert_one({"_id": new_id(), "employee_id": S["e2"]["id"], "work_date": today, "direction": "in",
                                           "timestamp": dt.datetime.now(dt.UTC) - dt.timedelta(minutes=30),
                                           "validation": "accepted", "source": "mobile", "inside_fence": True})
    await recompute_daily(S["e2"]["id"], today, force=True)

    m = await ok(await client.get("/attendance/geo/monthly", headers=admin,
                                  params={"month": MONTH, "policy_id": "office", "department_id": S["org"]["adm"]["id"]}))
    assert len(m["days"]) == 31 and m["days"][0] == {"d": 1, "date": "2026-10-01", "dow": "Thu"}
    assert m["can_calculate"] is True and m["lop_calculated"] is False
    row = next(r for r in m["rows"] if r["employee_id"] == e1)
    c = row["codes"]
    assert (c["1"], c["2"], c["4"], c["5"], c["6"], c["7"], c["8"], c["9"]) == ("A", "H", "WO", "PL", "PLN", "UL", "HD", "P")
    assert row["monthly_leaves"] == 1 and row["used"] == 2 and row["balance"] == 0 and row["lop"] is None
    t = row["totals"]
    assert t["PL"] == 1 and t["PLN"] == 1 and t["UL"] == 1 and t["HD"] == 1 and t["P"] == 1
    assert row["lop_estimate"] == t["A"] + 0.5 + 1

    cur = await ok(await client.get("/attendance/geo/monthly", headers=admin,
                                    params={"month": today[:7], "department_id": S["org"]["adm"]["id"]}))
    two = next(r for r in cur["rows"] if r["employee_id"] == S["e2"]["id"])
    assert two["codes"][str(int(today[-2:]))] == "IP"
    x = await client.get("/attendance/geo/monthly", headers=admin, params={"month": MONTH, "policy_id": "office", "format": "xlsx"})
    assert x.status_code == 200 and x.content[:2] == b"PK"


async def test_day_change_with_reason(client, admin):
    e1 = S["e1"]["id"]
    r = await client.post("/attendance/geo/monthly/day", headers=admin, json={"employee_id": e1, "date": "2027-01-04", "code": "P",
                                                                              "reason": "Future"})
    assert r.status_code == 422
    r = await client.post("/attendance/geo/monthly/day", headers=admin, json={"employee_id": e1, "date": "2026-10-01", "code": "P"})
    assert r.status_code == 422  # reason required
    res = await ok(await client.post("/attendance/geo/monthly/day", headers=admin, json={
        "employee_id": e1, "date": "2026-10-01", "code": "P", "reason": "Worked at client site, GPS off"}))
    assert res["previous"] == "A" and res["code"] == "P"
    daily = await db.attendance_daily.find_one({"employee_id": e1, "work_date": "2026-10-01"})
    assert daily["status"] == "present" and daily["correction_reason"] == "Worked at client site, GPS off"
    m = await ok(await client.get("/attendance/geo/monthly", headers=admin, params={"month": MONTH, "department_id": S["org"]["adm"]["id"]}))
    row = next(r for r in m["rows"] if r["employee_id"] == e1)
    assert row["codes"]["1"] == "P" and row["changed_days"]["1"] == "Worked at client site, GPS off"
    assert m["reasons_count"] == 1


async def test_calculate_lop_and_override(client, admin):
    cur = today_local().isoformat()[:7]
    r = await client.post("/attendance/geo/monthly/calculate-lop", headers=admin, json={"month": cur})
    assert r.status_code == 409 and r.json()["error"]["code"] == "MONTH_NOT_ENDED"
    e1 = S["e1"]["id"]
    r = await client.post("/attendance/geo/monthly/total", headers=admin, json={"employee_id": e1, "month": MONTH, "field": "lop",
                                                                                "value": 3, "reason": "Before calc"})
    assert r.status_code == 409
    res = await ok(await client.post("/attendance/geo/monthly/calculate-lop", headers=admin,
                                     json={"month": MONTH, "policy_id": "office", "department_id": S["org"]["adm"]["id"]}))
    assert res["calculated"] >= 2
    m = await ok(await client.get("/attendance/geo/monthly", headers=admin, params={"month": MONTH, "department_id": S["org"]["adm"]["id"]}))
    row = next(r for r in m["rows"] if r["employee_id"] == e1)
    assert m["lop_calculated"] is True and row["lop"] == row["lop_estimate"] == row["totals"]["A"] + 1.5
    await ok(await client.post("/attendance/geo/monthly/total", headers=admin, json={
        "employee_id": e1, "month": MONTH, "field": "lop", "value": 3, "reason": "Agreed with the manager"}))
    await ok(await client.post("/attendance/geo/monthly/total", headers=admin, json={
        "employee_id": e1, "month": MONTH, "field": "UL", "value": 0, "reason": "Leave applied late by HR"}))
    m = await ok(await client.get("/attendance/geo/monthly", headers=admin, params={"month": MONTH, "department_id": S["org"]["adm"]["id"]}))
    row = next(r for r in m["rows"] if r["employee_id"] == e1)
    assert row["lop"] == 3 and row["overrides"]["lop"]["reason"] == "Agreed with the manager" and row["totals"]["UL"] == 0
    # recalculating keeps the HR override
    await ok(await client.post("/attendance/geo/monthly/calculate-lop", headers=admin, json={"month": MONTH}))
    assert (await db.attendance_monthly.find_one({"employee_id": e1, "month": MONTH}))["lop"] == 3
    reasons = await ok(await client.get("/attendance/geo/monthly/reasons", headers=admin, params={"month": MONTH}))
    assert [x["kind"] for x in reasons].count("total") == 2 and [x["kind"] for x in reasons].count("day") == 1
    assert {x["reason"] for x in reasons} >= {"Agreed with the manager", "Worked at client site, GPS off"}


async def test_payroll_reads_monthly_lop(client, admin):
    from app.modules.payroll.runs import freeze_inputs
    emp = await db.employees.find_one({"_id": S["e1"]["id"]})
    run = {"_id": new_id(), "period": MONTH, "run_type": "supplementary"}  # no salary snapshot needed
    inputs, _ = await freeze_inputs(run, emp, None, {}, {})
    assert inputs["lop_days"] == Decimal("3")
    # without a monthly figure, the day-by-day sum is used
    other = await db.employees.find_one({"_id": S["e2"]["id"]})
    await db.attendance_monthly.delete_one({"employee_id": other["_id"], "month": MONTH})
    inputs2, _ = await freeze_inputs(run, other, None, {}, {})
    lop_days = sum([(d.get("lop") or 0) for d in await db.attendance_daily.find(
        {"employee_id": other["_id"], "work_date": {"$gte": "2026-10-01", "$lte": "2026-10-31"}}).to_list(None)])
    assert inputs2["lop_days"] >= Decimal(str(lop_days))
