"""Module 11 â€” Reports, Analytics & Dashboards."""
from __future__ import annotations

import csv
import datetime as dt
import io
from decimal import Decimal

from app.core.database import db
from app.core.utils import new_id, today_local, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
PERIOD = "2026-11"


async def _grant(employee_id: str, role_code: str) -> None:
    user = await db.users.find_one({"employee_id": employee_id})
    role = await db.roles.find_one({"code": role_code})
    await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"], "assigned_by": None,
                                    "scope": {}})


async def _att(emp: dict, day: str, status: str, **kw) -> None:
    e = emp["employment"]
    await db.attendance_daily.insert_one({
        "_id": new_id(), "employee_id": emp["id"], "work_date": day, "facility_id": e["facility_id"],
        "department_id": e["department_id"], "status": status, "shift_code": "M", "worked_minutes": 480 if status != "absent" else 0,
        "late_minutes": kw.get("late", 0), "early_out_minutes": 0, "ot_approved_minutes": kw.get("ot", 0), "night_minutes": 0,
        "present_units": 1.0 if status in ("present", "late") else 0.0, "paid_leave_units": 0.0, "unpaid_leave_units": 0.0,
        "lop": 1.0 if status == "absent" else 0.0, "holiday": False, "weekly_off": False, "locked": False})


def _rows(resp_json) -> list[dict]:
    return resp_json["rows"]


async def test_setup(client, admin):
    org = await make_org(client, admin)
    S["org"] = org
    head = await head_of(client, admin, org)  # ICU head (department_head role)
    S["icu_head"] = head
    S["e1"] = await make_active_employee(client, admin, org, first_name="Asha", manager_id=head["_id"])
    S["e2"] = await make_active_employee(client, admin, org, first_name="Bina", manager_id=head["_id"])
    S["e3"] = await make_active_employee(client, admin, org, dept="adm", first_name="Chitra", manager_id=head["_id"])
    adm_head = await make_active_employee(client, admin, org, dept="adm", designation="head", first_name="Dev", manager_id=head["_id"])
    await ok(await client.patch(f"/org/departments/{org['adm']['id']}", headers=admin, json={"head_employee_id": adm_head["id"]}))
    S["adm_head"] = adm_head
    hr = await make_active_employee(client, admin, org, dept="adm", first_name="Hema", manager_id=head["_id"])
    await _grant(hr["id"], "hr_manager")
    S["hr"] = hr
    # a report author with org-wide employee.view but no sensitive-field right
    await db.roles.insert_one({"_id": new_id(), "code": "report_author_t", "name": "Report author (test)", "data_scope": "all",
                               "permissions": ["report.view", "report.build", "employee.view"], "active": True})
    await _grant(S["e2"]["id"], "report_author_t")

    S["h_admin"] = admin
    S["h_head"] = await login_as(client, head["_id"])
    S["h_adm_head"] = await login_as(client, adm_head["id"])
    S["h_hr"] = await login_as(client, hr["id"])
    S["h_author"] = await login_as(client, S["e2"]["id"])
    S["h_e1"] = await login_as(client, S["e1"]["id"])
    S["hr_user"] = (await db.users.find_one({"employee_id": hr["id"]}))["_id"]

    # attendance (Nov 2026): ICU e1 4 present + 1 absent, e2 5 present; ADM e3 4 present + 1 late (with OT)
    for i, day in enumerate(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]):
        await _att(S["e1"], day, "absent" if i == 2 else "present")
        await _att(S["e2"], day, "present")
        await _att(S["e3"], day, "late" if i == 0 else "present", late=25 if i == 0 else 0, ot=120 if i == 1 else 0)
    # leave balances + an approved leave
    for emp, bal in ((S["e1"], "5"), (S["e3"], "3")):
        await db.leave_balances.insert_one({"_id": new_id(), "employee_id": emp["id"], "type_code": "CL",
                                            "balance": Decimal(bal), "by_reason": {}, "as_of": utcnow()})
    # payroll: one locked group-wide run with two employees
    run_id = new_id()
    S["run_id"] = run_id
    nets = []
    for emp, gross in ((S["e1"], Decimal("30000.00")), (S["e3"], Decimal("25000.00"))):
        pf = (gross * Decimal("0.12")).quantize(Decimal("0.01"))
        net = gross - pf
        nets.append(net)
        await db.payroll_run_employees.insert_one({
            "_id": new_id(), "run_id": run_id, "employee_id": emp["id"], "period": PERIOD, "run_type": "regular",
            "run_status": "locked", "department_id": emp["employment"]["department_id"],
            "facility_id": emp["employment"]["facility_id"], "gross": gross, "deductions_total": pf,
            "employer_total": pf, "net": net, "taxable": gross, "tds": Decimal("0"), "payable_days": 30, "lop_days": 0,
            "statutory_info": {"pf_wage": str(gross)},
            "lines": [{"component_code": "BASIC", "name": "Basic", "type": "earning", "amount": gross},
                      {"component_code": "PF_EE", "name": "PF", "type": "deduction", "amount": pf},
                      {"component_code": "PF_ER", "name": "PF employer", "type": "employer_contribution", "amount": pf}]})
        for code, typ, amt in (("BASIC", "earning", gross), ("PF_EE", "deduction", pf), ("PF_ER", "employer_contribution", pf)):
            await db.payroll_line_items.insert_one({
                "_id": new_id(), "run_id": run_id, "employee_id": emp["id"], "period": PERIOD,
                "department_id": emp["employment"]["department_id"], "facility_id": emp["employment"]["facility_id"],
                "component_code": code, "name": code, "type": typ, "amount": amt})
    await db.payroll_runs.insert_one({"_id": run_id, "period": PERIOD, "status": "locked", "run_type": "regular",
                                      "facility_id": None, "totals": {"net": sum(nets, Decimal("0"))}})
    S["net_total"] = sum(nets, Decimal("0"))
    # credentials: one ICU licence expiring in 20 days
    exp = (today_local() + dt.timedelta(days=20)).isoformat()
    await db.employee_credentials.insert_one({
        "_id": new_id(), "employee_id": S["e1"]["id"], "type": "licence", "name": "Nursing licence", "number": "KNC-99887766",
        "issue_date": "2021-01-01", "expiry_date": exp, "verification_status": "verified", "status": "expiring",
        "mandatory": True, "blocking": True, "superseded": False})


