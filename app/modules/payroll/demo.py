"""Payroll demo plug-in (ORDER 70): statutory configs (placeholders, PF/ESI confirmed by Finance), salary components
and structures per grade, salary assignments for the 30 demo employees, bank details (most verified, a few missing /
pending), loans, an allowance rule, the October 2026 run locked + disbursed (payslips published) and the November 2026
run computed and waiting for review with exceptions (incl. one blocking NEGATIVE_NET from a mistyped recovery).

Everything goes through the API.  Maker = `payroll` (Payroll Officer, payroll.run.compute); checker = the Super Admin
(no demo login holds the Finance Approver role — payroll.run.approve — and the maker may never approve its own run).
All rates/amounts below are demo placeholders pending HR/Finance confirmation.
"""
from __future__ import annotations

ORDER = 70
EFFECTIVE = "2026-04-01"
PERIOD_LOCKED, PERIOD_REVIEW = "2026-10", "2026-11"

STATUTORY = [
    ("PF", None, {"employee_rate": "12", "employer_rate": "12", "wage_ceiling": "15000", "cap_at_ceiling": True,
                  "exclude_employment_types": ["visiting_consultant", "locum", "intern"]}, True),
    ("ESI", None, {"employee_rate": "0.75", "employer_rate": "3.25", "wage_threshold": "21000", "rounding": "up",
                   "exclude_employment_types": ["visiting_consultant", "locum", "intern"]}, True),
    ("PT", "Karnataka", {"slabs": [{"min": "0", "max": "24999.99", "amount": "0"}, {"min": "25000", "max": None, "amount": "200"}],
                         "exclude_employment_types": ["visiting_consultant", "locum", "intern"]}, False),
    ("TDS", None, {"default_regime": "new", "professional_fee_rate": "10", "regimes": {"new": {
        "slabs": [{"min": "0", "max": "400000", "rate": "0"}, {"min": "400000", "max": "800000", "rate": "5"},
                  {"min": "800000", "max": "1200000", "rate": "10"}, {"min": "1200000", "max": "1600000", "rate": "15"},
                  {"min": "1600000", "max": "2000000", "rate": "20"}, {"min": "2000000", "max": "2400000", "rate": "25"},
                  {"min": "2400000", "max": None, "rate": "30"}],
        "standard_deduction": "75000", "cess_rate": "4", "rebate": {"max_income": "1200000", "max_rebate": "60000"}}}}, False),
]

T = {"taxable": True}
COMPONENTS = [
    {"code": "BASIC", "name": "Basic pay", "type": "earning", "method": "formula", "formula": "ctc_monthly * 0.5", "order": 10,
     "flags": {**T, "pf_applicable": True, "esi_applicable": True}, "category": "basic"},
    {"code": "HRA", "name": "House rent allowance", "type": "earning", "method": "percent", "percent": "40", "of_component": "BASIC",
     "order": 20, "flags": {**T, "esi_applicable": True}, "category": "hra"},
    {"code": "CONV", "name": "Conveyance allowance", "type": "earning", "method": "fixed", "amount": "1600", "order": 30,
     "flags": {**T, "esi_applicable": True}, "category": "conveyance"},
    {"code": "RISK", "name": "Duty / risk allowance", "type": "earning", "method": "fixed", "amount": "2000", "order": 35,
     "flags": {**T, "esi_applicable": True}, "category": "risk", "needs_confirmation": True, "requires_clinical_credential": True,
     "description": "Clinical duty allowance — amount pending HR/Finance confirmation"},
    {"code": "SPECIAL", "name": "Special allowance", "type": "earning", "method": "balance", "order": 45,
     "flags": {**T, "esi_applicable": True}, "category": "special"},
    {"code": "NIGHT", "name": "Night shift allowance", "type": "earning", "method": "rate", "input": "night_shifts", "rate": "400",
     "order": 60, "flags": T, "category": "night", "needs_confirmation": True, "description": "Per rostered night shift — rate placeholder"},
    {"code": "ONCALL", "name": "On-call allowance", "type": "earning", "method": "rate", "input": "oncall_shifts", "rate": "750",
     "order": 65, "flags": T, "category": "on_call", "needs_confirmation": True, "description": "Per on-call duty — rate placeholder"},
    {"code": "OT", "name": "Overtime", "type": "earning", "method": "rate", "input": "ot_hours", "rate_formula": "BASIC / 208 * 2",
     "order": 70, "flags": T, "category": "overtime"},
]

