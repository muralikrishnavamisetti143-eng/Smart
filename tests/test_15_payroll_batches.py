"""Payroll batches and the step-by-step batch run (Compensation -> LOP -> IT declarations -> Review -> Submit)."""
from decimal import Decimal

from app.core.database import db
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok
from tests.test_04_payroll import _grant, _seed_month

S: dict = {}
P = "2026-10"


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    head = await head_of(client, admin, org)
    mk = lambda name: make_active_employee(client, admin, org, manager_id=head["_id"], first_name=name)  # noqa: E731
    S["e1"], S["e2"], S["e3"] = await mk("BatchOne"), await mk("BatchTwo"), await mk("BatchThree")
    S["maker"], S["checker"] = await mk("Maker"), await mk("Checker")
    await _grant(S["maker"]["id"], "payroll_officer")
    await _grant(S["checker"]["id"], "finance_approver")
    S["hm"], S["hc"] = await login_as(client, S["maker"]["id"]), await login_as(client, S["checker"]["id"])
    S["h1"] = await login_as(client, S["e1"]["id"])
    await _seed_month(S["e1"], P, absent={"2026-10-06", "2026-10-07"})   # 2 LOP days
    await _seed_month(S["e2"], P)
    h = admin
    for c in ({"code": "BASIC", "name": "Basic", "type": "earning", "method": "formula", "formula": "ctc_monthly * 0.5", "order": 10,
               "basis": "prorated", "flags": {"taxable": True, "pf_applicable": True}, "effective_from": "2026-01-01"},
              {"code": "SPECIAL", "name": "Special allowance", "type": "earning", "method": "balance", "order": 90, "basis": "prorated",
               "flags": {"taxable": True}, "effective_from": "2026-01-01"}):
        await ok(await client.post("/payroll/components", headers=h, json=c), 201)
    await ok(await client.post("/payroll/structures", headers=h, json={
        "code": "STD", "name": "Standard", "scope": {"grade_ids": [org["grade"]["id"]]},
        "components": [{"code": "BASIC"}, {"code": "SPECIAL"}], "effective_from": "2026-01-01"}), 201)
    for e, ctc in ((S["e1"], "360000"), (S["e2"], "1500000")):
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


