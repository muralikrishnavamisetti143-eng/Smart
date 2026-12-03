"""Shifts & Roster demo plug-in (ORDER 35 — after leave (30) so approved leave is respected, before attendance (40)
which reads rostered shifts).

Mirrors frontend/src/modules/roster/store.ts: shift templates, coverage rules, rotation patterns; ICU / General Ward /
ER rosters for the current week (published) and next week (draft — ICU has a deliberate coverage gap), a pending swap,
an open shift and an on-call window.  See app/seed_demo.py for the plug-in contract.

Direct DB writes (no API path for a user without a demo login) — kept to the minimum:
  * one swap between two ICU nurses who have no demo login, already accepted by the counterpart, so the
    department head (head / emp_004) has a swap waiting for approval.
"""
from __future__ import annotations

import datetime as dt

ORDER = 35

UNPAID_MEAL = [{"label": "Meal break", "minutes": 30, "paid": False}]
TEA = [{"label": "Tea break", "minutes": 15, "paid": True}]

# Columns: key | code | name | type | blocks | break minutes | breaks | differentials | extra fields
SHIFTS = [
    ("shf_mor", "MOR", "Morning", "morning", [("07:00", "14:00")], 0, TEA, [], {}),
    ("shf_eve", "EVE", "Evening", "evening", [("14:00", "21:00")], 0, TEA, [("shift", "SHIFT_ALW")], {}),
    ("shf_ngt", "NGT", "Night", "night", [("21:00", "07:00")], 30, UNPAID_MEAL, [("night", "NIGHT_ALW"), ("weekend", "WKND_ALW")],
     {"night_window": {"start": "22:00", "end": "06:00"}}),
    ("shf_gen", "GEN", "General", "general", [("09:00", "17:00")], 30, UNPAID_MEAL, [], {"grace_minutes": 15}),
    ("shf_spl", "SPL", "Split (OPD)", "split", [("08:00", "12:00"), ("16:00", "20:00")], 0, [], [], {}),
    ("shf_d12", "D12", "12-hour Day", "twelve_hour", [("08:00", "20:00")], 60, [{"label": "Meal break", "minutes": 60, "paid": False}], [],
     {"ot_threshold_minutes": 15}),
    ("shf_n12", "N12", "12-hour Night", "twelve_hour", [("20:00", "08:00")], 60, [{"label": "Meal break", "minutes": 60, "paid": False}],
     [("night", "NIGHT_ALW")], {"night_window": {"start": "22:00", "end": "06:00"}}),
    ("shf_onc", "ONC", "On-call (standby)", "on_call", [("20:00", "08:00")], 0, [], [("on_call", "ONCALL_ALW")], {"grace_minutes": 0}),
    ("shf_hlf", "HLF", "Half-day", "half_day", [("08:00", "12:00")], 0, [], [], {"grace_minutes": 5}),
]

# key, dept, shift, day_type, min, skill_mix
COVERAGE = [
    ("cov_icu_m", "dep_icu", "MOR", "weekday", 2, [("nurse", 2)]),
    ("cov_icu_m_we", "dep_icu", "MOR", "weekend", 1, []),
    ("cov_icu_e", "dep_icu", "EVE", "all", 1, []),
    ("cov_icu_n", "dep_icu", "NGT", "all", 1, [("nurse", 1)]),
    ("cov_ward_m", "dep_ward", "MOR", "all", 1, []),
    ("cov_ward_n", "dep_ward", "NGT", "all", 1, []),
    ("cov_er_d", "dep_er", "D12", "all", 1, [("doctor", 1)]),
    ("cov_er_n", "dep_er", "N12", "weekday", 1, [("doctor", 1)]),
]

ROTATIONS = [
    ("rot_icu_8", "ICU 8-day rotation (2M · 2E · 2N · 2 Off)", ["MOR", "MOR", "EVE", "EVE", "NGT", "NGT", "OFF", "OFF"], ["dep_icu", "dep_ward"],
     "Forward-rotating pattern; staff are staggered so every shift is covered daily."),
    ("rot_721", "7 Mornings → 7 Evenings → 7 Nights → Off", ["MOR"] * 7 + ["EVE"] * 7 + ["NGT"] * 7 + ["OFF"] * 7, ["dep_icu"],
     "Long-block rotation used for monthly ICU rosters."),
    ("rot_er_12", "ER 12-hour (2D · 2N · 3 Off)", ["D12", "D12", "N12", "N12", "OFF", "OFF", "OFF"], ["dep_er"], None),
]


