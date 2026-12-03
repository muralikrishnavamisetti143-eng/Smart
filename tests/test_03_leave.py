"""Leave Management (M6): holidays & day counting, accrual, ledger, apply/approve/cancel, roster impact,
privacy, period locks, comp-off, encashment on separation, year-end."""
import asyncio
import datetime as dt

import pytest

from app.core.database import db
from app.core.utils import new_id, today_local, utcnow
from app.modules.leave import service as svc
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}


def _monday(min_ahead: int) -> dt.date:
    d = today_local() + dt.timedelta(days=min_ahead)
    while d.weekday() != 0 or (d + dt.timedelta(days=20)).year != d.year:
        d += dt.timedelta(days=1)
    return d


M = _monday(21)  # a future Monday whose next three weeks stay in one calendar year


def day(n: int) -> str:
    return (M + dt.timedelta(days=n)).isoformat()


async def wait_for(fn, timeout: float = 5.0):
    """Events are dispatched in a background task: poll until `fn()` is truthy."""
    end = asyncio.get_running_loop().time() + timeout
    while True:
        res = await fn()
        if res:
            return res
        if asyncio.get_running_loop().time() > end:
            return res
        await asyncio.sleep(0.05)


async def bal(emp_id: str, code: str) -> float:
    return float(await svc.balance_of(emp_id, code))


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["e"] = [await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name=f"Leave{i}") for i in range(3)]
    res = await ok(await client.post("/leave/types/seed-defaults", headers=admin))
    assert {"CL", "SL", "EL", "CO", "LWP"} <= set(res["created"])
    fac = org["facility"]["id"]
    cal = await ok(await client.post("/holidays", headers=admin, json={
        "facility_id": fac, "year": M.year, "name": "KMH holidays",
        "holidays": [{"date": day(2), "name": "Founders Day"},
                     {"date": day(14), "name": "Regional festival", "type": "optional"}]}), 201)
    assert cal["holidays"][1]["optional"] is True
    dup = await client.post("/holidays", headers=admin, json={"facility_id": fac, "year": M.year, "name": "dup", "holidays": []})
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "DUPLICATE_CALENDAR"
    await ok(await client.post("/holidays", headers=admin, json={
        "facility_id": None, "year": M.year, "name": "Group holidays", "holidays": [{"date": day(8), "name": "National Day"}]}), 201)
    bad = await client.post("/holidays", headers=admin, json={"facility_id": None, "year": M.year + 1, "name": "Next year",
                                                              "holidays": [{"date": day(1), "name": "Wrong year"}]})
    assert bad.json()["error"]["code"] == "VALIDATION_ERROR"
    S["h"] = [await login_as(client, e["id"]) for e in S["e"]]
    S["hh"] = await login_as(client, S["head"]["_id"])
    r = await client.post("/holidays", headers=S["h"][0], json={"facility_id": None, "year": 2030, "name": "Sneaky", "holidays": []})
    assert r.status_code == 403


async def test_day_counting_excludes_holidays_and_weekly_offs(client, admin):
    h0 = S["h"][0]
    prev = lambda f, t, **kw: client.post("/leave/requests/preview", headers=h0,
                                          json={"leave_type_code": "LWP", "from_date": f, "to_date": t, **kw})
    r = await ok(await prev(day(0), day(4)))  # Mon-Fri with Wednesday facility holiday
    assert r["days"] == 4 and {"date": day(2), "reason": "holiday"} in r["excluded_dates"]
    r = await ok(await prev(day(0), day(6)))  # + Saturday (worked) + Sunday (weekly-off)
    assert r["days"] == 5 and {"date": day(6), "reason": "weekly_off"} in r["excluded_dates"]
    r = await ok(await prev(day(7), day(11)))  # group-wide holiday on Tuesday of week 2
    assert r["days"] == 4
    r = await ok(await prev(day(0), day(0), half_day=True, half_day_session="first"))
    assert r["days"] == 0.5
    r = await prev(day(2), day(2))
    assert r.json()["error"]["code"] == "NO_WORKING_DAYS"
    # optional holiday counts as a working day until the employee selects it
    assert (await ok(await prev(day(14), day(14))))["days"] == 1
    sel = await ok(await client.post("/holidays/optional-selections", headers=h0, json={"date": day(14)}), 201)
    assert sel["name"] == "Regional festival"
    assert (await prev(day(14), day(14))).json()["error"]["code"] == "NO_WORKING_DAYS"
    eff = await ok(await client.get("/holidays/effective", headers=h0, params={"year": M.year}))
    dates = {x["date"]: x for x in eff["holidays"]}
    assert day(2) in dates and day(8) in dates and dates[day(14)]["selected"] is True


