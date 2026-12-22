"""Per-employee payroll settings (include in payroll, HRA mode, PF / PT / TDS switches, batch) and bonus / incentive
payments picked up by company and batch payroll runs (claimed once, recompute-safe)."""
from decimal import Decimal

from app.core.database import db
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok
from tests.test_04_payroll import _grant, _seed_month

S: dict = {}
P, NEXT = "2026-10", "2026-11"


def _lines(row: dict, code: str) -> list[dict]:
    return [ln for ln in row["lines"] if ln["component_code"] == code]


def _amt(rows: list[dict], code: str) -> Decimal | None:
    return next((Decimal(x["amount"]) for x in rows if x["code"] == code), None)


async def _row(run_id: str, emp_id: str) -> dict | None:
    return await db.payroll_run_employees.find_one({"run_id": run_id, "employee_id": emp_id})


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    head = await head_of(client, admin, org)
    mk = lambda name: make_active_employee(client, admin, org, manager_id=head["_id"], first_name=name)  # noqa: E731
    S["e1"], S["e2"], S["e3"] = await mk("SetOne"), await mk("SetTwo"), await mk("SetThree")
    S["maker"], S["checker"] = await mk("PsMaker"), await mk("PsChecker")
    await _grant(S["maker"]["id"], "payroll_officer")
    await _grant(S["checker"]["id"], "finance_approver")
    S["hm"] = await login_as(client, S["maker"]["id"])
    S["h1"] = await login_as(client, S["e1"]["id"])
    for e in (S["e1"], S["e2"], S["e3"]):
        await _seed_month(e, P)
    await _seed_month(S["e1"], NEXT)
    h = admin
    for c in ({"code": "BASIC", "name": "Basic", "type": "earning", "method": "formula", "formula": "ctc_monthly * 0.5", "order": 10,
               "basis": "prorated", "flags": {"taxable": True, "pf_applicable": True}, "effective_from": "2026-01-01"},
              {"code": "HRA", "name": "House rent allowance", "type": "earning", "method": "percent", "percent": "40",
               "of_component": "BASIC", "order": 20, "basis": "prorated", "flags": {"taxable": True}, "effective_from": "2026-01-01"},
              {"code": "SPECIAL", "name": "Special allowance", "type": "earning", "method": "balance", "order": 90, "basis": "prorated",
               "flags": {"taxable": True}, "effective_from": "2026-01-01"}):
        await ok(await client.post("/payroll/components", headers=h, json=c), 201)
    await ok(await client.post("/payroll/structures", headers=h, json={
        "code": "STD", "name": "Standard", "scope": {"grade_ids": [org["grade"]["id"]]},
        "components": [{"code": "BASIC"}, {"code": "HRA"}, {"code": "SPECIAL"}], "effective_from": "2026-01-01"}), 201)
    for e, ctc in ((S["e1"], "600000"), (S["e2"], "360000"), (S["e3"], "360000")):
        await ok(await client.put(f"/employees/{e['id']}/salary", headers=h, json={"ctc": ctc, "effective_from": "2026-01-05"}))
    for body in (
        {"type": "PF", "params": {"employee_rate": "12", "employer_rate": "12", "wage_ceiling": "15000"}},
        {"type": "ESI", "params": {"employee_rate": "0.75", "employer_rate": "3.25", "wage_threshold": "21000"}},
        {"type": "PT", "params": {"slabs": [{"min": "0", "max": "14999.99", "amount": "0"}, {"min": "15000", "max": None, "amount": "200"}]}},
        {"type": "TDS", "params": {"default_regime": "new", "regimes": {"new": {
            "slabs": [{"min": "0", "max": "300000", "rate": "0"}, {"min": "300000", "max": "700000", "rate": "5"},
                      {"min": "700000", "max": None, "rate": "10"}], "standard_deduction": "50000", "cess_rate": "4"}}}},
    ):
        await ok(await client.post("/payroll/statutory-configs", headers=h, json={**body, "effective_from": "2026-04-01"}), 201)


