"""Recruitment & Onboarding demo plug-in (ORDER 50) — see app/seed_demo.py for the contract.

Creates, through the real API: sanctioned headcount budgets, two offer-letter templates, five requisitions
(ICU staff nurses x2 open, ER RMO and lab technician open, ICU charge nurse pending approval, ward charge nurse draft),
four published postings (three public on the careers portal, one internal), 15 candidates spread over every pipeline
stage (applied via the public portal with a resume), interviews (completed and upcoming; the nurse and ICU head sit on
panels), one offer awaiting the candidate's response and one accepted offer whose onboarding is in progress: the joiner
filled the pre-boarding form, uploaded ID + qualification and submitted the nursing-council registration, which is
pending HR verification (so activation is blocked).

Idempotent: requisitions / jobs are mapped in demo_seed_map (rec_req_*, rec_job_*); candidates are found by email.
Direct DB writes: none.
"""
from __future__ import annotations

import datetime as dt

ORDER = 50

PDF = ("resume.pdf", b"%PDF-1.4\n% demo resume\n", "application/pdf")

TEMPLATES = [
    ("Standard offer — clinical",
     "Dear {{candidate.name}},\n\nWe are pleased to offer you the position of {{designation.name}} in the {{department.name}} "
     "department at {{facility.name}}, at an annual cost to company of {{offer.currency}} {{offer.ctc}}.\n\n"
     "Your date of joining will be {{offer.joining_date}}. Your appointment is subject to verification of your professional "
     "council registration, pre-employment medical fitness and satisfactory completion of the probation period.\n\n"
     "Please confirm your acceptance by {{offer.expires_on}}.\n\nWarm regards,\nHuman Resources, {{facility.name}}"),
    ("Standard offer — non-clinical",
     "Dear {{candidate.name}},\n\nWe are pleased to offer you the position of {{designation.name}} ({{department.name}}) at "
     "{{facility.name}} with an annual CTC of {{offer.currency}} {{offer.ctc}}, joining on {{offer.joining_date}}.\n\n"
     "This offer is valid until {{offer.expires_on}}.\n\nRegards,\nHuman Resources"),
]

BUDGETS = [("dep_icu", "des_sn", 8), ("dep_icu", "des_cn", 1), ("dep_er", "des_ro", 3), ("dep_lab", "des_labt", 3),
           ("dep_pha", "des_phar", 2), ("dep_ward", "des_cn", 2)]

# key, raised by, title, dept, designation, grade, headcount, type, justification, target state
REQS = [
    ("rec_req_icu_sn", "head", "Staff Nurse – ICU", "dep_icu", "des_sn", "grd_n2", 2, "permanent",
     "Two vacancies after resignations; ICU occupancy above 90% and nurse:patient ratio below the 1:2 norm.", "open"),
    ("rec_req_er_rmo", "hr", "Resident Medical Officer – Emergency", "dep_er", "des_ro", "grd_m2", 1, "permanent",
     "Night-shift RMO cover for the Emergency department (locum contract ending).", "open"),
    ("rec_req_lab_tech", "hr", "Lab Technician – Laboratory", "dep_lab", "des_labt", "grd_t1", 1, "contract",
     "Additional technician for the extended evening sample-collection window.", "open"),
    ("rec_req_icu_cn", "head", "Charge Nurse – ICU", "dep_icu", "des_cn", "grd_n1", 1, "permanent",
     "Shift-in-charge for the new 4-bed step-down unit opening in Q1.", "submitted"),
    ("rec_req_ward_cn", "hr", "Charge Nurse – General Ward", "dep_ward", "des_cn", "grd_n1", 1, "permanent",
     "Replacement for a charge nurse moving to the ICU step-down unit.", "draft"),
]