async def test_accrual_idempotent_and_prorated(client, admin):
    e0 = S["e"][0]["id"]
    run = await ok(await client.post("/leave/accruals/run", headers=admin, json={"period": "2026-11"}))
    assert run["noop"] is False and run["entries_count"] > 0
    n = await db.leave_ledger.count_documents({"reason": "accrual"})
    again = await ok(await client.post("/leave/accruals/run", headers=admin, json={"period": "2026-11"}))
    assert again["noop"] is True
    assert await db.leave_ledger.count_documents({"reason": "accrual"}) == n
    assert await bal(e0, "EL") == 1.5 and await bal(e0, "CL") == 1.0
    # joined 2026-01-05: January is pro-rated 27/31 days of 18/12
    await ok(await client.post("/leave/accruals/run", headers=admin, json={"period": "2026-01"}))
    jan = await db.leave_ledger.find_one({"employee_id": e0, "type_code": "EL", "period": "2026-01"})
    assert float(jan["delta"]) == 1.31
    assert await bal(e0, "EL") == 2.81
    # gender eligibility: no paternity accrual for a female employee; annual types credited in January
    assert await bal(e0, "PL") == 0 and await bal(e0, "BL") == 3
    me = await ok(await client.get("/leave/balances/me", headers=S["h"][0]))
    el = next(b for b in me["balances"] if b["type_code"] == "EL")
    assert el["balance"] == 2.81


async def test_balance_adjust_audited(client, admin):
    e0, e1 = S["e"][0]["id"], S["e"][1]["id"]
    r = await ok(await client.post("/leave/balance-adjust", headers=admin, json={
        "employee_id": e0, "leave_type_code": "EL", "delta": "10", "reason": "Opening balance migration"}), 201)
    assert r["balance_after"] == 12.81
    assert await db.audit_logs.find_one({"action": "leave.balance.adjust", "entity_id": f"{e0}:EL"})
    await ok(await client.post("/leave/balance-adjust", headers=admin, json={
        "employee_id": e1, "leave_type_code": "EL", "delta": "2", "reason": "Opening balance migration"}), 201)
    r = await client.post("/leave/balance-adjust", headers=S["h"][0], json={
        "employee_id": e0, "leave_type_code": "EL", "delta": "5", "reason": "please"})
    assert r.status_code == 403


