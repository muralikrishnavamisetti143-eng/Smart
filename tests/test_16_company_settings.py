"""Company Settings additions: flexible + rotational shifts and per-employee shifts, Work Schedule grid,
Attendance Timings, employee types, Emp ID auto generation, Leave Disable, HR letters, payslip
templates, branding, custom domain and support access."""
import datetime as dt
from zoneinfo import ZoneInfo

from app.core.database import db, platform_db
from app.core.utils import new_id
from app.modules.attendance.service import recompute_daily
from app.shared import calendar
from tests.helpers import employee_body, head_of, make_active_employee, make_org, ok

S: dict = {}
IST = ZoneInfo("Asia/Kolkata")


async def _punch(emp_id: str, day: str, t_in: str, t_out: str) -> dict:
    await db.attendance_events.delete_many({"employee_id": emp_id, "work_date": day})
    for direction, t in (("in", t_in), ("out", t_out)):
        ts = dt.datetime.fromisoformat(f"{day}T{t}").replace(tzinfo=IST).astimezone(dt.UTC)
        await db.attendance_events.insert_one({"_id": new_id(), "employee_id": emp_id, "work_date": day, "direction": direction,
                                               "timestamp": ts, "validation": "accepted", "source": "test"})
    return await recompute_daily(emp_id, day, force=True)


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    for k in ("fixed", "flex", "rot"):
        S[k] = await make_active_employee(client, admin, org, first_name=f"Cs{k.title()}", manager_id=S["head"]["_id"])


async def test_shift_types_and_assignments(client, admin):
    base = {"grace_minutes": 10, "early_out_grace_minutes": 10, "effective_from": "2026-01-01"}
    day = await ok(await client.post("/shifts", headers=admin, json={**base, "code": "CSDAY", "name": "Day shift", "type": "general",
                                                                     "blocks": [{"start": "09:00", "end": "18:00"}], "break_minutes": 60,
                                                                     "description": "Office hours"}), 201)
    assert day["description"] == "Office hours" and day["min_work_minutes"] is None
    r = await client.post("/shifts", headers=admin, json={**base, "code": "CSFLEXBAD", "name": "Bad", "type": "flexible",
                                                          "blocks": [{"start": "07:00", "end": "21:00"}]})
    assert r.status_code == 422 and "minimum hours" in r.json()["error"]["message"]
    r = await client.post("/shifts", headers=admin, json={**base, "code": "CSFLEXBAD", "name": "Bad", "type": "flexible",
                                                          "blocks": [{"start": "07:00", "end": "15:00"}], "min_work_minutes": 480,
                                                          "flex_latest_start": "11:00"})
    assert r.status_code == 422
    await ok(await client.post("/shifts", headers=admin, json={**base, "code": "CSFLEX", "name": "Flexible", "type": "flexible",
                                                               "blocks": [{"start": "07:00", "end": "21:00"}], "min_work_minutes": 480,
                                                               "flex_latest_start": "11:00"}), 201)
    rot = await ok(await client.post("/rotation-patterns", headers=admin, json={"name": "Week on / week off", "sequence": ["CSDAY", "OFF"],
                                                                               "unit": "week"}), 201)
    S["rot_id"] = rot["id"]

    await ok(await client.put("/shift-assignments", headers=admin, json={"employee_ids": [S["fixed"]["id"]], "mode": "fixed", "shift_code": "CSDAY"}))
    await ok(await client.put("/shift-assignments", headers=admin, json={"employee_ids": [S["flex"]["id"]], "mode": "fixed", "shift_code": "CSFLEX"}))
    r = await client.put("/shift-assignments", headers=admin, json={"employee_ids": [S["rot"]["id"]], "mode": "rotational", "rotation_id": rot["id"]})
    assert r.status_code == 422
    await ok(await client.put("/shift-assignments", headers=admin, json={"employee_ids": [S["rot"]["id"]], "mode": "rotational",
                                                                         "rotation_id": rot["id"], "rotation_start": "2026-11-02"}))
    shifts = {s["code"]: s for s in await ok(await client.get("/shifts", headers=admin))}
    assert shifts["CSDAY"]["employee_count"] == 1 and shifts["CSFLEX"]["employee_count"] == 1
    rows = {r["employee_id"]: r for r in await ok(await client.get("/shift-assignments", headers=admin, params={"q": "Cs"}))}
    assert rows[S["rot"]["id"]]["rotation_name"] == "Week on / week off" and rows[S["fixed"]["id"]]["shift_code"] == "CSDAY"


