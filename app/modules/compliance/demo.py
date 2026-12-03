"""Compliance demo plug-in (ORDER 60): document types, requirement rules per cadre/designation, clinical credentials
(expiring in 30/60/90 days, pending, rejected, one lapsed registration raising a fitness-to-work block), employee
documents, an acknowledgement campaign + signature requests, ISO controls / certificates / findings and an audit pack.

Everything goes through the real API (HR Manager `hr` submits, the Super Admin verifies — never the submitter).
Direct DB writes (no API exists), kept to the minimum:
  * one verified registration credential (emp_029) is back-dated to have lapsed 5 days ago, so the gate raises a
    fitness-to-work block (no endpoint may back-date a verified credential).
"""
from __future__ import annotations

import datetime as dt

ORDER = 60
PDF = b"%PDF-1.4\n% HRMS demo document\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n"

DOC_TYPES = [  # code, label, attributes
    ("AADHAAR", "Aadhaar card", {"category": "identity", "sensitive": True}),
    ("PAN", "PAN card", {"category": "identity", "sensitive": True}),
    ("DEGREE", "Qualification certificate", {"category": "qualification"}),
    ("APPOINTMENT", "Appointment letter", {"category": "contract", "signing": "sign"}),
    ("MEDICAL_FITNESS", "Pre-employment medical fitness", {"category": "health", "sensitive": True, "has_expiry": True}),
    ("POLICE_VERIFICATION", "Police verification certificate", {"category": "statutory", "has_expiry": True}),
    ("EXPERIENCE", "Experience letter", {"category": "other"}),
]

CLINICAL = ["doctor", "nurse", "technician"]
REQUIREMENTS = [  # key, body (type_key resolved by the backend catalogue)
    ("creq_registration", {"name": "Professional council registration", "kind": "credential_type", "type_key": "registration",
                           "applies_to": {"cadres": CLINICAL}, "blocking": True, "grace_days": 0,
                           "validity_rule": "Valid council registration at all times (strict)"}),
    ("creq_bls", {"name": "BLS certification", "kind": "training", "type_key": "bls",
                  "applies_to": {"cadres": ["doctor", "nurse"]}, "blocking": True, "grace_days": 15,
                  "validity_rule": "Re-certify every 2 years"}),
    ("creq_acls", {"name": "ACLS certification (critical care)", "kind": "training", "type_key": "acls",
                   "applies_to": {"cadres": ["doctor", "nurse"], "department_ids": ["dep_icu", "dep_er"]}, "blocking": False,
                   "grace_days": 30, "validity_rule": "Re-certify every 2 years"}),
    ("creq_nrp", {"name": "Neonatal resuscitation (NRP)", "kind": "training", "type_key": "nrp",
                  "applies_to": {"cadres": ["nurse"], "department_ids": ["dep_nicu"]}, "blocking": False, "grace_days": 30,
                  "validity_rule": "Every 2 years"}),
    ("creq_medical", {"name": "Pre-employment medical fitness", "kind": "document_type", "type_key": "MEDICAL_FITNESS",
                      "applies_to": {}, "blocking": False, "grace_days": 30, "validity_rule": "Annual health check"}),
    ("creq_degree", {"name": "Qualification certificate on file", "kind": "document_type", "type_key": "DEGREE",
                     "applies_to": {"cadres": CLINICAL}, "blocking": False, "grace_days": 60, "validity_rule": "Once"}),
]