async def test_apply_with_roster_impact(client, admin):
    org, e0 = S["org"], S["e"][0]["id"]
    await ok(await client.post("/shifts", headers=admin, json={"code": "LM", "name": "Morning", "type": "morning",
                                                               "blocks": [{"start": "07:00", "end": "15:00"}],
                                                               "effective_from": "2026-01-01", "break_minutes": 30}), 201)
    await ok(await client.post("/coverage-rules", headers=admin, json={"department_id": org["icu"]["id"], "shift_code": "LM",
                                                                        "day_type": "all", "min_headcount": 1,
                                                                        "effective_from": "2026-01-01"}), 201)
    from app.modules.shifts.engine import Candidate, build_assignment
    emp = await db.employees.find_one({"_id": e0})
    shift = await db.shifts.find_one({"code": "LM"})
    a = await build_assignment(Candidate(emp, day(0), shift, org["icu"]["id"]), None, source="manual", actor=None)
    await db.roster_assignments.insert_one(a)
    S["assignment_id"] = a["_id"]
    req = await ok(await client.post("/leave/requests", headers=S["h"][0], json={
        "leave_type_code": "EL", "from_date": day(0), "to_date": day(4), "reason": "Family function",
        "client_request_id": "apply-el-0001"}), 201)
    assert req["status"] == "pending" and req["days"] == 4 and req["unpaid"] is False
    imp = req["roster_impact"]
    assert imp["has_roster"] and imp["shifts"][0]["assignment_id"] == a["_id"]
    assert imp["coverage"][0]["below_min"] is True and imp["below_min_count"] == 1
    assert req["available_after"] == 8.81
    again = await ok(await client.post("/leave/requests", headers=S["h"][0], json={
        "leave_type_code": "EL", "from_date": day(0), "to_date": day(4), "client_request_id": "apply-el-0001"}), 201)
    assert again["id"] == req["id"] and again["duplicate"] is True
    S["el_req"] = req["id"]
    assert await db.outbox.find_one({"event": "leave.applied", "payload.leave_request_id": req["id"]})


async def test_validation_errors(client, admin):
    h0, h1 = S["h"][0], S["h"][1]
    r = await client.post("/leave/requests", headers=h1, json={"leave_type_code": "EL", "from_date": day(0), "to_date": day(11)})
    assert r.json()["error"]["code"] == "INSUFFICIENT_BALANCE"
    r = await client.post("/leave/requests", headers=h0, json={"leave_type_code": "CL", "from_date": day(1), "to_date": day(1)})
    assert r.json()["error"]["code"] == "OVERLAPPING_LEAVE"
    r = await client.post("/leave/requests", headers=h0, json={"leave_type_code": "PL", "from_date": day(9), "to_date": day(9)})
    assert r.json()["error"]["code"] == "NOT_ELIGIBLE"
    tomorrow = (today_local() + dt.timedelta(days=1)).isoformat()
    r = await client.post("/leave/requests", headers=h0, json={"leave_type_code": "AL", "from_date": tomorrow, "to_date": tomorrow})
    assert r.json()["error"]["code"] == "MIN_NOTICE"
    r = await client.post("/leave/requests", headers=h0, json={"leave_type_code": "SL", "from_date": day(21), "to_date": day(23)})
    assert r.json()["error"]["code"] == "DOCUMENT_REQUIRED"
    r = await client.post("/leave/requests", headers=h0, json={"leave_type_code": "EL", "from_date": day(9), "to_date": day(9),
                                                               "half_day": True})
    assert r.json()["error"]["code"] == "HALF_DAY_NOT_ALLOWED"
    # an employee cannot apply on behalf of a colleague
    r = await client.post("/leave/requests", headers=h1, json={"employee_id": S["e"][0]["id"], "leave_type_code": "LWP",
                                                               "from_date": day(9), "to_date": day(9)})
    assert r.status_code == 403


async def test_self_approval_blocked_then_multi_level_approval(client, admin):
    rid, e0 = S["el_req"], S["e"][0]["id"]
    r = await client.post(f"/leave/requests/{rid}/approve", headers=S["h"][0], json={})
    assert r.status_code == 403 and r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    r = await client.post(f"/leave/requests/{rid}/approve", headers=S["h"][1], json={})
    assert r.status_code == 403
    q = await ok(await client.get("/leave/requests/queue", headers=S["hh"]))
    assert any(x["id"] == rid for x in q)
    step1 = await ok(await client.post(f"/leave/requests/{rid}/approve", headers=S["hh"], json={"comment": "ok"}))
    assert step1["status"] == "pending"  # 4 days > 3 -> department head step follows
    final = await ok(await client.post(f"/leave/requests/{rid}/approve", headers=S["hh"], json={}))
    assert final["status"] == "approved"
    assert final["roster_impact"]["shifts_released"] == [S["assignment_id"]]
    led = await db.leave_ledger.find_one({"ref": rid, "reason": "leave"})
    assert float(led["delta"]) == -4
    assert await bal(e0, "EL") == 8.81
    ev = await db.outbox.find_one({"event": "leave.approved", "payload.leave_request_id": rid})
    assert ev["payload"] == {"leave_request_id": rid, "employee_id": e0, "from_date": day(0), "to_date": day(4),
                             "half_day": False, "unpaid": False, "days": 4.0}
    # Shifts subscriber turns the rostered shift into a gap
    gap = await wait_for(lambda: db.roster_assignments.find_one({"_id": S["assignment_id"], "status": "gap"}))
    assert gap and gap["released_by_leave"] == rid
    r = await client.post(f"/leave/requests/{rid}/approve", headers=S["hh"], json={})
    assert r.json()["error"]["code"] == "ALREADY_DECIDED"


