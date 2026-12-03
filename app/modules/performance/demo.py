"""Performance demo plug-in (ORDER 60): FY 2026-27 appraisal cycle with appraisals spread across every stage
(several in manager review for the ICU head), ICU department + individual goals, probation reviews for emp_015 /
emp_025, and the training catalogue with records incl. expiring / expired BLS & ACLS.

Mirrors frontend/src/modules/performance/mock.ts. Everything goes through the API. Exceptions (no API exists):
  * staff without a demo login act through a token minted for their own user (same as the seeder's admin token) so
    self-assessments / 360 feedback are submitted by the employee themself;
  * after recording historical training completions the expiry engine (`training.expiry_scan`) is run once so
    record statuses (expiring / expired / overdue) are current, as the nightly job would do.
Idempotent: every step checks `ctx.ids` / current state first.
"""
from __future__ import annotations

ORDER = 60

CYCLE_KEY = "cyc_fy2627"
SCALE = {"min": 1, "max": 5, "labels": [{"value": i + 1, "label": lb} for i, lb in enumerate(
    ["Unsatisfactory", "Needs improvement", "Meets expectations", "Exceeds expectations", "Outstanding"])]}
CRITERIA = [
    {"code": "c_clin", "name": "Clinical / technical competence", "weight": 30, "kind": "competency",
     "description": "Safe, evidence-based practice for the role"},
    {"code": "c_care", "name": "Patient care & safety", "weight": 25, "kind": "competency",
     "description": "Patient experience, safety incidents, protocols"},
    {"code": "c_goals", "name": "Goal / KPI achievement", "weight": 25, "kind": "goals",
     "description": "Weighted roll-up of agreed goals"},
    {"code": "c_team", "name": "Teamwork & communication", "weight": 10, "kind": "competency"},
    {"code": "c_att", "name": "Attendance & punctuality", "weight": 10, "kind": "competency"},
]
PHASES = {"goal_setting": {"start": "2026-04-01", "end": "2026-05-15"},
          "self_assessment": {"start": "2026-10-21", "end": "2026-11-15"},
          "manager_review": {"start": "2026-11-15", "end": "2026-12-10"},
          "feedback": {"start": "2026-11-15", "end": "2026-12-20"},
          "calibration": {"start": "2026-12-20", "end": "2027-01-10"},
          "signoff": {"start": "2027-01-10", "end": "2027-01-25"}}

DEPT_GOALS = [  # key, title, target, weight, kpi
    ("gl_icu_1", "Reduce CLABSI rate", "< 1.0 per 1,000 line days", 40, None),
    ("gl_icu_2", "100% mandatory-training compliance", "No lapsed BLS/ACLS in ICU", 30, ("training_completion", 100)),
    ("gl_icu_3", "Improve patient & family satisfaction", "4.5 / 5", 30, None),
]


def icu_goals():
    return [
        {"title": "Zero central-line infections on assigned patients", "target": "0 CLABSI on assigned lines", "weight": 30,
         "aligned": "gl_icu_1"},
        {"title": "Complete all mandatory clinical training on time", "target": "BLS/ACLS/IC valid all year", "weight": 25,
         "aligned": "gl_icu_2", "kpi": {"source": "training_completion", "target_value": 100, "unit": "%"}},
        {"title": "Patient feedback score for shifts worked", "target": "4.5 / 5 average", "weight": 25, "aligned": "gl_icu_3"},
        {"title": "Punctuality - on-time shift starts", "target": "97% on-time", "weight": 20,
         "kpi": {"source": "attendance_pct", "target_value": 97, "unit": "%"}},
    ]


GENERIC_GOALS = [
    {"title": "Departmental quality indicators met", "target": "All monthly QIs green", "weight": 60},
    {"title": "Mandatory training compliance", "target": "No lapsed certificates", "weight": 40},
]
ICU_GOAL_EMPS = {"emp_008": [60, 80, 55, 90], "emp_011": [50, 40, 60, 85], "emp_015": [45, 30, 50, 70],
                 "emp_023": [70, 100, 65, 95]}

SELF_TXT = "Consistently covered extra shifts during the monsoon surge; completed the ventilator workshop."
MGR_TXT = "Reliable, calm under pressure. Needs to mentor juniors more actively."