# employee, catalogue key, number, issue offset (days), expiry offset (days), outcome: verified | pending | rejected
CREDENTIALS = [
    ("emp_008", "bls", "AHA-BLS-88231", -700, 25, "verified"),        # nurse demo login: expiring in ~30 days
    ("emp_008", "acls", "AHA-ACLS-55102", -300, 400, "verified"),
    ("emp_011", "bls", "AHA-BLS-90114", -650, 55, "verified"),        # 60-day window
    ("emp_011", "acls", "AHA-ACLS-61200", -400, 330, "verified"),
    ("emp_017", "bls", "AHA-BLS-77120", -620, 85, "verified"),        # 90-day window
    ("emp_023", "bls", "AHA-BLS-71007", -730, -10, "verified"),       # expired 10 days ago -> in grace (15 days)
    ("emp_023", "acls", "AHA-ACLS-70991", -200, 500, "verified"),
    ("emp_021", "bls", "AHA-BLS-66001", -100, 600, "verified"),
    ("emp_021", "nrp", "IAP-NRP-2291", -340, 20, "verified"),         # NICU nurse: NRP expiring in ~3 weeks
    ("emp_029", "bls", "AHA-BLS-54012", -300, 420, "verified"),
    ("emp_005", "bls", "AHA-BLS-49003", -200, 520, "verified"),
    ("emp_004", "bls", "AHA-BLS-40110", -150, 560, "verified"),
    ("emp_004", "acls", "AHA-ACLS-40111", -150, 560, "verified"),
    ("emp_003", "bls", "AHA-BLS-30003", -90, 640, "verified"),
    ("emp_003", "acls", "AHA-ACLS-30004", -90, 640, "verified"),
    ("emp_009", "bls", "AHA-BLS-30909", -400, 320, "verified"),
    ("emp_009", "acls", "AHA-ACLS-30910", -400, 45, "verified"),      # doctor: ACLS 45 days
    ("emp_002", "bls", "AHA-BLS-20002", -250, 470, "verified"),
    ("emp_018", "bls", "AHA-BLS-21818", -500, 230, "verified"),
    ("emp_026", "bls", "AHA-BLS-22626", -100, 620, "verified"),
    ("emp_020", "bls", "AHA-BLS-12020", -60, 660, "verified"),
    ("emp_020", "nrp", "IAP-NRP-1020", -60, 660, "verified"),
    ("emp_024", "bls", "AHA-BLS-32424", -30, 700, "verified"),
    ("emp_024", "acls", "AHA-ACLS-32425", -30, 700, "verified"),
    ("emp_015", "bls", "AHA-BLS-91515", -20, 710, "pending"),         # probation nurse: awaiting verification
    ("emp_025", "bls", "AHA-BLS-92525", -10, 720, "pending"),
    ("emp_025", "acls", "ACLS-UNREAD-25", -10, 720, "rejected"),      # intern: illegible copy rejected
    ("emp_012", "radiation_safety", "AERB-RS-1212", -500, 60, "verified"),
]

# employee, document type, title, expiry offset (or None), outcome
DOCUMENTS = [
    ("emp_008", "DEGREE", "B.Sc Nursing degree certificate", None, "verified"),
    ("emp_008", "MEDICAL_FITNESS", "Annual health check 2026", 200, "verified"),
    ("emp_008", "AADHAAR", "Aadhaar card", None, "verified"),
    ("emp_008", "APPOINTMENT", "Appointment letter", None, "verified"),
    ("emp_011", "DEGREE", "B.Sc Nursing degree certificate", None, "verified"),
    ("emp_011", "MEDICAL_FITNESS", "Annual health check 2026", 40, "verified"),
    ("emp_003", "DEGREE", "MBBS & MD certificates", None, "verified"),
    ("emp_003", "MEDICAL_FITNESS", "Annual health check 2026", 150, "verified"),
    ("emp_004", "DEGREE", "M.Sc Nursing certificate", None, "verified"),
    ("emp_004", "MEDICAL_FITNESS", "Annual health check 2026", 90, "verified"),
    ("emp_013", "DEGREE", "DMLT diploma", None, "verified"),
    ("emp_013", "POLICE_VERIFICATION", "Police verification", 300, "pending"),
    ("emp_014", "AADHAAR", "Aadhaar card", None, "verified"),
    ("emp_014", "MEDICAL_FITNESS", "Pre-employment medical", 20, "pending"),
    ("emp_015", "DEGREE", "GNM diploma", None, "pending"),
    ("emp_015", "MEDICAL_FITNESS", "Pre-employment medical", 330, "rejected"),
    ("emp_029", "DEGREE", "B.Sc Nursing degree certificate", None, "verified"),
    ("emp_001", "EXPERIENCE", "Experience letter — previous employer", None, "verified"),
    ("emp_017", "DEGREE", "B.Sc Nursing degree certificate", None, "pending"),
]


