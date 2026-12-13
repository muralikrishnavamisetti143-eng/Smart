"""Performance Management (M9): cycles, goals, ordered appraisal workflow, 360 anonymity, calibration,
sign-off, outcomes, probation via Core HR, training -> credentials + expiry, locked cycle."""
import asyncio
from decimal import Decimal

from app.core.database import db
from app.core.utils import new_id
from app.shared.events import publish
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
PDF = ("cert.pdf", b"%PDF-1.4 test certificate", "application/pdf")
CRITERIA = [{"code": "clinical", "name": "Clinical skills", "weight": 40},
            {"code": "behaviour", "name": "Behaviour", "weight": 20},
            {"code": "goals", "name": "Goals", "weight": 40, "kind": "goals"}]


def code(r):
    return r.json()["error"]["code"]


async def grant_role(employee_id: str, role_code: str) -> None:
    user = await db.users.find_one({"employee_id": employee_id})
    role = await db.roles.find_one({"code": role_code})
    await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"], "assigned_by": None, "scope": {}})


async def my_appraisal(client, h) -> dict:
    rows = await ok(await client.get("/perf/appraisals/me", headers=h))
    return next(r for r in rows if r["cycle_id"] == S["cycle"]["id"])


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["e"] = [await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name=f"Perf{i}") for i in range(4)]
    S["hr"] = await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name="PerfHR")
    await grant_role(S["hr"]["id"], "hr_manager")
    S["H"] = await login_as(client, S["head"]["_id"])
    S["h"] = [await login_as(client, e["id"]) for e in S["e"]]
    S["hrh"] = await login_as(client, S["hr"]["id"])


async def test_cycle_config(client, admin):
    body = {"name": "Annual 2026", "type": "annual", "period": {"start": "2026-01-01", "end": "2026-12-31"},
            "rating_scale": {"min": 1, "max": 5, "labels": [{"value": v, "label": f"L{v}"} for v in range(1, 6)]},
            "criteria": [{**CRITERIA[0], "weight": 60}, {**CRITERIA[1], "weight": 30}],
            "phases": {"self_assessment": {"start": "2026-11-01", "end": "2026-12-15"}},
            "participants": {"department_ids": [S["org"]["icu"]["id"]]}}
    r = await client.post("/perf/cycles", headers=admin, json=body)
    assert r.status_code == 422 and code(r) == "WEIGHTS_NOT_100"
    r = await client.post("/perf/cycles", headers=S["h"][0], json={**body, "criteria": CRITERIA})
    assert r.status_code == 403
    cyc = await ok(await client.post("/perf/cycles", headers=admin, json={**body, "criteria": CRITERIA}), 201)
    assert cyc["status"] == "draft" and cyc["config_version"] == 1
    started = await ok(await client.post(f"/perf/cycles/{cyc['id']}/start", headers=admin))
    assert started["status"] == "open" and started["appraisals_created"] >= 6
    S["cycle"] = started
    r = await client.patch(f"/perf/cycles/{cyc['id']}", headers=admin, json={"criteria": CRITERIA})
    assert code(r) == "CYCLE_IN_PROGRESS"