STRUCTURES = [  # code, name, grades, employment types, components, statutory profile
    ("STR-PRO", "Visiting / locum professional fee", ["grd_m1", "grd_m2"], ["visiting_consultant", "locum"],
     ["BASIC", "SPECIAL", "ONCALL"], "professional"),
    ("STR-MED", "Medical staff", ["grd_m1", "grd_m2"], [], ["BASIC", "HRA", "CONV", "RISK", "SPECIAL", "NIGHT", "ONCALL", "OT"], "employee"),
    ("STR-NUR", "Nursing staff", ["grd_n1", "grd_n2"], [], ["BASIC", "HRA", "CONV", "RISK", "SPECIAL", "NIGHT", "OT"], "employee"),
    ("STR-TEC", "Technical & allied health", ["grd_t1"], [], ["BASIC", "HRA", "CONV", "SPECIAL", "NIGHT", "OT"], "employee"),
    ("STR-ADM", "Administrative staff", ["grd_a1", "grd_a2"], [], ["BASIC", "HRA", "CONV", "SPECIAL", "OT"], "employee"),
    ("STR-SUP", "Support staff", ["grd_s1"], [], ["BASIC", "HRA", "SPECIAL", "OT"], "employee"),
]

CTC = {"grd_m1": 2400000, "grd_m2": 1200000, "grd_n1": 840000, "grd_n2": 480000, "grd_t1": 420000, "grd_a1": 960000,
       "grd_a2": 420000, "grd_s1": 216000}
# employee -> grade (mirrors core_hr/demo.py RAW)
GRADE = {"emp_001": "grd_a1", "emp_002": "grd_m1", "emp_003": "grd_m1", "emp_004": "grd_n1", "emp_005": "grd_n1", "emp_006": "grd_a1",
         "emp_007": "grd_a1", "emp_008": "grd_n2", "emp_009": "grd_m2", "emp_010": "grd_a2", "emp_011": "grd_n2", "emp_012": "grd_t1",
         "emp_013": "grd_t1", "emp_014": "grd_s1", "emp_015": "grd_n2", "emp_016": "grd_s1", "emp_017": "grd_n2", "emp_018": "grd_m1",
         "emp_019": "grd_t1", "emp_020": "grd_n1", "emp_021": "grd_n2", "emp_022": "grd_n2", "emp_023": "grd_n2", "emp_024": "grd_m2",
         "emp_025": "grd_n2", "emp_026": "grd_m1", "emp_027": "grd_t1", "emp_028": "grd_s1", "emp_029": "grd_n2", "emp_030": "grd_m2"}
LATE_SALARY = {"emp_028": "2026-12-01"}         # assigned only from December -> NO_SALARY exception in Oct/Nov
NO_BANK = {"emp_025", "emp_027"}                # -> MISSING_BANK_DETAILS (excluded from the bank file)
PENDING_BANK = {"emp_021"}                      # entered by payroll, waiting for an independent verifier
BANKS = [("HDFC Bank", "HDFC0001234"), ("State Bank of India", "SBIN0004567"), ("ICICI Bank", "ICIC0000789"), ("Canara Bank", "CNRB0001122")]


async def _list(ctx, path, headers=None, **params):
    body = ctx.ok(await ctx.client.get(path, headers=headers, params=params))
    return body["items"] if isinstance(body, dict) and "items" in body else body


async def _policy(ctx) -> None:
    if not await ctx.db.policies.find_one({"key": "payroll.run"}):
        # Demo: October has no attendance records; count unrecorded days as payable instead of LOP (placeholder policy).
        ctx.ok(await ctx.client.post("/admin/policies", json={"key": "payroll.run", "scope": "group", "effective_from": "2026-01-01",
                                                              "value": {"unrecorded_days": "payable"}}), 201)


async def _statutory(ctx, pay) -> None:
    have = {(s["type"], s.get("jurisdiction")): s for s in ctx.ok(await ctx.client.get("/payroll/statutory-configs", headers=pay))}
    for typ, jur, params, confirm in STATUTORY:
        jur_key = jur if jur else "National"
        cur = have.get((typ, jur))
        if not cur:
            cur = ctx.ok(await ctx.client.post("/payroll/statutory-configs", headers=pay, json={
                "type": typ, "jurisdiction": jur, "params": params, "effective_from": EFFECTIVE,
                "description": "Demo placeholder — confirm against the Finance memo"}), 201)
        await ctx.remember(f"pay_stat_{typ}_{jur_key}", cur["id"], kind="statutory_config")
        if confirm and not cur.get("confirmed_by"):
            ctx.ok(await ctx.client.post(f"/payroll/statutory-configs/{cur['id']}/confirm"))   # checker: Super Admin