def _day(offset: int) -> str:
    return (dt.date.today() + dt.timedelta(days=offset)).isoformat()


async def _doc_types(ctx) -> None:
    have = {m["code"] for m in ctx.ok(await ctx.client.get("/admin/master/document_type", params={"page_size": 200}))["items"]}
    for i, (code, label, attrs) in enumerate(DOC_TYPES):
        if code not in have:
            ctx.ok(await ctx.client.post("/admin/master/document_type", json={"code": code, "label": label, "attributes": attrs,
                                                                               "sort_order": i}), 201)


async def _requirements(ctx, hr: dict) -> None:
    existing = {r["name"]: r["id"] for r in ctx.ok(await ctx.client.get("/compliance/requirements", headers=hr))}
    for key, body in REQUIREMENTS:
        if body["name"] in existing:
            await ctx.remember(key, existing[body["name"]], kind="compliance_requirement")
            continue
        b = {**body, "applies_to": {k: ([ctx.id(x) for x in v] if k == "department_ids" else v) for k, v in body["applies_to"].items()}}
        r = ctx.ok(await ctx.client.post("/compliance/requirements", headers=hr, json=b), 201)
        await ctx.remember(key, r["id"], kind="compliance_requirement")


async def _credentials(ctx, hr: dict) -> None:
    types = {t["key"]: t for t in ctx.ok(await ctx.client.get("/compliance/credential-types", headers=hr))}
    auth_for = {"bls": "aha", "acls": "aha", "nrp": "iap", "radiation_safety": "aerb"}
    for emp, key, number, iss, exp, outcome in CREDENTIALS:
        eid = ctx.id(emp)
        t = types[key]
        if await ctx.db.employee_credentials.find_one({"employee_id": eid, "number": number}):
            continue
        cred = ctx.ok(await ctx.client.post("/compliance/credentials", headers=hr, data={
            "employee_id": eid, "cred_type": key, "number": number, "issue_date": _day(iss), "expiry_date": _day(exp),
            "authority_id": auth_for.get(key, "")}, files={"file": (f"{number}.pdf", PDF, "application/pdf")}), 201)
        if outcome == "pending":
            continue
        body = {"decision": outcome, "method": "primary_source" if t.get("primary_source_required") else "document_review",
                "remarks": "Demo: original sighted, details match" if outcome == "verified" else "Copy is illegible — please upload a clear scan",
                "primary_source_confirmed": bool(t.get("primary_source_required")),
                "source_ref": "AERB-ELORA-DEMO" if t.get("primary_source_required") else None}
        ctx.ok(await ctx.client.post(f"/compliance/credentials/{cred['id']}/verify", json=body))  # verified by the Super Admin


async def _lapsed_registration(ctx, hr: dict) -> None:
    """emp_029's council registration lapsed 5 days ago -> strict blocking rule raises a fitness-to-work block;
    a renewal has been submitted and waits in the verification queue."""
    eid = ctx.id("emp_029")
    reg = await ctx.db.employee_credentials.find_one({"employee_id": eid, "type": "registration", "renews": None,
                                                      "superseded": {"$ne": True}})
    if not reg:
        return
    lapsed = _day(-5)
    if reg.get("expiry_date") != lapsed and not await ctx.db.fitness_blocks.find_one({"employee_id": eid}):
        # Direct write: no API back-dates a verified credential (see module docstring).
        await ctx.db.employee_credentials.update_one({"_id": reg["_id"]}, {"$set": {"expiry_date": lapsed, "issue_date": _day(-1830),
                                                                                    "status": "restricted"}})
    ctx.ok(await ctx.client.post(f"/compliance/status/employees/{eid}/evaluate", headers=hr))
    if not await ctx.db.employee_credentials.find_one({"renews": reg["_id"]}):
        ctx.ok(await ctx.client.post(f"/compliance/credentials/{reg['_id']}/renew", headers=hr, data={
            "issue_date": _day(-2), "expiry_date": _day(1825), "number": reg.get("number") or "KNC-RENEWAL"},
            files={"file": ("registration-renewal.pdf", PDF, "application/pdf")}), 201)


