"""Module 8 — Recruitment & Onboarding (+ 31.4 public job portal) end-to-end."""
import datetime as dt

from app.core import ratelimit
from app.core.config import settings
from app.core.database import db
from app.core.utils import new_id, today_local
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
FUTURE = (today_local() + dt.timedelta(days=30)).isoformat()
PDF = ("cv.pdf", b"%PDF-1.4 test resume", "application/pdf")


def _clear_portal_limits() -> None:
    for k in [k for k in ratelimit._hits if k.startswith("portal.")]:
        ratelimit._hits.pop(k, None)


async def _set_policy(key: str, value: dict | None) -> None:
    if value is None:
        await db.policies.delete_many({"key": key, "scope": "group"})
        return
    await db.policies.update_one({"key": key, "scope": "group"}, {"$set": {
        "key": key, "scope": "group", "scope_ref": None, "active": True, "effective_from": "2000-01-01",
        "value": value, "version": 1}}, upsert=True)


def _err(r) -> str:
    return r.json()["error"]["code"]


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    head = S["head"] = await head_of(client, admin, org)
    S["head_h"] = await login_as(client, head["_id"])
    hr = await make_active_employee(client, admin, org, manager_id=head["_id"], first_name="Hera")
    role = await db.roles.find_one({"code": "hr_executive"})
    user = await db.users.find_one({"employee_id": hr["id"]})
    await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"], "assigned_by": None, "scope": {}})
    S["hr"], S["hr_h"] = hr, await login_as(client, hr["id"])
    await ok(await client.post("/admin/templates/documents", headers=admin, json={
        "type": "offer_letter", "name": "Standard offer", "active": True,
        "body": "Dear {{candidate.name}}, we are pleased to offer you the post of {{job.title}} in {{department.name}} "
                "at {{offer.currency}} {{offer.ctc}} per annum, joining on {{offer.joining_date}}.",
        "merge_fields": ["candidate.name", "job.title", "department.name", "offer.currency", "offer.ctc", "offer.joining_date"]}), 201)


async def test_requisition_budget_and_workflow(client, admin):
    org, hh = S["org"], S["head_h"]
    req = await ok(await client.post("/requisitions", headers=hh, json={
        "title": "Staff Nurse - ICU", "department_id": org["icu"]["id"], "designation_id": org["nurse"]["id"],
        "grade_id": org["grade"]["id"], "headcount": 3, "employment_type": "permanent",
        "justification": "Bed expansion"}), 201)
    assert req["status"] == "draft" and req["clinical"] is True
    r = await client.post(f"/requisitions/{req['id']}/submit", headers=hh)
    assert r.status_code == 422 and _err(r) == "OVER_BUDGET"  # no sanctioned headcount configured
    await ok(await client.put("/recruitment/headcount-budgets", headers=admin, json={
        "department_id": org["icu"]["id"], "designation_id": org["nurse"]["id"], "sanctioned": 2}))
    r = await client.post(f"/requisitions/{req['id']}/submit", headers=hh)
    assert _err(r) == "OVER_BUDGET" and r.json()["error"]["details"]["available"] == 2
    await ok(await client.patch(f"/requisitions/{req['id']}", headers=hh, json={"headcount": 2}))
    sub = await ok(await client.post(f"/requisitions/{req['id']}/submit", headers=hh))
    assert sub["status"] == "submitted" and sub["workflow_instance_id"]
    # publishing before approval is blocked
    r = await client.post("/jobs", headers=admin, json={"requisition_id": req["id"], "description": "Care for ICU patients."})
    assert _err(r) == "REQUISITION_NOT_APPROVED"
    # hiring manager cannot approve
    assert (await client.post(f"/requisitions/{req['id']}/approve", headers=hh, json={"approve": True})).status_code == 403
    appr = await ok(await client.post(f"/requisitions/{req['id']}/approve", headers=admin, json={"approve": True, "comment": "ok"}))
    assert appr["status"] == "approved" and appr["approvals"][0]["decision"] == "approve"
    assert await db.outbox.find_one({"event": "requisition.approved", "payload.requisition_id": req["id"]})
    S["req"] = appr

