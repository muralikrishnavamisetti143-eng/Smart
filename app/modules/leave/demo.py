"""Leave demo plug-in (ORDER 30): leave types + group policies, Indian holiday calendars (2026, 2027), weekly-off
patterns, balances (monthly accrual runs + EL carry-forward opening balances), a credited comp-off, an encashment
request and leave requests mirroring the frontend mock (src/modules/leave/store.ts) — e.g. nurse emp_008's sick leave
pending with her manager, head emp_004.

Everything goes through the API except (no endpoint exists / would need another module's data):
  * the comp-off credit: POST /comp-offs verifies attendance for the worked day, which the Attendance demo owns, so the
    credited comp-off is written directly and credited through the leave ledger service (svc.post_ledger).
Idempotent: every created record is remembered in demo_seed_map (ctx.ids) under the mock's id.
"""
from __future__ import annotations

import datetime as dt

ORDER = 30

COLORS = {"CL": "blue", "SL": "red", "EL": "green", "ML": "purple", "PL": "purple", "BL": "gray", "CO": "teal",
          "LWP": "gray", "QL": "amber", "AL": "teal"}

# (date, name, optional) — national + Karnataka holidays (lunar-calendar dates as gazetted / approximate)
HOLIDAYS = {
    2026: [("2026-01-14", "Makara Sankranti", True), ("2026-01-26", "Republic Day", False), ("2026-03-04", "Holi", False),
           ("2026-03-19", "Ugadi", True), ("2026-03-21", "Id-ul-Fitr", False), ("2026-04-03", "Good Friday", False),
           ("2026-04-14", "Dr. Ambedkar Jayanti", False), ("2026-05-01", "May Day", False),
           ("2026-08-15", "Independence Day", False), ("2026-09-14", "Ganesh Chaturthi", True),
           ("2026-10-02", "Gandhi Jayanti", False), ("2026-10-20", "Vijaya Dashami", False),
           ("2026-11-01", "Kannada Rajyotsava", False), ("2026-11-08", "Deepavali", False),
           ("2026-12-25", "Christmas", False)],
    2027: [("2027-01-14", "Makara Sankranti", True), ("2027-01-26", "Republic Day", False), ("2027-03-10", "Id-ul-Fitr", False),
           ("2027-03-22", "Holi", False), ("2027-03-26", "Good Friday", False), ("2027-04-07", "Ugadi", True),
           ("2027-04-14", "Dr. Ambedkar Jayanti", False), ("2027-05-01", "May Day", False),
           ("2027-08-15", "Independence Day", False), ("2027-09-04", "Ganesh Chaturthi", True),
           ("2027-10-02", "Gandhi Jayanti", False), ("2027-10-09", "Vijaya Dashami", False),
           ("2027-10-29", "Deepavali", False), ("2027-11-01", "Kannada Rajyotsava", False),
           ("2027-12-25", "Christmas", False)],
}

WEEKLY_OFFS = [  # key, facility, name, applies_to, days (0=Sun), shift_aware
    ("wo_main_admin", "fac_main", "Admin staff — Sat & Sun", "non_clinical", [0, 6], False),
    ("wo_main_clin", "fac_main", "Clinical — Sunday (roster overrides)", "clinical", [0], True),
    ("wo_main_sup", "fac_main", "Support staff — Sunday", "support", [0], True),
    ("wo_north_all", "fac_north", "All staff — Sunday (roster overrides)", "all", [0], True),
    ("wo_clinic_all", "fac_clinic", "OPD — Sunday", "all", [0], False),
]


def _monday(d: dt.date) -> dt.date:
    return d - dt.timedelta(days=d.weekday())