async def test_goals_and_weights(client, admin):
    cid, e = S["cycle"]["id"], S["e"]
    bad = {"cycle_id": cid, "employee_id": e[0]["id"], "goals": [{"title": "A", "weight": 60}, {"title": "B", "weight": 30}]}
    r = await client.post("/perf/goals/bulk", headers=S["H"], json=bad)
    assert r.status_code == 422 and code(r) == "WEIGHTS_NOT_100"
    goals = await ok(await client.post("/perf/goals/bulk", headers=S["H"], json={
        "cycle_id": cid, "employee_id": e[0]["id"],
        "goals": [{"title": "Patient safety audits", "weight": 60},
                  {"title": "Attendance", "weight": 40, "kpi": {"source": "attendance_pct", "target_value": 95}}]}))
    assert len(goals) == 2 and all(g["status"] == "agreed" for g in goals)
    S["g0"] = goals
    # employee proposes their own goal; set does not total 100 -> cannot be agreed
    prop = await ok(await client.post("/perf/goals", headers=S["h"][1], json={"cycle_id": cid, "employee_id": e[1]["id"],
                                                                            "title": "Learn ECMO", "weight": 50}), 201)
    assert prop["status"] == "proposed"
    r = await client.post("/perf/goals/finalize", headers=S["H"], json={"cycle_id": cid, "employee_id": e[1]["id"]})
    assert code(r) == "WEIGHTS_NOT_100"
    # employee cannot set goals for a colleague
    r = await client.post("/perf/goals", headers=S["h"][1], json={"cycle_id": cid, "employee_id": e[2]["id"], "title": "x", "weight": 10})
    assert r.status_code == 403
    # department goal cascading to an individual
    dg = await ok(await client.post("/perf/goals", headers=admin, json={"cycle_id": cid, "department_id": S["org"]["icu"]["id"],
                                                                       "title": "Cut CLABSI by 20%", "weight": 100}), 201)
    assert dg["scope"] == "department"
    cas = await ok(await client.post(f"/perf/goals/{dg['id']}/cascade", headers=S["H"], json={"employee_ids": [e[2]["id"]], "weight": 100}))
    assert len(cas) == 1 and cas[0]["aligned_to"] == dg["id"] and cas[0]["employee_id"] == e[2]["id"]
    fin = await ok(await client.post("/perf/goals/finalize", headers=S["H"], json={"cycle_id": cid, "employee_id": e[2]["id"]}))
    assert fin[0]["status"] == "agreed"
    # mid-cycle check-in by the employee
    chk = await ok(await client.post(f"/perf/goals/{goals[0]['id']}/checkins", headers=S["h"][0], json={"progress": 50, "comment": "Q3"}), 201)
    assert len(chk["checkins"]) == 1
    # automatic KPI: no attendance data -> flagged missing (manager rating fallback)
    await ok(await client.post("/perf/goals/refresh-kpis", headers=admin, params={"cycle_id": cid}))
    g = await db.goals.find_one({"_id": goals[1]["id"]})
    assert g["kpi"]["missing"] is True
    await ok(await client.post("/perf/goals/bulk", headers=S["H"], json={
        "cycle_id": cid, "employee_id": S["hr"]["id"], "goals": [{"title": "Policy rollout", "weight": 100}]}))


async def test_workflow_order_enforced(client, admin):
    e, H = S["e"], S["H"]
    appr = S["a0"] = await my_appraisal(client, S["h"][0])
    aid = appr["id"]
    review = {"criteria_scores": [{"code": "clinical", "score": 4}, {"code": "behaviour", "score": 3}],
              "goal_scores": [{"goal_id": S["g0"][0]["id"], "score": 4}, {"goal_id": S["g0"][1]["id"], "score": 5}]}
    r = await client.post(f"/perf/appraisals/{aid}/review", headers=H, json=review)
    assert code(r) == "SELF_ASSESSMENT_REQUIRED"
    r = await client.post(f"/perf/appraisals/{aid}/calibrate", headers=admin, json={"adjusted_rating": 4, "reason": "x"})
    assert code(r) == "STAGE_OUT_OF_ORDER"
    await ok(await client.post(f"/perf/appraisals/{aid}/feedback-requests", headers=H, json={"reviewers": [
        {"employee_id": e[1]["id"], "relationship": "peer", "anonymous": True},
        {"employee_id": e[2]["id"], "relationship": "peer", "anonymous": False}]}))
    r = await client.post(f"/perf/appraisals/{aid}/feedback", headers=S["h"][1], json={"comments": "early"})
    assert code(r) == "STAGE_OUT_OF_ORDER"
    r = await client.post(f"/perf/appraisals/{aid}/self", headers=S["h"][1], json={"comments": "not mine"})
    assert r.status_code == 403
    await ok(await client.post(f"/perf/appraisals/{aid}/self", headers=S["h"][0], json={
        "criteria_scores": [{"code": "clinical", "score": 5}], "comments": "Good year"}))
    r = await client.post(f"/perf/appraisals/{aid}/self", headers=S["h"][0], json={"comments": "again"})
    assert code(r) == "STAGE_OUT_OF_ORDER"
    r = await client.post(f"/perf/appraisals/{aid}/review", headers=H, json={**review, "criteria_scores": [{"code": "clinical", "score": 7},
                                                                                                         {"code": "behaviour", "score": 3}]})
    assert code(r) == "RATING_OUT_OF_SCALE"
    res = await ok(await client.post(f"/perf/appraisals/{aid}/review", headers=H, json=review))
    # 0.4*4 + 0.2*3 + 0.4*(0.6*4 + 0.4*5) = 3.96
    assert res["stage"] == "feedback" and Decimal(str(res["computed_score"])) == Decimal("3.96")
    r = await client.post(f"/perf/appraisals/{aid}/feedback", headers=S["h"][3], json={"comments": "uninvited"})
    assert r.status_code == 403 and code(r) == "NOT_ASSIGNED_REVIEWER"
    fb1 = await ok(await client.post(f"/perf/appraisals/{aid}/feedback", headers=S["h"][1], json={
        "scores": [{"code": "behaviour", "score": 4}], "comments": "Supportive"}), 201)
    await ok(await client.post(f"/perf/appraisals/{aid}/feedback", headers=S["h"][2], json={
        "scores": [{"code": "behaviour", "score": 2}], "comments": "Late handovers"}), 201)
    S["fb_anon"] = fb1["id"]
    mine = await ok(await client.get(f"/perf/appraisals/{aid}", headers=S["h"][0]))
    assert "feedback_requests" not in mine and mine["manager_review"] is None and mine["computed_score"] is None