async def test_requisition_review_reject_budget_check_and_views(client, admin):
    org, hh = S["org"], S["head_h"]
    chk = await ok(await client.get("/requisitions/budget-check", headers=hh, params={
        "department_id": org["icu"]["id"], "designation_id": org["nurse"]["id"], "headcount": 1}))
    assert chk["sanctioned"] == 2 and chk["in_pipeline"] == 2 and chk["over_budget"] is True
    req = await ok(await client.post("/requisitions", headers=hh, json={
        "title": "Staff Nurse - ICU (night pool)", "department_id": org["icu"]["id"], "designation_id": org["nurse"]["id"],
        "headcount": 1, "justification": "Night pool", "override_justification": "Interim cover for maternity leave"}), 201)
    sub = await ok(await client.post(f"/requisitions/{req['id']}/submit", headers=hh))  # override captured at creation
    assert sub["status"] == "submitted" and sub["over_budget"] is True
    assert (await client.post(f"/requisitions/{req['id']}/review", headers=hh)).status_code == 403
    rev = await ok(await client.post(f"/requisitions/{req['id']}/review", headers=admin))
    assert rev["status"] == "under_review" and rev["history"][-1]["action"] == "Taken under review"
    r = await client.post(f"/requisitions/{req['id']}/approve", headers=admin, json={"approve": False})
    assert _err(r) == "REASON_REQUIRED"
    rej = await ok(await client.post(f"/requisitions/{req['id']}/approve", headers=admin,
                                     json={"approve": False, "comment": "Use the float pool instead"}))
    assert rej["status"] == "rejected"
    lst = await ok(await client.get("/requisitions", headers=hh, params={"q": "night pool"}))
    row = lst["items"][0]
    assert lst["total"] == 1 and row["req_no"].startswith("REQ-") and row["department_name"] == "ICU"
    assert row["decision_comment"] == "Use the float pool instead" and row["can"]["edit"] is True
    assert row["ui_budget"]["over_budget"] is True and row["requested_by_ref"]["id"] == S["head"]["_id"]


async def test_job_publish(client, admin):
    rid = S["req"]["id"]
    past = (today_local() - dt.timedelta(days=1)).isoformat()
    r = await client.post("/jobs", headers=admin, json={"requisition_id": rid, "description": "Care for ICU patients.", "closing_at": past})
    assert _err(r) == "INVALID_CLOSING_DATE"
    job = await ok(await client.post("/jobs", headers=admin, json={
        "requisition_id": rid, "description": "Provide nursing care to ICU patients.", "visibility": "public",
        "closing_at": FUTURE, "location": "Bengaluru"}), 201)
    assert job["status"] == "draft" and job["slug"].startswith("staff-nurse-icu")
    job = await ok(await client.post(f"/jobs/{job['id']}/publish", headers=admin))
    assert job["status"] == "published"
    assert (await db.requisitions.find_one({"_id": rid}))["status"] == "open"
    internal = await ok(await client.post("/jobs", headers=admin, json={
        "requisition_id": rid, "description": "Internal applicants only.", "visibility": "internal"}), 201)
    await ok(await client.post(f"/jobs/{internal['id']}/publish", headers=admin))
    S["job"], S["internal_job"] = job, internal