# Columns: employee | manager login key | target stage | self scores | manager scores | calibration (rating & reason) | 360 reviewers.
# Score order: clinical, care, goals, team, attendance.
APPRAISALS = [
    ("emp_008", "head", "self_assessment", None, None, None, [("emp_011", False), ("emp_023", False)]),
    ("emp_011", "head", "manager_review", (4, 4, 3, 4, 5), None, None, [("emp_008", False)]),
    ("emp_023", "head", "feedback", (4, 5, 4, 4, 5), (4, 4, 4, 5, 5), None,
     [("emp_011", True), ("emp_029", True), ("emp_008", False)]),
    ("emp_015", "head", "self_assessment", None, None, None, []),
    ("emp_004", "hr", "manager_review", (5, 5, 4, 4, 5), None, None, []),
    ("emp_005", "head", "calibration", (4, 4, 4, 5, 4), (4, 5, 4, 4, 4), None, []),
    ("emp_017", "hr", "calibration", (4, 4, 3, 4, 4), (3, 4, 3, 3, 4), None, []),
    ("emp_003", "hr", "calibration", (5, 5, 5, 4, 4), (5, 5, 4, 4, 5), None, []),
    ("emp_029", "hr", "signoff", (4, 4, 4, 4, 4), (4, 4, 3, 4, 4), ("3.8", "Aligned with OT nursing peers after calibration panel."), []),
    ("emp_012", "hr", "acknowledgement", (4, 4, 4, 4, 4), (4, 4, 4, 4, 4), ("4.0", None), []),
    ("emp_013", "hr", "completed", (5, 4, 5, 4, 5), (5, 4, 4, 5, 5), ("4.5", "Upheld - NABL audit lead."), []),
    ("emp_009", "doctor", "manager_review", (4, 4, 4, 3, 4), None, None, []),
    ("emp_027", "tech", "manager_review", (3, 4, 3, 4, 4), None, None, []),
]
STAGE_ORDER = ["self_assessment", "manager_review", "feedback", "calibration", "signoff", "acknowledgement", "completed"]

TRAININGS = [  # key, code, name, ui type, provider, roles, validity, description
    ("trn_bls", "BLS", "Basic Life Support (BLS)", "clinical_mandatory", "AHA-certified training centre",
     ["doctor", "nurse", "technician"], 24, "Adult & paediatric CPR, AED, choking."),
    ("trn_acls", "ACLS", "Advanced Cardiac Life Support (ACLS)", "clinical_mandatory", "AHA-certified training centre",
     ["doctor", "nurse"], 24, "Required for doctors and ICU/ER nurses."),
    ("trn_ic", "IC", "Infection Prevention & Control", "clinical_mandatory", "Hospital Infection Control Committee",
     ["doctor", "nurse", "technician"], 12, "Hand hygiene, PPE, BMW segregation, bundle care."),
    ("trn_fire", "FIRE", "Fire Safety & Evacuation", "mandatory", "Facilities & Safety", ["all"], 12,
     "Fire drill, RACE/PASS, evacuation routes."),
    ("trn_vent", "VENT", "Ventilator Management Workshop", "professional", "Dept. of Critical Care", [], None, None),
    ("trn_comm", "COMM", "Compassionate Communication with Families", "soft_skill", "L&D", [], None, None),
]
# key, employee, training, completed_on (None = assigned), due, verified
RECORDS = [
    ("tr_01", "emp_008", "trn_bls", "2025-01-10", None, True),      # expires 10 Jan 2027 -> 60-day band
    ("tr_02", "emp_008", "trn_ic", "2026-03-05", None, True),
    ("tr_03", "emp_011", "trn_bls", "2024-11-20", None, True),      # expired -> blocks rostering
    ("tr_04", "emp_011", "trn_acls", "2025-06-14", None, True),
    ("tr_05", "emp_009", "trn_acls", "2024-12-15", None, True),     # expires 15 Dec 2026 -> 30-day band
    ("tr_06", "emp_003", "trn_acls", "2025-02-20", None, True),     # 90-day band
    ("tr_07", "emp_003", "trn_bls", "2025-08-02", None, True),
    ("tr_08", "emp_015", "trn_ic", None, "2026-11-15", False),      # assigned, overdue
    ("tr_09", "emp_015", "trn_bls", "2025-09-01", None, True),
    ("tr_10", "emp_025", "trn_bls", None, "2026-12-20", False),
    ("tr_11", "emp_025", "trn_ic", "2026-07-08", None, True),
    ("tr_12", "emp_021", "trn_fire", "2025-12-05", None, True),     # 4 days left
    ("tr_13", "emp_023", "trn_bls", "2026-02-11", None, True),
    ("tr_14", "emp_023", "trn_acls", "2026-02-12", None, True),
    ("tr_15", "emp_004", "trn_acls", "2024-10-30", None, True),     # expired
    ("tr_16", "emp_005", "trn_bls", "2025-05-19", None, True),
    ("tr_17", "emp_017", "trn_ic", "2025-11-10", None, True),       # expired IC
    ("tr_18", "emp_029", "trn_bls", "2025-03-03", None, True),
    ("tr_19", "emp_012", "trn_ic", "2026-01-15", None, True),
    ("tr_20", "emp_013", "trn_bls", "2025-12-22", None, True),
    ("tr_21", "emp_014", "trn_fire", "2026-01-20", None, True),
    ("tr_23", "emp_008", "trn_vent", "2026-08-18", None, True),
    ("tr_24", "emp_024", "trn_acls", "2026-11-28", None, False),    # completed, awaiting verification
    ("tr_25", "emp_021", "trn_bls", None, "2027-01-15", False),
]