async def _documents(ctx, hr: dict) -> None:
    for emp, dtype, title, exp, outcome in DOCUMENTS:
        eid = ctx.id(emp)
        if await ctx.db.employee_documents.find_one({"employee_id": eid, "document_type": dtype, "deleted": {"$ne": True}}):
            continue
        data = {"document_type": dtype, "title": title}
        if exp is not None:
            data["expiry_date"] = _day(exp)
        doc = ctx.ok(await ctx.client.post(f"/employees/{eid}/documents", headers=hr, data=data,
                                           files={"file": (f"{dtype.lower()}.pdf", PDF + title.encode(), "application/pdf")}), 201)
        if outcome != "pending":
            ctx.ok(await ctx.client.post(f"/documents/{doc['id']}/verify", json={
                "decision": outcome, "remarks": None if outcome == "verified" else "Report is older than 12 months — upload a current one"}))


async def _baseline(ctx, hr: dict) -> None:
    """Everyone else holds the basics (medical fitness, qualification for clinical staff, BLS for doctors/nurses) so the
    dashboard shows a realistic, mostly-compliant workforce rather than a wall of 'missing'."""
    from app.modules.core_hr.demo import DES, RAW
    for n, (key, *_rest) in enumerate(RAW, start=1):
        eid = ctx.id(key)
        des = DES[RAW[n - 1][6]]
        wanted = [("MEDICAL_FITNESS", "Annual health check 2026", 120 + n * 8)]
        if des[4]:
            wanted.append(("DEGREE", f"{des[2]} qualification certificate", None))
        for dtype, title, exp in wanted:
            if await ctx.db.employee_documents.find_one({"employee_id": eid, "document_type": dtype, "deleted": {"$ne": True}}):
                continue
            data = {"document_type": dtype, "title": title, **({"expiry_date": _day(exp)} if exp else {})}
            doc = ctx.ok(await ctx.client.post(f"/employees/{eid}/documents", headers=hr, data=data,
                                               files={"file": (f"{dtype.lower()}.pdf", PDF + key.encode(), "application/pdf")}), 201)
            ctx.ok(await ctx.client.post(f"/documents/{doc['id']}/verify", json={"decision": "verified"}))
        if des[3] in ("doctor", "nurse") and not await ctx.db.employee_credentials.find_one(
                {"employee_id": eid, "type": "training", "name": {"$regex": "^BLS$", "$options": "i"}}):
            cred = ctx.ok(await ctx.client.post("/compliance/credentials", headers=hr, data={
                "employee_id": eid, "cred_type": "bls", "number": f"AHA-BLS-{60000 + n}", "issue_date": _day(-200),
                "expiry_date": _day(300 + n * 10), "authority_id": "aha"},
                files={"file": ("bls.pdf", PDF, "application/pdf")}), 201)
            ctx.ok(await ctx.client.post(f"/compliance/credentials/{cred['id']}/verify",
                                         json={"decision": "verified", "method": "document_review", "remarks": "Demo: eCard verified"}))