# key, requisition key, title, visibility, location, description, requirements
JOBS = [
    ("rec_job_icu_sn", "rec_req_icu_sn", "Staff Nurse – ICU", "public", "City General Hospital, Bengaluru",
     "Provide high-acuity nursing care to ventilated and post-operative patients in our 12-bed ICU. Rotating shifts.",
     "B.Sc / GNM Nursing; Karnataka State Nursing Council registration; 2+ years ICU experience; valid BLS (ACLS preferred)."),
    ("rec_job_er_rmo", "rec_req_er_rmo", "Resident Medical Officer – Emergency", "public", "City General Hospital, Bengaluru",
     "First-line assessment and resuscitation of emergency patients; night-shift cover with consultant backup.",
     "MBBS with KMC registration; ACLS and ATLS; 1+ year emergency experience."),
    ("rec_job_lab_tech", "rec_req_lab_tech", "Lab Technician – Laboratory", "public", "City General Hospital, Bengaluru",
     "Sample processing for biochemistry and haematology, analyser QC and LIS result entry.",
     "DMLT / B.Sc MLT; allied health council registration; NABL lab experience preferred."),
    ("rec_job_icu_sn_int", "rec_req_icu_sn", "Staff Nurse – ICU (internal)", "internal", "City General Hospital, Bengaluru",
     "Internal opening for ward nurses who want to move to critical care. ICU induction programme provided.",
     "Current staff nurse with 1+ year service and valid BLS."),
]

# name, email, phone, job key, source, target stage, current role, experience
CANDS = [
    ("Anjali Menon", "anjali.menon@mail.example", "+91 98450 11001", "rec_job_icu_sn", "careers_page", "applied", "Staff Nurse, Apollo Clinic", 3),
    ("Rohit Sharma", "rohit.sharma@mail.example", "+91 98450 11002", "rec_job_icu_sn", "job_board", "applied", "Staff Nurse, Fortis", 2),
    ("Bindu Thomas", "bindu.thomas@mail.example", "+91 98450 11003", "rec_job_icu_sn", "referral", "screened", "ICU Nurse, Manipal Hospital", 4),
    ("Kiran Rao", "kiran.rao@mail.example", "+91 98450 11004", "rec_job_icu_sn", "careers_page", "interview_pending", "Critical Care Nurse, Narayana Health", 5),
    ("Meghana Iyer", "meghana.iyer@mail.example", "+91 98450 11005", "rec_job_icu_sn", "careers_page", "interview_done", "Staff Nurse, St John's", 3),
    ("Arvind Kumar", "arvind.kumar@mail.example", "+91 98450 11006", "rec_job_icu_sn", "job_board", "selected", "ICU Staff Nurse, Sakra", 6),
    ("Sneha Pillai", "sneha.pillai@mail.example", "+91 98450 11007", "rec_job_icu_sn", "careers_page", "offer", "Senior Staff Nurse, Aster CMI", 7),
    ("Deepika Nair", "deepika.nair@mail.example", "+91 98450 11008", "rec_job_icu_sn", "referral", "hired", "ICU Nurse, Columbia Asia", 5),
    ("Varun Hegde", "varun.hegde@mail.example", "+91 98450 11009", "rec_job_er_rmo", "careers_page", "applied", "Junior Resident, BMCRI", 1),
    ("Nazia Begum", "nazia.begum@mail.example", "+91 98450 11010", "rec_job_er_rmo", "job_board", "screened", "Casualty Medical Officer", 2),
    ("Prakash Gowda", "prakash.gowda@mail.example", "+91 98450 11011", "rec_job_er_rmo", "careers_page", "interview_pending", "Emergency RMO, Sparsh", 3),
    ("Tanvi Joshi", "tanvi.joshi@mail.example", "+91 98450 11012", "rec_job_er_rmo", "careers_page", "rejected", "Intern (completed)", 0),
    ("Manoj Shetty", "manoj.shetty@mail.example", "+91 98450 11013", "rec_job_lab_tech", "careers_page", "applied", "Lab Technician, Thyrocare", 2),
    ("Ritu Agarwal", "ritu.agarwal@mail.example", "+91 98450 11014", "rec_job_lab_tech", "walk_in", "screened", "Phlebotomist", 1),
    ("Salman Khan", "salman.khan@mail.example", "+91 98450 11015", "rec_job_lab_tech", "careers_page", "withdrawn", "Lab Assistant", 1),
]

PANELS = {"rec_job_icu_sn": ["emp_004", "emp_008"], "rec_job_er_rmo": ["emp_003"], "rec_job_lab_tech": ["emp_013"]}
PANEL_LOGIN = {"emp_004": "head", "emp_008": "nurse", "emp_003": "doctor", "emp_013": "tech"}
CRITERIA = ["clinical_competence", "communication", "patient_focus", "culture_fit"]
ORDER_OF = ["applied", "screened", "interview", "selected", "offer", "hired"]