async def test_sensitive_reason_hidden_from_non_hr_approver(client, admin):
    req = await ok(await client.post("/leave/requests", headers=S["h"][0], json={
        "leave_type_code": "SL", "from_date": day(15), "to_date": day(15), "reason": "fever and cough"}), 201)
    mgr = await ok(await client.get(f"/leave/requests/{req['id']}", headers=S["hh"]))
    assert mgr["reason"] is None and mgr["reason_hidden"] is True
    hr = await ok(await client.get(f"/leave/requests/{req['id']}", headers=admin))
    assert hr["reason"] == "fever and cough"
    own = await ok(await client.get(f"/leave/requests/{req['id']}", headers=S["h"][0]))
    assert own["reason"] == "fever and cough"
    async for a in db.audit_logs.find({"entity_id": req["id"]}):
        assert "fever" not in str(a)
    wi = await db.workflow_instances.find_one({"record_id": req["id"]})
    assert "fever" not in str(wi)
    r = await client.get(f"/leave/requests/{req['id']}", headers=S["h"][1])  # colleague: no access
    assert r.status_code == 403
    done = await ok(await client.post(f"/leave/requests/{req['id']}/approve", headers=S["hh"], json={}))
    assert done["status"] == "approved"  # 1 day -> single step
    S["sl_req"] = req["id"]


async def test_reject_requires_reason(client, admin):
    req = await ok(await client.post("/leave/requests", headers=S["h"][1], json={
        "leave_type_code": "LWP", "from_date": day(16), "to_date": day(16), "reason": "personal"}), 201)
    r = await client.post(f"/leave/requests/{req['id']}/reject", headers=S["hh"], json={})
    assert r.json()["error"]["code"] == "REASON_REQUIRED"
    rej = await ok(await client.post(f"/leave/requests/{req['id']}/reject", headers=S["hh"], json={"comment": "peak week"}))
    assert rej["status"] == "rejected" and rej["rejection_reason"] == "peak week"


async def test_cancel_after_approval_restores_balance_and_shift(client, admin):
    rid, e0 = S["el_req"], S["e"][0]["id"]
    r = await client.post(f"/leave/requests/{rid}/cancel", headers=S["h"][1], json={"reason": "not mine"})
    assert r.status_code == 403
    c = await ok(await client.post(f"/leave/requests/{rid}/cancel", headers=S["h"][0], json={"reason": "plans changed"}))
    assert c["status"] == "cancelled"
    rev = await db.leave_ledger.find_one({"ref": rid, "reason": "cancel"})
    assert float(rev["delta"]) == 4
    assert await bal(e0, "EL") == 12.81
    ev = await db.outbox.find_one({"event": "leave.cancelled", "payload.leave_request_id": rid})
    assert set(ev["payload"]) == {"leave_request_id", "employee_id", "from_date", "to_date", "half_day", "unpaid", "days"}
    back = await wait_for(lambda: db.roster_assignments.find_one({"_id": S["assignment_id"], "status": "assigned"}))
    assert back is not None