async def test_anonymous_360_reveal_restricted(client, admin):
    aid, fid = S["a0"]["id"], S["fb_anon"]
    raw = await ok(await client.get(f"/perf/appraisals/{aid}/feedback", headers=admin))
    assert raw["mode"] == "raw" and len(raw["items"]) == 2
    anon = next(i for i in raw["items"] if i["id"] == fid)
    named = next(i for i in raw["items"] if i["id"] != fid)
    assert anon["reviewer_id"] is None and anon["reviewer_user_id"] is None
    assert named["reviewer_id"] == S["e"][2]["id"]
    cons = await ok(await client.get(f"/perf/appraisals/{aid}/feedback", headers=S["H"]))
    assert cons["mode"] == "consolidated" and "items" not in cons and cons["summary"]["responses"] == 2
    assert (await client.get(f"/perf/appraisals/{aid}/feedback", headers=S["h"][0])).status_code == 403
    r = await client.get(f"/perf/feedback/{fid}/reviewer", headers=S["H"], params={"reason": "curious"})
    assert r.status_code == 403
    assert await db.audit_logs.find_one({"action": "perf.feedback.reveal_denied", "entity_id": fid})
    rev = await ok(await client.get(f"/perf/feedback/{fid}/reviewer", headers=admin, params={"reason": "grievance investigation"}))
    assert rev["reviewer_id"] == S["e"][1]["id"]
    assert await db.audit_logs.find_one({"action": "perf.feedback.reveal", "entity_id": fid})