def _future(days: int, hour: int = 10) -> str:
    d = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0) + dt.timedelta(days=days)
    return d.replace(hour=hour - 5 if hour >= 5 else hour).isoformat()   # ~hour IST


async def _templates(ctx) -> None:
    have = {t["name"] for t in await ctx.db.document_templates.find({"type": "offer_letter"}, {"name": 1}).to_list(None)}
    for name, body in TEMPLATES:
        if name not in have:
            ctx.ok(await ctx.client.post("/admin/templates/documents", json={
                "type": "offer_letter", "name": name, "active": False, "body": body,   # selectable; admin keeps the default
                "merge_fields": ["candidate.name", "designation.name", "department.name", "facility.name", "offer.currency",
                                 "offer.ctc", "offer.joining_date", "offer.expires_on"]}), 201)


async def _budgets(ctx, hr) -> None:
    for dep, des, n in BUDGETS:
        ctx.ok(await ctx.client.put("/recruitment/headcount-budgets", headers=hr, json={
            "department_id": ctx.id(dep), "designation_id": ctx.id(des), "sanctioned": n,
            "remarks": "Demo data: FY 2026-27 sanctioned strength"}))


async def _requisitions(ctx, logins) -> None:
    target_date = (dt.date.today() + dt.timedelta(days=60)).isoformat()
    for key, who, title, dep, des, grd, hc, etype, just, state in REQS:
        rid = ctx.ids.get(key)
        if rid and not await ctx.db.requisitions.find_one({"_id": rid}, {"_id": 1}):
            await ctx.forget(key)
            rid = None
        if not rid:
            r = ctx.ok(await ctx.client.post("/requisitions", headers=logins[who], json={
                "title": title, "department_id": ctx.id(dep), "designation_id": ctx.id(des), "grade_id": ctx.id(grd),
                "headcount": hc, "employment_type": etype, "target_date": target_date, "justification": just,
                "required_credentials": ["Council registration", "BLS"] if des in ("des_sn", "des_cn") else [],
                "reporting_manager_id": ctx.id("emp_004") if dep == "dep_icu" else None}), 201)
            rid = await ctx.remember(key, r["id"], kind="requisition")
        req = await ctx.db.requisitions.find_one({"_id": rid})
        if state == "draft" or req["status"] not in ("draft", "rejected"):
            continue
        ctx.ok(await ctx.client.post(f"/requisitions/{rid}/submit", headers=logins[who], json={}))
        if state in ("open", "approved"):
            approver = logins["hr"] if who != "hr" else ctx.admin   # nobody approves their own requisition
            ctx.ok(await ctx.client.post(f"/requisitions/{rid}/approve", headers=approver,
                                         json={"approve": True, "comment": "Within sanctioned strength — approved"}))


async def _jobs(ctx, hr) -> None:
    closing = (dt.date.today() + dt.timedelta(days=45)).isoformat()
    for key, rkey, title, vis, loc, desc, reqs in JOBS:
        jid = ctx.ids.get(key)
        if jid and not await ctx.db.job_postings.find_one({"_id": jid}, {"_id": 1}):
            await ctx.forget(key)
            jid = None
        if not jid:
            j = ctx.ok(await ctx.client.post("/jobs", headers=hr, json={
                "requisition_id": ctx.id(rkey), "title": title, "description": desc, "requirements": reqs, "location": loc,
                "visibility": vis, "channels": ["careers_page", "job_board"] if vis == "public" else ["intranet"],
                "closing_at": closing}), 201)
            jid = await ctx.remember(key, j["id"], kind="job_posting", slug=j["slug"])
        job = await ctx.db.job_postings.find_one({"_id": jid})
        if job["status"] == "draft":
            ctx.ok(await ctx.client.post(f"/jobs/{jid}/publish", headers=hr))


async def _application(ctx, hr, name, email, phone, job_key, source, role, exp) -> dict:
    job_id = ctx.id(job_key)
    cand = await ctx.db.candidates.find_one({"email_lower": email.lower()})
    app = await ctx.db.applications.find_one({"candidate_id": cand["_id"], "job_id": job_id}) if cand else None
    if not app:
        r = await ctx.client.post(f"/portal/jobs/{job_id}/apply", headers={"Authorization": ""}, data={
            "name": name, "email": email, "phone": phone, "consent": "true", "consent_version": "privacy-v2.1-2026",
            "source": source, "cover_note": f"{exp} years' experience — {role}."}, files={"resume": PDF})
        app = await ctx.db.applications.find_one({"_id": ctx.ok(r, 201)["application_id"]})
        cand = await ctx.db.candidates.find_one({"_id": app["candidate_id"]})
    if cand.get("current_role") != role:
        ctx.ok(await ctx.client.patch(f"/candidates/{cand['_id']}", headers=hr, json={"current_role": role, "experience_years": exp}))
    return app