async def test_cancel_in_locked_period_records_correction(client, admin):
    e1 = S["e"][1]["id"]
    rid = new_id()
    await db.leave_requests.insert_one({"_id": rid, "employee_id": e1, "department_id": S["org"]["icu"]["id"],
                                        "facility_id": S["org"]["facility"]["id"], "leave_type_code": "EL",
                                        "from_date": "2026-10-14", "to_date": "2026-10-14", "half_day": False,
                                        "unpaid": False, "days": svc.to_dec(1), "status": "approved",
                                        "counted_dates": ["2026-10-14"], "created_at": utcnow()})
    await svc.post_ledger(e1, "EL", -1, "leave", ref=rid, ref_type="leave_request", idem_key=f"leave:{rid}")
    before = await bal(e1, "EL")
    await db.attendance_periods.insert_one({"_id": new_id(), "period": "2026-10", "facility_id": None, "status": "locked"})
    r = await client.post(f"/leave/requests/{rid}/cancel", headers=admin, json={"reason": "entered in error"})
    assert r.json()["error"]["code"] == "PERIOD_LOCKED"
    assert (await db.leave_requests.find_one({"_id": rid}))["status"] == "approved"
    c = await ok(await client.post(f"/leave/requests/{rid}/cancel", headers=admin,
                                   json={"reason": "entered in error", "as_correction": True}))
    assert c["status"] == "cancelled"
    corr = await db.leave_corrections.find_one({"leave_request_id": rid})
    assert corr["status"] == "pending_next_cycle" and corr["apply_in_period"] > "2026-10"
    assert await bal(e1, "EL") == pytest.approx(before + 1)


async def test_comp_off_credit_redeem_expire(client, admin):
    e1, h1 = S["e"][1]["id"], S["h"][1]
    sunday = today_local() - dt.timedelta(days=(today_local().weekday() + 1) % 7 or 7)
    weekday = sunday - dt.timedelta(days=2)  # Friday
    for d in (sunday, weekday):
        await db.attendance_daily.insert_one({"_id": new_id(), "employee_id": e1, "work_date": d.isoformat(),
                                              "worked_minutes": 480, "first_in": utcnow(), "status": "present"})
    r = await client.post("/comp-offs", headers=h1, json={"work_date": weekday.isoformat()})
    assert r.json()["error"]["code"] == "NOT_ELIGIBLE"
    co = await ok(await client.post("/comp-offs", headers=h1, json={"work_date": sunday.isoformat(), "reason": "covered ICU"}), 201)
    assert co["status"] == "pending" and co["days"] == 1 and co["earned_on"] == "weekly_off"
    assert (await client.post("/comp-offs", headers=h1, json={"work_date": sunday.isoformat()})).status_code == 409
    assert (await client.post(f"/comp-offs/{co['id']}/decide", headers=h1, json={"approve": True})).status_code == 403
    done = await ok(await client.post(f"/comp-offs/{co['id']}/decide", headers=admin, json={"approve": True}))
    assert done["status"] == "credited"
    assert await bal(e1, "CO") == 1
    assert await db.outbox.find_one({"event": "compoff.earned", "payload.comp_off_id": co["id"]})
    # redeem half a day as leave
    req = await ok(await client.post("/leave/requests", headers=h1, json={
        "leave_type_code": "CO", "from_date": day(3), "to_date": day(3), "half_day": True, "half_day_session": "second"}), 201)
    await ok(await client.post(f"/leave/requests/{req['id']}/approve", headers=S["hh"], json={}))
    c = await db.comp_offs.find_one({"_id": co["id"]})
    assert c["status"] == "partially_redeemed" and float(c["redeemed_days"]) == 0.5
    assert await bal(e1, "CO") == 0.5
    # expiry job lapses the unredeemed remainder
    after_expiry = (dt.date.fromisoformat(done["expiry"]) + dt.timedelta(days=1)).isoformat()
    assert await svc.expire_comp_offs(after_expiry) == 1
    assert (await db.comp_offs.find_one({"_id": co["id"]}))["status"] == "expired"
    assert await bal(e1, "CO") == 0