async def test_settings_defaults_and_put(client, admin):
    e1 = S["e1"]["id"]
    s = await ok(await client.get(f"/employees/{e1}/payroll-settings", headers=admin))
    assert s["include_in_payroll"] is True and s["hra_mode"] == "structure" and s["hra_percent"] is None
    assert s["pt_enabled"] and s["pt_amount"] is None and s["pf_enabled"] and s["pf_rate"] == 12 and s["tds_enabled"]
    assert s["employee_pf"] in ("actual", "capped") and s["batch_id"] is None and s["batch_name"] is None
    # an employee sees their own; another plain employee cannot
    assert (await client.get(f"/employees/{e1}/payroll-settings", headers=S["h1"])).status_code == 200
    assert (await client.get(f"/employees/{S['e2']['id']}/payroll-settings", headers=S["h1"])).status_code == 403
    assert (await client.put(f"/employees/{e1}/payroll-settings", headers=S["h1"], json={})).status_code == 403
    r = await client.put(f"/employees/{e1}/payroll-settings", headers=admin, json={"hra_mode": "custom"})
    assert r.status_code == 422

    s = await ok(await client.put(f"/employees/{e1}/payroll-settings", headers=admin, json={
        "include_in_payroll": True, "hra_mode": "metro", "hra_percent": 33, "pt_enabled": True, "pt_amount": 150,
        "pf_enabled": False, "pf_rate": 12, "employee_pf": "capped", "employer_pf": "capped", "tds_enabled": True}))
    assert s["hra_mode"] == "metro" and s["hra_percent"] is None and s["pt_amount"] == 150 and s["pf_enabled"] is False
    assert s["updated_at"]
    again = await ok(await client.get(f"/employees/{e1}/payroll-settings", headers=admin))
    assert {k: again[k] for k in ("hra_mode", "pt_amount", "pf_enabled")} == {"hra_mode": "metro", "pt_amount": 150, "pf_enabled": False}

    # batch_id moves the employee into a batch; null removes; omitted leaves it alone
    batch = await ok(await client.post("/payroll/batches", headers=admin, json={"name": "Settings batch"}), 201)
    S["batch"] = batch
    e2 = S["e2"]["id"]
    s = await ok(await client.put(f"/employees/{e2}/payroll-settings", headers=admin, json={"batch_id": batch["id"]}))
    assert s["batch_id"] == batch["id"] and s["batch_name"] == "Settings batch"
    s = await ok(await client.put(f"/employees/{e2}/payroll-settings", headers=admin, json={"tds_enabled": True}))
    assert s["batch_id"] == batch["id"]
    s = await ok(await client.put(f"/employees/{e2}/payroll-settings", headers=admin, json={"batch_id": None}))
    assert s["batch_id"] is None and not await db.payroll_batch_members.find_one({"employee_id": e2})
    r = await client.put(f"/employees/{e2}/payroll-settings", headers=admin, json={"batch_id": "nope"})
    assert r.status_code == 422
    # e3 is switched off for payroll
    s = await ok(await client.put(f"/employees/{S['e3']['id']}/payroll-settings", headers=admin, json={"include_in_payroll": False}))
    assert s["include_in_payroll"] is False