async def test_public_portal_apply_rate_limit_and_duplicates(client, admin):
    _clear_portal_limits()
    job = S["job"]
    lst = await ok(await client.get("/portal/jobs"))  # no auth
    slugs = {j["slug"] for j in lst["items"]}
    assert job["slug"] in slugs and S["internal_job"]["slug"] not in slugs
    assert "requisition_id" not in lst["items"][0]
    detail = await ok(await client.get(f"/portal/jobs/{job['slug']}"))
    version = detail["privacy_notice"]["version"]
    form = {"name": "Asha Nair", "email": "asha.nair@example.com", "phone": "9876500011", "consent": "true",
            "consent_version": version}
    r = await client.post(f"/portal/jobs/{job['id']}/apply", data={**form, "consent_version": "old"}, files={"resume": PDF})
    assert _err(r) == "CONSENT_VERSION_MISMATCH"
    r = await client.post(f"/portal/jobs/{job['id']}/apply", data=form, files={"resume": ("cv.txt", b"hello", "text/plain")})
    assert _err(r) == "FILE_TYPE_NOT_ALLOWED"
    r = await client.post(f"/portal/jobs/{S['internal_job']['id']}/apply", data=form, files={"resume": PDF})
    assert r.status_code == 404  # internal postings are not on the public portal
    res = await ok(await client.post(f"/portal/jobs/{job['id']}/apply", data=form, files={"resume": PDF}), 201)
    S["app_a"] = res["application_id"]
    r = await client.post(f"/portal/jobs/{job['id']}/apply", data={**form, "name": "A. Nair"}, files={"resume": PDF})
    assert r.status_code == 409 and _err(r) == "DUPLICATE_CANDIDATE"
    res_b = await ok(await client.post(f"/portal/jobs/{job['id']}/apply", data={
        **form, "name": "Ravi Kumar", "email": "ravi.k@example.com", "phone": "9876500022", "source": "job_board"},
        files={"resume": PDF}), 201)
    S["app_b"] = res_b["application_id"]
    app = await db.applications.find_one({"_id": S["app_a"]})
    assert app["stage"] == "applied" and app["consent_version"] == version and app["resume_file_id"]
    assert await db.outbox.find_one({"event": "application.received", "payload.application_id": S["app_a"]})
    # rate limit (the suite disables limiting globally; switch it on just here)
    await _set_policy("recruitment.portal", {"apply_limit": 3, "apply_window_seconds": 3600})
    _clear_portal_limits()
    settings.RATE_LIMIT_ENABLED = True
    try:
        codes = [(await client.post(f"/portal/jobs/{job['id']}/apply", data=form, files={"resume": PDF})).status_code
                 for _ in range(5)]
    finally:
        settings.RATE_LIMIT_ENABLED = False
        await _set_policy("recruitment.portal", None)
        _clear_portal_limits()
    assert codes[:3] == [409, 409, 409] and codes[3] == 429


async def test_pipeline_moves(client, admin):
    a, b, hh = S["app_a"], S["app_b"], S["head_h"]
    r = await client.patch(f"/applications/{a}/stage", headers=admin, json={"stage": "interview"})
    assert _err(r) == "INVALID_TRANSITION"  # cannot skip screening
    assert (await client.patch(f"/applications/{a}/stage", headers=hh, json={"stage": "screened"})).status_code == 403
    await ok(await client.post(f"/applications/{a}/recommend", headers=hh, json={"recommendation": "advance"}), 201)
    app = await ok(await client.patch(f"/applications/{a}/stage", headers=admin, json={"stage": "screened"}))
    r = await client.patch(f"/applications/{a}/stage", headers=admin, json={"stage": "interview", "version": 1})
    assert r.status_code == 409 and _err(r) == "VERSION_CONFLICT"
    assert _err(await client.patch(f"/applications/{a}/stage", headers=admin, json={"stage": "hired"})) == "INVALID_TRANSITION"
    await ok(await client.patch(f"/applications/{a}/stage", headers=admin, json={"stage": "interview", "version": app["version"]}))
    r = await client.patch(f"/applications/{a}/stage", headers=admin, json={"stage": "selected"})
    assert _err(r) == "FEEDBACK_INCOMPLETE"
    await ok(await client.post(f"/applications/{a}/notes", headers=S["hr_h"], json={"text": "Strong ICU experience"}), 201)
    await ok(await client.post(f"/applications/{a}/ratings", headers=S["hr_h"], json={"score": 4, "criteria": "overall"}), 201)
    assert _err(await client.patch(f"/applications/{b}/stage", headers=admin, json={"stage": "rejected"})) == "REASON_REQUIRED"
    rej = await ok(await client.patch(f"/applications/{b}/stage", headers=admin, json={"stage": "rejected", "reason": "No ICU experience"}))
    assert rej["status"] == "rejected"
    detail = await ok(await client.get(f"/applications/{a}", headers=admin))
    assert [h["stage"] for h in detail["stage_history"]] == ["applied", "screened", "interview"] and detail["avg_rating"] == 4