async def test_ui_read_models(client, admin):
    """Web UI read models: people picker, my goals, my 360 requests, calibration grid, dashboard, detail permissions."""
    aid, H, cid = S["a0"]["id"], S["H"], S["cycle"]["id"]
    ids = {e["id"] for e in S["e"]}
    people = await ok(await client.get("/perf/people", headers=H))
    assert ids <= {p["id"] for p in people} and S["head"]["_id"] not in {p["id"] for p in people}
    assert all(p["name"] and "department_id" in p for p in people)
    assert await ok(await client.get("/perf/people", headers=S["h"][0])) == []  # self scope, no reports
    q = await ok(await client.get("/perf/people", headers=H, params={"q": "Perf1"}))
    assert [p["id"] for p in q] == [S["e"][1]["id"]]

    mine = await ok(await client.get("/perf/goals/me", headers=S["h"][2], params={"cycle_id": cid}))
    assert {g["scope"] for g in mine} == {"department", "individual"}
    assert any(g["aligned_to_title"] == "Cut CLABSI by 20%" for g in mine)
    assert all(g["employee_id"] in (None, S["e"][2]["id"]) for g in mine)

    reqs = await ok(await client.get("/perf/feedback/requests", headers=S["h"][1]))
    assert len(reqs) == 1 and reqs[0]["appraisal_id"] == aid and reqs[0]["status"] == "submitted"
    assert reqs[0]["subject"]["id"] == S["e"][0]["id"] and [c["code"] for c in reqs[0]["criteria"]] == ["clinical", "behaviour"]
    assert await ok(await client.get("/perf/feedback/requests", headers=S["h"][3])) == []

    cal = await ok(await client.get("/perf/calibration", headers=admin, params={"cycle_id": cid}))
    row = next(r for r in cal["rows"] if r["appraisal_id"] == aid)
    assert Decimal(str(row["manager_rating"])) == Decimal("3.96") and row["employee"]["name"]
    assert [d["rating"] for d in cal["distribution"]] == ["1", "2", "3", "4", "5"]
    assert next(d for d in cal["distribution"] if d["rating"] == "4")["count"] >= 1 and cal["by_department"]
    assert (await client.get("/perf/calibration", headers=S["h"][0])).status_code == 403

    dash = await ok(await client.get("/perf/dashboard", headers=H))
    assert dash["active_cycle"]["id"] == cid and dash["active_cycle"]["stats"]["total"] >= 5
    assert any(s["stage"] == "feedback" and s["count"] >= 1 for s in dash["stage_counts"])
    me = await ok(await client.get("/perf/dashboard", headers=S["h"][3]))
    assert me["stage_counts"] == [] and any(a["label"] == "My self-assessment due" for a in me["my_actions"])

    cycles = await ok(await client.get("/perf/cycles", headers=admin))
    cy = next(c for c in cycles["items"] if c["id"] == cid)
    assert cy["stats"]["total"] >= 6 and cy["stats"]["by_stage"].get("feedback", 0) >= 1

    d = await ok(await client.get(f"/perf/appraisals/{aid}", headers=H))
    assert d["employee"]["id"] == S["e"][0]["id"] and d["manager"]["id"] == S["head"]["_id"] and d["cycle_name"] == "Annual 2026"
    assert d["permissions"]["close_feedback"] is True and d["permissions"]["calibrate"] is False
    assert d["permissions"]["reasons"]["calibrate"] == "Calibration is done by HR"
    assert all(h["by_name"] for h in d["history"]) and d["manager_review"]["by_name"]
    own = await ok(await client.get(f"/perf/appraisals/{aid}", headers=S["h"][0]))
    assert own["permissions"]["review"] is False and own["permissions"]["reasons"]["review"] == "You cannot review your own appraisal"
    team = await ok(await client.get("/perf/appraisals/team", headers=H, params={"q": "Perf0", "cycle_id": cid}))
    assert [i["employee_id"] for i in team["items"]] == [S["e"][0]["id"]]
    raw = await ok(await client.get(f"/perf/appraisals/{aid}/feedback", headers=admin))
    assert any(i["reviewer"] and i["reviewer"]["id"] == S["e"][2]["id"] for i in raw["items"])
    assert all(i["reviewer"] is None for i in raw["items"] if i["anonymous"])