async def test_attendance_uses_own_shift(client, admin):
    # fixed shift, no roster: late is measured against the shift (09:30 - grace 10 = 20 late)
    d = await _punch(S["fixed"]["id"], "2026-11-02", "09:30", "18:00")
    assert d["shift_code"] == "CSDAY" and d["status"] == "late" and d["late_minutes"] == 20 and "NO_SHIFT" not in d["exceptions"]
    # flexible: any start before 11:00 is on time, 8 hours worked = full day
    d = await _punch(S["flex"]["id"], "2026-11-02", "10:30", "18:45")
    assert d["status"] == "present" and d["late_minutes"] == 0 and d["early_out_minutes"] == 0
    d = await _punch(S["flex"]["id"], "2026-11-03", "11:30", "17:00")
    assert d["late_minutes"] == 20 and d["early_out_minutes"] == 480 - 330 - 10
    # weekly rotation from 2 Nov: week 1 = day shift, week 2 = off
    d = await _punch(S["rot"]["id"], "2026-11-03", "09:00", "18:00")
    assert d["shift_code"] == "CSDAY" and d["status"] == "present"
    d = await recompute_daily(S["rot"]["id"], "2026-11-10", force=True)
    assert d["status"] == "weekly_off"


async def test_attendance_timings(client, admin):
    t = await ok(await client.get("/settings/attendance-timings", headers=admin))
    assert t["hour_rules"] is False and any(s["code"] == "CSDAY" for s in t["shifts"])
    body = {k: t[k] for k in ("default_shift_code", "half_day_minutes", "grace_minutes", "early_out_grace_minutes", "mark_late",
                              "mark_early_out", "overtime_requires_approval", "regularization_monthly_cap")}
    r = await client.put("/settings/attendance-timings", headers=admin, json={**body, "hour_rules": True, "full_day_minutes": 360,
                                                                               "absent_below_minutes": 360})
    assert r.status_code == 422
    t = await ok(await client.put("/settings/attendance-timings", headers=admin, json={**body, "hour_rules": True, "full_day_minutes": 360,
                                                                                        "absent_below_minutes": 180}))
    assert t["full_day_minutes"] == 360
    d = await _punch(S["fixed"]["id"], "2026-11-04", "09:00", "11:00")   # 1 h after the break
    assert d["status"] == "absent" and d["lop"] == 1.0
    d = await _punch(S["fixed"]["id"], "2026-11-05", "09:00", "14:00")   # 4 h
    assert d["status"] == "half_day"
    d = await _punch(S["fixed"]["id"], "2026-11-06", "09:00", "16:30")   # 6.5 h: full day, left early
    assert d["status"] == "early_out"


async def test_work_schedule_grid(client, admin):
    grid = [["off", "full", "full", "full", "full", "full", "half"] for _ in range(5)]
    grid[1][6] = grid[3][6] = "off"   # 2nd and 4th Saturday off
    r = await client.post("/holidays/weekly-offs", headers=admin, json={"name": "Bad", "facility_id": S["org"]["facility"]["id"],
                                                                         "schedule": [["off"] * 7] * 5})
    assert r.status_code == 422
    pat = await ok(await client.post("/holidays/weekly-offs", headers=admin, json={
        "name": "Alternate Saturdays", "facility_id": S["org"]["facility"]["id"], "schedule": grid, "description": "2nd/4th Sat off"}), 201)
    S["pattern"] = pat["id"]
    assert pat["days"] == [0] and pat["schedule"][1][6] == "off"
    emp = await db.employees.find_one({"_id": S["fixed"]["id"]})
    assert await calendar.schedule_day(emp, "2026-11-14") == "off"     # 2nd Saturday
    assert await calendar.schedule_day(emp, "2026-11-07") == "half"    # 1st Saturday
    assert await calendar.schedule_day(emp, "2026-11-15") == "off"     # Sunday
    assert await calendar.schedule_day(emp, "2026-11-16") == "full"
    d = await recompute_daily(S["fixed"]["id"], "2026-11-14", force=True)
    assert d["status"] == "weekly_off"
    # half working day: 3.5 h is a full day (needs 6 h / 2)
    d = await _punch(S["fixed"]["id"], "2026-11-07", "09:00", "13:30")
    assert d["status"] in ("present", "early_out")
    await ok(await client.patch(f"/holidays/weekly-offs/{pat['id']}", headers=admin, json={"status": "inactive"}))