async def test_interview_and_feedback(client, admin):
    a, head = S["app_a"], S["head"]
    when = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=2)).isoformat()
    iv = await ok(await client.post(f"/applications/{a}/interviews", headers=S["hr_h"], json={
        "round": 1, "interviewer_ids": [head["_id"]], "scheduled_at": when, "mode": "in_person", "location": "ICU seminar room"}), 201)
    assert iv["status"] == "scheduled" and iv["criteria"]
    assert await db.outbox.find_one({"event": "interview.scheduled", "payload.interview_id": iv["id"]})
    fb = {"scores": {c: 4 for c in iv["criteria"]}, "recommendation": "proceed", "comments": "Good"}
    r = await client.post(f"/interviews/{iv['id']}/feedback", headers=S["hr_h"], json=fb)
    assert r.status_code == 403  # not on the panel
    r = await client.post(f"/interviews/{iv['id']}/feedback", headers=S["head_h"], json={**fb, "scores": {"communication": 4}})
    assert _err(r) == "VALIDATION_ERROR"  # every criterion must be scored
    done = await ok(await client.post(f"/interviews/{iv['id']}/feedback", headers=S["head_h"], json=fb), 201)
    assert done["status"] == "completed" and done["outcome"]["recommendation"] == "proceed" and done["outcome"]["average_score"] == 4
    assert (await client.post(f"/interviews/{iv['id']}/feedback", headers=S["head_h"], json=fb)).status_code in (409, 422)
    mine = await ok(await client.get("/interviews/mine", headers=S["head_h"]))
    assert mine[0]["id"] == iv["id"] and mine[0]["my_feedback_submitted"] and mine[0]["candidate_name"] == "Asha Nair"
    sel = await ok(await client.patch(f"/applications/{a}/stage", headers=admin, json={"stage": "selected"}))
    assert sel["stage"] == "selected"


async def test_console_read_models(client, admin):
    a = S["app_a"]
    lst = await ok(await client.get("/portal/jobs", params={"department_id": S["org"]["icu"]["id"]}))
    assert lst["facets"]["departments"] and lst["items"][0]["department_name"] == "ICU" and "requirements" in lst["items"][0]
    jobs = await ok(await client.get("/jobs", headers=admin, params={"q": "Staff Nurse"}))
    j = next(x for x in jobs["items"] if x["id"] == S["job"]["id"])
    assert j["application_count"] == 2 and j["stage_counts"]["selected"] == 1 and j["req_no"].startswith("REQ-")
    app = await ok(await client.get(f"/applications/{a}", headers=admin))
    assert app["pipeline_stage"] == "selected" and app["candidate"]["name"] == "Asha Nair" and app["interviews_total"] == 1
    rej = await ok(await client.get(f"/applications/{S['app_b']}", headers=admin))
    assert rej["status"] == "rejected" and rej["pipeline_stage"] == "applied" and rej["close_reason"] == "No ICU experience"
    ivs = await ok(await client.get("/interviews", headers=S["head_h"], params={"mine": "true"}))
    assert ivs["items"][0]["is_my_interview"] and ivs["items"][0]["interviewers"][0]["id"] == S["head"]["_id"]
    hr_ivs = await ok(await client.get("/interviews", headers=admin, params={"application_id": a}))
    assert hr_ivs["total"] == 1 and hr_ivs["items"][0]["average_score"] == 4
    cand_id = app["candidate_id"]
    await ok(await client.post(f"/candidates/{cand_id}/notes", headers=S["hr_h"], json={"text": "Available from January"}), 201)
    await ok(await client.patch(f"/candidates/{cand_id}", headers=S["hr_h"], json={"rating": 4, "current_role": "ICU nurse"}))
    assert (await client.patch(f"/candidates/{cand_id}", headers=S["hr_h"], json={"rating": 9})).status_code == 422
    cands = await ok(await client.get("/candidates", headers=admin, params={"q": "Asha"}))
    assert cands["items"][0]["latest_application"]["id"] == a and cands["items"][0]["rating"] == 4
    det = await ok(await client.get(f"/candidates/{cand_id}", headers=admin))
    assert det["notes"][0]["text"] == "Available from January" and det["ui_applications"][0]["id"] == a
    assert det["interviews"][0]["candidate_name"] == "Asha Nair" and det["resume_file_name"] == "cv.pdf"
    dash = await ok(await client.get("/recruitment/dashboard", headers=admin))
    assert dash["open_requisitions"] >= 1 and dash["active_candidates"] >= 1 and len(dash["funnel"]) == 6
    assert (await ok(await client.get("/recruitment/dashboard", headers=S["head_h"])))["pending_approval"] == 0