async def test_salary_summary_honours_settings(client, admin):
    sal = await ok(await client.get(f"/employees/{S['e1']['id']}/salary", headers=admin))
    sm = sal["summary"]
    # metro: HRA = 50% of BASIC (25000); SPECIAL absorbs the difference so the CTC stays 50000/month
    assert _amt(sm["earnings"], "BASIC") == 25000 and _amt(sm["earnings"], "HRA") == 12500 and _amt(sm["earnings"], "SPECIAL") == 12500
    assert Decimal(sm["gross_monthly"]) == 50000
    assert {b["code"]: Decimal(b["monthly"]) for b in sal["breakup"]}["HRA"] == 12500
    assert _amt(sm["deductions"], "PF_EE") is None and _amt(sm["employer"], "PF_ER") is None   # PF off
    assert _amt(sm["deductions"], "PT") == 150                                                   # fixed PT
    a = sm["annual"]
    assert Decimal(a["gross"]) == 600000 and Decimal(a["net"]) == Decimal(sm["net_monthly"]) * 12
    assert Decimal(a["total_deductions"]) == Decimal(sm["deductions_monthly"]) * 12 and Decimal(a["employer_pf"]) == 0
    assert _amt(a["earnings"], "HRA") == 150000
    t = sm["tax"]
    assert t["fy"].startswith("FY20") and t["regime"] == "new" and Decimal(t["taxable_income"]) > 0
    assert Decimal(t["annual_tax"]) > 0 and Decimal(t["monthly_tds"]) == _amt(sm["deductions"], "TDS")

    # preview: try other settings without saving
    body = {"structure_code": "STD", "ctc": "600000", "employee_id": S["e1"]["id"]}
    pv = await ok(await client.post("/payroll/salary-preview", headers=admin, json={
        **body, "payroll_settings": {"hra_mode": "structure", "pf_enabled": True, "tds_enabled": False}}))
    assert _amt(pv["earnings"], "HRA") == 10000 and _amt(pv["earnings"], "SPECIAL") == 15000
    assert _amt(pv["deductions"], "PF_EE") == 1800 and _amt(pv["deductions"], "TDS") is None    # capped at 15000
    assert _amt(pv["deductions"], "PT") == 150                                                   # saved setting kept
    pv = await ok(await client.post("/payroll/salary-preview", headers=admin, json={
        **body, "payroll_settings": {"pf_enabled": True, "employee_pf": "actual", "pf_rate": 10, "hra_mode": "custom", "hra_percent": 20}}))
    assert _amt(pv["deductions"], "PF_EE") == 2500 and _amt(pv["employer"], "PF_ER") == 1500 and _amt(pv["earnings"], "HRA") == 5000
    pv = await ok(await client.post("/payroll/salary-preview", headers=admin, json={**body, "payroll_settings": {"pt_enabled": False}}))
    assert _amt(pv["deductions"], "PT") is None
    # structure auto-picked from the employee when not given; annual + tax blocks in the preview too
    pv = await ok(await client.post("/payroll/salary-preview", headers=admin, json={"ctc": "600000", "employee_id": S["e1"]["id"]}))
    assert pv["structure"]["code"] == "STD" and _amt(pv["earnings"], "HRA") == 12500
    assert Decimal(pv["annual"]["gross"]) == 600000 and set(pv["tax"]) >= {"fy", "regime", "taxable_income", "annual_tax", "monthly_tds"}
    r = await client.post("/payroll/salary-preview", headers=admin, json={"ctc": "600000"})
    assert r.status_code == 422
    # nothing was saved
    assert (await ok(await client.get(f"/employees/{S['e1']['id']}/payroll-settings", headers=admin)))["pf_enabled"] is False


async def test_bonus_crud(client, admin):
    types = await ok(await client.get("/payroll/bonus-types", headers=admin))
    assert types[0] == "Performance Bonus" and "Other" in types
    e1, e2 = S["e1"]["id"], S["e2"]["id"]
    for bad in ({"amount": 0}, {"tax_rate": 60}, {"period": "2026-13"}):
        r = await client.post("/payroll/bonuses", headers=admin, json={"employee_id": e1, "bonus_type": "Festival Bonus", "amount": 100,
                                                                     "period": P, **bad})
        assert r.status_code == 422, bad
    b = await ok(await client.post("/payroll/bonuses", headers=admin, json={
        "employee_id": e1, "bonus_type": "Festival Bonus", "amount": 10000, "period": P, "tax_enabled": True, "notes": "Diwali"}), 201)
    assert b["tax_rate"] == 10 and b["tax_amount"] == 1000 and b["net_amount"] == 9000 and b["status"] == "pending"
    assert b["employee_name"] and b["employee_code"] and b["payroll_run_id"] is None
    b = await ok(await client.patch(f"/payroll/bonuses/{b['id']}", headers=admin, json={"amount": 12345}))
    assert b["amount"] == 12345 and b["tax_amount"] == 1235 and b["net_amount"] == 11110   # tax rounded to the rupee
    S["b1"] = b
    S["b2"] = await ok(await client.post("/payroll/bonuses", headers=admin, json={
        "employee_id": e2, "bonus_type": "Sales Incentive", "amount": 5000, "period": P, "tax_enabled": False}), 201)
    assert S["b2"]["tax_amount"] == 0 and S["b2"]["net_amount"] == 5000
    S["b_next"] = await ok(await client.post("/payroll/bonuses", headers=admin, json={
        "employee_id": e1, "bonus_type": "Performance Bonus", "amount": 4000, "period": NEXT, "tax_rate": 20}), 201)
    tmp = await ok(await client.post("/payroll/bonuses", headers=admin, json={
        "employee_id": S["e3"]["id"], "bonus_type": "Other", "amount": 700, "period": P}), 201)
    S["b3"] = tmp
    lst = await ok(await client.get("/payroll/bonuses", headers=admin, params={"period": P, "page_size": 200}))
    assert lst["total"] == 3 and len(lst["items"]) == 3 and lst["page_size"] == 200
    lst = await ok(await client.get("/payroll/bonuses", headers=admin, params={"employee_id": e1}))
    assert lst["total"] == 2 and {x["period"] for x in lst["items"]} == {P, NEXT}
    assert (await client.get("/payroll/bonuses", headers=S["h1"])).status_code == 403
    extra = await ok(await client.post("/payroll/bonuses", headers=admin, json={
        "employee_id": e2, "bonus_type": "Other", "amount": 1, "period": P}), 201)
    assert (await ok(await client.delete(f"/payroll/bonuses/{extra['id']}", headers=admin)))["deleted"] == 1
    assert (await client.get(f"/payroll/bonuses/{extra['id']}", headers=admin)).status_code == 404