async def seed_demo(ctx) -> None:
    from app.core.utils import today_local
    c = ctx.client
    today = today_local()

    # ---- leave types + group policies ------------------------------------------------------------------
    r = ctx.ok(await c.post("/leave/types/seed-defaults"))
    if r.get("created"):
        ctx.log(f"leave types created: {', '.join(r['created'])}")
    for t in ctx.ok(await c.get("/leave/types", params={"include_inactive": True})):
        await ctx.remember(f"lvt_{t['code'].lower()}", t["id"], kind="leave_type")
        if t["code"] in COLORS and t.get("color") != COLORS[t["code"]]:
            ctx.ok(await c.patch(f"/leave/types/{t['id']}", json={"color": COLORS[t["code"]]}))

    # ---- holiday calendars (group-wide) -------------------------------------------------------------------
    for year, items in HOLIDAYS.items():
        key = f"hcal_group_{year}"
        if key in ctx.ids:
            continue
        existing = [x for x in ctx.ok(await c.get("/holidays", params={"year": year})) if x["facility_id"] is None]
        body = [{"date": d, "name": n, "type": "optional" if o else "public"} for d, n, o in items]
        if existing:
            cal = existing[0]
            have = {h["date"] for h in cal["holidays"]}
            merged = cal["holidays"] + [h for h in body if h["date"] not in have]
            cal = ctx.ok(await c.patch(f"/holidays/{cal['id']}", json={"holidays": merged}))
        else:
            cal = ctx.ok(await c.post("/holidays", json={"facility_id": None, "year": year, "name": f"India holidays {year}",
                                                        "holidays": body}), 201)
        await ctx.remember(key, cal["id"], kind="holiday_calendar")
    ctx.log("holiday calendars 2026/2027 ready")

    # ---- weekly-off patterns ------------------------------------------------------------------------------
    for key, fac, name, applies, days, aware in WEEKLY_OFFS:
        if key in ctx.ids:
            continue
        wo = ctx.ok(await c.post("/holidays/weekly-offs", json={"name": name, "facility_id": ctx.id(fac), "applies_to": applies,
                                                                "days": days, "shift_aware": aware}), 201)
        await ctx.remember(key, wo["id"], kind="weekly_off_pattern")

    # ---- balances: monthly accrual Jan..last month, EL carry-forward opening balances ---------------------
    for m in range(1, today.month):
        ctx.ok(await c.post("/leave/accruals/run", json={"period": f"{today.year}-{m:02d}"}))
    hr = await ctx.login_as("hr")
    for n in range(1, 31):
        emp_key = f"emp_{n:03d}"
        key = f"lvob_{emp_key}_el"
        if key in ctx.ids or emp_key not in ctx.ids or emp_key == "emp_001":  # HR cannot adjust her own balance
            continue
        days = min(30, (n % 5) * 6 + 4)
        r = await c.post("/leave/balance-adjust", headers=hr, json={
            "employee_id": ctx.id(emp_key), "leave_type_code": "EL", "delta": days, "opening_balance": True,
            "reason": f"Carried forward from {today.year - 1} (cap 30)"})
        if r.status_code == 201:
            await ctx.remember(key, r.json()["entry"]["id"], kind="leave_ledger")
    if "lvob_emp_001_el" not in ctx.ids and "emp_001" in ctx.ids:
        r = await c.post("/leave/balance-adjust", json={"employee_id": ctx.id("emp_001"), "leave_type_code": "EL", "delta": 10,
                                                        "opening_balance": True, "reason": "Carried forward (cap 30)"})
        if r.status_code == 201:
            await ctx.remember("lvob_emp_001_el", r.json()["entry"]["id"], kind="leave_ledger")
    ctx.log("balances accrued")

    # ---- leave requests -----------------------------------------------------------------------------------
    mon = _monday(today)

    def d(n: int) -> str:
        return (mon + dt.timedelta(days=n)).isoformat()

    nurse = await ctx.login_as("nurse")
    requests = [  # key, employee, headers (None = HR on behalf), body, then: approve?
        ("lr_001", "emp_008", nurse, {"leave_type_code": "SL", "from_date": d(3), "to_date": d(4),
                                      "reason": "High fever since last night — physician advised 2 days rest."}, False),
        ("lr_003", "emp_005", None, {"leave_type_code": "EL", "from_date": d(14), "to_date": d(18),
                                     "reason": "Annual family vacation."}, False),
        ("lr_004", "emp_013", None, {"leave_type_code": "CL", "from_date": d(9), "to_date": d(9),
                                     "reason": "Personal work at bank."}, False),
        ("lr_005", "emp_010", None, {"leave_type_code": "CL", "from_date": d(8), "to_date": d(8), "half_day": True,
                                     "half_day_session": "second", "reason": "Child's school annual day."}, False),
        ("lr_002", "emp_023", None, {"leave_type_code": "EL", "from_date": d(10), "to_date": d(11),
                                     "reason": "Sister's wedding in Mysuru."}, True),
        ("lr_011", "emp_009", None, {"leave_type_code": "CL", "from_date": d(2), "to_date": d(2),
                                     "reason": "Family function."}, True),
    ]
    for key, emp_key, req_headers, body, approve in requests:
        if key in ctx.ids or emp_key not in ctx.ids:
            continue
        payload = {**body, "client_request_id": f"demo-{key}-{today.year}"}
        headers = req_headers
        if headers is None:
            headers, payload["employee_id"] = hr, ctx.id(emp_key)
        r = await c.post("/leave/requests", headers=headers, json=payload)
        if r.status_code not in (200, 201):
            ctx.log(f"skip {key} ({emp_key}): {r.json().get('error', {}).get('code')}")
            continue
        req = r.json()
        await ctx.remember(key, req["id"], kind="leave_request")
        for _ in range(3 if approve else 0):  # walk every approval step as Super Admin
            r = await c.post(f"/leave/requests/{req['id']}/approve", json={"comment": "Approved — enjoy!"})
            if r.status_code != 200 or r.json().get("status") != "pending":
                break
    ctx.log("leave requests ready")

    # ---- comp-off (direct write, see module docstring) -----------------------------------------------------
    if "co_1" not in ctx.ids and "emp_008" in ctx.ids:
        from app.core.database import db
        from app.core.utils import new_id, utcnow
        from app.modules.leave import service as svc
        emp = await db.employees.find_one({"_id": ctx.id("emp_008")})
        work = "2026-11-08"
        existing = await db.comp_offs.find_one({"employee_id": emp["_id"], "work_date": work})
        if existing:
            await ctx.remember("co_1", existing["_id"], kind="comp_off")
        else:
            expiry = (dt.date.fromisoformat(work) + dt.timedelta(days=90)).isoformat()
            doc = {"_id": new_id(), "employee_id": emp["_id"], "department_id": emp["employment"].get("department_id"),
                   "facility_id": emp["employment"].get("facility_id"), "type_code": "CO", "work_date": work,
                   "earned_ref": None, "earned_on": "holiday", "worked_minutes": 720, "days": svc.to_dec(1),
                   "redeemed_days": svc.ZERO, "expiry": expiry, "status": "credited",
                   "reason": "Deepavali holiday duty (ICU night)", "requested_by": None, "recommended_by": None,
                   "decided_by": None, "decided_at": utcnow(), "created_at": utcnow()}
            await db.comp_offs.insert_one(doc)
            await svc.post_ledger(emp["_id"], "CO", svc.to_dec(1), "accrual", ref=doc["_id"], ref_type="comp_off",
                                  idem_key=f"compoff:{doc['_id']}", note=f"Comp-off for {work}")
            await ctx.remember("co_1", doc["_id"], kind="comp_off")

    # ---- encashment request (HR on behalf) -------------------------------------------------------------------
    if "enc_1" not in ctx.ids and "emp_012" in ctx.ids:
        r = await c.post("/leave/encashments", headers=hr, json={"employee_id": ctx.id("emp_012"), "leave_type_code": "EL", "days": 5})
        if r.status_code == 201:
            await ctx.remember("enc_1", r.json()["id"], kind="leave_encashment")
        else:
            ctx.log(f"skip enc_1: {r.json().get('error', {}).get('code')}")
    ctx.log("leave demo done")