async def test_employee_types_and_codes(client, admin):
    await ok(await client.post("/admin/master/employment_type", headers=admin, json={"code": "part_time", "label": "Part time"}), 201)
    org = S["org"]
    body = employee_body(org, first_name="Parttimer", manager_id=S["head"]["_id"])
    body["employment"]["type"] = "part_time"
    emp = await ok(await client.post("/employees", headers=admin, json=body), 201)
    body = employee_body(org)
    body["employment"]["type"] = "gig"
    assert (await client.post("/employees", headers=admin, json=body)).status_code == 422

    await ok(await client.put("/admin/settings", headers=admin, json={"employee_code": {"pattern": "KP-{YEAR}-{SEQ}", "padding": 3, "next_seq": 7}}))
    act = await ok(await client.post(f"/employees/{emp['id']}/activate", headers=admin))
    assert act["employee_code"] == "KP-2026-007"
    nxt = await make_active_employee(client, admin, org, manager_id=S["head"]["_id"])
    assert nxt["employee_code"] == "KP-2026-008"
    s = await ok(await client.get("/admin/settings", headers=admin))
    assert s["employee_code"]["next_seq"] == 9
    await db.system_settings.delete_one({"key": "employee_code"})


async def test_leave_disable(client, admin):
    from app.core.errors import BusinessRuleError
    from app.modules.leave.blackouts import check_blackout
    b = await ok(await client.post("/leave/blackouts", headers=admin, json={"name": "Year-end audit", "from_date": "2027-03-25",
                                                                           "to_date": "2027-03-31", "department_ids": [S["org"]["icu"]["id"]],
                                                                           "reason": "Accounts closing"}), 201)
    r = await client.post("/leave/blackouts", headers=admin, json={"name": "Bad", "from_date": "2027-03-25", "to_date": "2027-03-01"})
    assert r.status_code == 422
    emp = await db.employees.find_one({"_id": S["fixed"]["id"]})
    try:
        await check_blackout(emp, "CL", "2027-03-30", "2027-04-02")
        raise AssertionError("blackout not applied")
    except BusinessRuleError as e:
        assert e.code == "LEAVE_DISABLED"
    await check_blackout(emp, "CL", "2027-04-01", "2027-04-02")   # outside: fine
    await ok(await client.patch(f"/leave/blackouts/{b['id']}", headers=admin, json={"active": False}))
    await check_blackout(emp, "CL", "2027-03-30", "2027-03-30")   # switched off: fine