async def _esign(ctx, hr: dict) -> None:
    if "cmp_hand_hygiene" not in ctx.ids:
        camp = ctx.ok(await ctx.client.post("/compliance/ack-campaigns", headers=hr, json={
            "title": "Hand Hygiene Policy v4", "document_title": "Hand Hygiene & Infection Control Policy", "version": "v4.0",
            "due_date": _day(14), "cadres": ["doctor", "nurse"]}), 201)
        await ctx.remember("cmp_hand_hygiene", camp["id"], kind="ack_campaign")
        for user in ("nurse", "head", "doctor"):
            ctx.ok(await ctx.client.post(f"/compliance/ack-campaigns/{camp['id']}/acknowledge",
                                         headers=await ctx.login_as(user), json={"confirm": True}))
    if "cmp_code_conduct" not in ctx.ids:
        camp = ctx.ok(await ctx.client.post("/compliance/ack-campaigns", headers=hr, json={
            "title": "Code of Conduct 2026", "document_title": "Code of Conduct", "version": "2026.1", "due_date": _day(30)}), 201)
        await ctx.remember("cmp_code_conduct", camp["id"], kind="ack_campaign")
    if "sig_oncall_amendment" not in ctx.ids:
        sr = ctx.ok(await ctx.client.post("/compliance/signature-requests", headers=hr, json={
            "title": "Contract amendment — on-call allowance", "mode": "sign", "routing": "sequential", "deadline": _day(7),
            "signers": [{"employee_id": ctx.id("emp_008"), "order": 1, "role": "signer"},
                        {"employee_id": ctx.id("emp_004"), "order": 2, "role": "countersigner"}]}), 201)
        await ctx.remember("sig_oncall_amendment", sr["id"], kind="signature_request")
    if "sig_nda_lab" not in ctx.ids:
        sr = ctx.ok(await ctx.client.post("/compliance/signature-requests", headers=hr, json={
            "title": "Patient data confidentiality undertaking", "mode": "ack", "routing": "parallel", "deadline": _day(10),
            "signers": [{"employee_id": ctx.id("emp_013"), "order": 1, "role": "acknowledger"},
                        {"employee_id": ctx.id("emp_003"), "order": 1, "role": "acknowledger"}]}), 201)
        await ctx.remember("sig_nda_lab", sr["id"], kind="signature_request")
        ctx.ok(await ctx.client.post(f"/compliance/signature-requests/{sr['id']}/acknowledge", headers=await ctx.login_as("tech"),
                                     json={"consent": True, "typed_name": "Deepa Kulkarni"}))
    if "sig_offer_addendum" not in ctx.ids:
        sr = ctx.ok(await ctx.client.post("/compliance/signature-requests", headers=hr, json={
            "title": "Probation extension letter", "mode": "sign", "routing": "sequential", "deadline": _day(5), "send": False,
            "signers": [{"employee_id": ctx.id("emp_015"), "order": 1, "role": "signer"}]}), 201)
        await ctx.remember("sig_offer_addendum", sr["id"], kind="signature_request")