async def test_company_run_picks_up_bonuses_once(client, admin):
    hm = S["hm"]
    run = await ok(await client.post("/payroll/runs", headers=hm, json={"period": P}), 201)
    S["run"] = run_id = run["id"]
    ids = {x["employee_id"] for x in await db.payroll_run_inputs.find({"run_id": run_id}).to_list(None)}
    assert S["e1"]["id"] in ids and S["e2"]["id"] in ids and S["e3"]["id"] not in ids   # include_in_payroll = false
    doc = await db.payroll_runs.find_one({"_id": run_id})
    assert any(x["code"] == "NOT_IN_PAYROLL" and x["employee_id"] == S["e3"]["id"] for x in doc["exceptions"])

    for _ in range(2):   # recompute: still exactly one bonus line
        await ok(await client.post(f"/payroll/runs/{run_id}/compute", headers=hm))
        r1 = await _row(run_id, S["e1"]["id"])
        bonus = _lines(r1, "BONUS")
        assert len(bonus) == 1 and Decimal(bonus[0]["amount"]) == 12345 and bonus[0]["name"] == "Festival Bonus"
        assert [Decimal(x["amount"]) for x in _lines(r1, "BONUS_TAX")] == [1235] and _lines(r1, "BONUS_TAX")[0]["name"] == "Bonus tax"
    # settings applied in the run: PF off, PT fixed, metro HRA
    assert not _lines(r1, "PF_EE") and not _lines(r1, "PF_ER")
    assert Decimal(_lines(r1, "PT")[0]["amount"]) == 150 and Decimal(_lines(r1, "HRA")[0]["amount"]) == 12500
    # the bonus is outside the regular TDS projection
    assert Decimal(r1["taxable"]) == 50000 and Decimal(r1["gross"]) == 50000 + 12345
    r2 = await _row(run_id, S["e2"]["id"])
    assert Decimal(_lines(r2, "BONUS")[0]["amount"]) == 5000 and not _lines(r2, "BONUS_TAX") and _lines(r2, "PF_EE")
    assert not await _row(run_id, S["e3"]["id"])

    b1 = await ok(await client.get(f"/payroll/bonuses/{S['b1']['id']}", headers=admin))
    assert b1["status"] == "paid" and b1["payroll_run_id"] == run_id
    nxt = await ok(await client.get(f"/payroll/bonuses/{S['b_next']['id']}", headers=admin))
    assert nxt["status"] == "pending"   # a later period is not paid early
    assert (await ok(await client.get(f"/payroll/bonuses/{S['b3']['id']}", headers=admin)))["status"] == "pending"
    r = await client.patch(f"/payroll/bonuses/{S['b1']['id']}", headers=admin, json={"amount": 1})
    assert r.status_code == 409 and r.json()["error"]["code"] == "BONUS_PAID"
    assert (await client.delete(f"/payroll/bonuses/{S['b1']['id']}", headers=admin)).status_code == 409

    # holding e2's salary releases e2's bonus
    await ok(await client.post(f"/payroll/runs/{run_id}/exclude", headers=hm, json={"employee_id": S["e2"]["id"], "reason": "Hold"}))
    assert (await ok(await client.get(f"/payroll/bonuses/{S['b2']['id']}", headers=admin)))["status"] == "pending"
    # cancelling the run releases the rest; a new run pays them again
    await ok(await client.post(f"/payroll/runs/{run_id}/cancel", headers=hm, json={"reason": "Redo"}))
    assert (await ok(await client.get(f"/payroll/bonuses/{S['b1']['id']}", headers=admin)))["status"] == "pending"
    run2 = await ok(await client.post("/payroll/runs", headers=hm, json={"period": P}), 201)
    S["run2"] = run2["id"]
    await ok(await client.post(f"/payroll/runs/{run2['id']}/compute", headers=hm))
    b1 = await ok(await client.get(f"/payroll/bonuses/{S['b1']['id']}", headers=admin))
    assert b1["status"] == "paid" and b1["payroll_run_id"] == run2["id"]
    assert len(_lines(await _row(run2["id"], S["e1"]["id"]), "BONUS")) == 1

    # switching payroll off after the run was created drops the employee at the next compute
    await ok(await client.put(f"/employees/{S['e2']['id']}/payroll-settings", headers=admin, json={"include_in_payroll": False}))
    await ok(await client.post(f"/payroll/runs/{run2['id']}/compute", headers=hm))
    assert not await _row(run2["id"], S["e2"]["id"])
    assert (await ok(await client.get(f"/payroll/bonuses/{S['b2']['id']}", headers=admin)))["status"] == "pending"
    assert (await db.payroll_runs.find_one({"_id": run2["id"]}))["employee_count"] == 1
    await ok(await client.put(f"/employees/{S['e2']['id']}/payroll-settings", headers=admin, json={"include_in_payroll": True}))