async def test_hr_letters(client, admin):
    types = {t["type"]: t for t in await ok(await client.get("/hr-letters/types", headers=admin))}
    assert types["increment_letter"]["templates"] == 0 and len(types) == 7
    tpl = await ok(await client.post("/admin/templates", headers=admin, json={
        "kind": "document", "doc_type": "increment", "name": "Annual increment",
        "body": "<p>Dear <b>{{employee.name}}</b>,</p><p>Your CTC is revised to {{letter.new_ctc}} from {{letter.effective_date}}.</p>"}), 201)
    assert (await ok(await client.get("/hr-letters/types", headers=admin)))[0]["templates"] == 1
    await ok(await client.put("/hr-letters/stamp", headers=admin, json={"stamp": {"kind": "text", "text": "KMH", "position": "bottom_left"},
                                                                       "signature": {"kind": "text", "text": "A. Rao"},
                                                                       "signatory_name": "A. Rao", "signatory_title": "HR Manager"}))
    r = await client.put("/hr-letters/stamp", headers=admin, json={"stamp": {"kind": "image", "image": "data:image/png;base64,AAAA"}})
    assert r.status_code == 422
    r = await client.post("/hr-letters/generate", headers=admin, json={"template_id": tpl["id"], "employee_id": S["fixed"]["id"],
                                                                       "fields": {"new_ctc": "₹6,60,000"}})
    assert r.status_code == 422 and r.json()["error"]["details"]["missing_fields"] == ["letter.effective_date"]
    r = await client.post("/hr-letters/generate", headers=admin, json={"template_id": tpl["id"], "employee_id": S["fixed"]["id"],
                                                                       "fields": {"new_ctc": "₹6,60,000", "effective_date": "2027-01-01"}})
    assert r.status_code == 200 and r.content.startswith(b"%PDF") and "Increment-Letter" in r.headers["content-disposition"]
    issued = await ok(await client.get("/hr-letters/issued", headers=admin))
    assert issued[0]["label"] == "Increment Letter" and issued[0]["fields"]["effective_date"] == "2027-01-01"


async def test_payslip_templates(client, admin):
    for t in ("standard", "professional", "elegant"):
        r = await client.get(f"/settings/payslip-templates/{t}/preview", headers=admin)
        assert r.status_code == 200 and r.content.startswith(b"%PDF")
    assert (await client.get("/settings/payslip-templates/fancy/preview", headers=admin)).status_code == 422
    s = await ok(await client.put("/admin/settings", headers=admin, json={"payslip_template": {"template": "elegant"}}))
    assert s["payslip_template"]["template"] == "elegant"


async def test_branding_domain_support(client, admin):
    b = await ok(await client.put("/company/profile", headers=admin, json={"secondary_color": "#3730A3", "app_name": "KMH People"}))
    assert b["branding"]["secondary_color"] == "#3730A3" and b["branding"]["app_name"] == "KMH People"
    d = await ok(await client.get("/company/domain", headers=admin))
    assert d["status"] == "not_set" and d["records"] == []
    r = await client.put("/company/domain", headers=admin, json={"domain": "not a domain"})
    assert r.status_code == 422
    r = await client.put("/company/domain", headers=admin, json={"subdomain": "www"})
    assert r.status_code == 422
    d = await ok(await client.put("/company/domain", headers=admin, json={"domain": "https://HR.KmHospital.in/", "subdomain": "kmh"}))
    assert d["domain"] == "hr.kmhospital.in" and d["status"] == "pending" and d["records"][1]["value"]
    assert d["subdomain_url"].startswith("kmh.")
    # the subdomain picks the company for public pages, an unverified own domain does not
    pub = await ok(await client.get("/company/public", headers={"X-Company-Host": d["subdomain_url"]}))
    assert pub["branding"]["app_name"] == "KMH People"
    from app.core.tenancy import company_by_host
    assert await company_by_host("hr.kmhospital.in") is None
    await platform_db().companies.update_one({"domain.domain": "hr.kmhospital.in"}, {"$set": {"domain.status": "verified"}})
    assert (await company_by_host("HR.kmhospital.in"))["domain"]["subdomain"] == "kmh"

    s = await ok(await client.get("/company/support-access", headers=admin))
    assert s["enabled"] is False
    s = await ok(await client.put("/company/support-access", headers=admin, json={"enabled": True, "days": 2, "reason": "Payroll issue"}))
    assert s["enabled"] and s["reason"] == "Payroll issue" and s["history"][0]["action"] == "granted"
    s = await ok(await client.put("/company/support-access", headers=admin, json={"enabled": False}))
    assert s["enabled"] is False and [h["action"] for h in s["history"][:2]] == ["revoked", "granted"]
    await platform_db().companies.update_one({"domain.domain": "hr.kmhospital.in"}, {"$unset": {"domain": ""}})


async def test_cleanup(client, admin):
    await db.policies.delete_many({"key": "attendance.rules", "note": {"$regex": "Attendance Timings"}})
    await db.employee_shifts.delete_many({})