async def _iso(ctx, hr: dict) -> None:
    items = [
        ("iso_qms_review", {"title": "Quality management system — management review", "standard": "ISO 9001:2015", "control_ref": "9.3",
                            "owner_employee_id": ctx.id("emp_001"), "review_frequency": "quarterly", "next_review_date": _day(20)}),
        ("iso_credentialing", {"title": "Staff credentialing & privileging", "standard": "NABH 5th Ed.", "control_ref": "HRM.7",
                               "owner_employee_id": ctx.id("emp_001"), "review_frequency": "annual", "next_review_date": _day(-5)}),
        ("iso_infosec", {"title": "Information security policy", "standard": "ISO 27001:2022", "control_ref": "A.5.1",
                         "owner_employee_id": ctx.id("emp_007"), "review_frequency": "annual", "next_review_date": _day(120)}),
    ]
    for key, body in items:
        if key not in ctx.ids:
            it = ctx.ok(await ctx.client.post("/compliance/items", headers=hr, json=body), 201)
            await ctx.remember(key, it["id"], kind="compliance_item")
            if key == "iso_qms_review":
                ctx.ok(await ctx.client.post(f"/compliance/items/{it['id']}/evidence", headers=hr, data={"note": "Q3 review minutes"},
                                             files={"file": ("qms-review-minutes.pdf", PDF, "application/pdf")}), 201)
    certs = [
        ("cert_nabh", {"title": "NABH full accreditation", "standard": "NABH", "issuer": "National Accreditation Board for Hospitals",
                       "certificate_no": "NABH-H-2024-0815", "issue_date": _day(-1020), "expiry_date": _day(75),
                       "scope": "City General Hospital — all clinical services"}),
        ("cert_iso9001", {"title": "ISO 9001:2015 certification", "standard": "ISO 9001:2015", "issuer": "BSI India",
                          "certificate_no": "FS-998877", "issue_date": _day(-300), "expiry_date": _day(795), "scope": "Hospital administration & HR"}),
        ("cert_fire_noc", {"title": "Fire safety NOC", "standard": "Statutory", "issuer": "Karnataka State Fire & Emergency Services",
                           "certificate_no": "KSFES-BLR-2025-4471", "issue_date": _day(-375), "expiry_date": _day(-10), "scope": "Main block"}),
    ]
    for key, data in certs:
        if key not in ctx.ids:
            c = ctx.ok(await ctx.client.post("/compliance/certificates", headers=hr, data={**data, "item_id": ctx.ids.get("iso_qms_review") if key == "cert_iso9001" else ""},
                                             files={"file": (f"{key}.pdf", PDF, "application/pdf")}), 201)
            await ctx.remember(key, c["id"], kind="compliance_certificate")
    findings = [
        ("fnd_psv", {"source": "NABH mock survey", "severity": "high", "item_id": ctx.ids.get("iso_credentialing"),
                     "description": "Primary-source verification evidence missing for 3 nursing registrations",
                     "owner_employee_id": ctx.id("emp_001"), "due_date": _day(10)}),
        ("fnd_fire_drill", {"source": "internal_audit", "severity": "medium",
                            "description": "Night-shift fire drill records incomplete for Q3", "owner_employee_id": ctx.id("emp_004"),
                            "due_date": _day(-3)}),
        ("fnd_hand_hygiene", {"source": "internal_audit", "severity": "low",
                              "description": "Hand hygiene audit results not displayed in ICU", "owner_employee_id": ctx.id("emp_004"),
                              "due_date": _day(5), "remediation": "Results board installed at ICU entrance; monthly refresh"}),
    ]
    for key, body in findings:
        if key in ctx.ids:
            continue
        f = ctx.ok(await ctx.client.post("/compliance/findings", headers=hr, json={k: v for k, v in body.items() if v is not None}), 201)
        await ctx.remember(key, f["id"], kind="compliance_finding")
        if key == "fnd_hand_hygiene":
            ctx.ok(await ctx.client.post(f"/compliance/findings/{f['id']}/evidence", headers=hr,
                                         files={"file": ("icu-board-photo.pdf", PDF, "application/pdf")}), 201)
            ctx.ok(await ctx.client.post(f"/compliance/findings/{f['id']}/close", headers=hr,
                                         json={"closure_note": "Board installed and verified on ward round"}))


async def _audit_pack(ctx, hr: dict) -> None:
    if "pack_nabh" in ctx.ids:
        return
    job = ctx.ok(await ctx.client.post("/compliance/audit-packs", headers=hr, json={
        "name": "NABH surveillance — HRM chapter", "standard": "NABH", "facility_id": ctx.id("fac_main"),
        "sections": ["staff", "credentials", "trainings", "acknowledgements", "fitness_blocks", "compliance_status"]}), 201)
    await ctx.remember("pack_nabh", job["id"], kind="audit_pack")


async def seed_demo(ctx) -> None:
    hr = await ctx.login_as("hr")
    await _doc_types(ctx)
    await _requirements(ctx, hr)
    await _credentials(ctx, hr)
    await _lapsed_registration(ctx, hr)
    await _documents(ctx, hr)
    await _baseline(ctx, hr)
    await ctx.client.post("/compliance/status/evaluate", headers=hr)
    await _esign(ctx, hr)
    await _iso(ctx, hr)
    await _audit_pack(ctx, hr)
    blocks = await ctx.db.fitness_blocks.count_documents({"status": "active"})
    ctx.log(f"requirements {len(REQUIREMENTS)}, credentials {len(CREDENTIALS)}, documents {len(DOCUMENTS)}, "
            f"active fitness blocks {blocks}, campaigns 2, signature requests 3, ISO items 3 / certificates 3 / findings 3")