async def _move(ctx, hr, app: dict, to: str, reason: str | None = None) -> dict:
    body = {"stage": to}
    if reason:
        body["reason"] = reason
    return ctx.ok(await ctx.client.patch(f"/applications/{app['_id']}/stage", headers=hr, json=body))


async def _interview(ctx, hr, app, job_key, days: int, feedback: bool) -> None:
    if await ctx.db.interviews.find_one({"application_id": app["_id"]}):
        return
    panel = PANELS[job_key]
    iv = ctx.ok(await ctx.client.post(f"/applications/{app['_id']}/interviews", headers=hr, json={
        "round": 2, "title": "Clinical / Technical", "interviewer_ids": [ctx.id(e) for e in panel],
        "scheduled_at": _future(days), "duration_minutes": 45, "mode": "in_person",
        "location": "HR interview room, 2nd floor", "criteria": CRITERIA}), 201)
    if feedback:
        for n, e in enumerate(panel):
            ctx.ok(await ctx.client.post(f"/interviews/{iv['id']}/feedback", headers=await ctx.login_as(PANEL_LOGIN[e]), json={
                "scores": {c: 4 + (n + i) % 2 for i, c in enumerate(CRITERIA)}, "recommendation": "proceed",
                "comments": "Sound critical-care knowledge, calm under pressure; good communication with families."}), 201)


async def _pipeline(ctx, hr) -> list[tuple]:
    out = []
    for name, email, phone, job_key, source, target, role, exp in CANDS:
        app = await _application(ctx, hr, name, email, phone, job_key, source, role, exp)
        out.append((name, job_key, target, app))
        if app["status"] != "active":
            continue
        want = {"interview_pending": "interview", "interview_done": "interview"}.get(target, target)
        if target in ("rejected", "withdrawn"):
            if app["stage"] == "applied" and target == "rejected":
                app = await ctx.db.applications.find_one({"_id": (await _move(ctx, hr, app, "screened"))["id"]})
            await _move(ctx, hr, app, target, "Did not meet the minimum emergency experience" if target == "rejected"
                        else "Candidate accepted another offer")
            continue
        idx = ORDER_OF.index(want if want in ORDER_OF else "applied")
        cur = ORDER_OF.index(app["stage"])
        if cur < 1 <= idx:
            app = await ctx.db.applications.find_one({"_id": (await _move(ctx, hr, app, "screened"))["id"]})
        if idx >= 2:
            await _interview(ctx, hr, app, job_key, 3 + len(out) % 5, feedback=target not in ("interview_pending",))
            app = await ctx.db.applications.find_one({"_id": app["_id"]})
        if idx >= 3 and app["stage"] == "interview":
            app = await ctx.db.applications.find_one({"_id": (await _move(ctx, hr, app, "selected"))["id"]})
    return out