async def test_calibration_signoff_outcomes(client, admin):
    aid, H, e0 = S["a0"]["id"], S["H"], S["e"][0]["id"]
    await ok(await client.post(f"/perf/appraisals/{aid}/feedback/close", headers=H))
    grid = await ok(await client.get(f"/perf/cycles/{S['cycle']['id']}/calibration", headers=admin))
    assert grid["distribution"]["4"] >= 1 and grid["awaiting_calibration"] >= 1
    assert (await client.post(f"/perf/appraisals/{aid}/calibrate", headers=H, json={"adjusted_rating": 4})).status_code == 403
    r = await client.post(f"/perf/appraisals/{aid}/calibrate", headers=admin, json={"adjusted_rating": "4.2"})
    assert code(r) == "REASON_REQUIRED"
    cal = await ok(await client.post(f"/perf/appraisals/{aid}/calibrate", headers=admin,
                                     json={"adjusted_rating": "4.2", "reason": "Peer group normalisation"}))
    assert cal["stage"] == "signoff" and Decimal(str(cal["calibration"]["original_rating"])) == Decimal("3.96")
    r = await client.post(f"/perf/appraisals/{aid}/acknowledge", headers=S["h"][0], json={})
    assert code(r) == "STAGE_OUT_OF_ORDER"
    signed = await ok(await client.post(f"/perf/appraisals/{aid}/signoff", headers=admin, json={"comment": "ok"}))
    assert signed["stage"] == "acknowledgement" and Decimal(str(signed["final_rating"])) == Decimal("4.2")
    assert signed["rating_label"] == "L4"
    assert await db.outbox.find_one({"event": "rating.finalized", "payload.appraisal_id": aid})
    done = await ok(await client.post(f"/perf/appraisals/{aid}/acknowledge", headers=S["h"][0], json={"comment": "thanks"}))
    assert done["stage"] == "completed" and "calibration" not in done and done["final_rating"] is not None
    # increment basis to Payroll (idempotent)
    inc = await ok(await client.post(f"/perf/appraisals/{aid}/outcome", headers=admin, json={"type": "increment"}), 201)
    assert Decimal(str(inc["increment_pct"])) == Decimal("8.00")
    again = await ok(await client.post(f"/perf/appraisals/{aid}/outcome", headers=admin, json={"type": "increment"}), 201)
    assert again["id"] == inc["id"]
    evts = await db.outbox.find({"event": "outcome.increment", "payload.employee_id": e0}).to_list(None)
    assert len(evts) == 1 and evts[0]["payload"]["cycle_id"] == S["cycle"]["id"] and evts[0]["payload"]["increment_pct"] == Decimal("8.00")
    # promotion recommendation applied by HR through Core HR lifecycle 'promote'
    promo = await ok(await client.post(f"/perf/appraisals/{aid}/outcome", headers=admin, json={
        "type": "promotion", "designation_id": S["org"]["head"]["id"]}), 201)
    assert promo["handoff_status"] == "recommended"
    assert await db.outbox.find_one({"event": "outcome.promotion", "payload.employee_id": e0})
    applied = await ok(await client.post(f"/perf/outcomes/{promo['id']}/apply", headers=admin))
    assert applied["handoff_status"] == "applied"
    emp = await db.employees.find_one({"_id": e0})
    assert emp["employment"]["designation_id"] == S["org"]["head"]["id"]
    # PIP outcome + appeal
    pip = await ok(await client.post(f"/perf/appraisals/{aid}/outcome", headers=admin, json={
        "type": "pip", "objectives": ["Handover discipline"], "review_date": "2027-03-01"}), 201)
    assert pip["pip"]["status"] == "active"
    await ok(await client.post(f"/perf/appraisals/{aid}/appeal", headers=S["h"][0], json={"reason": "Calibration too harsh"}))
    res = await ok(await client.post(f"/perf/appraisals/{aid}/appeal/resolve", headers=admin, json={
        "outcome": "revised", "revised_rating": "4.4", "note": "Evidence of audits accepted"}))
    assert Decimal(str(res["appeal"]["original_rating"])) == Decimal("4.2") and Decimal(str(res["final_rating"])) == Decimal("4.4")
    # "no change" outcome (no hand-off) and the decorated outcome / PIP lists used by the UI
    none = await ok(await client.post(f"/perf/appraisals/{aid}/outcome", headers=admin, json={
        "type": "none", "basis": "Rating band L4 - no change this cycle"}), 201)
    assert none["handoff_status"] == "not_applicable" and none["basis_text"].startswith("Rating band")
    assert not await db.outbox.find_one({"event": "outcome.none"})
    lst = await ok(await client.get("/perf/outcomes", headers=admin, params={"employee_id": e0}))
    pr = next(o for o in lst if o["id"] == promo["id"])
    assert pr["employee"]["id"] == e0 and pr["cycle_name"] == "Annual 2026" and pr["designation_name"] and pr["created_by_name"]
    pips = await ok(await client.get("/perf/pips", headers=admin, params={"employee_id": e0}))
    assert pips[0]["employee"]["id"] == e0 and pips[0]["cycle_name"] == "Annual 2026"
    detail = await ok(await client.get(f"/perf/appraisals/{aid}", headers=admin))
    assert detail["outcome_id"] and detail["permissions"]["outcome"] is False
    assert detail["permissions"]["reasons"]["outcome"] == "Outcome already recorded"
    rv = await ok(await client.post(f"/perf/pips/{pip['pip']['id']}/review", headers=admin, json={"outcome": "improved", "notes": "Met objectives"}))
    assert rv["status"] == "improved"