async def test_offer_templates_preview_and_revise(client, admin):
    a = S["app_a"]
    tpls = await ok(await client.get("/offer-templates", headers=admin))
    assert tpls and tpls[0]["name"].startswith("Standard offer") and "candidate.name" in tpls[0]["merge_fields"]
    prev = await ok(await client.post("/offers/preview", headers=admin, json={
        "application_id": a, "template_id": tpls[0]["id"], "joining_date": FUTURE, "ctc": "500000"}))
    assert "Dear Asha Nair" in prev["letter"] and "500000.00" in prev["letter"] and not prev["missing"]
    first = await ok(await client.post(f"/applications/{a}/offer", headers=admin, json={"joining_date": FUTURE, "ctc": "500000"}), 201)
    await ok(await client.post(f"/offers/{first['id']}/send", headers=admin))
    rev = await ok(await client.post(f"/offers/{first['id']}/revise", headers=admin, json={"joining_date": FUTURE, "ctc": "520000"}), 201)
    assert rev["status"] == "sent" and rev["revision"] == 2 and "520000.00" in rev["letter_text"]
    assert (await db.offers.find_one({"_id": first["id"]}))["status"] == "withdrawn"
    lst = await ok(await client.get("/offers", headers=admin, params={"application_id": a}))
    assert [o["id"] for o in lst["items"]] == [rev["id"]] and lst["items"][0]["candidate_name"] == "Asha Nair"
    assert lst["items"][0]["ui_status"] == "sent" and lst["items"][0]["version"] == 2
    await ok(await client.post(f"/offers/{rev['id']}/withdraw", headers=admin, json={"reason": "terms changed"}))

async def test_offer_accept_starts_onboarding(client, admin):
    a = S["app_a"]
    offer = await ok(await client.post(f"/applications/{a}/offer", headers=admin, json={
        "joining_date": FUTURE, "ctc": "540000.00"}), 201)
    assert offer["status"] == "draft" and "Dear Asha Nair" in offer["letter_text"] and "540000.00" in offer["letter_text"]
    r = await client.post(f"/applications/{a}/offer", headers=admin, json={"joining_date": FUTURE, "ctc": "1"})
    assert _err(r) == "OFFER_ALREADY_ACTIVE"
    sent = await ok(await client.post(f"/offers/{offer['id']}/send", headers=admin))
    assert sent["status"] == "sent" and sent["response_token"]
    assert (await db.applications.find_one({"_id": a}))["stage"] == "offer"
    view = await ok(await client.get(f"/portal/offers/{sent['response_token']}"))
    assert view["status"] == "sent" and "Asha Nair" in view["letter"]
    assert (await client.get(f"/portal/offers/{sent['response_token']}x")).status_code == 401
    acc = await ok(await client.post(f"/portal/offers/{sent['response_token']}/accept"))
    assert acc["status"] == "accepted"
    app = await db.applications.find_one({"_id": a})
    assert app["stage"] == "hired" and app["status"] == "hired"
    assert (await db.requisitions.find_one({"_id": S["req"]["id"]}))["hired_count"] == 1
    for evt in ("offer.accepted", "candidate.hired"):
        assert await db.outbox.find_one({"event": evt, "payload.offer_id": offer["id"]})
    ob = await db.onboarding_records.find_one({"application_id": a})
    assert ob and ob["clinical"] is True and ob["manager_id"] == S["head"]["_id"]
    assert await db.onboarding_tasks.count_documents({"onboarding_id": ob["_id"]}) >= 4
    # repeat accept is idempotent; onboarding not duplicated
    await ok(await client.post(f"/offers/{offer['id']}/accept", headers=admin))
    assert await db.onboarding_records.count_documents({"application_id": a}) == 1
    S["ob"] = ob["_id"]