async def _offers_and_onboarding(ctx, hr, apps: list[tuple]) -> None:
    tpl = await ctx.db.document_templates.find_one({"type": "offer_letter", "name": TEMPLATES[0][0]})
    joining = (dt.date.today() + dt.timedelta(days=35)).isoformat()
    for _name, _job, target, app_ref in apps:
        if target not in ("offer", "hired"):
            continue
        app = await ctx.db.applications.find_one({"_id": app_ref["_id"]})
        offer = await ctx.db.offers.find_one({"application_id": app["_id"], "status": {"$nin": ["withdrawn"]}})
        if not offer and app["stage"] == "selected":
            o = ctx.ok(await ctx.client.post(f"/applications/{app['_id']}/offer", headers=hr, json={
                "joining_date": joining, "ctc": "540000.00" if target == "offer" else "585000.00", "template_id": tpl["_id"],
                "terms": {"designation_title": "Staff Nurse"}}), 201)
            ctx.ok(await ctx.client.post(f"/offers/{o['id']}/send", headers=hr))
            offer = await ctx.db.offers.find_one({"_id": o["id"]})
        if target == "hired" and offer and offer["status"] == "sent":
            ctx.ok(await ctx.client.post(f"/offers/{offer['_id']}/accept", headers=hr, json={}))
    # onboarding in progress for the hired clinician (licence pending verification)
    hired = next((a for _n, _j, t, a in apps if t == "hired"), None)
    if not hired:
        return
    ob = await ctx.db.onboarding_records.find_one({"application_id": hired["_id"]})
    if not ob or ob["status"] == "activated":
        return
    await ctx.remember("rec_onb_icu", ob["_id"], kind="onboarding")
    if ob.get("preboarding_nonce") and await ctx.db.credential_verifications.find_one({"onboarding_id": ob["_id"]}):
        return  # already prepared
    token = ctx.ok(await ctx.client.post(f"/onboarding/{ob['_id']}/preboarding-link", headers=hr))["token"]
    anon = {"Authorization": ""}
    ctx.ok(await ctx.client.put(f"/portal/preboarding/{token}/form", headers=anon, json={
        "identity": {"dob": "1994-06-14", "gender": "female", "blood_group": "B+", "nationality": "IN"},
        "contact": {"present_address": {"line1": "42, 5th Cross, Indiranagar", "city": "Bengaluru", "state": "Karnataka",
                                        "postal_code": "560038"},
                    "emergency": [{"name": "Ramesh Nair", "relationship": "parent", "phone": "+91 97310 22001"}]}}))
    for dtype in ("ID_PROOF", "QUALIFICATION"):
        ctx.ok(await ctx.client.post(f"/portal/preboarding/{token}/documents", headers=anon, data={"document_type": dtype},
                                     files={"file": (f"{dtype.lower()}.pdf", b"%PDF-1.4 demo", "application/pdf")}), 201)
    ctx.ok(await ctx.client.post(f"/portal/preboarding/{token}/credentials", headers=anon, data={
        "credential_id": "req:registration", "issuing_body": "Karnataka State Nursing Council", "number": "KNC-2019-44871",
        "issue_date": "2019-08-01", "expiry_date": "2029-07-31"},
        files={"evidence": ("knc-registration.pdf", b"%PDF-1.4 demo", "application/pdf")}), 201)
    ctx.ok(await ctx.client.post(f"/portal/preboarding/{token}/credentials", headers=anon, data={
        "type": "certification", "name": "BLS (AHA)", "issuing_body": "American Heart Association", "number": "BLS-77120",
        "issue_date": "2025-03-10", "expiry_date": "2027-03-09"},
        files={"evidence": ("bls.pdf", b"%PDF-1.4 demo", "application/pdf")}), 201)
    for t in await ctx.db.onboarding_tasks.find({"onboarding_id": ob["_id"], "category": {"$in": ["employee_code", "asset_issue"]}}).to_list(None):
        ctx.ok(await ctx.client.patch(f"/onboarding-tasks/{t['_id']}", headers=hr, json={"status": "in_progress"}))
    ctx.ok(await ctx.client.patch(f"/onboarding/{ob['_id']}/background-check", headers=hr, json={
        "status": "in_progress", "provider": "SecureCheck Background Services", "remarks": "Employment + address verification initiated"}))


async def _referral(ctx, hr) -> None:
    """Internal posting: one referral added by the recruiter."""
    email = "lavanya.k@mail.example"
    if await ctx.db.candidates.find_one({"email_lower": email}):
        return
    ctx.ok(await ctx.client.post("/candidates", headers=hr, json={
        "name": "Lavanya Krishnan", "email": email, "phone": "+91 98450 11016", "source": "referral",
        "job_id": ctx.id("rec_job_icu_sn_int"), "current_role": "Ward Nurse (referred by Neha Joshi)", "experience_years": 2}), 201)


async def seed_demo(ctx) -> None:
    logins = {"hr": await ctx.login_as("hr"), "head": await ctx.login_as("head")}
    hr = logins["hr"]
    await _templates(ctx)
    await _budgets(ctx, hr)
    await _requisitions(ctx, logins)
    await _jobs(ctx, hr)
    apps = await _pipeline(ctx, hr)
    await _offers_and_onboarding(ctx, hr, apps)
    await _referral(ctx, hr)
    n = await ctx.db.applications.count_documents({})
    ctx.log(f"recruitment: {len(REQS)} requisitions, {len(JOBS)} postings, {n} applications, offers + 1 onboarding in progress")