async def test_self_signoff_blocked(client, admin):
    hrh, H = S["hrh"], S["H"]
    appr = await my_appraisal(client, hrh)
    aid = appr["id"]
    await ok(await client.post(f"/perf/appraisals/{aid}/self", headers=hrh, json={"comments": "self"}))
    gid = (await db.goals.find_one({"employee_id": S["hr"]["id"], "cycle_id": S["cycle"]["id"], "status": "agreed"}))["_id"]
    await ok(await client.post(f"/perf/appraisals/{aid}/review", headers=H, json={
        "criteria_scores": [{"code": "clinical", "score": 3}, {"code": "behaviour", "score": 3}],
        "goal_scores": [{"goal_id": gid, "score": 3}]}))
    await ok(await client.post(f"/perf/appraisals/{aid}/feedback/close", headers=H))
    r = await client.post(f"/perf/appraisals/{aid}/calibrate", headers=hrh, json={})
    assert r.status_code == 403
    await ok(await client.post(f"/perf/appraisals/{aid}/calibrate", headers=admin, json={}))
    r = await client.post(f"/perf/appraisals/{aid}/signoff", headers=hrh, json={})
    assert r.status_code == 403 and code(r) == "SELF_SIGNOFF_FORBIDDEN"
    # HR can sign off a colleague's appraisal in scope
    other = await db.appraisals.find_one({"employee_id": S["e"][3]["id"], "cycle_id": S["cycle"]["id"]})
    assert other["stage"] == "self_assessment"
    signed = await ok(await client.post(f"/perf/appraisals/{aid}/signoff", headers=admin, json={}))
    assert Decimal(str(signed["final_rating"])) == Decimal("3.00")


async def test_probation_confirm_applies_core_hr(client, admin):
    e3 = S["e"][3]["id"]
    emp = await db.employees.find_one({"_id": e3})
    assert emp["lifecycle_state"] == "probation"
    end = emp["employment"]["probation_end"]
    await publish("probation.due", {"employee_id": e3, "probation_end": end})
    review = None
    for _ in range(40):
        review = await db.probation_reviews.find_one({"employee_id": e3, "probation_end": end})
        if review:
            break
        await asyncio.sleep(0.05)
    assert review and review["status"] == "pending"
    await publish("probation.due", {"employee_id": e3, "probation_end": end})  # idempotent consumer
    await asyncio.sleep(0.2)
    assert await db.probation_reviews.count_documents({"employee_id": e3}) == 1
    from app.modules.performance import probation
    await probation.escalate_overdue()  # probation end (2026-07-05) already passed
    lst = await ok(await client.get("/perf/probation", headers=admin, params={"overdue": True}))
    assert any(i["id"] == review["_id"] and i["flag"] == "PROBATION_OVERDUE" for i in lst["items"])
    assert await db.outbox.find_one({"event": "probation.overdue", "payload.review_id": review["_id"]})
    r = await client.post(f"/perf/probation/{review['_id']}/decide", headers=S["H"], json={"decision": "confirm", "reason": "Good"})
    assert r.status_code == 403  # managers recommend; HR decides
    await ok(await client.post(f"/perf/probation/{review['_id']}/recommend", headers=S["H"],
                               json={"recommendation": "confirm", "comments": "Ready"}))
    dec = await ok(await client.post(f"/perf/probation/{review['_id']}/decide", headers=admin,
                                     json={"decision": "confirm", "reason": "Meets expectations"}))
    assert dec["status"] == "confirmed" and dec["decided_late"] is True
    emp = await db.employees.find_one({"_id": e3})
    assert emp["lifecycle_state"] == "confirmed" and emp["employment"]["confirmation_date"] == end
    assert await db.employee_history.find_one({"employee_id": e3, "event_type": "confirm"})
    assert await db.outbox.find_one({"event": "probation.confirmed", "payload.employee_id": e3})
    r = await client.post(f"/perf/probation/{review['_id']}/decide", headers=admin, json={"decision": "confirm", "reason": "again"})
    assert code(r) == "ALREADY_DECIDED"
    # extension via Core HR extend_probation; next review scheduled
    e2 = S["e"][2]["id"]
    rv = await ok(await client.post("/perf/probation", headers=admin, json={"employee_id": e2}), 201)
    ext = await ok(await client.post(f"/perf/probation/{rv['id']}/decide", headers=admin,
                                     json={"decision": "extend", "reason": "Needs ICU competency", "new_end": "2027-03-01"}))
    assert ext["status"] == "extended" and ext["next_review_id"]
    emp2 = await db.employees.find_one({"_id": e2})
    assert emp2["lifecycle_state"] == "probation" and emp2["employment"]["probation_end"] == "2027-03-01"