async def test_team_calendar_and_reports(client, admin):
    e0 = S["e"][0]["id"]
    cal = await ok(await client.get("/leave/calendar/team", headers=S["hh"], params={"date_from": day(0), "date_to": day(30)}))
    mine = [x for x in cal["entries"] if x["employee_id"] == e0]
    assert mine and mine[0]["leave_type_code"] == "SL" and day(15) in cal["by_date"]
    peer = await ok(await client.get("/leave/calendar/team", headers=S["h"][1], params={"date_from": day(0), "date_to": day(30)}))
    entry = next(x for x in peer["entries"] if x["employee_id"] == e0)
    assert "leave_type_code" not in entry and "reason" not in entry
    rows = await ok(await client.get("/leave/reports/balance", headers=admin))
    assert any(r["employee_id"] == e0 and r["type_code"] == "EL" for r in rows)
    availed = await ok(await client.get("/leave/reports/availed", headers=admin,
                                        params={"date_from": day(0), "date_to": day(30)}))
    assert any(r["employee_id"] == e0 and r["type_code"] == "SL" and r["days"] == 1 for r in availed)
    liab = await ok(await client.get("/leave/reports/liability", headers=admin))
    assert any(r["employee_id"] == e0 and r["type_code"] == "EL" for r in liab)
    own = await ok(await client.get("/leave/reports/balance", headers=S["h"][0]))
    assert own and all(r["employee_id"] == e0 for r in own)
    team = await ok(await client.get("/leave/balances/team", headers=S["hh"]))
    assert any(t["employee_id"] == e0 for t in team)
    assert (await client.get(f"/leave/balances/{e0}", headers=S["h"][1])).status_code == 403


async def test_exit_encashment_on_separation(client, admin):
    e2 = S["e"][2]["id"]
    el = await bal(e2, "EL")
    assert el == 2.81
    await ok(await client.post(f"/employees/{e2}/lifecycle", headers=admin, json={
        "action": "terminate", "effective_date": today_local().isoformat(), "reason": "contract ended"}))
    enc = await wait_for(lambda: db.leave_encashments.find_one({"employee_id": e2, "source": "exit"}))
    if enc is None:  # event published inside a transaction: deliver via the outbox relay
        from app.shared.events import relay_pending
        await relay_pending()
        enc = await db.leave_encashments.find_one({"employee_id": e2, "source": "exit"})
    assert enc and enc["leave_type_code"] == "EL" and float(enc["days"]) == 2.81 and enc["status"] == "pending"
    appr = await ok(await client.post(f"/leave/encashments/{enc['_id']}/approve", headers=admin, json={"payroll_period": "2026-12"}))
    assert appr["status"] == "approved" and appr["payroll_period"] == "2026-12"
    assert await bal(e2, "EL") == 0
    assert await db.outbox.find_one({"event": "leave.encashed", "payload.encashment_id": enc["_id"]})
    r = await client.post(f"/leave/encashments/{enc['_id']}/approve", headers=admin, json={})
    assert r.json()["error"]["code"] == "ALREADY_DECIDED"
    lst = await ok(await client.get("/leave/encashments", headers=admin, params={"status": "approved"}))
    assert any(x["id"] == enc["_id"] for x in lst["items"])


async def test_rebuild_cache_from_ledger(client, admin):
    e0 = S["e"][0]["id"]
    real = await bal(e0, "EL")
    await db.leave_balances.update_one({"employee_id": e0, "type_code": "EL"}, {"$set": {"balance": svc.to_dec(999)}})
    await ok(await client.post("/leave/balances/rebuild", headers=admin, params={"employee_id": e0}))
    assert await bal(e0, "EL") == real
    led = await ok(await client.get("/leave/ledger", headers=S["h"][0], params={"type_code": "EL"}))
    assert {x["reason"] for x in led["items"]} >= {"accrual", "adjust", "leave", "cancel"}