async def test_preboarding_via_signed_link(client, admin):
    ob_id = S["ob"]
    r = await client.post(f"/onboarding/{ob_id}/activate", headers=admin)
    assert _err(r) == "ACTIVATION_BLOCKED"
    missing = " ".join(r.json()["error"]["details"]["missing"])
    assert "Identity proof" in missing and "identity.dob" in missing and "registration" in missing
    old = (await ok(await client.post(f"/onboarding/{ob_id}/preboarding-link", headers=admin)))["token"]
    token = (await ok(await client.post(f"/onboarding/{ob_id}/preboarding-link", headers=admin)))["token"]
    assert (await client.get(f"/portal/preboarding/{old}")).status_code == 401  # re-issue revokes the old link
    assert (await client.get("/portal/preboarding/garbage.token")).status_code == 401
    pre = await ok(await client.get(f"/portal/preboarding/{token}"))
    assert {d["type"]: d["status"] for d in pre["documents"]}["ID_PROOF"] == "missing"
    await ok(await client.put(f"/portal/preboarding/{token}/form", json={
        "identity": {"dob": "1995-04-10", "gender": "female", "national_id": "ASHA12345678"},
        "contact": {"emergency": [{"name": "Mother", "relationship": "parent", "phone": "9000011111"}]}}))
    for dtype in ("ID_PROOF", "QUALIFICATION"):
        await ok(await client.post(f"/portal/preboarding/{token}/documents", data={"document_type": dtype},
                                   files={"file": ("doc.pdf", b"%PDF-1.4 doc", "application/pdf")}), 201)
    r = await client.post(f"/portal/preboarding/{token}/documents", data={"document_type": "ID_PROOF"},
                          files={"file": ("x.exe", b"MZ", "application/octet-stream")})
    assert _err(r) == "FILE_TYPE_NOT_ALLOWED"
    await ok(await client.post(f"/portal/preboarding/{token}/credentials", data={
        "type": "training", "name": "BLS", "issue_date": "2025-01-01", "expiry_date": "2027-01-01"},
        files={"evidence": ("bls.pdf", b"%PDF-1.4 bls", "application/pdf")}), 201)
    pre = await ok(await client.get(f"/portal/preboarding/{token}"))
    assert {d["type"]: d["status"] for d in pre["documents"]}["ID_PROOF"] == "uploaded"
    assert pre["form"]["identity"]["national_id"].endswith("5678") and "ASHA" not in pre["form"]["identity"]["national_id"]
    raw = await db.onboarding_records.find_one({"_id": ob_id})
    assert "national_id" not in raw["details"]["identity"] and raw["details"]["identity"]["national_id_enc"]
    S["token"] = token