async def test_batches_and_members(client, admin):
    full = await ok(await client.post("/payroll/batches", headers=admin, json={"name": "Full time batch"}), 201)
    part = await ok(await client.post("/payroll/batches", headers=admin, json={"name": "Part time batch"}), 201)
    empty = await ok(await client.post("/payroll/batches", headers=admin, json={"name": "Night"}), 201)
    S["full"], S["part"], S["empty"] = full, part, empty
    assert full["employee_count"] == 0 and full["active"] and full["last_run"] is None
    r = await client.post("/payroll/batches", headers=admin, json={"name": "  full TIME   batch "})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_NAME"
    assert (await client.post("/payroll/batches", headers=S["h1"], json={"name": "Mine"})).status_code == 403

    await ok(await client.post(f"/payroll/batches/{full['id']}/employees", headers=admin, json={"employee_ids": [S["e1"]["id"], S["e2"]["id"]]}))
    r = await client.post(f"/payroll/batches/{part['id']}/employees", headers=admin, json={"employee_ids": [S["e2"]["id"]]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "ALREADY_IN_BATCH"
    assert r.json()["error"]["details"][0]["batch"] == "Full time batch"
    res = await ok(await client.post(f"/payroll/batches/{part['id']}/employees", headers=admin, json={"employee_ids": [S["e2"]["id"]], "move": True}))
    assert res == {"added": 0, "moved": 1}
    members = await ok(await client.get(f"/payroll/batches/{full['id']}/employees", headers=admin))
    assert [m["employee_id"] for m in members] == [S["e1"]["id"]] and members[0]["has_salary"]
    cands = {c["employee_id"]: c for c in await ok(await client.get("/payroll/batch-candidates", headers=admin))}
    assert cands[S["e2"]["id"]]["batch_name"] == "Part time batch" and cands[S["e3"]["id"]]["batch_id"] is None
    # e3 has no salary: listed in the batch, skipped in the run
    await ok(await client.post(f"/payroll/batches/{full['id']}/employees", headers=admin, json={"employee_ids": [S["e3"]["id"]]}))
    lst = {b["name"]: b for b in await ok(await client.get("/payroll/batches", headers=S["hm"]))}
    assert lst["Full time batch"]["employee_count"] == 2 and lst["Night"]["employee_count"] == 0


async def test_step_by_step_run(client, admin):
    hm = S["hm"]
    r = await client.post(f"/payroll/batches/{S['empty']['id']}/runs", headers=hm, json={"period": P})
    assert r.json()["error"]["code"] == "BATCH_EMPTY"
    periods = await ok(await client.get(f"/payroll/batches/{S['full']['id']}/periods", headers=hm))
    assert any(x["period"] == P for x in periods) and periods[0]["label"].startswith("01 ")

    started = await ok(await client.post(f"/payroll/batches/{S['full']['id']}/runs", headers=hm, json={"period": P}))
    assert started["status"] == "computed"
    again = await ok(await client.post(f"/payroll/batches/{S['full']['id']}/runs", headers=hm, json={"period": P}))
    assert again["id"] == started["id"]   # continue the same run
    run_id = S["run"] = started["id"]
    pr = await ok(await client.get(f"/payroll/runs/{run_id}/process", headers=hm))
    assert pr["batch"]["name"] == "Full time batch" and pr["period_label"] == "01 Oct 2026 to 31 Oct 2026"
    e1 = pr["employees"][0]
    # Step 1: compensation (full month)
    assert Decimal(e1["ctc_annual"]) == 360000 and Decimal(e1["monthly_gross"]) == 30000 and Decimal(e1["monthly_basic"]) == 15000
    assert e1["salary_effective_from"] == "2026-01-05"
    # Step 2: 2 absent days -> 2 LOP days, 30000 * 2/31 lost
    assert Decimal(e1["lop_days"]) == 2 and Decimal(e1["lop_amount"]) == Decimal(30000) - Decimal(e1["gross"])
    assert Decimal(e1["gross"]) == 28065 or Decimal(e1["gross"]) == 28064
    assert [s["code"] for s in pr["skipped"]] == ["NO_SALARY"]
    # Step 3: tax
    assert e1["tax"]["regime"] == "new" and e1["tax"]["declared"] is False
    # Step 5 summary
    sm = pr["summary"]
    assert sm["payroll"]["employee_count"] == 1 and sm["payroll"]["batch"] == "Full time batch"
    assert Decimal(sm["payroll"]["lop"]) == Decimal(e1["lop_amount"]) and Decimal(sm["pf"]["employee"]) > 0

    # Finance cannot approve before the payroll officer submits
    r = await client.post(f"/payroll/runs/{run_id}/approve", headers=S["hc"])
    assert r.json()["error"]["code"] == "NOT_SUBMITTED"
    # change LOP: 2 -> 0 recalculates the run
    pr = await ok(await client.post(f"/payroll/runs/{run_id}/lop", headers=hm, json={"employee_id": S["e1"]["id"], "lop_days": "0", "reason": "Leave approved late"}))
    e1 = pr["employees"][0]
    assert Decimal(e1["lop_days"]) == 0 and Decimal(e1["gross"]) == 30000 and Decimal(e1["lop_amount"]) == 0
    assert e1["lop_changed"] and Decimal(e1["lop_days_attendance"]) == 2 and pr["status"] == "computed"
    r = await client.post(f"/payroll/runs/{run_id}/lop", headers=hm, json={"employee_id": S["e1"]["id"], "lop_days": "40"})
    assert r.status_code == 422
    # a company-wide run cannot be mixed with batch runs in the same month
    r = await client.post("/payroll/runs", headers=hm, json={"period": P})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_RUN"

    pr = await ok(await client.post(f"/payroll/runs/{run_id}/submit", headers=hm))
    assert pr["submitted_at"] and pr["summary"]["activity"]["submitted_by"]
    await ok(await client.post(f"/payroll/runs/{run_id}/approve", headers=S["hc"]))
    await ok(await client.post(f"/payroll/runs/{run_id}/lock", headers=S["hc"]))
    # the month stays open for attendance while another batch still has to be paid
    assert not await db.period_locks.find_one({"module": "payroll", "period": P})
    r = await client.post(f"/payroll/runs/{run_id}/lop", headers=hm, json={"employee_id": S["e1"]["id"], "lop_days": "1"})
    assert r.status_code == 409


async def test_second_batch_closes_the_month(client, admin):
    hm = S["hm"]
    part = await ok(await client.post(f"/payroll/batches/{S['part']['id']}/runs", headers=hm, json={"period": P}))
    pr = await ok(await client.get(f"/payroll/runs/{part['id']}/process", headers=hm))
    e2 = pr["employees"][0]
    assert Decimal(e2["ctc_annual"]) == 1500000 and Decimal(e2["income_tax"]) > 0
    assert Decimal(pr["summary"]["tds"]["cess"]) > 0 and Decimal(pr["summary"]["tds"]["total"]) == Decimal(e2["income_tax"])
    await ok(await client.post(f"/payroll/runs/{part['id']}/submit", headers=hm))
    await ok(await client.post(f"/payroll/runs/{part['id']}/approve", headers=S["hc"]))
    await ok(await client.post(f"/payroll/runs/{part['id']}/lock", headers=S["hc"]))
    assert await db.period_locks.find_one({"module": "payroll", "period": P})

    summary = await ok(await client.get("/payroll/summary", headers=hm))
    names = [x["batch_name"] for x in summary["items"]]
    assert summary["total"] == 2 and set(names) == {"Full time batch", "Part time batch"}
    row = summary["items"][0]
    assert row["stage"] == "locked" and row["run_no"].startswith(f"PR-{P}-") and "lop" in row["totals_ui"]
    lst = {b["name"]: b for b in await ok(await client.get("/payroll/batches", headers=hm))}
    assert lst["Part time batch"]["last_run"]["status"] == "locked"
    # employees cannot see the batch screens
    assert (await client.get(f"/payroll/runs/{part['id']}/process", headers=S["h1"])).status_code == 403