async def test_training_credential_and_expiry(client, admin):
    e1, e2, e3 = (S["e"][i]["id"] for i in (1, 2, 3))
    r = await client.post("/perf/trainings", headers=S["h"][1], json={"code": "X", "name": "x", "validity_months": 12})
    assert r.status_code == 403
    bls = await ok(await client.post("/perf/trainings", headers=admin, json={
        "code": "BLS", "name": "Basic Life Support", "type": "clinical", "mandatory": True, "mandatory_for_roles": ["nurse"],
        "validity_months": 24, "blocking": True, "is_certification": True}), 201)
    recs = await ok(await client.post("/perf/training-records/assign", headers=S["H"], json={
        "training_id": bls["id"], "employee_ids": [e1, e3], "due_date": "2026-11-15"}), 201)
    assert len(recs) == 2 and await db.outbox.find_one({"event": "training.assigned", "payload.employee_id": e1})
    rec1 = next(r for r in recs if r["employee_id"] == e1)
    r = await client.post(f"/perf/training-records/{rec1['id']}/complete", headers=S["h"][1], data={"completed_on": "2024-12-20"})
    assert code(r) == "CERTIFICATE_REQUIRED"
    done = await ok(await client.post(f"/perf/training-records/{rec1['id']}/complete", headers=S["h"][1],
                                      data={"completed_on": "2024-12-20", "provider": "AHA"}, files={"file": PDF}))
    assert done["status"] == "completed" and done["expiry_date"] == "2026-12-20" and done["certificate_url"]
    cred = await db.employee_credentials.find_one({"_id": done["credential_id"]})
    assert cred["type"] == "training" and cred["verification_status"] == "pending" and cred["blocking"] is True
    assert cred["expiry_date"] == "2026-12-20" and cred["employee_id"] == e1
    # direct completion record for e2, already lapsed
    lapsed = await ok(await client.post("/perf/training-records", headers=admin, data={
        "employee_id": e2, "training_id": bls["id"], "completed_on": "2024-10-01"}, files={"file": PDF}), 201)
    assert lapsed["status"] == "expired" and lapsed["credential_id"]
    from app.modules.performance import training
    stats = await training.expiry_scan()
    assert stats["overdue"] >= 2  # e2 expired + e3 not completed by due date
    r1 = await db.training_records.find_one({"_id": rec1["id"]})
    assert r1["status"] == "expiring" and 30 in r1["alerts_sent"]
    assert await db.notification_deliveries.find_one({"dedupe_key": f"training-exp-{rec1['id']}-30"})
    ov = await db.outbox.find({"event": "training.overdue", "payload.employee_id": e2}).to_list(None)
    assert len(ov) == 1 and ov[0]["payload"]["credential_id"] == lapsed["credential_id"] and ov[0]["payload"]["training_id"] == bls["id"]
    assert await db.outbox.find_one({"event": "training.overdue", "payload.employee_id": e3, "payload.reason": "not_completed"})
    await training.expiry_scan()
    assert await db.outbox.count_documents({"event": "training.overdue", "payload.employee_id": e2}) == 1
    # verification by a different person also verifies the credential
    v = await ok(await client.post(f"/perf/training-records/{rec1['id']}/verify", headers=S["H"], json={"decision": "verified"}))
    assert v["verification_status"] == "verified"
    assert (await db.employee_credentials.find_one({"_id": done["credential_id"]}))["verification_status"] == "verified"
    # renewal for e2 supersedes the lapsed record and renews the credential
    renew = await ok(await client.post("/perf/training-records", headers=admin, data={
        "employee_id": e2, "training_id": bls["id"], "completed_on": "2026-11-20"}, files={"file": PDF}), 201)
    newcred = await db.employee_credentials.find_one({"_id": renew["credential_id"]})
    assert newcred["renews"] == lapsed["credential_id"]
    assert (await db.training_records.find_one({"_id": lapsed["id"]}))["superseded"] is True
    rep = await ok(await client.get("/perf/reports/overdue_training", headers=admin))
    assert rep["counts"]["overdue"] >= 1 and rep["counts"]["expiring"] >= 1
    # decorated lists for the UI: catalogue stats in scope, employee refs, evidence name, UI status
    cat = await ok(await client.get("/perf/trainings", headers=S["H"]))
    st = next(t for t in cat if t["id"] == bls["id"])["stats"]
    assert st["assigned"] >= 3 and st["expiring"] >= 1 and st["overdue"] >= 1
    rows = await ok(await client.get("/perf/training-records", headers=S["H"], params={"training_id": bls["id"]}))
    r1 = next(r for r in rows if r["id"] == rec1["id"])
    assert r1["employee"]["id"] == e1 and r1["evidence_name"] == "cert.pdf" and r1["ui_status"] == "expiring"
    assert r1["verified_by_name"] and r1["training_type"] == "clinical"
    # renewal from the employee's own record: an earlier date is refused, a later one opens a new record
    early = await client.post(f"/perf/training-records/{rec1['id']}/complete", headers=S["h"][1], data={"completed_on": "2024-12-01"}, files={"file": PDF})
    assert early.status_code == 422
    again = await ok(await client.post(f"/perf/training-records/{rec1['id']}/complete", headers=S["h"][1],
                                       data={"completed_on": "2026-11-25"}, files={"file": PDF}))
    assert again["id"] != rec1["id"]
    mine = await ok(await client.get("/perf/training-records/me", headers=S["h"][1]))
    assert [r["id"] for r in mine] == [again["id"]]