async def test_onboarding_console_views_documents_background(client, admin):
    ob_id, token = S["ob"], S["token"]
    ob = await ok(await client.get(f"/onboarding/{ob_id}", headers=admin))
    docs = {d["id"]: d for d in ob["ui_documents"]}
    assert docs["ID_PROOF"]["status"] == "uploaded" and docs["ID_PROOF"]["uploaded_by"] == "candidate"
    assert ob["preboarding_token"] == token and ob["ui_status"] == "in_progress" and "preboarding_token_enc" not in ob
    assert ob["ui_credentials"][0]["id"] == "req:registration" and ob["personal_details"]["dob"] == "1995-04-10"
    assert any(m["code"] == "CREDENTIAL_NOT_VERIFIED" for m in ob["gate"]["missing"])
    v = await ok(await client.patch(f"/onboarding/{ob_id}/documents/ID_PROOF", headers=S["hr_h"], json={"action": "verify"}))
    assert v["status"] == "verified"
    r = await client.patch(f"/onboarding/{ob_id}/documents/EXPERIENCE", headers=S["hr_h"], json={"action": "verify"})
    assert _err(r) == "INVALID_TRANSITION"  # nothing uploaded yet
    r = await client.patch(f"/onboarding/{ob_id}/background-check", headers=S["hr_h"], json={"status": "flagged"})
    assert _err(r) == "REASON_REQUIRED"
    await ok(await client.patch(f"/onboarding/{ob_id}/background-check", headers=S["hr_h"],
                                json={"status": "flagged", "remarks": "Address mismatch"}))
    gate = await ok(await client.get(f"/onboarding/{ob_id}/gate", headers=admin))
    assert any("background check" in m for m in gate["missing"])
    await ok(await client.patch(f"/onboarding/{ob_id}/background-check", headers=S["hr_h"],
                                json={"status": "clear", "provider": "SecureCheck"}))
    bls = await db.credential_verifications.find_one({"onboarding_id": ob_id, "type": "training"})
    ev = await ok(await client.post(f"/onboarding/{ob_id}/credentials/{bls['_id']}/evidence", headers=admin,
                                    files={"file": ("bls2.pdf", b"%PDF-1.4 bls", "application/pdf")}))
    assert ev["evidence_name"] == "bls2.pdf"
    pre = await ok(await client.get(f"/portal/preboarding/{token}"))
    assert pre["document_items"][0]["id"] == "ID_PROOF" and pre["credential_items"][0]["id"] == "req:registration"
    lst = await ok(await client.get("/onboarding", headers=admin))
    row = next(o for o in lst["items"] if o["id"] == ob_id)
    assert row["candidate_name"] == "Asha Nair" and row["progress"] > 0 and "details" not in row


async def test_activation_blocked_until_credential_verified_by_other_user(client, admin):
    ob_id = S["ob"]
    r = await client.post(f"/onboarding/{ob_id}/activate", headers=admin)
    assert r.status_code == 422 and _err(r) == "CREDENTIAL_NOT_VERIFIED"
    assert any("registration" in m for m in r.json()["error"]["details"]["missing"])
    cred = await ok(await client.post(f"/onboarding/{ob_id}/credentials", headers=admin, json={
        "type": "registration", "name": "Karnataka Nursing Council registration", "issuing_body": "KNC",
        "number": "KNC-77881", "issue_date": "2020-01-01", "expiry_date": "2030-01-01"}), 201)
    assert cred["mandatory"] and cred["primary_source_required"]
    r = await client.post(f"/onboarding/{ob_id}/credentials/verify", headers=admin,
                          json={"credential_id": cred["id"], "decision": "verified", "primary_source_confirmed": True})
    assert r.status_code == 403 and _err(r) == "SELF_VERIFICATION_FORBIDDEN"
    r = await client.post(f"/onboarding/{ob_id}/credentials/verify", headers=S["hr_h"],
                          json={"credential_id": cred["id"], "decision": "verified"})
    assert _err(r) == "PRIMARY_SOURCE_REQUIRED"
    assert _err(await client.post(f"/onboarding/{ob_id}/activate", headers=admin)) == "CREDENTIAL_NOT_VERIFIED"
    v = await ok(await client.post(f"/onboarding/{ob_id}/credentials/verify", headers=S["hr_h"],
                                   json={"credential_id": cred["id"], "decision": "verified", "primary_source_confirmed": True}))
    assert v["verification_status"] == "verified" and v["verified_by"] != cred["submitted_by"]
    assert (await client.post(f"/onboarding/{ob_id}/activate", headers=S["hr_h"])).status_code == 403  # no employee.activate
    gate = await ok(await client.get(f"/onboarding/{ob_id}/gate", headers=admin))
    assert gate["ready"] is True, gate