async def test_policy_versioning(client, admin):
    r = await client.post("/leave/policies", headers=admin, json={"type_code": "CL", "effective_from": "2027-06-01",
                                                                   "entitlement": 10, "encashment": {"enabled": True}})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"  # CL not encashable / no payroll component
    pol = await ok(await client.post("/leave/policies", headers=admin, json={
        "type_code": "CL", "effective_from": "2027-06-01", "entitlement": 10, "accrual": {"method": "monthly"},
        "carry_forward_cap": 0, "min_notice_days": 2}), 201)
    eff = await ok(await client.get("/leave/policies/effective", headers=admin,
                                    params={"type_code": "CL", "employee_id": S["e"][0]["id"], "on_date": "2027-07-01"}))
    assert eff["policy_id"] == pol["id"] and eff["entitlement"] == 10
    old = await ok(await client.get("/leave/policies/effective", headers=admin,
                                    params={"type_code": "CL", "employee_id": S["e"][0]["id"], "on_date": "2027-01-01"}))
    assert old["entitlement"] == 12
    assert (await client.post("/leave/policies", headers=S["h"][0], json={"type_code": "CL", "effective_from": "2027-06-01"})).status_code == 403


async def test_year_end_carry_forward_and_lapse(client, admin):
    e0 = S["e"][0]["id"]
    if today_local() < dt.date(today_local().year, 12, 31):
        r = await client.post("/leave/year-end/run", headers=admin, json={"year": today_local().year})
        assert r.json()["error"]["code"] == "PERIOD_NOT_ENDED"
    cl = await bal(e0, "CL")
    assert cl > 0
    res = await svc.run_year_end(2026)
    assert res["noop"] is False and res["lapsed"] >= 1
    lapse = await db.leave_ledger.find_one({"employee_id": e0, "type_code": "CL", "reason": "lapse"})
    assert float(lapse["delta"]) == -cl  # CL carry-forward cap is 0
    assert await bal(e0, "CL") == 0
    cf = await db.leave_ledger.find_one({"employee_id": e0, "type_code": "EL", "reason": "carryforward"})
    assert float(cf["carried"]) == await bal(e0, "EL")  # under the 45-day cap: all carried
    again = await svc.run_year_end(2026)
    assert again["noop"] is True
    assert await db.leave_ledger.count_documents({"employee_id": e0, "type_code": "CL", "reason": "lapse"}) == 1