async def test_batch_run_honours_settings_and_bonuses(client, admin):
    hm = S["hm"]
    batch = S["batch"]
    await ok(await client.post(f"/payroll/batches/{batch['id']}/employees", headers=admin,
                               json={"employee_ids": [S["e1"]["id"], S["e3"]["id"]]}))
    started = await ok(await client.post(f"/payroll/batches/{batch['id']}/runs", headers=hm, json={"period": NEXT}))
    run_id = started["id"]
    pr = await ok(await client.get(f"/payroll/runs/{run_id}/process", headers=hm))
    assert [e["employee_id"] for e in pr["employees"]] == [S["e1"]["id"]]
    assert any(s["employee_id"] == S["e3"]["id"] and s["code"] == "NOT_IN_PAYROLL" for s in pr["skipped"])
    assert Decimal(pr["employees"][0]["bonus"]) == 4000
    r1 = await _row(run_id, S["e1"]["id"])
    # only November's bonus: October's is held by the open October run (never paid twice)
    assert [Decimal(x["amount"]) for x in _lines(r1, "BONUS")] == [4000]
    assert [Decimal(x["amount"]) for x in _lines(r1, "BONUS_TAX")] == [800]
    assert not _lines(r1, "PF_EE") and Decimal(_lines(r1, "PT")[0]["amount"]) == 150
    nxt = await ok(await client.get(f"/payroll/bonuses/{S['b_next']['id']}", headers=admin))
    assert nxt["status"] == "paid" and nxt["payroll_run_id"] == run_id
    b1 = await ok(await client.get(f"/payroll/bonuses/{S['b1']['id']}", headers=admin))
    assert b1["payroll_run_id"] == S["run2"]
    # recalculating the batch run keeps a single bonus line
    await ok(await client.post(f"/payroll/runs/{run_id}/recalculate", headers=hm))
    assert len(_lines(await _row(run_id, S["e1"]["id"]), "BONUS")) == 1