async def _as_employee(ctx, emp_key: str) -> dict:
    """Auth headers for an employee's own login (demo username when there is one, else a minted token)."""
    demo = {"emp_001": "hr", "emp_010": "hrexec", "emp_006": "payroll", "emp_004": "head", "emp_003": "doctor",
            "emp_008": "nurse", "emp_013": "tech", "emp_014": "staff"}
    if emp_key in demo:
        return await ctx.login_as(demo[emp_key])
    from app.core.security import create_access_token
    user = await ctx.db.users.find_one({"employee_id": ctx.id(emp_key)})
    if user.get("must_change_password"):
        # Freshly provisioned login (random password nobody knows): clear the first-login flag so the API accepts
        # the minted token. The account still cannot be used interactively without a password reset.
        await ctx.db.users.update_one({"_id": user["_id"]}, {"$set": {"must_change_password": False}})
    token, _ = create_access_token(user["_id"], extra={"tv": user.get("token_version", 0)})
    return {"Authorization": f"Bearer {token}"}


async def _headers(ctx, who: str) -> dict:
    return await _as_employee(ctx, who) if who.startswith("emp_") else await ctx.login_as(who)


def _scores(t) -> list[dict]:
    return [{"code": c["code"], "score": s} for c, s in zip(CRITERIA, t, strict=False)]


async def _cycle(ctx) -> str:
    cid = ctx.ids.get(CYCLE_KEY)
    if cid and await ctx.db.appraisal_cycles.find_one({"_id": cid}, {"_id": 1}):
        return cid
    hit = await ctx.db.appraisal_cycles.find_one({"name": "Annual Appraisal FY 2026-27"})
    if not hit:
        hit = ctx.ok(await ctx.client.post("/perf/cycles", json={
            "name": "Annual Appraisal FY 2026-27", "type": "annual", "period": {"start": "2026-04-01", "end": "2027-03-31"},
            "rating_scale": SCALE, "criteria": CRITERIA, "phases": PHASES,
            "participants": {"facility_ids": [ctx.id("fac_main")], "lifecycle_states": ["probation", "confirmed"]},
            "feedback": {"enabled": True, "anonymous_default": True}}), 201)
        hit["_id"] = hit["id"]
        ctx.log("cycle FY 2026-27 created")
    await ctx.remember(CYCLE_KEY, hit["_id"], kind="appraisal_cycle")
    return hit["_id"]