async def seed_demo(ctx) -> None:
    from app.core.utils import new_id, today_local, utcnow

    c = ctx.client
    # ---- shift templates -----------------------------------------------------------------
    existing = {s["code"]: s["id"] for s in ctx.ok(await c.get("/shifts", params={"include_inactive": True}))}
    for key, code, name, typ, blocks, brk, breaks, diffs, extra in SHIFTS:
        if code in existing:
            await ctx.remember(key, existing[code], kind="shift")
            continue
        body = {"code": code, "name": name, "type": typ, "blocks": [{"start": s, "end": e} for s, e in blocks], "break_minutes": brk,
                "breaks": breaks, "differentials": [{"kind": k, "payroll_component": pc} for k, pc in diffs],
                "effective_from": "2026-01-01", **extra}
        await ctx.remember(key, ctx.ok(await c.post("/shifts", json=body), 201)["id"], kind="shift")
    ctx.log(f"{len(SHIFTS)} shift templates")

    # ---- coverage rules & rotation patterns ----------------------------------------------
    for key, dep, shift, day_type, mn, skills in COVERAGE:
        if key in ctx.ids:
            continue
        body = {"department_id": ctx.id(dep), "shift_code": shift, "day_type": day_type, "min_headcount": mn,
                "skill_mix": [{"skill": s, "min": m} for s, m in skills], "effective_from": "2026-01-01"}
        await ctx.remember(key, ctx.ok(await c.post("/coverage-rules", json=body), 201)["id"], kind="coverage_rule")
    for key, name, seq, deps, desc in ROTATIONS:
        if key in ctx.ids:
            continue
        body = {"name": name, "sequence": seq, "department_ids": [ctx.id(d) for d in deps], "description": desc}
        await ctx.remember(key, ctx.ok(await c.post("/rotation-patterns", json=body), 201)["id"], kind="rotation_pattern")
    ctx.log("coverage rules + rotation patterns")

    # ---- rosters: current week published, next week draft ---------------------------------
    today = today_local()
    monday = today - dt.timedelta(days=today.weekday())
    weeks = {"cur": monday, "next": monday + dt.timedelta(days=7)}
    for dep in ("dep_icu", "dep_ward", "dep_er"):
        for wk, start in weeks.items():
            key = f"ros_{dep[4:]}_{wk}_{start.isoformat()}"
            if key in ctx.ids:
                continue
            ps, pe = start.isoformat(), (start + dt.timedelta(days=6)).isoformat()
            found = await ctx.db.rosters.find_one({"department_id": ctx.id(dep), "period_start": ps})
            if found:
                await ctx.remember(key, found["_id"], kind="roster")
                continue
            r = ctx.ok(await c.post("/rosters", json={"department_id": ctx.id(dep), "period_start": ps, "period_end": pe}), 201)
            gen = ctx.ok(await c.post(f"/rosters/{r['id']}/generate", json={"mode": "auto"}))
            if dep == "dep_icu" and wk == "next":
                # deliberate gap for the demo: drop one weekday morning so the draft shows COVERAGE_BELOW_MIN
                gap_day = (start + dt.timedelta(days=2)).isoformat()
                a = await ctx.db.roster_assignments.find_one({"roster_id": r["id"], "date": gap_day, "shift_code": "MOR", "status": "assigned"})
                if a:
                    ctx.ok(await c.delete(f"/assignments/{a['_id']}"), 204)
                await ctx.remember("demo_icu_gap_day", gap_day, kind="value")
            if wk == "cur":
                ctx.ok(await c.post(f"/rosters/{r['id']}/publish",
                                    json={"override_reason": "Demo roster — gaps covered by float pool / agency"}))
            await ctx.remember(key, r["id"], kind="roster")
            ctx.log(f"roster {dep} {ps}: {gen['created']} assignments, {len(gen['unmet'])} unmet, {'published' if wk == 'cur' else 'draft'}")
    icu_cur = ctx.id(f"ros_icu_cur_{monday.isoformat()}")
    icu_next = ctx.id(f"ros_icu_next_{weeks['next'].isoformat()}")

    # ---- swaps ------------------------------------------------------------------------------
    nurse, _head = ctx.id("emp_008"), ctx.id("emp_004")
    tomorrow = (today + dt.timedelta(days=1)).isoformat()

    from app.modules.shifts.router import _swap_violations

    async def future_shifts(emp_id: str, roster_id: str) -> list[dict]:
        return await ctx.db.roster_assignments.find({"roster_id": roster_id, "employee_id": emp_id, "status": "assigned", "type": "shift",
                                                     "date": {"$gte": tomorrow}}).sort("date", 1).to_list(None)

    async def clean_pair(ax: list[dict], ay: list[dict]):
        """First pair of shifts that can be swapped without breaking a rule (so the demo approval succeeds)."""
        for a in ax:
            for b in ay:
                if (a["date"], a["shift_code"]) != (b["date"], b["shift_code"]) and not await _swap_violations(a, b):
                    return a, b
        return None

    if "swp_nurse_req" not in ctx.ids:
        mine = await future_shifts(nurse, icu_cur)
        colleague = None
        for other in ("emp_023", "emp_015", "emp_025", "emp_011"):
            pair = await clean_pair(mine, await future_shifts(ctx.id(other), icu_cur))
            if pair:
                colleague = pair
                break
        if colleague:
            a, b = colleague
            r = await c.post("/swaps", headers=await ctx.login_as("nurse"),
                             json={"from_assignment_id": a["_id"], "to_assignment_id": b["_id"], "reason": "Family function — can we swap?"})
            sw = ctx.ok(r, 201)
            await ctx.remember("swp_nurse_req", sw["id"], kind="swap")
            ctx.log("swap requested by nurse (awaiting colleague)")
    if "swp_pending_head" not in ctx.ids:
        # direct write: neither nurse has a demo login; counterpart already accepted -> waits for the head's approval
        x, y = ctx.id("emp_023"), ctx.id("emp_015")
        pair = await clean_pair(await future_shifts(x, icu_cur), await future_shifts(y, icu_cur))
        if pair:
            a, b = pair
            now = utcnow()
            doc = {"_id": new_id(), "from_emp": x, "to_emp": y, "from_assignment": a["_id"], "to_assignment": b["_id"],
                   "department_id": ctx.id("dep_icu"), "reason": "Exam on that day", "status": "accepted",
                   "approvals": [{"by": None, "role": "counterpart", "decision": "accepted", "comment": "Happy to help", "at": now}],
                   "created_at": now, "requested_by": None}
            await ctx.db.swap_requests.insert_one(doc)
            await ctx.remember("swp_pending_head", doc["_id"], kind="swap")
            ctx.log("swap accepted by colleague, awaiting head approval")

    # ---- open shift on the ICU draft gap ------------------------------------------------------
    if "ops_icu_gap" not in ctx.ids:
        gap_day = ctx.ids.get("demo_icu_gap_day") or (weeks["next"] + dt.timedelta(days=2)).isoformat()
        o = ctx.ok(await c.post("/open-shifts", headers=await ctx.login_as("head"),
                                json={"roster_id": icu_next, "date": gap_day, "shift_code": "MOR", "cadre": "nurse",
                                      "note": "Short one nurse on the morning — volunteers welcome"}), 201)
        await ctx.remember("ops_icu_gap", o["id"], kind="open_shift")
        ctx.log(f"open shift MOR {gap_day} (ICU)")

    # ---- on-call: ER consultant this weekend ----------------------------------------------------
    if "onc_er_weekend" not in ctx.ids:
        sat = (monday + dt.timedelta(days=5)).isoformat()
        r = await c.post("/oncall", json={"department_id": ctx.id("dep_er"), "employee_id": ctx.id("emp_003"), "date": sat,
                                          "window_start": "20:00", "window_end": "08:00", "note": "Weekend ER night cover"})
        if r.status_code == 201:
            await ctx.remember("onc_er_weekend", r.json()["id"], kind="oncall")
            ctx.log(f"on-call ER {sat}")
        else:
            ctx.log(f"on-call skipped: {r.text}")
