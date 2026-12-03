"""Payroll (M2) + Employee bank details (31.13) + Allowance calculation (31.12)."""
import datetime as dt
from decimal import Decimal

import pytest

from app.core.database import db
from app.core.utils import new_id
from app.modules.payroll import formula
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
P = "2026-10"   # payroll period under test (31 days)
ACCT1 = "50100012345678"


async def _grant(employee_id: str, *codes: str) -> None:
    user = await db.users.find_one({"employee_id": employee_id})
    for c in codes:
        role = await db.roles.find_one({"code": c})
        await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"], "assigned_by": None, "scope": {}})


async def _seed_month(emp: dict, period: str, absent: set[str] = frozenset()) -> None:
    y, m = map(int, period.split("-"))
    d = dt.date(y, m, 1)
    while d.month == m:
        ds = d.isoformat()
        weekend = d.weekday() >= 5
        is_absent = ds in absent
        await db.attendance_daily.update_one({"employee_id": emp["id"], "work_date": ds}, {"$set": {
            "facility_id": emp["employment"]["facility_id"], "department_id": emp["employment"]["department_id"],
            "status": "weekly_off" if weekend else ("absent" if is_absent else "present"),
            "present_units": 0.0 if weekend or is_absent else 1.0, "paid_leave_units": 0.0, "unpaid_leave_units": 0.0,
            "holiday": False, "weekly_off": weekend, "lop": 1.0 if is_absent else 0.0, "late_minutes": 0,
            "night_minutes": 0, "ot_approved_minutes": 0, "worked_minutes": 0 if weekend or is_absent else 480},
            "$setOnInsert": {"_id": new_id(), "locked": False}}, upsert=True)
        d += dt.timedelta(days=1)


async def test_formula_evaluator_is_safe():
    assert formula.evaluate("max(BASIC * 0.4, 1000) if BASIC > 0 else 0", {"BASIC": Decimal("15000")}) == Decimal("6000.0")
    for bad in ("__import__('os').system('x')", "BASIC.__class__", "[1,2]", "open('f')", "lambda: 1", "'a' * 3"):
        with pytest.raises(formula.FormulaError):
            formula.evaluate(bad, {"BASIC": Decimal("1")})
    with pytest.raises(formula.FormulaError):
        formula.evaluate("BASIC / 0", {"BASIC": Decimal("1")})


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    head = await head_of(client, admin, org)
    mk = lambda name: make_active_employee(client, admin, org, manager_id=head["_id"], first_name=name)  # noqa: E731
    S["e1"], S["e2"] = await mk("PayOne"), await mk("PayTwo")
    S["maker"], S["checker"], S["officer2"] = await mk("Maker"), await mk("Checker"), await mk("Officer")
    await _grant(S["maker"]["id"], "payroll_officer", "finance_approver")   # holds both: maker-checker must still bite
    await _grant(S["checker"]["id"], "finance_approver")
    await _grant(S["officer2"]["id"], "payroll_officer")
    S["hm"] = await login_as(client, S["maker"]["id"])
    S["hc"] = await login_as(client, S["checker"]["id"])
    S["ho"] = await login_as(client, S["officer2"]["id"])
    S["h1"] = await login_as(client, S["e1"]["id"])
    S["h2"] = await login_as(client, S["e2"]["id"])
    await _seed_month(S["e1"], P, absent={"2026-10-06", "2026-10-07"})   # 2 LOP days
    await _seed_month(S["e2"], P)