# ---- UI-integration additions (frontend React screens) ------------------------------------------------
async def test_ui_fields_on_balances_requests_and_calendar(client, admin):
    e1, h1, hh = S["e"][1]["id"], S["h"][1], S["hh"]
    await ok(await client.post("/leave/balance-adjust", headers=admin, json={
        "employee_id": e1, "leave_type_code": "SL", "delta": 5, "reason": "opening balance"}), 201)
    # preview reports docs_required instead of failing, so the UI can ask for the certificate
    pv = await ok(await client.post("/leave/requests/preview", headers=h1, json={
        "leave_type_code": "SL", "from_date": day(22), "to_date": day(24)}))
    assert pv["docs_required"] is True and pv["days"] == 3
    r = await client.post("/leave/requests", headers=h1, json={"leave_type_code": "SL", "from_date": day(22), "to_date": day(24)})
    assert r.json()["error"]["code"] == "DOCUMENT_REQUIRED"
    bals = (await ok(await client.get("/leave/balances/me", headers=h1)))["balances"]
    sl = next(b for b in bals if b["type_code"] == "SL")
    assert {"entitlement", "eligible", "ineligible_reason", "half_day_allowed", "allow_negative", "negative_limit", "color"} <= set(sl)
    assert sl["eligible"] is True and sl["half_day_allowed"] is True
    led = await ok(await client.get("/leave/ledger", headers=h1, params={"type_code": "SL"}))
    assert any(x["reason"] == "adjust" and x["actor_name"] for x in led["items"])
    req = await ok(await client.post("/leave/requests", headers=h1, json={
        "leave_type_code": "LWP", "from_date": day(25), "to_date": day(25), "reason": "family function"}), 201)
    mine = await ok(await client.get("/leave/requests/mine", headers=h1, params={"status": "pending"}))
    row = next(x for x in mine["items"] if x["id"] == req["id"])
    assert row["can_cancel"] is True and row["approver"]["name"]
    det = await ok(await client.get(f"/leave/requests/{req['id']}", headers=hh))
    assert det["can_decide"] is True and det["can_cancel"] is True  # dept head holds leave.cancel in scope
    own = await ok(await client.get(f"/leave/requests/{req['id']}", headers=h1))
    assert own["can_decide"] is False
    lst = await ok(await client.get("/leave/requests", headers=hh, params={"status": "pending"}))
    assert any(x["id"] == req["id"] and x["can_decide"] for x in lst["items"])
    cal = await ok(await client.get("/leave/calendar/team", headers=hh, params={
        "date_from": day(0), "date_to": day(30), "include_pending": True, "department_id": S["org"]["icu"]["id"]}))
    assert any(h["date"] == day(2) and h["type"] == "public" for h in cal["holidays"])
    e = next(x for x in cal["entries"] if x.get("id") == req["id"])
    assert e["department_id"] == S["org"]["icu"]["id"] and e["status"] == "pending"
    assert all("reason" not in x for x in cal["entries"])
    await ok(await client.post(f"/leave/requests/{req['id']}/cancel", headers=h1, json={"reason": "not needed"}))
    cos = await ok(await client.get("/comp-offs", headers=h1, params={"mine": True}))
    assert cos["items"] and all(c["employee_id"] == e1 and c["employee"]["name"] for c in cos["items"])
    t = await ok(await client.post("/leave/types", headers=admin, json={"code": "UIX", "name": "UI colour test", "color": "teal"}), 201)
    assert t["color"] == "teal"
    t2 = await ok(await client.patch(f"/leave/types/{t['id']}", headers=admin, json={"color": "red"}))
    assert t2["color"] == "red"


async def test_weekly_off_patterns_drive_day_counting(client, admin):
    h1, fac = S["h"][1], S["org"]["facility"]["id"]
    prev = lambda: client.post("/leave/requests/preview", headers=h1,
                               json={"leave_type_code": "LWP", "from_date": day(28), "to_date": day(34)})  # Mon..Sun
    before = await ok(await prev())
    assert before["days"] == 6  # default weekly-off: Sunday
    assert (await client.post("/holidays/weekly-offs", headers=h1, json={
        "name": "Mine", "facility_id": fac, "days": [0]})).status_code == 403
    bad = await client.post("/holidays/weekly-offs", headers=admin, json={"name": "Bad", "facility_id": fac, "days": [7]})
    assert bad.json()["error"]["code"] == "VALIDATION_ERROR"
    wo = await ok(await client.post("/holidays/weekly-offs", headers=admin, json={
        "name": "Sat-Sun (admin staff)", "facility_id": fac, "applies_to": "all", "days": [0, 6], "shift_aware": True}), 201)
    assert wo["status"] == "active" and wo["days"] == [0, 6]
    lst = await ok(await client.get("/holidays/weekly-offs", headers=h1, params={"facility_id": fac}))
    assert [x["id"] for x in lst] == [wo["id"]]
    after = await ok(await prev())
    assert after["days"] == 5 and {"date": day(33), "reason": "weekly_off"} in after["excluded_dates"]
    pol = await db.policies.find_one({"key": "leave.general", "scope": "facility", "scope_ref": fac, "active": True})
    assert pol["value"]["weekly_offs"] == [5, 6] and pol["value"]["allow_backdated_days"] == 7
    off = await ok(await client.patch(f"/holidays/weekly-offs/{wo['id']}", headers=admin, json={"status": "inactive"}))
    assert off["status"] == "inactive"
    assert (await ok(await prev()))["days"] == 6
    assert await db.weekly_off_patterns.find_one({"_id": wo["id"]})  # soft only