async def _goals(ctx, cid: str) -> None:
    for key, title, target, weight, kpi in DEPT_GOALS:
        if ctx.ids.get(key) and await ctx.db.goals.find_one({"_id": ctx.ids[key]}, {"_id": 1}):
            continue
        body = {"cycle_id": cid, "department_id": ctx.id("dep_icu"), "title": title, "target": target, "weight": weight,
                "due_date": "2027-03-31"}
        if kpi:
            body["kpi"] = {"source": kpi[0], "target_value": kpi[1], "unit": "%"}
        g = ctx.ok(await ctx.client.post("/perf/goals", json=body), 201)
        await ctx.remember(key, g["id"], kind="goal")
    head = await ctx.login_as("head")
    hr = await ctx.login_as("hr")
    need = set(ICU_GOAL_EMPS) | {a[0] for a in APPRAISALS if a[2] != "self_assessment"}
    for emp in sorted(need):
        eid = ctx.id(emp)
        if await ctx.db.goals.count_documents({"cycle_id": cid, "employee_id": eid, "status": {"$ne": "withdrawn"}}):
            continue
        if emp in ICU_GOAL_EMPS:
            goals = [{"title": g["title"], "target": g["target"], "weight": g["weight"], "due_date": "2027-03-31",
                      "aligned_to": ctx.id(g["aligned"]) if g.get("aligned") else None, **({"kpi": g["kpi"]} if g.get("kpi") else {})}
                     for g in icu_goals()]
            actor = hr if emp == "emp_004" else head
        else:
            goals = [{**g, "due_date": "2027-03-31"} for g in GENERIC_GOALS]
            actor = ctx.admin if emp == "emp_001" else hr
        saved = ctx.ok(await ctx.client.post("/perf/goals/bulk", headers=actor, json={"cycle_id": cid, "employee_id": eid, "goals": goals}))
        for g, prog in zip(saved, ICU_GOAL_EMPS.get(emp, []), strict=False):
            ctx.ok(await ctx.client.post(f"/perf/goals/{g['id']}/checkins", headers=actor, json={"progress": prog, "comment": "Mid-year check-in"}), 201)
    ctx.log("goals: 3 ICU department goals + individual goal sets")


async def _stage(ctx, aid: str) -> str:
    return (await ctx.db.appraisals.find_one({"_id": aid}, {"stage": 1}))["stage"]


async def _appraisals(ctx, cid: str) -> None:
    cyc = await ctx.db.appraisal_cycles.find_one({"_id": cid})
    if cyc["status"] == "draft":
        r = ctx.ok(await ctx.client.post(f"/perf/cycles/{cid}/start"))
        ctx.log(f"cycle launched: {r['appraisals_created']} appraisals")
    hr = await ctx.login_as("hr")
    for emp, mgr, target, self_s, mgr_s, cal, reviewers in APPRAISALS:
        eid = ctx.id(emp)
        a = await ctx.db.appraisals.find_one({"cycle_id": cid, "employee_id": eid})
        if not a:
            continue
        aid = a["_id"]
        await ctx.remember(f"apr_{emp[4:]}", aid, kind="appraisal")
        mgr_h = await _headers(ctx, mgr)
        if reviewers:
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/feedback-requests", headers=mgr_h,
                                         json={"reviewers": [{"employee_id": ctx.id(r), "relationship": "peer"} for r, _ in reviewers]}))
        tgt = STAGE_ORDER.index(target)
        if tgt >= 1 and await _stage(ctx, aid) == "self_assessment":
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/self", headers=await _as_employee(ctx, emp),
                                         json={"criteria_scores": _scores(self_s), "comments": SELF_TXT}))
        if tgt >= 2 and await _stage(ctx, aid) == "manager_review":
            goals = await ctx.db.goals.find({"cycle_id": cid, "employee_id": eid, "status": {"$ne": "withdrawn"}}).to_list(None)
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/review", headers=mgr_h, json={
                "criteria_scores": [s for s in _scores(mgr_s) if s["code"] != "c_goals"],
                "goal_scores": [{"goal_id": g["_id"], "score": mgr_s[2]} for g in goals], "comments": MGR_TXT}))
        for rid, done in reviewers:
            if done and await _stage(ctx, aid) == "feedback":
                req = next((r for r in (await ctx.db.appraisals.find_one({"_id": aid}))["feedback_requests"]
                            if r["reviewer_id"] == ctx.id(rid)), None)
                if req and req["status"] == "requested":
                    ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/feedback", headers=await _as_employee(ctx, rid), json={
                        "scores": [{"code": "c_clin", "score": 4}, {"code": "c_care", "score": 5}, {"code": "c_team", "score": 4}],
                        "comments": "Always first to help during codes. Could document handovers in more detail."}), 201)
        if tgt >= 3 and await _stage(ctx, aid) == "feedback":
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/feedback/close", headers=mgr_h))
        if tgt >= 4 and await _stage(ctx, aid) == "calibration":
            body = {"adjusted_rating": cal[0], "reason": cal[1]} if cal and cal[1] else {}
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/calibrate", headers=hr, json=body))
        if tgt >= 5 and await _stage(ctx, aid) == "signoff":
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/signoff", headers=mgr_h, json={"comment": "Discussed in 1:1."}))
        if tgt >= 6 and await _stage(ctx, aid) == "acknowledgement":
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/acknowledge", headers=await _as_employee(ctx, emp),
                                         json={"comment": "Thank you - agree with the development plan."}))
        if emp == "emp_013" and await _stage(ctx, aid) == "completed":
            ctx.ok(await ctx.client.post(f"/perf/appraisals/{aid}/outcome", headers=hr, json={
                "type": "increment", "effective_date": "2027-04-01", "basis": "Rating band 'Outstanding' - increment band A (policy matrix)",
                "notes": "Payroll to compute revised CTC."}), 201)
    counts = {}
    async for a in ctx.db.appraisals.find({"cycle_id": cid}, {"stage": 1}):
        counts[a["stage"]] = counts.get(a["stage"], 0) + 1
    ctx.log(f"appraisals by stage: {counts}")