async def _components(ctx, pay) -> None:
    have = {c["code"] for c in ctx.ok(await ctx.client.get("/payroll/components", headers=pay))}
    for c in COMPONENTS:
        if c["code"] not in have:
            ctx.ok(await ctx.client.post("/payroll/components", headers=pay, json={**c, "effective_from": EFFECTIVE}), 201)
    have = {s["code"]: s for s in ctx.ok(await ctx.client.get("/payroll/structures", headers=pay))}
    for code, name, grades, types, comps, profile in STRUCTURES:
        s = have.get(code) or ctx.ok(await ctx.client.post("/payroll/structures", headers=pay, json={
            "code": code, "name": name, "statutory_profile": profile, "effective_from": EFFECTIVE,
            "scope": {"grade_ids": [ctx.id(g) for g in grades], "employment_types": types},
            "components": [{"code": x} for x in comps]}), 201)
        await ctx.remember(f"pay_struct_{code}", s["id"], kind="salary_structure")


async def _salaries(ctx, pay) -> None:
    for n, (key, grade) in enumerate(sorted(GRADE.items()), start=1):
        eid = ctx.id(key)
        if await ctx.db.employee_salary.find_one({"employee_id": eid}):
            continue
        ctc = CTC[grade] + (n % 5) * 12000
        ctx.ok(await ctx.client.put(f"/employees/{eid}/salary", headers=pay, json={
            "ctc": str(ctc), "effective_from": LATE_SALARY.get(key, EFFECTIVE), "reason": "Demo: initial salary assignment"}))
    ctx.log("salary assignments present for 30 employees")


async def _bank(ctx, pay) -> None:
    for n, key in enumerate(sorted(GRADE), start=1):
        eid = ctx.id(key)
        if key in NO_BANK or await ctx.db.employee_bank_details.find_one({"employee_id": eid}):
            continue
        emp = await ctx.db.employees.find_one({"_id": eid}, {"identity": 1})
        bank, ifsc = BANKS[n % len(BANKS)]
        # emp_007 is the Super Admin's own record: the admin enters it and payroll verifies (verifier != holder/requester)
        maker, checker = (ctx.admin, pay) if key == "emp_007" else (pay, ctx.admin)
        req = ctx.ok(await ctx.client.post(f"/employees/{eid}/bank-details", headers=maker, json={
            "account_holder_name": f"{emp['identity']['first_name']} {emp['identity'].get('last_name', '')}".strip(),
            "bank_name": bank, "account_number": f"5010{n:04d}{7000 + n * 13:06d}", "ifsc": ifsc, "account_type": "salary"}), 201)
        if key not in PENDING_BANK:   # independent verifier (maker = payroll)
            ctx.ok(await ctx.client.post(f"/admin/bank-change-requests/{req['id']}/verify", headers=checker, json={"approve": True}))
    nurse = ctx.id("emp_008")
    if not await ctx.db.employee_bank_details.find_one({"employee_id": nurse, "verification_status": "pending"}):
        ctx.ok(await ctx.client.post("/employees/me/bank-details/change-request", headers=await ctx.login_as("nurse"), json={
            "account_holder_name": "Priya Nair", "bank_name": "Axis Bank", "account_number": "917020045678123", "ifsc": "UTIB0000456",
            "account_type": "savings", "reason": "Moved salary account"}), 201)


async def _loans(ctx, pay) -> None:
    if "pay_loan_emp_017" not in ctx.ids:
        loan = ctx.ok(await ctx.client.post("/payroll/loans", headers=pay, json={
            "employee_id": ctx.id("emp_017"), "type": "loan", "principal": "60000", "interest_rate": "0", "tenure_months": 12,
            "start_period": PERIOD_REVIEW, "purpose": "Medical emergency (family)"}), 201)
        ctx.ok(await ctx.client.post(f"/payroll/loans/{loan['id']}/decide", json={"approve": True}))   # checker != maker
        await ctx.remember("pay_loan_emp_017", loan["id"], kind="loan")
    if "pay_loan_emp_012" not in ctx.ids:
        loan = ctx.ok(await ctx.client.post("/payroll/loans", headers=pay, json={
            "employee_id": ctx.id("emp_012"), "type": "advance", "principal": "25000", "interest_rate": "0", "tenure_months": 5,
            "start_period": "2027-01", "purpose": "Salary advance — house shifting"}), 201)
        await ctx.remember("pay_loan_emp_012", loan["id"], kind="loan")   # left awaiting approval