async def test_catalogue_seeded_and_locked(client):
    rows = await ok(await client.get("/reporting/reports", headers=S["h_admin"]))
    by = {r["code"]: r for r in rows}
    for code in ("attendance.daily_register", "attendance.muster_roll", "roster.coverage_gaps", "leave.liability",
                 "payroll.salary_register", "statutory.pf", "compliance.credential_expiry", "workforce.attrition"):
        assert code in by, code
    assert by["statutory.pf"]["category"] == "compliance" and by["statutory.pf"]["locked"] is True
    assert by["attendance.daily_register"]["category"] == "standard" and by["attendance.daily_register"]["locked"] is False
    # department head's catalogue excludes payroll datasets (no payroll.view) â€” RBAC never widened
    head_codes = {r["code"] for r in await ok(await client.get("/reporting/reports", headers=S["h_head"]))}
    assert "attendance.daily_register" in head_codes and "payroll.salary_register" not in head_codes
    r = await client.post("/reporting/reports/payroll.salary_register/run", headers=S["h_head"], json={"params": {"period": PERIOD}})
    assert r.status_code == 403


async def test_dashboards_reconcile_with_source(client):
    d = await ok(await client.get("/reporting/dashboards/leadership", headers=S["h_admin"], params={"period": PERIOD}))
    tiles = {t["key"]: t for t in d["tiles"]}
    active = await db.employees.count_documents({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
    assert tiles["headcount"]["value"] == active
    absent = await db.attendance_daily.count_documents({"work_date": {"$regex": f"^{PERIOD}"}, "status": "absent"})
    assert tiles["absenteeism"]["absent_days"] == absent == 1
    assert tiles["absenteeism"]["scheduled_days"] == 15
    assert tiles["overtime_hours"]["value"] == 2
    assert Decimal(tiles["payroll_cost"]["value"]) == Decimal("55000.00") + Decimal("6600.00")
    # department head: headcount = own department only
    dh = await ok(await client.get("/reporting/dashboards/department_head", headers=S["h_head"], params={"period": PERIOD}))
    t = {x["key"]: x for x in dh["tiles"]}
    icu_active = await db.employees.count_documents({"employment.department_id": S["org"]["icu"]["id"],
                                                     "lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
    assert t["headcount"]["value"] == icu_active
    assert t["absenteeism"]["absent_days"] == 1 and t["absenteeism"]["scheduled_days"] == 10
    assert t["overtime_hours"]["value"] == 0  # ADM's overtime is outside the head's scope
    assert "credential_expiries" in t and t["credential_expiries"]["in_30"] == 1
    # leadership template is not available to a department head; employee dashboard is self-only
    assert (await client.get("/reporting/dashboards/leadership", headers=S["h_head"])).status_code == 403
    me = await ok(await client.get("/reporting/dashboards/employee", headers=S["h_e1"], params={"period": PERIOD}))
    mt = {x["key"]: x for x in me["tiles"]}
    assert mt["my_attendance"]["value"] == 4 and mt["my_attendance"]["absent_days"] == 1
    assert mt["my_leave_balance"]["rows"] == [{"type_code": "CL", "balance": 5.0}]


async def test_row_level_security_department_head(client):
    icu, adm = S["org"]["icu"]["id"], S["org"]["adm"]["id"]
    r = await ok(await client.post("/reporting/reports/attendance.daily_register/run", headers=S["h_head"],
                                   json={"params": {"period": PERIOD}}))
    assert r["row_count"] == 10 and {x["department_id"] for x in _rows(r)} == {icu}
    # asking for another department returns nothing (filter AND scope), never ADM rows
    r = await ok(await client.post("/reporting/reports/attendance.daily_register/run", headers=S["h_head"],
                                   json={"params": {"period": PERIOD, "department_id": adm}}))
    assert r["row_count"] == 0 and r["empty_message"]
    full = await ok(await client.post("/reporting/reports/attendance.daily_register/run", headers=S["h_admin"],
                                      json={"params": {"period": PERIOD}}))
    assert full["row_count"] == 15
    # via-employee scoping (leave_balances has no department field)
    bal = await ok(await client.post("/reporting/reports/leave.balance/run", headers=S["h_head"], json={"params": {}}))
    assert [x["employee_name"] for x in _rows(bal)] == ["Asha User"]
    # aggregated report scoped before aggregation
    ab = await ok(await client.post("/reporting/reports/attendance.absenteeism/run", headers=S["h_head"],
                                    json={"params": {"period": PERIOD}}))
    assert len(_rows(ab)) == 1 and _rows(ab)[0]["department_id"] == icu and _rows(ab)[0]["absenteeism_pct"] == 10.0
    # muster roll pivot
    mr = await ok(await client.post("/reporting/reports/attendance.muster_roll/run", headers=S["h_head"],
                                    json={"params": {"period": PERIOD}}))
    asha = next(x for x in _rows(mr) if x["employee_name"] == "Asha User")
    assert asha["d04"] == "A" and asha["d02"] == "P" and asha["present_days"] == 4


async def test_pii_masked_for_non_privileged(client):
    r = await ok(await client.post("/reporting/reports/compliance.credential_expiry/run", headers=S["h_head"],
                                   json={"params": {"within_days": 30}}))
    row = _rows(r)[0]
    assert row["number"] != "KNC-99887766" and row["number"].endswith("7766")
    assert next(c for c in r["columns"] if c["key"] == "number")["masked"] is True
    r = await ok(await client.post("/reporting/reports/compliance.credential_expiry/run", headers=S["h_admin"],
                                   json={"params": {"within_days": 30}}))
    assert _rows(r)[0]["number"] == "KNC-99887766" and _rows(r)[0]["bucket"] == "0-30"
    # ad-hoc: date of birth masked for an author without employee.view.sensitive
    spec = {"dataset": "workforce", "columns": ["employee_name", "dob", "department_id"],
            "filters": [{"field": "employee_name", "op": "eq", "value": "Asha User"}]}
    a = await ok(await client.post("/reporting/reports/adhoc/preview", headers=S["h_author"], json=spec))
    assert a["rows"][0]["dob"] == "****-**-**"
    h = await ok(await client.post("/reporting/reports/adhoc/preview", headers=S["h_hr"], json=spec))
    assert h["rows"][0]["dob"].startswith("199")


async def test_exports_audited_and_gated(client):
    before = await db.report_audit.count_documents({"action": "export"})
    res = await ok(await client.post("/reporting/reports/attendance.daily_register/export", headers=S["h_hr"],
                                     json={"params": {"period": PERIOD}, "format": "csv"}), 201)
    assert res["row_count"] == 15 and res["format"] == "csv"
    dl = await client.get("http://test" + res["url"])
    assert dl.status_code == 200
    rows = list(csv.reader(io.StringIO(dl.content.decode("utf-8-sig"))))
    assert rows[0][0] == "Date" and len(rows) == 16
    x = await ok(await client.post("/reporting/reports/payroll.cost_by_department/export", headers=S["h_hr"],
                                   json={"params": {"period": PERIOD}, "format": "excel"}), 201)
    blob = await client.get("http://test" + x["url"])
    assert blob.content[:2] == b"PK"  # xlsx zip container
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(blob.content))
    ws = wb.active
    assert "CONFIDENTIAL" in ws["A2"].value
    pdf = await ok(await client.post("/reporting/reports/workforce.headcount/export", headers=S["h_hr"],
                                     json={"params": {}, "format": "pdf"}), 201)
    assert (await client.get("http://test" + pdf["url"])).content[:4] == b"%PDF"
    assert await db.report_audit.count_documents({"action": "export"}) == before + 3
    assert await db.audit_logs.find_one({"action": "report.export", "actor_id": S["hr_user"]})
    # output link re-issued for the requester; department head has no export right
    again = await ok(await client.get(f"/reporting/outputs/{res['output_id']}", headers=S["h_hr"]))
    assert again["url"]
    r = await client.post("/reporting/reports/attendance.daily_register/export", headers=S["h_head"],
                          json={"params": {"period": PERIOD}, "format": "csv"})
    assert r.status_code == 403
    assert (await client.get(f"/reporting/outputs/{res['output_id']}", headers=S["h_head"])).status_code == 403


async def test_adhoc_builder_validation_and_save(client):
    h = S["h_author"]
    bad = [
        {"dataset": "workforce", "measures": ["salary_total"]},
        {"dataset": "workforce", "dimensions": ["department_id"], "measures": ["headcount"],
         "filters": [{"field": "identity.national_id_enc", "op": "eq", "value": "x"}]},
        {"dataset": "workforce", "measures": ["headcount"], "filters": [{"field": "gender", "op": "eq", "value": {"$ne": None}}]},
        {"dataset": "workforce", "measures": ["headcount"], "filters": [{"field": "gender", "op": "$where", "value": "1"}]},
        {"dataset": "secret_collection", "measures": ["headcount"]},
    ]
    for spec in bad:
        r = await client.post("/reporting/reports/adhoc/preview", headers=h, json=spec)
        assert r.status_code == 422, (spec, r.text)
        assert r.json()["error"]["code"] in ("INVALID_QUERY", "validation_failed")
    # a dataset outside the author's permissions is refused
    r = await client.post("/reporting/reports/adhoc/preview", headers=h, json={"dataset": "payroll", "measures": ["net"]})
    assert r.status_code == 403
    good = {"dataset": "workforce", "dimensions": ["department_id"], "measures": ["headcount"],
            "filters": [{"field": "lifecycle_state", "op": "in", "value": list(EMPLOYED_STATES)}]}
    pv = await ok(await client.post("/reporting/reports/adhoc/preview", headers=h, json=good))
    active = await db.employees.count_documents({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
    assert sum(r["headcount"] for r in pv["rows"]) == active
    saved = await ok(await client.post("/reporting/reports/adhoc", headers=h, json={"name": "Headcount by dept", "spec": good}), 201)
    assert saved["category"] == "adhoc"
    run = await ok(await client.post(f"/reporting/reports/{saved['code']}/run", headers=h, json={"params": {}}))
    assert run["totals"]["headcount"] == active
    # private: others cannot see it; the owner can share it
    assert (await client.get(f"/reporting/reports/{saved['id']}", headers=S["h_hr"])).status_code == 404
    await ok(await client.post(f"/reporting/reports/{saved['id']}/share", headers=h, json={"user_ids": [S["hr_user"]]}))
    shared = await ok(await client.post(f"/reporting/reports/{saved['id']}/run", headers=S["h_hr"], json={"params": {}}))
    assert shared["totals"]["headcount"] == active
    assert (await client.put(f"/reporting/reports/adhoc/{saved['id']}", headers=S["h_hr"], json={"name": "Hijack"})).status_code == 403
    upd = await ok(await client.put(f"/reporting/reports/adhoc/{saved['id']}", headers=h, json={"name": "Headcount v2"}))
    assert upd["version"] == 2
    # no report.build -> no builder
    assert (await client.post("/reporting/reports/adhoc/preview", headers=S["h_head"], json=good)).status_code == 403


async def test_schedule_bursting(client):
    icu, adm = S["org"]["icu"]["id"], S["org"]["adm"]["id"]
    sch = await ok(await client.post("/reporting/schedules", headers=S["h_admin"], json={
        "report_key": "attendance.daily_register", "cadence": "weekly", "params": {"period": PERIOD},
        "formats": ["csv"], "burst_by": "department"}), 201)
    assert sch["next_run"] and sch["cron"] == "0 6 * * 1"
    res = await ok(await client.post(f"/reporting/schedules/{sch['id']}/run", headers=S["h_admin"]))
    assert res["status"] == "succeeded"
    by_dept = {d["department_id"]: d for d in res["deliveries"]}
    head_user = (await db.users.find_one({"employee_id": S["icu_head"]["_id"]}))["_id"]
    adm_user = (await db.users.find_one({"employee_id": S["adm_head"]["id"]}))["_id"]
    assert by_dept[icu]["recipient_user_id"] == head_user and by_dept[icu]["status"] == "delivered"
    assert by_dept[adm]["recipient_user_id"] == adm_user and by_dept[adm]["status"] == "delivered"
    assert by_dept[icu]["row_count"] == 10 and by_dept[adm]["row_count"] == 5
    out = await db.generated_outputs.find_one({"_id": by_dept[adm]["output_ids"][0]})
    from app.shared.files import read_bytes
    text = (await read_bytes(out["file_id"])).decode("utf-8-sig")
    assert "Chitra" in text and "Asha" not in text and "Bina" not in text
    assert await db.notifications.find_one({"user_id": adm_user, "event": "report.ready"})
    assert await db.outbox.find_one({"event": "report.ready", "payload.schedule_id": sch["id"]})
    runs = await ok(await client.get(f"/reporting/schedules/{sch['id']}/runs", headers=S["h_admin"]))
    assert len(runs) == 1 and len(runs[0]["deliveries"]) == 2
    # cron validation
    r = await client.post("/reporting/schedules", headers=S["h_admin"], json={
        "report_key": "workforce.headcount", "cadence": "cron", "cron": "61 * * * *", "recipient_user_ids": [S["hr_user"]]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_CRON"
    # schedule is a separate right
    r = await client.post("/reporting/schedules", headers=S["h_head"], json={
        "report_key": "attendance.daily_register", "cadence": "daily", "recipient_user_ids": [head_user]})
    assert r.status_code == 403


async def test_due_schedule_job_and_cron():
    from app.modules.reports.schedules import next_cron, run_due
    nxt = next_cron("30 6 * * 1", dt.datetime(2026, 12, 1, 0, 0, tzinfo=dt.timezone.utc))  # Tue -> next Monday
    local = nxt.astimezone(__import__("app.core.utils", fromlist=["org_tz"]).org_tz())
    assert local.weekday() == 0 and (local.hour, local.minute) == (6, 30)
    sched = await db.scheduled_reports.find_one({"burst_by": "department"})
    await db.scheduled_reports.update_one({"_id": sched["_id"]}, {"$set": {"next_run": utcnow() - dt.timedelta(minutes=1)}})
    assert await run_due() == 1
    after = await db.scheduled_reports.find_one({"_id": sched["_id"]})
    assert after["next_run"].replace(tzinfo=dt.timezone.utc) > utcnow()
    assert await db.report_runs.count_documents({"schedule_id": sched["_id"]}) == 2


async def test_snapshot_immutability_and_signoff(client):
    snap = await ok(await client.post("/reporting/reports/statutory.pf/snapshots", headers=S["h_admin"],
                                      json={"period": PERIOD}), 201)
    assert snap["status"] == "pending_signoff" and snap["row_count"] == 2
    assert Decimal(snap["totals"]["employee_share"]) == Decimal("6600.00")
    assert await db.outbox.find_one({"event": "compliance.signoff_required", "payload.snapshot_id": snap["id"]})
    r = await client.post("/reporting/reports/statutory.pf/snapshots", headers=S["h_admin"], json={"period": PERIOD})
    assert r.status_code == 409 and r.json()["error"]["code"] == "SNAPSHOT_EXISTS"
    # restricted scope cannot snapshot / see org-wide records
    assert (await client.get(f"/reporting/snapshots/{snap['id']}", headers=S["h_head"])).status_code == 404
    # the creator cannot sign off; a different signatory certifies once
    r = await client.post(f"/reporting/snapshots/{snap['id']}/signoff", headers=S["h_admin"], json={})
    assert r.status_code == 403 and r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    cert = await ok(await client.post(f"/reporting/snapshots/{snap['id']}/signoff", headers=S["h_hr"],
                                      json={"comment": "Checked against challan"}))
    assert cert["status"] == "certified" and cert["certified_by"] == S["hr_user"]
    r = await client.post(f"/reporting/snapshots/{snap['id']}/signoff", headers=S["h_hr"], json={})
    assert r.status_code == 409
    assert await db.outbox.find_one({"event": "compliance.certified", "payload.snapshot_id": snap["id"]})
    # source changes after close do not alter the snapshot: re-running the closed period serves the frozen data
    await db.payroll_run_employees.update_many({"run_id": S["run_id"]}, {"$set": {"lines.$[l].amount": Decimal("1.00")}},
                                               array_filters=[{"l.component_code": "PF_EE"}])
    got = await ok(await client.get(f"/reporting/snapshots/{snap['id']}", headers=S["h_hr"]))
    assert got["integrity_ok"] is True and sum(Decimal(r["employee_share"]) for r in got["rows"]) == Decimal("6600.00")
    rerun = await ok(await client.post("/reporting/reports/statutory.pf/run", headers=S["h_admin"], json={"params": {"period": PERIOD}}))
    assert rerun["from_snapshot"] is True and Decimal(rerun["totals"]["employee_share"]) == Decimal("6600.00")
    assert rerun["version"] == snap["template_version"]
    # no update route exists for snapshots
    assert (await client.put(f"/reporting/snapshots/{snap['id']}", headers=S["h_admin"], json={})).status_code in (404, 405)


async def test_reconciliation_flags_drift(client):
    res = await ok(await client.post("/reporting/reconciliation/run", headers=S["h_admin"]))
    checks = {(c["check"], c["period"]): c for c in res["results"]}
    assert checks[("headcount", None)]["status"] == "ok"
    assert checks[("payroll_net", PERIOD)]["status"] == "ok"
    assert Decimal(checks[("payroll_net", PERIOD)]["report_value"]) == S["net_total"]
    # the payroll module's run total disagrees with the line-level results -> drift is flagged, not published wrong
    await db.payroll_runs.update_one({"_id": S["run_id"]}, {"$set": {"totals.net": S["net_total"] + Decimal("100")}})
    res = await ok(await client.post("/reporting/reconciliation/run", headers=S["h_admin"]))
    drift = [c for c in res["results"] if c["status"] == "drift"]
    assert any(c["check"] == "payroll_net" and Decimal(c["delta"]) == Decimal("-100") for c in drift)
    assert await db.outbox.find_one({"event": "reconciliation.drift", "payload.check": "payroll_net"})
    assert (await client.post("/reporting/reconciliation/run", headers=S["h_hr"])).status_code == 403


async def test_report_jobs_for_large_results(client):
    from app.shared import policy
    policy.DEFAULTS["reports.limits"] = {**policy.DEFAULTS["reports.limits"], "inline_rows": 5}
    try:
        r = await client.post("/reporting/reports/attendance.daily_register/run", headers=S["h_hr"],
                              json={"params": {"period": PERIOD}})
        assert r.status_code == 202
        job = r.json()["job_id"]
        run = await db.report_runs.find_one({"_id": job})
        assert run["status"] == "succeeded" and run["row_count"] == 15 and run["source_versions"]["attendance_daily"]["docs"] >= 15
        page = await ok(await client.get(f"/reporting/reports/jobs/{job}", headers=S["h_hr"], params={"page_size": 10}))
        assert len(page["rows"]) == 10 and page["row_count"] == 15
        assert (await client.get(f"/reporting/reports/jobs/{job}", headers=S["h_head"])).status_code == 404
    finally:
        policy.DEFAULTS["reports.limits"]["inline_rows"] = 500


async def test_other_standard_reports_run(client):
    for code, params in (("workforce.attrition", {"period": PERIOD}), ("workforce.joiners_leavers", {"period": "2026-01"}),
                         ("workforce.demographics", {}), ("leave.liability", {}), ("payroll.variance", {"period": PERIOD}),
                         ("roster.coverage_gaps", {"period": PERIOD}), ("roster.night_distribution", {"period": PERIOD}),
                         ("attendance.late_early", {"period": PERIOD}), ("attendance.overtime", {"period": PERIOD}),
                         ("compliance.mandatory_training", {}), ("compliance.fitness_blocks", {}),
                         ("compliance.background_check", {}), ("statutory.esi", {"period": PERIOD}),
                         ("leave.availed", {"period": PERIOD})):
        r = await client.post(f"/reporting/reports/{code}/run", headers=S["h_admin"], json={"params": params})
        assert r.status_code == 200, (code, r.text)
    jl = await ok(await client.post("/reporting/reports/workforce.joiners_leavers/run", headers=S["h_admin"],
                                    json={"params": {"period": "2026-01"}}))
    assert jl["row_count"] >= 5 and all(x["movement"] == "joiner" for x in jl["rows"])
    v = await ok(await client.post("/reporting/reports/payroll.variance/run", headers=S["h_admin"], json={"params": {"period": PERIOD}}))
    assert all(x["variance_pct"] is None for x in v["rows"])  # previous cycle 0 -> 'â€”', never NaN
    for role in ("hr", "payroll", "department_head", "leadership"):
        d = await ok(await client.get(f"/reporting/dashboards/{role}", headers=S["h_admin"], params={"period": PERIOD}))
        assert d["tiles"] and not d["unavailable"], (role, d["unavailable"])
    pay = await ok(await client.get("/reporting/dashboards/payroll", headers=S["h_admin"], params={"period": PERIOD}))
    stat = next(t for t in pay["tiles"] if t["key"] == "statutory_liabilities")
    assert {r["component_code"] for r in stat["rows"]} == {"PF_EE", "PF_ER"}
    roles = {r["role"] for r in await ok(await client.get("/reporting/dashboards", headers=S["h_head"]))}
    assert roles == {"department_head", "employee"}
    ds = {d["key"]: d for d in await ok(await client.get("/reporting/datasets", headers=S["h_author"]))}
    assert "workforce" in ds and "payroll" not in ds and ds["workforce"]["pii_unmasked"] is False
    r = await client.post("/reporting/reports/workforce.headcount/run", headers=S["h_admin"], json={"params": {"bogus": 1}})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_PARAMS"


# ---- web dashboard widgets / prefs / sign-off / retry (integration endpoints) ------------------------------------
async def _widget(client, h, role, wid, **params):
    return await client.get(f"/reporting/dashboards/{role}/widgets/{wid}/data", headers=h, params=params)


async def test_dashboard_layout_and_prefs(client):
    lay = await ok(await client.get("/reporting/dashboards/leadership/layout", headers=S["h_admin"]))
    assert lay["id"] == "leadership" and any(w["id"] == "kpi_headcount" and w["mandatory"] for w in lay["widgets"])
    assert lay["hidden"] == []
    # mandatory widgets cannot be hidden; unknown ids are dropped
    saved = await ok(await client.put("/reporting/dashboards/leadership", headers=S["h_admin"],
                                      json={"hidden": ["kpi_headcount", "chart_overtime_trend", "nope"],
                                            "default_period": "last_3_months"}))
    assert saved["hidden"] == ["chart_overtime_trend"] and saved["default_period"] == "last_3_months"
    again = await ok(await client.get("/reporting/dashboards/leadership/layout", headers=S["h_admin"]))
    assert again["hidden"] == ["chart_overtime_trend"]
    r = await client.put("/reporting/dashboards/leadership", headers=S["h_admin"], json={"default_period": "forever"})
    assert r.status_code == 422
    # department alias + pinned department for a department head; leadership refused
    dh = await ok(await client.get("/reporting/dashboards/department/layout", headers=S["h_head"]))
    assert dh["id"] == "department_head" and dh["locked_department"] == S["org"]["icu"]["id"]
    assert (await client.get("/reporting/dashboards/leadership/layout", headers=S["h_head"])).status_code == 403


async def test_dashboard_widgets_scoped_and_independent(client):
    active = await db.employees.count_documents({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
    hc = await ok(await _widget(client, S["h_admin"], "leadership", "kpi_headcount"))
    assert hc["widget_id"] == "kpi_headcount" and hc["as_of"] and hc["data"]["value"] == active
    ab = await ok(await _widget(client, S["h_admin"], "leadership", "kpi_absenteeism", period="last_month"))
    assert ab["data"]["unit"] == "percent" and ab["data"]["value"] == round(100 / 15, 1)
    pc = await ok(await _widget(client, S["h_admin"], "payroll", "kpi_payroll_cost", period="last_month"))
    assert Decimal(pc["data"]["value"]) == Decimal("61600.00")
    st = await ok(await _widget(client, S["h_admin"], "payroll", "chart_statutory", period="last_month"))
    assert {r["head"] for r in st["data"]["rows"]} == {"PF_EE", "PF_ER"}
    tr = await ok(await _widget(client, S["h_admin"], "leadership", "chart_headcount_trend"))
    assert len(tr["data"]["rows"]) == 12 and tr["data"]["keys"][0]["key"] == "headcount"
    exp = await ok(await _widget(client, S["h_hr"], "hr", "table_expiring_credentials"))
    assert any(r["credential"] == "Nursing licence" for r in exp["data"]["rows"])
    # department head pinned to ICU even when asking for ADM
    d = await ok(await _widget(client, S["h_head"], "department", "chart_dept_overtime", department_id=S["org"]["adm"]["id"]))
    assert all(r["hours"] == 0 for r in d["data"]["rows"])
    # a widget that is not on that dashboard / unknown -> 404; forbidden dashboard -> 403
    assert (await _widget(client, S["h_admin"], "hr", "kpi_payroll_cost")).status_code == 404
    assert (await _widget(client, S["h_head"], "payroll", "kpi_payroll_cost")).status_code == 403
    assert (await _widget(client, S["h_admin"], "leadership", "kpi_headcount", period="bogus")).status_code == 422
    # employee self cards
    cr = await ok(await _widget(client, S["h_e1"], "employee", "card_credentials"))
    assert [i["label"] for i in cr["data"]["items"]] == ["Nursing licence"] and cr["data"]["items"][0]["days"] == 20
    lb = await ok(await _widget(client, S["h_e1"], "employee", "card_leave_balance"))
    assert lb["data"]["balances"][0]["available"] == 5.0
    today = await ok(await _widget(client, S["h_e1"], "employee", "card_today"))
    assert today["data"]["shift"] is None and today["data"]["punch"]["status"] == "weekly_off"
    assert (await _widget(client, S["h_e1"], "employee", "card_payslip")).status_code == 404  # none published


async def test_report_sign_off_endpoint(client):
    first = await ok(await client.post("/reporting/reports/statutory.esi/sign-off", headers=S["h_admin"], json={"period": PERIOD}))
    assert first["status"] == "pending_signoff" and first["certified_at"] is None and "Another" in first["message"]
    r = await client.post("/reporting/reports/statutory.esi/sign-off", headers=S["h_admin"], json={"period": PERIOD})
    assert r.status_code == 403 and r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    cert = await ok(await client.post("/reporting/reports/statutory.esi/sign-off", headers=S["h_hr"], json={"period": PERIOD}))
    assert cert["status"] == "certified" and cert["certified_by"] == S["hr_user"] and cert["certified_by_name"] == "Hema User"
    r = await client.post("/reporting/reports/statutory.esi/sign-off", headers=S["h_hr"], json={"period": PERIOD})
    assert r.status_code == 409
    assert (await client.post("/reporting/reports/statutory.esi/sign-off", headers=S["h_head"], json={})).status_code == 403


async def test_schedule_emails_retry_and_outputs(client):
    hr_email = (await db.users.find_one({"_id": S["hr_user"]}))["email"]
    bad = await client.post("/reporting/schedules", headers=S["h_admin"], json={
        "report_key": "workforce.headcount", "cadence": "daily", "recipient_emails": ["nobody@nowhere.example"]})
    assert bad.status_code == 422
    sch = await ok(await client.post("/reporting/schedules", headers=S["h_admin"], json={
        "report_key": "workforce.headcount", "cadence": "cron", "cron": "15 7 * * *", "formats": ["csv"],
        "recipient_emails": [hr_email.upper()]}), 201)
    assert sch["recipient_user_ids"] == [S["hr_user"]] and sch["recipient_emails"] == [hr_email]
    assert sch["report_name"] == "Headcount by department"
    run = await ok(await client.post(f"/reporting/schedules/{sch['id']}/run", headers=S["h_admin"]))
    assert run["status"] == "succeeded"
    r = await client.post(f"/reporting/schedules/{sch['id']}/runs/{run['id']}/retry", headers=S["h_admin"])
    assert r.status_code == 422 and r.json()["error"]["code"] == "NOTHING_TO_RETRY"
    # simulate a failed delivery, then retry it
    await db.report_deliveries.update_many({"run_id": run["id"]}, {"$set": {"status": "failed", "error": "smtp down"}})
    await db.report_runs.update_one({"_id": run["id"]}, {"$set": {"status": "failed"}})
    res = await ok(await client.post(f"/reporting/schedules/{sch['id']}/runs/{run['id']}/retry", headers=S["h_admin"]))
    assert res["status"] == "succeeded" and len(res["deliveries"]) == 1
    assert res["deliveries"][0]["status"] == "delivered" and res["deliveries"][0]["recipient_email"] == hr_email
    assert res["deliveries"][0]["attempts"] == 2
    runs = await ok(await client.get(f"/reporting/schedules/{sch['id']}/runs", headers=S["h_admin"]))
    assert len(runs[0]["deliveries"]) == 1  # the superseded failed attempt is hidden
    listed = next(s for s in await ok(await client.get("/reporting/schedules", headers=S["h_admin"])) if s["id"] == sch["id"])
    assert listed["last_run"]["status"] == "succeeded" and listed["last_run"]["delivered"] == 1
    # recipient sees the delivered output with labels
    outs = await ok(await client.get("/reporting/outputs", headers=S["h_hr"]))
    o = next(x for x in outs if x["schedule_id"] == sch["id"])
    assert o["report_name"] == "Headcount by department" and o["retain_until"] and o["row_count"] is not None
    # distribution list by e-mail
    dl = await ok(await client.post("/reporting/distribution-lists", headers=S["h_admin"],
                                    json={"name": "HR leads", "member_emails": [hr_email]}), 201)
    assert dl["members"] == [{"type": "user", "id": S["hr_user"]}] and dl["member_emails"] == [hr_email]


async def test_share_by_employee_and_definition_columns(client):
    good = {"dataset": "workforce", "dimensions": ["department_id"], "measures": ["headcount"]}
    saved = await ok(await client.post("/reporting/reports/adhoc", headers=S["h_author"],
                                       json={"name": "Share by employee", "spec": good}), 201)
    assert [c["key"] for c in saved["columns"]] == ["department_id", "headcount"]
    await ok(await client.post(f"/reporting/reports/{saved['id']}/share", headers=S["h_author"],
                               json={"employee_ids": [S["hr"]["id"]]}))
    assert (await client.get(f"/reporting/reports/{saved['id']}", headers=S["h_hr"])).status_code == 200
    d = await ok(await client.get("/reporting/reports/attendance.absenteeism", headers=S["h_admin"]))
    assert "absenteeism_pct" in [c["key"] for c in d["columns"]] and d["can_schedule"] is True