async def test_components_structure_salary(client, admin):
    h = S["hm"]
    comps = [
        {"code": "BASIC", "name": "Basic", "type": "earning", "method": "formula", "formula": "ctc_monthly * 0.5", "order": 10,
         "flags": {"taxable": True, "pf_applicable": True, "esi_applicable": True}, "effective_from": "2026-01-01"},
        {"code": "HRA", "name": "HRA", "type": "earning", "method": "percent", "percent": "40", "of_component": "BASIC", "order": 20,
         "flags": {"taxable": True, "esi_applicable": True}, "effective_from": "2026-01-01"},
        {"code": "SPECIAL", "name": "Special allowance", "type": "earning", "method": "balance", "order": 90,
         "flags": {"taxable": True, "esi_applicable": True}, "effective_from": "2026-01-01"},
        {"code": "OT", "name": "Overtime", "type": "earning", "method": "rate", "input": "ot_hours", "rate_formula": "BASIC / 208 * 2",
         "order": 100, "flags": {"taxable": True}, "category": "overtime", "effective_from": "2026-01-01"},
        {"code": "NIGHT", "name": "Night shift allowance", "type": "earning", "method": "rate", "input": "diff_NIGHT_shifts",
         "rate": "300", "order": 110, "flags": {"taxable": True}, "category": "night", "effective_from": "2026-01-01"},
    ]
    for c in comps:
        await ok(await client.post("/payroll/components", headers=h, json=c), 201)
    # forward reference (percent of a later component) and unsafe formulas are rejected
    r = await client.post("/payroll/components", headers=h, json={"code": "BADREF", "name": "x", "type": "earning", "method": "percent",
                                                                 "percent": "10", "of_component": "SPECIAL", "order": 5, "effective_from": "2026-01-01"})
    assert r.json()["error"]["code"] == "FORWARD_REFERENCE"
    r = await client.post("/payroll/components", headers=h, json={"code": "EVIL", "name": "x", "type": "earning", "method": "formula",
                                                                 "formula": "__import__('os').getcwd()", "order": 200, "effective_from": "2026-01-01"})
    assert r.json()["error"]["code"] == "INVALID_FORMULA"
    r = await client.post("/payroll/components", headers=h, json={"code": "PF_EE", "name": "x", "type": "deduction", "amount": "1",
                                                                 "order": 300, "effective_from": "2026-01-01"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    # employees cannot manage structures
    r = await client.post("/payroll/components", headers=S["h1"], json=comps[0])
    assert r.status_code == 403

    grade = S["org"]["grade"]["id"]
    r = await client.post("/payroll/structures", headers=h, json={"code": "NOBASIC", "name": "x", "components": [{"code": "HRA"}],
                                                                 "effective_from": "2026-01-01"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    st = await ok(await client.post("/payroll/structures", headers=h, json={
        "code": "STD", "name": "Standard", "scope": {"grade_ids": [grade]},
        "components": [{"code": c["code"]} for c in comps], "effective_from": "2026-01-01"}), 201)
    assert st["version"] == 1
    await ok(await client.put(f"/employees/{S['e1']['id']}/salary", headers=h, json={"ctc": "360000", "effective_from": "2026-01-05"}))
    await ok(await client.put(f"/employees/{S['e2']['id']}/salary", headers=h, json={"ctc": "600000", "effective_from": "2026-01-05"}))
    sal = await ok(await client.get(f"/employees/{S['e1']['id']}/salary", headers=h, params={"on_date": "2026-10-31"}))
    br = {x["code"]: Decimal(x["monthly"]) for x in sal["breakup"]}
    assert br == {"BASIC": Decimal("15000"), "HRA": Decimal("6000"), "SPECIAL": Decimal("9000")}
    # self can see own salary breakup; another employee cannot
    await ok(await client.get(f"/employees/{S['e1']['id']}/salary", headers=S["h1"]))
    assert (await client.get(f"/employees/{S['e1']['id']}/salary", headers=S["h2"])).status_code == 403


async def test_missing_statutory_config_blocks_compute(client, admin):
    run = await ok(await client.post("/payroll/runs", headers=S["hm"], json={"period": P, "facility_id": S["org"]["facility"]["id"]}), 201)
    S["run"] = run
    assert run["status"] == "created" and run["employee_count"] >= 2
    r = await client.post(f"/payroll/runs/{run['id']}/compute", headers=S["hm"])
    assert r.status_code == 422 and r.json()["error"]["code"] == "MISSING_STATUTORY_CONFIG"
    assert set(r.json()["error"]["details"]["missing"]) == {"PF", "ESI", "PT", "TDS"}
    assert (await ok(await client.get(f"/payroll/runs/{run['id']}", headers=S["hm"])))["status"] == "compute_failed"
    # duplicate guard
    r = await client.post("/payroll/runs", headers=S["hm"], json={"period": P, "facility_id": S["org"]["facility"]["id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_RUN"


async def test_statutory_configs(client, admin):
    h = S["hm"]
    r = await client.post("/payroll/statutory-configs", headers=h, json={"type": "PF", "params": {"employee_rate": "12"}, "effective_from": "2026-04-01"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    for body in (
        {"type": "PF", "params": {"employee_rate": "12", "employer_rate": "12", "wage_ceiling": "15000"}},
        {"type": "ESI", "params": {"employee_rate": "0.75", "employer_rate": "3.25", "wage_threshold": "21000", "rounding": "up"}},
        {"type": "PT", "params": {"slabs": [{"min": "0", "max": "14999.99", "amount": "0"}, {"min": "15000", "max": None, "amount": "200"}]}},
        {"type": "TDS", "params": {"default_regime": "new", "regimes": {"new": {
            "slabs": [{"min": "0", "max": "300000", "rate": "0"}, {"min": "300000", "max": "700000", "rate": "5"},
                      {"min": "700000", "max": None, "rate": "10"}], "standard_deduction": "50000", "cess_rate": "4"}}}},
    ):
        await ok(await client.post("/payroll/statutory-configs", headers=h, json={**body, "effective_from": "2026-04-01"}), 201)
    lst = await ok(await client.get("/payroll/statutory-configs", headers=h))
    assert {x["type"] for x in lst} == {"PF", "ESI", "PT", "TDS"}


async def test_compute_with_lop_proration(client, admin):
    run = await ok(await client.post(f"/payroll/runs/{S['run']['id']}/compute", headers=S["hm"]))
    assert run["status"] == "computed"
    rows = {r["employee_id"]: r for r in await ok(await client.get(f"/payroll/runs/{run['id']}/employees", headers=S["hm"]))}
    e1 = rows[S["e1"]["id"]]
    assert Decimal(e1["payable_days"]) == 29 and Decimal(e1["lop_days"]) == 2
    lines = {l["component_code"]: Decimal(l["amount"]) for l in e1["lines"]}
    # 15000 * 29/31 = 14032.26 -> 14032 (nearest rupee), HRA 6000*29/31 -> 5613, SPECIAL 9000*29/31 -> 8419
    assert lines["BASIC"] == 14032 and lines["HRA"] == 5613 and lines["SPECIAL"] == 8419
    assert lines["PF_EE"] == Decimal("1684") and lines["PF_ER"] == Decimal("1684")   # 12% of 14032 (below ceiling)
    assert lines["PT"] == 200 and "ESI_EE" not in lines                             # gross above ESI threshold
    assert Decimal(e1["gross"]) == 28064 and Decimal(e1["net"]) == 26180
    for r in rows.values():   # net identity, exactly
        assert Decimal(r["net"]) == Decimal(r["gross"]) - Decimal(r["deductions_total"])
    e2 = rows[S["e2"]["id"]]
    assert Decimal(e2["payable_days"]) == 31 and Decimal(e2["gross"]) == 50000
    assert {l["component_code"]: Decimal(l["amount"]) for l in e2["lines"]}["PF_EE"] == 1800   # capped at ceiling 15000
    exc = await ok(await client.get(f"/payroll/runs/{run['id']}/exceptions", headers=S["hm"]))
    assert exc["blocking"] == 0
    assert any(x["code"] == "MISSING_BANK_DETAILS" for x in exc["items"])
    assert any(x["code"] == "NO_SALARY" for x in exc["items"])   # staff without a salary assignment are listed, not paid
    snap = await ok(await client.get(f"/payroll/runs/{run['id']}/inputs/{S['e1']['id']}", headers=S["hm"]))
    assert snap["inputs"]["structure_code"] == "STD" and snap["inputs"]["days_recorded"] == 31


async def test_bank_details_verification_and_masking(client, admin):
    req = await ok(await client.post("/employees/me/bank-details/change-request", headers=S["h1"], json={
        "account_holder_name": "Pay One", "bank_name": "HDFC Bank", "account_number": ACCT1, "ifsc": "hdfc0001234"}), 201)
    assert req["account_masked"].endswith("5678") and ACCT1 not in str(req) and "account_number_enc" not in req
    r = await client.post("/employees/me/bank-details/change-request", headers=S["h1"], json={
        "account_holder_name": "Pay One", "bank_name": "HDFC", "account_number": "123456789", "ifsc": "HDFC0001234"})
    assert r.json()["error"]["code"] == "PENDING_REQUEST_EXISTS"
    bad = await client.post("/employees/me/bank-details/change-request", headers=S["h2"], json={
        "account_holder_name": "x y", "bank_name": "HDFC", "account_number": "12AB", "ifsc": "BAD"})
    assert bad.status_code == 422
    stored = await db.employee_bank_details.find_one({"_id": req["id"]})
    assert stored["account_number_enc"] != ACCT1 and ACCT1 not in str({k: v for k, v in stored.items() if k != "account_number_enc"})
    # employees cannot verify; the account holder cannot verify their own change
    assert (await client.post(f"/admin/bank-change-requests/{req['id']}/verify", headers=S["h2"], json={"approve": True})).status_code == 403
    pending = await ok(await client.get("/admin/bank-change-requests", headers=S["ho"]))
    assert any(x["id"] == req["id"] for x in pending) and all(ACCT1 not in str(x) for x in pending)
    v = await ok(await client.post(f"/admin/bank-change-requests/{req['id']}/verify", headers=S["ho"], json={"approve": True}))
    assert v["verification_status"] == "verified" and v["active"] is True
    # HR-entered request for e2: the same officer cannot verify it (verifier != requester); left pending
    r2 = await ok(await client.post(f"/employees/{S['e2']['id']}/bank-details", headers=S["ho"], json={
        "account_holder_name": "Pay Two", "bank_name": "SBI", "account_number": "30000000099", "ifsc": "SBIN0000001"}), 201)
    r = await client.post(f"/admin/bank-change-requests/{r2['id']}/verify", headers=S["ho"], json={"approve": True})
    assert r.status_code == 403 and r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    me = await ok(await client.get("/employees/me/bank-details", headers=S["h1"]))
    assert me["current"]["account_masked"] == "XXXXXXXXXX5678"
    hist = await ok(await client.get(f"/employees/{S['e1']['id']}/bank-details", headers=S["ho"]))
    assert len(hist["history"]) == 1
    audits = await db.audit_logs.find({"entity_type": "employee_bank_detail"}).to_list(None)
    assert audits and all(ACCT1 not in str(a) for a in audits)


async def test_maker_checker_and_lock(client, admin):
    rid = S["run"]["id"]
    r = await client.post(f"/payroll/runs/{rid}/approve", headers=S["hm"], json={})
    assert r.status_code == 403 and r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    assert (await client.post(f"/payroll/runs/{rid}/approve", headers=S["h1"], json={})).status_code == 403
    run = await ok(await client.post(f"/payroll/runs/{rid}/approve", headers=S["hc"], json={"comment": "ok"}))
    assert run["status"] == "approved" and run["checker_id"]
    r = await client.post(f"/payroll/runs/{rid}/lock", headers=S["hm"])
    assert r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    run = await ok(await client.post(f"/payroll/runs/{rid}/lock", headers=S["hc"]))
    assert run["status"] == "locked"
    assert await db.period_locks.find_one({"module": "payroll", "period": P, "period_end": "2026-10-31"})
    # immutable after lock
    for path, body in ((f"/payroll/runs/{rid}/compute", None), (f"/payroll/runs/{rid}/approve", {}),
                       (f"/payroll/runs/{rid}/adjustments", {"employee_id": S["e1"]["id"], "type": "earning", "label": "Bonus",
                                                             "amount": "100", "reason": "late add"})):
        r = await client.post(path, headers=S["hm"] if "approve" not in path else S["hc"], json=body)
        assert r.status_code == 409 and r.json()["error"]["code"] == "RUN_LOCKED", (path, r.text)
    r = await client.post("/payroll/statutory-configs", headers=S["hm"], json={
        "type": "LWF", "params": {"employee_amount": "10"}, "effective_from": "2026-10-15"})
    assert r.json()["error"]["code"] == "RUN_LOCKED"


async def test_payslips_self_access_only(client, admin):
    mine = await ok(await client.get("/payslips/me", headers=S["h1"]))
    assert len(mine) == 1 and mine[0]["period"] == P and Decimal(mine[0]["net"]) == 26180 and "lines" not in mine[0]
    slip = await ok(await client.get(f"/payslips/{mine[0]['id']}", headers=S["h1"]))
    assert any(l["component_code"] == "BASIC" for l in slip["lines"])
    r = await client.get(f"/payslips/{mine[0]['id']}", headers=S["h2"])
    assert r.status_code == 403 and r.json()["error"]["code"] == "FORBIDDEN"
    assert (await client.get(f"/payslips/{mine[0]['id']}/download", headers=S["h2"])).status_code == 403
    others = await ok(await client.get("/payslips", headers=S["h2"]))
    assert all(x["employee_id"] == S["e2"]["id"] for x in others["items"])
    dl = await ok(await client.get(f"/payslips/{mine[0]['id']}/download", headers=S["h1"]))
    pdf = await client.get(dl["url"].removeprefix("/api/v1"))
    assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF"
    assert await db.audit_logs.find_one({"action": "payslip.download", "entity_id": mine[0]["id"]})
    assert await db.outbox.find_one({"event": "payslip.generated", "payload.run_id": S["run"]["id"]})
    assert await db.outbox.find_one({"event": "payroll.locked", "payload.run_id": S["run"]["id"]})
    assert await db.notifications.find_one({"event": "payslip.generated"})
    ts = await ok(await client.get("/payroll/tax-statement/me", headers=S["h1"]))
    assert ts["fy"] == "2026-27" and Decimal(ts["totals"]["gross"]) == 28064


async def test_bank_file_registers_disburse(client, admin):
    rid = S["run"]["id"]
    bf = await ok(await client.post(f"/payroll/runs/{rid}/bank-file", headers=S["ho"]))
    assert bf["count"] == 1 and Decimal(bf["total_amount"]) == 26180
    blocked = {b["employee_id"]: b["reason"] for b in bf["blocked"]}
    assert blocked.get(S["e2"]["id"]) == "MISSING_VERIFIED_BANK_DETAILS"
    csv_text = (await client.get(bf["download_url"].removeprefix("/api/v1"))).text
    assert ACCT1 in csv_text and "HDFC0001234" in csv_text and "30000000099" not in csv_text
    regs = await ok(await client.get(f"/payroll/runs/{rid}/registers", headers=S["ho"]))
    assert {r["type"] for r in regs} == {"PF", "ESI", "PT", "TDS"}
    assert await db.outbox.find_one({"event": "statutory.registers.ready", "payload.run_id": rid})
    pf = await ok(await client.get("/payroll/reports/pf-register", headers=S["ho"], params={"run_id": rid}))
    assert any(Decimal(x["employee_share"]) == 1684 for x in pf["rows"])
    reg = await ok(await client.get("/payroll/reports/salary-register", headers=S["ho"], params={"run_id": rid}))
    assert Decimal(reg["totals"]["net"]) == sum(Decimal(r["net"]) for r in reg["rows"])
    cost = await ok(await client.get("/payroll/reports/cost-by-department", headers=S["ho"], params={"run_id": rid}))
    assert cost["rows"] and all(Decimal(r["cost"]) == Decimal(r["gross"]) + Decimal(r["employer"]) for r in cost["rows"])
    r = await client.post(f"/payroll/runs/{rid}/disburse", headers=S["hm"], json={"utr_ref": "UTR12345"})
    assert r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    d = await ok(await client.post(f"/payroll/runs/{rid}/disburse", headers=S["ho"], json={"utr_ref": "UTR12345"}))
    assert d["status"] == "disbursed" and d["utr_ref"] == "UTR12345"
    again = await ok(await client.post(f"/payroll/runs/{rid}/disburse", headers=S["ho"], json={"utr_ref": "UTR12345"}))
    assert again["status"] == "disbursed"
    s2 = await db.payslips.find_one({"run_id": rid, "employee_id": S["e2"]["id"]})
    assert s2["payment_status"] == "blocked"


async def test_loans_arrears_allowance_next_run(client, admin):
    # loan: officer2 records, maker (a different user) approves
    loan = await ok(await client.post("/payroll/loans", headers=S["ho"], json={
        "employee_id": S["e1"]["id"], "principal": "12000", "tenure_months": 12, "start_period": "2026-11"}), 201)
    r = await client.post(f"/payroll/loans/{loan['id']}/decide", headers=S["ho"], json={"approve": True})
    assert r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    loan = await ok(await client.post(f"/payroll/loans/{loan['id']}/decide", headers=S["hm"], json={"approve": True}))
    assert loan["status"] == "active" and Decimal(loan["emi"]) == 1000 and len(loan["schedule"]) == 12
    # back-dated salary revision -> arrears for the locked October run
    res = await ok(await client.put(f"/employees/{S['e1']['id']}/salary", headers=S["hm"], json={
        "ctc": "372000", "effective_from": "2026-10-01", "reason": "retro revision"}))
    assert res["arrears_periods"] == [P]
    # allowance (31.12): versioned rule, preview, run, approve (approver != runner) for e2 only
    await ok(await client.post("/allowance-rules", headers=S["ho"], json={
        "allowance_type": "RISK", "name": "Risk allowance", "calculation_method": "fixed", "rate": "1500",
        "eligibility": {"grade_ids": [S["org"]["grade"]["id"]]}, "effective_from": "2026-01-01"}), 201)
    v2 = await ok(await client.post("/allowance-rules", headers=S["ho"], json={
        "allowance_type": "RISK", "name": "Risk allowance", "calculation_method": "fixed", "rate": "1500", "cap": "1500",
        "eligibility": {"grade_ids": [S["org"]["grade"]["id"]]}, "effective_from": "2026-11-01"}), 201)
    assert v2["version"] == 2
    prev = await ok(await client.post("/allowance-calculations/preview", headers=S["ho"], json={"period": "2026-11", "employee_ids": [S["e2"]["id"]]}))
    assert prev[0]["rule_version"] == 2 and Decimal(prev[0]["calculated_amount"]) == 1500 and "grade_id" in prev[0]["input_snapshot"]
    await ok(await client.post("/allowance-calculations/run", headers=S["ho"], json={"period": "2026-11", "employee_ids": [S["e2"]["id"]]}))
    r = await client.post("/allowance-calculations/approve", headers=S["ho"], json={"period": "2026-11"})
    assert r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    assert (await ok(await client.post("/allowance-calculations/approve", headers=S["hc"], json={"period": "2026-11"})))["approved"] == 1
    assert (await ok(await client.post("/allowance-calculations/lock", headers=S["hc"], json={"period": "2026-11"})))["locked"] == 1

    # November: no attendance recorded for e1 -> all LOP (policy), so only arrears are earned; EMI cannot push net < 0
    await _seed_month(S["e2"], "2026-11")
    run = await ok(await client.post("/payroll/runs", headers=S["hm"], json={"period": "2026-11", "facility_id": S["org"]["facility"]["id"]}), 201)
    run = await ok(await client.post(f"/payroll/runs/{run['id']}/compute", headers=S["hm"]))
    rows = {r["employee_id"]: r for r in await ok(await client.get(f"/payroll/runs/{run['id']}/employees", headers=S["hm"]))}
    e1 = rows[S["e1"]["id"]]
    lines = {l["component_code"]: Decimal(l["amount"]) for l in e1["lines"]}
    # Oct should-have-been: 15500/6200/9300 * 29/31 = 14500 + 5800 + 8700 = 29000; paid 28064 -> 936
    assert lines["ARREARS"] == 936
    assert lines["LOAN_EMI"] == 936 and Decimal(e1["net"]) == 0      # EMI 1000 reduced to available 936, 64 deferred
    codes = {x["code"] for x in e1["exceptions"]}
    assert {"EMI_DEFERRED", "ATTENDANCE_INCOMPLETE"} <= codes
    e2 = rows[S["e2"]["id"]]
    assert {l["component_code"]: Decimal(l["amount"]) for l in e2["lines"]}["ALW_RISK"] == 1500
    var = await ok(await client.get("/payroll/reports/variance", headers=S["hm"], params={"run_id": run["id"]}))
    assert var["previous_run_id"] == S["run"]["id"]


async def test_fnf_draft_and_compute(client, admin):
    from app.modules.payroll.fnf import create_draft
    st = await create_draft(S["e2"]["id"], "2026-11-15")
    again = await create_draft(S["e2"]["id"], "2026-11-15")
    assert again["_id"] == st["_id"]   # idempotent consumer
    res = await ok(await client.post(f"/payroll/fnf/{st['_id']}/compute", headers=S["hm"]))
    assert res["status"] == "computed" and res["run_id"] and res["statement"] is not None
    run = await ok(await client.get(f"/payroll/runs/{res['run_id']}", headers=S["hm"]))
    assert run["run_type"] == "fnf" and run["status"] == "computed"


# ---- UI integration endpoints (dashboard, register, corrections, statutory confirm, F&F by employee, allowances drafts) ----
async def test_setup_ui_endpoints(client, admin):
    h = S["hm"]
    inputs = await ok(await client.get("/payroll/components/inputs", headers=h))
    assert any(i["code"] == "night_shifts" for i in inputs)
    p = await ok(await client.post("/payroll/components/preview", headers=h, json={
        "component": {"code": "TEST", "name": "t", "type": "earning", "method": "percent", "percent": "10", "of_component": "BASIC",
                      "order": 50, "effective_from": "2026-11-01"}, "sample_ctc_annual": "360000"}))
    assert p["ok"] and Decimal(p["result"]) == 1500 and p["references"] == ["BASIC"]
    bad = await ok(await client.post("/payroll/components/preview", headers=h, json={
        "component": {"code": "TEST", "name": "t", "type": "earning", "method": "percent", "percent": "10", "of_component": "SPECIAL",
                      "order": 50}, "sample_ctc_annual": "360000"}))
    assert not bad["ok"] and "SPECIAL" in bad["error"]
    sts = await ok(await client.get("/payroll/structures", headers=h))
    assert next(s for s in sts if s["code"] == "STD")["employee_count"] == 2
    rows = await ok(await client.get("/payroll/employee-salaries", headers=h, params={"structure_code": "STD"}))
    assert rows["total"] == 2 and all(r["structure_name"] == "Standard" and r["gross_monthly"] for r in rows["items"])
    assert {r["bank_status"] for r in rows["items"]} == {"verified", "pending_verification"}
    prev = await ok(await client.post("/payroll/salary-preview", headers=h, json={"structure_code": "STD", "ctc": "360000"}))
    assert Decimal(prev["gross_monthly"]) == 30000 and Decimal(prev["net_monthly"]) == Decimal(prev["gross_monthly"]) - Decimal(prev["deductions_monthly"])
    assert any(l["code"] == "PF_EE" for l in prev["deductions"]) and any(v["code"] == "NIGHT" for v in prev["variable"])
    sal = await ok(await client.get(f"/employees/{S['e1']['id']}/salary", headers=h))
    assert sal["last_locked_period"] == P and sal["min_effective_from"] == "2026-11-01" and sal["summary"]["earnings"]
    assert sal["history"][0]["effective_to"] is None and sal["history"][1]["effective_to"] == "2026-09-30"


async def test_statutory_confirm_maker_checker(client, admin):
    lst = await ok(await client.get("/payroll/statutory-configs", headers=S["hm"]))
    pf = next(s for s in lst if s["type"] == "PF")
    assert pf["status"] == "active" and pf["confirmed_by_finance"] is False and pf["updated_by_name"]
    r = await client.post(f"/payroll/statutory-configs/{pf['id']}/confirm", headers=S["hm"])
    assert r.status_code == 403 and r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    assert (await client.post(f"/payroll/statutory-configs/{pf['id']}/confirm", headers=S["ho"])).status_code == 403  # no payroll.run.approve
    await ok(await client.post(f"/payroll/statutory-configs/{pf['id']}/confirm", headers=S["hc"]))
    pf = next(s for s in await ok(await client.get("/payroll/statutory-configs", headers=S["hm"])) if s["type"] == "PF")
    assert pf["confirmed_by_finance"] and pf["confirmed_by_name"]


async def test_run_views_dashboard_register_lines(client, admin):
    rid = S["run"]["id"]
    run = await ok(await client.get(f"/payroll/runs/{rid}", headers=S["hm"]))
    assert run["run_no"].startswith("PR-2026-10") and run["people"]["maker"]["name"] and run["people"]["checker"]["name"]
    assert run["outputs"]["bank_file_generated_at"] and run["outputs"]["bank_excluded"] == 1 and run["totals_ui"]["pf_employee"]
    assert {t["action"] for t in run["timeline"]} >= {"create", "compute", "approve", "lock", "disburse"}
    lst = await ok(await client.get("/payroll/runs", headers=S["hm"], params={"run_type": "regular"}))
    nov = next(r for r in lst["items"] if r["period"] == "2026-11")
    assert nov["is_maker"] and not nov["can_approve"] and "maker" in nov["approve_block_reason"].lower()
    as_checker = await ok(await client.get(f"/payroll/runs/{nov['id']}", headers=S["hc"]))
    assert as_checker["can_approve"] is True and as_checker["approve_block_reason"] is None
    as_officer = await ok(await client.get(f"/payroll/runs/{nov['id']}", headers=S["ho"]))
    assert not as_officer["can_approve"] and "payroll.run.approve" in as_officer["approve_block_reason"]
    reg = await ok(await client.get(f"/payroll/runs/{rid}/register", headers=S["hm"], params={"q": "PayOne"}))
    assert reg["total"] == 1 and reg["items"][0]["bank_status"] == "verified" and Decimal(reg["items"][0]["net"]) == 26180
    line = await ok(await client.get(f"/payroll/runs/{rid}/lines/{S['e1']['id']}", headers=S["hm"]))
    assert Decimal(line["gross"]) == 28064 and Decimal(line["inputs"]["payable_days"]) == 29 and any(l["code"] == "PF_ER" for l in line["employer"])
    exc = await ok(await client.get(f"/payroll/runs/{rid}/exceptions", headers=S["hm"]))
    assert all(x["id"] and x["status"] == "open" for x in exc["items"])
    dash = await ok(await client.get("/payroll/dashboard", headers=S["hm"]))
    assert dash["current_run"]["period"] == "2026-11" and dash["previous_run"]["id"] == rid and dash["trend"]
    assert dash["pending"]["loan_requests"] == 0 and dash["cost_by_department"]
    slips = await ok(await client.get("/payslips", headers=S["hm"], params={"run_id": rid}))
    assert slips["items"][0]["employee"]["name"] and slips["items"][0]["period_label"] == "October 2026"
    me = await ok(await client.get("/payslips/me", headers=S["h1"]))
    detail = await ok(await client.get(f"/payslips/{me[0]['id']}", headers=S["h1"]))
    assert detail["days_in_month"] == 31 and Decimal(detail["ytd"]["gross"]) == 28064 and detail["bank_masked"].endswith("5678")


async def test_hold_and_correction_run(client, admin):
    lst = await ok(await client.get("/payroll/runs", headers=S["hm"], params={"run_type": "regular", "status": "computed"}))
    nov = lst["items"][0]["id"]
    await ok(await client.post(f"/payroll/runs/{nov}/exclude", headers=S["hm"], json={"employee_id": S["e2"]["id"], "reason": "Bank details pending"}))
    held = await ok(await client.get(f"/payroll/runs/{nov}/register", headers=S["hm"], params={"filter": "held"}))
    assert held["total"] == 1 and held["items"][0]["hold_reason"] == "Bank details pending"
    exc = await ok(await client.get(f"/payroll/runs/{nov}/exceptions", headers=S["hm"]))
    assert any(x["status"] == "held" and x["code"] == "SALARY_HELD" for x in exc["items"])
    r = await client.post(f"/payroll/runs/{nov}/correction", headers=S["hm"], json={"employee_ids": [S["e1"]["id"]], "reason": "not locked"})
    assert r.json()["error"]["code"] == "INVALID_STATE"
    r = await client.post(f"/payroll/runs/{S['run']['id']}/correction", headers=S["hm"], json={
        "run_type": "off_cycle", "employee_ids": [S["e1"]["id"]], "reason": "Missed night allowance"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    cor = await ok(await client.post(f"/payroll/runs/{S['run']['id']}/correction", headers=S["hm"], json={
        "run_type": "off_cycle", "employee_ids": [S["e1"]["id"]], "reason": "Missed night allowance",
        "adjustments": [{"employee_id": S["e1"]["id"], "type": "earning", "name": "Night allowance (Oct)", "amount": "1200"}]}), 201)
    assert cor["run_type"] == "supplementary" and cor["corrects_run_id"] == S["run"]["id"] and cor["corrects_run_no"].startswith("PR-2026-10")
    assert cor["correction_type"] == "off_cycle" and len(cor["adjustments"] if "adjustments" in cor else [1]) >= 1
    run = await ok(await client.post(f"/payroll/runs/{cor['id']}/compute", headers=S["hm"]))
    line = await ok(await client.get(f"/payroll/runs/{cor['id']}/lines/{S['e1']['id']}", headers=S["hm"]))
    assert run["status"] == "computed" and any(l["code"] == "ADJ_EARN" and Decimal(l["amount"]) == 1200 for l in line["earnings"])
    assert Decimal(line["previously_paid"]) == 26180


async def test_loan_revise_and_checker_decides(client, admin):
    loan = await ok(await client.post("/payroll/loans", headers=S["ho"], json={
        "employee_id": S["e2"]["id"], "type": "advance", "principal": "6000", "tenure_months": 3, "start_period": "2027-01"}), 201)
    assert loan["loan_no"].startswith("LN-") and loan["employee"]["name"] and loan["requested_by_ref"]["name"]
    loan = await ok(await client.post(f"/payroll/loans/{loan['id']}/revise", headers=S["ho"], json={"tenure_months": 6}))
    assert loan["tenure_months"] == 6
    loan = await ok(await client.post(f"/payroll/loans/{loan['id']}/decide", headers=S["hc"], json={"approve": True}))  # Finance Approver
    assert loan["status"] == "active" and Decimal(loan["emi"]) == 1000 and loan["schedule"][0]["status"] == "due"
    loan = await ok(await client.post(f"/payroll/loans/{loan['id']}/revise", headers=S["ho"], json={"tenure_months": 3}))
    assert Decimal(loan["emi"]) == 2000 and len(loan["schedule"]) == 3 and any(h["action"] == "revise" for h in loan["history"])
    lst = await ok(await client.get("/payroll/loans", headers=S["ho"], params={"q": "PayTwo", "status": "active"}))
    assert [l["id"] for l in lst] == [loan["id"]]


async def test_fnf_by_employee_approve_and_pay(client, admin):
    eid = S["e2"]["id"]
    st = await ok(await client.get(f"/payroll/fnf/employee/{eid}", headers=S["hm"]))
    assert st["status"] == "computed" and st["run_id"] and st["computed_by"]["name"]
    r = await client.post(f"/payroll/fnf/employee/{eid}/approve", headers=S["hm"])
    assert r.status_code == 403 and r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    st = await ok(await client.post(f"/payroll/fnf/employee/{eid}/approve", headers=S["hc"]))
    assert st["status"] == "approved" and st["run_status"] == "locked" and st["approved_by"]["name"]
    st = await ok(await client.post(f"/payroll/fnf/employee/{eid}/mark-paid", headers=S["ho"], json={"payment_reference": "UTR-FNF-0001"}))
    assert st["status"] == "paid" and st["paid_reference"] == "UTR-FNF-0001"
    lst = await ok(await client.get("/payroll/fnf-statements", headers=S["hm"]))
    assert any(x["employee"]["id"] == eid and x["status"] == "paid" for x in lst)


async def test_bank_views(client, admin):
    pend = await ok(await client.get("/admin/bank-change-requests", headers=S["hm"]))
    r2 = next(x for x in pend if x["employee_id"] == S["e2"]["id"])
    assert r2["request_no"].startswith("BCR-") and r2["requested_by_name"] and "name_match" in r2
    allr = await ok(await client.get("/admin/bank-change-requests", headers=S["hm"], params={"status": "all", "q": "PayOne"}))
    assert [x["verification_status"] for x in allr] == ["verified"]
    acc = await ok(await client.get("/payroll/bank-details", headers=S["ho"], params={"status": "verified"}))
    assert any(a["employee"]["id"] == S["e1"]["id"] and a["account_number_masked"].endswith("5678") for a in acc["items"])
    assert all(ACCT1 not in str(a) for a in acc["items"])
    me = await ok(await client.get("/employees/me/bank-details", headers=S["h1"]))
    assert me["history"][0]["request_no"] and me["current"]["verified_by_name"]


async def test_allowance_drafts_activate_periods(client, admin):
    g = S["org"]["grade"]["id"]
    d = await ok(await client.post("/allowance-rules", headers=S["ho"], json={
        "allowance_type": "NIGHT_DIFF", "rule_code": "ALW-NIGHT", "name": "Night differential", "category": "night_shift",
        "calculation_method": "percent_of_basic", "rate": "10", "status": "draft", "placeholder": True,
        "eligibility": {"grade_ids": [g], "department_types": ["radiology"]}, "effective_from": "2026-12-01"}), 201)
    assert d["status"] == "draft" and d["rule_code"] == "ALW-NIGHT"
    d = await ok(await client.patch(f"/allowance-rules/{d['id']}", headers=S["ho"], json={"rate": "12"}))
    assert Decimal(d["rate"]) == 12
    prev = await ok(await client.post("/allowance-calculations/preview", headers=S["ho"], json={
        "period": "2026-12", "employee_ids": [S["e1"]["id"]], "rule_id": d["id"]}))
    assert prev[0]["eligible"] is False and "department type" in prev[0]["explanation"]   # org department is not radiology
    act = await ok(await client.post(f"/allowance-rules/{d['id']}/activate", headers=S["ho"]))
    assert act["status"] == "active"
    v2 = await ok(await client.post(f"/allowance-rules/{d['id']}/versions", headers=S["ho"], json={"rate": "15", "effective_from": "2027-01-01"}), 201)
    assert v2["version"] == 2 and v2["status"] == "draft"
    r = await client.post(f"/allowance-rules/{d['id']}/versions", headers=S["ho"], json={"rate": "16"})
    assert r.json()["error"]["code"] == "DRAFT_EXISTS"
    await ok(await client.post(f"/allowance-rules/{v2['id']}/activate", headers=S["ho"]))
    rules = {r["id"]: r for r in await ok(await client.get("/allowance-rules", headers=S["ho"]))}
    assert rules[d["id"]]["effective_to"] == "2026-12-31"
    # percent_of_basic: 12% of BASIC 15500 (e1 revised CTC 372000)
    r = await client.patch(f"/allowance-rules/{d['id']}", headers=S["ho"], json={"rate": "1"})
    assert r.json()["error"]["code"] == "INVALID_STATE"
    periods = {p["period"]: p for p in await ok(await client.get("/allowance-calculations/periods", headers=S["ho"]))}
    assert periods["2026-11"]["status"] == "locked" and periods["2026-11"]["count"] == 1 and periods["2026-11"]["locked_by_name"]
    calcs = await ok(await client.get("/allowance-calculations", headers=S["ho"], params={"period": "2026-11", "q": "PayTwo"}))
    assert calcs[0]["employee"]["name"].startswith("PayTwo") and calcs[0]["rule_code"] == "RISK"