async def _run(ctx, pay, period: str) -> dict | None:
    key = f"pay_run_{period}"
    if key in ctx.ids and await ctx.db.payroll_runs.find_one({"_id": ctx.ids[key], "status": {"$ne": "cancelled"}}):
        return None
    existing = await ctx.db.payroll_runs.find_one({"period": period, "run_type": "regular", "status": {"$ne": "cancelled"}})
    if existing:
        await ctx.remember(key, existing["_id"], kind="payroll_run")
        return None
    run = ctx.ok(await ctx.client.post("/payroll/runs", headers=pay, json={"period": period, "facility_id": None}), 201)
    await ctx.remember(key, run["id"], kind="payroll_run")
    return run


async def _october(ctx, pay) -> None:
    run = await _run(ctx, pay, PERIOD_LOCKED)
    if not run:
        return
    rid = run["id"]
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/compute", headers=pay))
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/approve", json={"comment": "Checked against September variance"}))
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/lock"))
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/bank-file"))
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/disburse", json={"utr_ref": "HDFCN26304412345", "paid_on": "2026-10-31"}))
    ctx.log(f"{PERIOD_LOCKED} run locked + disbursed (payslips published)")


async def _november(ctx, pay) -> None:
    run = await _run(ctx, pay, PERIOD_REVIEW)
    if not run:
        return
    rid = run["id"]
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/adjustments", headers=pay, json={
        "employee_id": ctx.id("emp_016"), "type": "deduction", "label": "Recovery of excess advance", "amount": "25000",
        "reason": "Entered from the advance register — amount to be verified"}))
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/adjustments", headers=pay, json={
        "employee_id": ctx.id("emp_009"), "type": "earning", "label": "Emergency duty incentive", "amount": "3500",
        "reason": "Mass-casualty response, 14 Nov"}))
    ctx.ok(await ctx.client.post(f"/payroll/runs/{rid}/compute", headers=pay))
    ctx.log(f"{PERIOD_REVIEW} run computed — in review with exceptions")


async def _allowances(ctx, pay) -> None:
    rules = ctx.ok(await ctx.client.get("/allowance-rules", headers=pay))
    if not any(r["allowance_type"] == "ALW_UNIFORM" for r in rules):
        ctx.ok(await ctx.client.post("/allowance-rules", headers=pay, json={
            "allowance_type": "ALW_UNIFORM", "rule_code": "ALW-UNIFORM", "name": "Uniform & washing allowance", "category": "uniform",
            "calculation_method": "fixed", "rate": "500", "placeholder": True, "effective_from": "2026-04-01",
            "eligibility": {"grade_ids": [ctx.id("grd_n1"), ctx.id("grd_n2")]}}), 201)
    if not any(r["allowance_type"] == "ALW_NIGHT_DIFF" for r in rules):
        ctx.ok(await ctx.client.post("/allowance-rules", headers=pay, json={
            "allowance_type": "ALW_NIGHT_DIFF", "rule_code": "ALW-NIGHT-DIFF", "name": "ICU night differential", "category": "night_shift",
            "calculation_method": "per_unit", "unit_input": "night_shifts", "rate": "250", "cap": "3000", "placeholder": True,
            "status": "draft", "effective_from": "2027-01-01", "eligibility": {"department_types": ["icu"]}}), 201)
    if not await ctx.db.allowance_calculations.find_one({"period": PERIOD_REVIEW}):
        ctx.ok(await ctx.client.post("/allowance-calculations/run", headers=pay, json={"period": PERIOD_REVIEW}))


async def seed_demo(ctx) -> None:
    pay = await ctx.login_as("payroll")
    await _policy(ctx)
    await _statutory(ctx, pay)
    await _components(ctx, pay)
    await _salaries(ctx, pay)
    await _bank(ctx, pay)
    await _october(ctx, pay)
    await _loans(ctx, pay)
    await _november(ctx, pay)
    await _allowances(ctx, pay)
    ctx.log("payroll demo ready: Oct locked+disbursed, Nov in review, loans, allowances, bank details")