async def test_locked_cycle_immutable(client, admin):
    cid = S["cycle"]["id"]
    r = await client.post(f"/perf/cycles/{cid}/lock", headers=admin)
    assert code(r) == "INVALID_STATE"
    await ok(await client.post(f"/perf/cycles/{cid}/close", headers=admin))
    locked = await ok(await client.post(f"/perf/cycles/{cid}/lock", headers=admin))
    assert locked["status"] == "locked"
    r = await client.post("/perf/goals", headers=S["H"], json={"cycle_id": cid, "employee_id": S["e"][1]["id"], "title": "late", "weight": 10})
    assert r.status_code == 409 and code(r) == "CYCLE_LOCKED"
    r = await client.patch(f"/perf/cycles/{cid}", headers=admin, json={"name": "renamed"})
    assert code(r) == "CYCLE_LOCKED"
    r = await client.patch(f"/perf/goals/{S['g0'][0]['id']}", headers=S["H"], json={"title": "changed"})
    assert code(r) == "CYCLE_LOCKED"
    a1 = await my_appraisal(client, S["h"][1])
    r = await client.post(f"/perf/appraisals/{a1['id']}/self", headers=S["h"][1], json={"comments": "late"})
    assert code(r) == "CYCLE_LOCKED"
    r = await client.post(f"/perf/appraisals/{S['a0']['id']}/calibrate", headers=admin, json={"adjusted_rating": 5, "reason": "x"})
    assert code(r) == "CYCLE_LOCKED"
    adj = await ok(await client.post(f"/perf/appraisals/{S['a0']['id']}/adjustments", headers=admin,
                                     json={"new_final_rating": "4.5", "reason": "Arithmetic correction"}), 201)
    assert Decimal(str(adj["old_value"])) == Decimal("4.4")
    a = await db.appraisals.find_one({"_id": S["a0"]["id"]})
    assert a["final_rating"] == Decimal("4.40") and a["effective_rating"] == Decimal("4.50") and len(a["adjustments"]) == 1


async def test_reports_and_history(client, admin):
    cid = S["cycle"]["id"]
    dist = await ok(await client.get("/perf/reports/rating_distribution", headers=admin, params={"cycle_id": cid}))
    assert dist["total"] >= 2
    comp = await ok(await client.get("/perf/reports/completion_status", headers=admin, params={"cycle_id": cid}))
    assert comp["rows"] and comp["rows"][0]["total"] >= 6
    pipe = await ok(await client.get("/perf/reports/probation_pipeline", headers=admin))
    assert pipe["counts"].get("confirmed", 0) >= 1 and pipe["counts"].get("extended", 0) >= 1
    assert (await client.get("/perf/reports/nope", headers=admin)).status_code == 404
    hist = await ok(await client.get(f"/perf/employees/{S['e'][0]['id']}/history", headers=S["h"][0]))
    assert hist["appraisals"] and hist["outcomes"] and "calibration" not in hist["appraisals"][0]
    assert (await client.get(f"/perf/employees/{S['e'][0]['id']}/history", headers=S["h"][3])).status_code == 403