async def test_activation_creates_one_employee_and_login(client, admin):
    ob_id = S["ob"]
    res = await ok(await client.post(f"/onboarding/{ob_id}/activate", headers=admin))
    assert res["already_activated"] is False and res["employee_code"].startswith("KMH-")
    emp_id = res["employee_id"]
    assert await db.employees.count_documents({"source.onboarding_id": ob_id}) == 1
    emp = await db.employees.find_one({"_id": emp_id})
    assert emp["lifecycle_state"] == "probation" and emp["employment"]["manager_id"] == S["head"]["_id"]
    assert emp["identity"]["national_id_hash"] and "national_id" not in emp["identity"]
    assert emp["clinical"]["registration_no"] == "KNC-77881"
    user = await db.users.find_one({"employee_id": emp_id})
    assert user and user["email"] == "asha.nair@example.com"
    creds = await db.employee_credentials.find({"employee_id": emp_id}).to_list(None)
    assert [c["type"] for c in creds] == ["registration"] and creds[0]["verification_status"] == "verified"
    assert await db.employee_documents.count_documents({"employee_id": emp_id}) == 2
    for evt in ("employee.activated", "onboarding.completed"):
        assert await db.outbox.find_one({"event": evt, "payload.employee_id": emp_id})
    # idempotent re-activation: same employee, nothing duplicated
    again = await ok(await client.post(f"/onboarding/{ob_id}/activate", headers=admin))
    assert again["already_activated"] is True and again["employee_id"] == emp_id
    assert await db.employees.count_documents({"source.onboarding_id": ob_id}) == 1
    assert await db.users.count_documents({"employee_id": emp_id}) == 1
    assert (await client.get(f"/portal/preboarding/{S['token']}")).status_code == 401  # link dies at activation
    me = await ok(await client.get("/auth/me", headers=await login_as(client, emp_id)))
    assert "nurse" in me["roles"]


async def test_reports(client, admin):
    f = await ok(await client.get("/recruitment/reports/funnel", headers=admin, params={"job_id": S["job"]["id"]}))
    stages = {s["stage"]: s for s in f["stages"]}
    assert f["total_applications"] == 2 and stages["applied"]["reached"] == 2 and stages["hired"]["reached"] == 1
    assert stages["screened"]["drop_off"] == 1 and f["rejected"] == 1
    t = await ok(await client.get("/recruitment/reports/time-to-hire", headers=admin))
    assert t["summary"]["days_application_to_hire"]["count"] == 1
    s = await ok(await client.get("/recruitment/reports/source-effectiveness", headers=admin))
    by = {r["source"]: r for r in s["rows"]}
    assert by["careers_page"]["hired"] == 1 and by["job_board"]["hired"] == 0
    o = await ok(await client.get("/recruitment/reports/open-requisitions", headers=admin))
    row = next(x for x in o["rows"] if x["requisition_id"] == S["req"]["id"])
    assert row["filled"] == 1 and row["remaining"] == 1 and row["sanctioned"] == 2
    assert (await client.get("/recruitment/reports/nope", headers=admin)).status_code == 404
    off = await ok(await client.get("/recruitment/reports/offers", headers=admin))
    assert off["rows"][0]["accepted"] == 1
    rj = await ok(await client.get("/recruitment/reports/rejections", headers=admin))
    assert any(x["reason"] == "No ICU experience" and x["stage"] == "applied" for x in rj["rows"])
    assert (await ok(await client.post("/recruitment/reports/funnel/export", headers=admin)))["ok"] is True
    assert await db.audit_logs.find_one({"action": "recruitment.report.export"})