async def _probation(ctx) -> None:
    for emp in ("emp_015", "emp_025"):
        eid = ctx.id(emp)
        emp_doc = await ctx.db.employees.find_one({"_id": eid})
        if emp_doc.get("lifecycle_state") != "probation":
            continue
        existing = await ctx.db.probation_reviews.find_one({"employee_id": eid, "probation_end": emp_doc["employment"]["probation_end"]})
        if not existing:
            existing = ctx.ok(await ctx.client.post("/perf/probation", json={"employee_id": eid}), 201)
            existing["_id"] = existing["id"]
        await ctx.remember(f"prb_{emp[4:]}", existing["_id"], kind="probation_review")
        if emp == "emp_015" and existing.get("status") == "pending":
            ctx.ok(await ctx.client.post(f"/perf/probation/{existing['_id']}/recommend", headers=await ctx.login_as("head"), json={
                "recommendation": "extend", "comments": "Complete ICU competency sign-off and IC refresher first.",
                "extend_months": 3}))
    ctx.log("probation reviews: emp_015 (extension recommended), emp_025 (pending)")


async def _training(ctx) -> None:
    for key, code, name, ttype, provider, roles, validity, desc in TRAININGS:
        if ctx.ids.get(key) and await ctx.db.trainings.find_one({"_id": ctx.ids[key]}, {"_id": 1}):
            continue
        hit = await ctx.db.trainings.find_one({"code": code})
        if not hit:
            hit = ctx.ok(await ctx.client.post("/perf/trainings", json={
                "code": code, "name": name, "type": ttype, "mandatory": ttype in ("clinical_mandatory", "mandatory"),
                "blocking": ttype == "clinical_mandatory", "is_certification": bool(validity), "validity_months": validity,
                "mandatory_for_roles": roles, "provider": provider, "description": desc}), 201)
            hit["_id"] = hit["id"]
        await ctx.remember(key, hit["_id"], kind="training", code=code)
    hr = await ctx.login_as("hr")
    pdf = b"%PDF-1.4\n% demo certificate\n"
    for key, emp, trn, done, due, verified in RECORDS:
        if ctx.ids.get(key) and await ctx.db.training_records.find_one({"_id": ctx.ids[key]}, {"_id": 1}):
            continue
        eid, tid = ctx.id(emp), ctx.id(trn)
        if done is None:
            recs = ctx.ok(await ctx.client.post("/perf/training-records/assign", json={
                "training_id": tid, "employee_ids": [eid], "due_date": due}), 201)
            rec = recs[0] if recs else await ctx.db.training_records.find_one({"employee_id": eid, "training_id": tid,
                                                                             "superseded": {"$ne": True}})
            rid = rec["id"] if "id" in rec else rec["_id"]
        else:
            code = next(t[1] for t in TRAININGS if t[0] == trn)
            rec = ctx.ok(await ctx.client.post("/perf/training-records", data={
                "employee_id": eid, "training_id": tid, "completed_on": done, "provider": "AHA-certified training centre"},
                files={"file": (f"{code}-certificate.pdf", pdf, "application/pdf")}), 201)
            rid = rec["id"]
            if verified:
                ctx.ok(await ctx.client.post(f"/perf/training-records/{rid}/verify", headers=hr, json={"decision": "verified"}))
        await ctx.remember(key, rid, kind="training_record")
    from app.modules.performance import training
    stats = await training.expiry_scan()
    ctx.log(f"training: {len(TRAININGS)} courses, {len(RECORDS)} records (expiry scan: {stats})")


async def seed_demo(ctx) -> None:
    cid = await _cycle(ctx)
    await _goals(ctx, cid)
    await _appraisals(ctx, cid)
    await _probation(ctx)
    await _training(ctx)
