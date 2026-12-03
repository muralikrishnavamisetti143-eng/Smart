"""Module 12 — Document & Compliance (+ 31.14 ISO & Compliance)."""
import asyncio
import datetime as dt
import io
import zipfile

from app.core.database import db
from app.core.utils import new_id, today_local, utcnow
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
PDF = b"%PDF-1.4\n% compliance test document\n"


def _iso(days: int) -> str:
    return (today_local() + dt.timedelta(days=days)).isoformat()


async def _wait(pred, timeout: float = 3.0):
    """Event handlers run as background tasks; poll briefly."""
    for _ in range(int(timeout / 0.05)):
        if await pred():
            return True
        await asyncio.sleep(0.05)
    return False


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["e"] = await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name="Gated")
    S["e2"] = await make_active_employee(client, admin, org, manager_id=S["head"]["_id"], first_name="Override")
    off = await make_active_employee(client, admin, org, dept="adm", manager_id=S["head"]["_id"], first_name="Officer")
    S["officer_emp"] = off
    role = await db.roles.find_one({"code": "hr_manager"})
    user = await db.users.find_one({"employee_id": off["id"]})
    await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"], "scope": {}})
    S["officer_user"] = user["_id"]
    S["h_off"] = await login_as(client, off["id"])
    S["h_e"] = await login_as(client, S["e"]["id"])
    S["h_e2"] = await login_as(client, S["e2"]["id"])
    S["admin_user"] = (await db.users.find_one({"email": "admin@hospital.local"}))["_id"]
    r = await client.post("/shifts", headers=admin, json={"code": "M", "name": "Morning", "type": "morning",
                                                          "blocks": [{"start": "07:00", "end": "15:00"}],
                                                          "effective_from": "2026-01-01"})
    assert r.status_code in (201, 409), r.text  # 409: shift already created by another suite in the same DB
    S["roster"] = await ok(await client.post("/rosters", headers=admin, json={
        "department_id": org["icu"]["id"], "period_start": "2027-03-01", "period_end": "2027-03-07"}), 201)
    # a future shift that will need reallocation once the block is raised
    S["a0"] = await ok(await client.post(f"/rosters/{S['roster']['id']}/assignments", headers=admin,
                                         json={"employee_id": S["e"]["id"], "date": "2027-03-01", "shift_code": "M"}), 201)


async def test_requirement_raises_fitness_block(client, admin):
    org, eid = S["org"], S["e"]["id"]
    r = await client.post("/compliance/requirements", headers=S["h_e"], json={"name": "x", "kind": "training", "training_code": "BLS"})
    assert r.status_code == 403
    req = await ok(await client.post("/compliance/requirements", headers=admin, json={
        "name": "Council registration", "kind": "credential_type", "credential_type": "registration",
        "applies_to": {"department_types": ["icu"], "designation_ids": [org["clerk"]["id"]]},
        "blocking": True, "grace_days": 0, "primary_source_required": True}), 201)
    S["req"] = req
    assert req["evaluation"]["non_compliant"] >= 2
    st = await ok(await client.get(f"/compliance/status/employees/{eid}", headers=admin))
    assert st["state"] == "non_compliant" and "Council registration" in st["blocking_failures"]
    assert len(st["active_blocks"]) == 1
    block = st["active_blocks"][0]
    S["block"] = block
    assert block["status"] == "active" and block["requirement_id"] == req["id"]
    # idempotent: re-evaluating never double-raises
    await ok(await client.post(f"/compliance/status/employees/{eid}/evaluate", headers=admin))
    assert await db.fitness_blocks.count_documents({"employee_id": eid, "status": "active"}) == 1
    assert await db.outbox.count_documents({"event": "fitness_block.raised", "payload.employee_id": eid}) == 1
    # existing future shift flagged (not cancelled)
    a0 = await db.roster_assignments.find_one({"_id": S["a0"]["id"]})
    assert a0["status"] == "assigned" and a0["reallocation_required"] is True and a0["fitness_block_id"] == block["id"]
    det = await ok(await client.get(f"/compliance/fitness-blocks/{block['id']}", headers=admin))
    assert any(a["id"] == S["a0"]["id"] for a in det["affected_assignments"])
    # system notifications to employee + manager
    assert await db.notifications.count_documents({"event": "fitness_block.raised"}) >= 2
    # Shifts honours the gate
    r = await client.post(f"/rosters/{S['roster']['id']}/assignments", headers=admin,
                          json={"employee_id": eid, "date": "2027-03-03", "shift_code": "M"})
    assert r.json()["error"]["code"] == "FITNESS_BLOCKED"
    me = await ok(await client.get("/compliance/status/me", headers=S["h_e"]))
    assert me["state"] == "non_compliant" and me["fitness_block"]["status"] == "active"
    chk = await ok(await client.get(f"/compliance/fitness-blocks/check/{eid}", headers=admin))
    assert chk["blocked"] is True
    # employee sees only own blocks
    mine = await ok(await client.get("/compliance/fitness-blocks", headers=S["h_e"]))
    assert {b["employee_id"] for b in mine["items"]} == {eid}


async def test_renewal_and_verification_clears_block(client, admin):
    eid = S["e"]["id"]
    cred = await ok(await client.post(f"/employees/{eid}/credentials", headers=S["h_e"], json={
        "type": "registration", "name": "Council registration", "number": "KNC-123", "issue_date": "2026-01-01",
        "expiry_date": "2031-01-01"}), 201)
    # employee cannot verify (no permission); submitter can never verify
    r = await client.post(f"/compliance/credentials/{cred['id']}/verify", headers=S["h_e"], json={"decision": "verified"})
    assert r.status_code == 403
    own = await ok(await client.post(f"/employees/{S['officer_emp']['id']}/credentials", headers=S["h_off"], json={
        "type": "licence", "name": "Own", "number": "X1"}), 201)
    r = await client.post(f"/compliance/credentials/{own['id']}/verify", headers=S["h_off"], json={"decision": "verified"})
    assert r.json()["error"]["code"] == "SELF_VERIFICATION_FORBIDDEN"
    # primary source required by the rule
    r = await client.post(f"/compliance/credentials/{cred['id']}/verify", headers=S["h_off"], json={"decision": "verified"})
    assert r.json()["error"]["code"] == "PRIMARY_SOURCE_REQUIRED"
    queue = await ok(await client.get("/compliance/credentials", headers=S["h_off"], params={"verification_status": "pending"}))
    assert any(c["id"] == cred["id"] for c in queue["items"])
    res = await ok(await client.post(f"/compliance/credentials/{cred['id']}/verify", headers=S["h_off"], json={
        "decision": "verified", "method": "primary_source", "source_ref": "KNC-REG-LOOKUP-1",
        "authority_values": {"number": "KNC-123A"}}))
    assert res["compliance_state"] == "compliant"
    c = res["credential"]
    assert c["number"] == "KNC-123A" and c["discrepancy_flag"] is True and c["primary_source_confirmed"] is True
    blk = await db.fitness_blocks.find_one({"_id": S["block"]["id"]})
    assert blk["status"] == "cleared" and blk["cleared_by_method"] == "renewed_verified" and blk["cleared_at"]
    assert await db.outbox.count_documents({"event": "fitness_block.cleared", "payload.block_id": blk["_id"]}) == 1
    a0 = await db.roster_assignments.find_one({"_id": S["a0"]["id"]})
    assert a0["reallocation_required"] is False and "fitness_block_id" not in a0
    # wrong state -> 409
    r = await client.post(f"/compliance/credentials/{cred['id']}/verify", headers=S["h_off"], json={"decision": "verified", "method": "primary_source"})
    assert r.status_code == 409
    await ok(await client.post(f"/rosters/{S['roster']['id']}/assignments", headers=admin,
                               json={"employee_id": eid, "date": "2027-03-03", "shift_code": "M"}), 201)
    vers = await ok(await client.get(f"/compliance/credentials/{cred['id']}/verifications", headers=admin))
    assert vers[0]["method"] == "primary_source" and vers[0]["verifier"] == S["officer_user"]
    S["cred"] = cred


async def test_override_flow(client, admin):
    e2 = S["e2"]["id"]
    await ok(await client.post(f"/compliance/status/employees/{e2}/evaluate", headers=admin))
    blk = await db.fitness_blocks.find_one({"employee_id": e2, "status": "active"})
    assert blk
    r = await client.post(f"/compliance/fitness-blocks/{blk['_id']}/override", headers=S["h_e2"],
                          json={"reason": "I need to work my shift", "valid_until": _iso(3)})
    assert r.status_code == 403
    r = await client.post(f"/compliance/fitness-blocks/{blk['_id']}/override", headers=S["h_off"], json={"reason": "short", "valid_until": _iso(3)})
    assert r.status_code == 422
    r = await client.post(f"/compliance/fitness-blocks/{blk['_id']}/override", headers=S["h_off"],
                          json={"reason": "Registry outage; registration confirmed by phone", "valid_until": _iso(60)})
    assert r.json()["error"]["code"] == "OVERRIDE_TOO_LONG"
    res = await ok(await client.post(f"/compliance/fitness-blocks/{blk['_id']}/override", headers=S["h_off"],
                                     json={"reason": "Registry outage; registration confirmed by phone", "valid_until": _iso(3)}))
    assert res["status"] == "cleared" and res["cleared_by_method"] == "override" and res["override_by"] == S["officer_user"]
    assert res["gate_still_blocked"] is False
    # override in force: re-evaluation does not re-raise
    await ok(await client.post(f"/compliance/status/employees/{e2}/evaluate", headers=admin))
    assert await db.fitness_blocks.count_documents({"employee_id": e2, "status": "active"}) == 0
    r = await client.post(f"/compliance/fitness-blocks/{blk['_id']}/override", headers=S["h_off"],
                          json={"reason": "Registry outage; registration confirmed by phone", "valid_until": _iso(3)})
    assert r.status_code == 409
    await ok(await client.post(f"/rosters/{S['roster']['id']}/assignments", headers=admin,
                               json={"employee_id": e2, "date": "2027-03-04", "shift_code": "M"}), 201)
    assert await db.audit_logs.find_one({"action": "fitness_block.override", "entity_id": blk["_id"]})


async def test_ack_campaign_and_esign(client, admin):
    org = S["org"]
    files = {"file": ("infection-control.pdf", PDF, "application/pdf")}
    doc = await ok(await client.post("/compliance/documents", headers=admin, data={"title": "Infection Control Policy", "category": "policy",
                                                                                   "signing": "ack"}, files=files), 201)
    S["doc"] = doc
    v1 = doc["current_version"]
    camp = await ok(await client.post("/compliance/ack-campaigns", headers=admin, json={
        "document_id": doc["id"], "target": {"department_ids": [org["icu"]["id"]]}, "due_date": _iso(14)}), 201)
    assert camp["issued"] >= 2
    pending = await ok(await client.get("/compliance/acknowledgements/me", headers=S["h_e"]))
    ack = next(a for a in pending if a["campaign_id"] == camp["id"])
    r = await client.post(f"/compliance/acknowledgements/{ack['id']}/acknowledge", headers=S["h_e"], json={"consent": False})
    assert r.json()["error"]["code"] == "CONSENT_REQUIRED"
    res = await ok(await client.post(f"/compliance/acknowledgements/{ack['id']}/acknowledge",
                                     headers={**S["h_e"], "User-Agent": "HRMS-Mobile/1.0"}, json={"consent": True, "typed_name": "Gated User"}))
    ev = res["evidence"]
    assert res["status"] == "acknowledged" and ev["doc_hash"] == v1["hash"] and ev["user_agent"] == "HRMS-Mobile/1.0"
    assert ev["ip"] and ev["timestamp"] and ev["evidence_hash"]
    r = await client.post(f"/compliance/acknowledgements/{ack['id']}/acknowledge", headers=S["h_e"], json={"consent": True})
    assert r.status_code == 409
    prog = await ok(await client.get(f"/compliance/ack-campaigns/{camp['id']}/status", headers=admin))
    assert prog["acknowledged"] == 1 and prog["pending"] >= 1
    assert await db.outbox.find_one({"event": "ack.completed", "payload.acknowledgement_id": ack["id"]})
    # signed version is sealed
    r = await client.delete(f"/compliance/documents/{doc['id']}/versions/{v1['id']}", headers=admin)
    assert r.json()["error"]["code"] == "VERSION_SEALED"
    # a new version re-opens the requirement
    v2 = await ok(await client.post(f"/compliance/documents/{doc['id']}/versions", headers=admin,
                                    files={"file": ("ic-v2.pdf", PDF + b"v2", "application/pdf")}), 201)
    assert v2["version_no"] == 2 and v2["reopened_acknowledgements"] >= 2
    pending = await ok(await client.get("/compliance/acknowledgements/me", headers=S["h_e"]))
    assert any(a["campaign_id"] == camp["id"] and a["version_no"] == 2 for a in pending)
    # signature request: employee signs, officer countersigns (sequential)
    r = await client.post("/compliance/signature-requests", headers=admin, json={
        "document_id": doc["id"], "signers": [{"employee_id": S["e"]["id"]}, {"employee_id": S["e"]["id"], "order": 2}]})
    assert r.json()["error"]["code"] == "DUPLICATE_SIGNER"
    sr = await ok(await client.post("/compliance/signature-requests", headers=admin, json={
        "document_id": doc["id"], "routing": "sequential", "signers": [
            {"employee_id": S["e"]["id"], "order": 1}, {"user_id": S["officer_user"], "order": 2, "role": "countersigner"}]}), 201)
    mine = await ok(await client.get("/compliance/signature-requests", headers=S["h_e"], params={"assignee": "me"}))
    assert any(x["id"] == sr["id"] for x in mine["items"])
    r = await client.post(f"/compliance/signature-requests/{sr['id']}/sign", headers=S["h_off"], json={"consent": True, "typed_name": "Officer"})
    assert r.json()["error"]["code"] == "OUT_OF_ORDER"
    s1 = await ok(await client.post(f"/compliance/signature-requests/{sr['id']}/sign", headers=S["h_e"],
                                    json={"consent": True, "typed_name": "Gated User"}))
    assert s1["signature"]["doc_hash"] == v2["hash"] and s1["state"] in ("sent", "viewed")
    s2 = await ok(await client.post(f"/compliance/signature-requests/{sr['id']}/sign", headers=S["h_off"],
                                    json={"consent": True, "typed_name": "Officer"}))
    assert s2["state"] == "completed"
    rep = await ok(await client.get("/compliance/reports/acknowledgements", headers=admin))
    assert any(x["campaign_id"] == camp["id"] for x in rep)


async def test_iso_items_and_finding_lifecycle(client, admin):
    from app.modules.compliance.jobs import run_reminders
    owner = S["admin_user"]
    item = await ok(await client.post("/compliance/items", headers=admin, json={
        "title": "Information security policy review", "standard": "ISO 27001", "control_ref": "A.5.1", "owner_user_id": owner,
        "review_frequency": "annual", "next_review_date": _iso(5)}), 201)
    await ok(await client.post(f"/compliance/items/{item['id']}/evidence", headers=admin,
                               files={"file": ("isp.pdf", PDF, "application/pdf")}, data={"note": "signed ISP"}), 201)
    cert = await ok(await client.post("/compliance/certificates", headers=admin, data={
        "issuer": "BSI", "certificate_no": "IS-12345", "issue_date": "2024-01-01", "expiry_date": _iso(30),
        "standard": "ISO 27001", "item_id": item["id"]}, files={"file": ("cert.pdf", PDF, "application/pdf")}), 201)
    assert cert["status"] == "expiring"
    exp = await ok(await client.get("/compliance/expiring", headers=admin, params={"days": 60}))
    assert any(c["id"] == cert["id"] for c in exp["certificates"]) and any(i["id"] == item["id"] for i in exp["reviews_due"])
    reviewed = await ok(await client.post(f"/compliance/items/{item['id']}/review", headers=admin, json={"outcome": "effective"}))
    assert reviewed["next_review_date"] > _iso(300)
    f = await ok(await client.post("/compliance/findings", headers=admin, json={
        "item_id": item["id"], "source": "internal_audit", "severity": "high", "title": "Access reviews not evidenced",
        "description": "Quarterly access reviews missing for Q3", "owner_user_id": owner, "due_date": _iso(7)}), 201)
    r = await client.post(f"/compliance/findings/{f['id']}/close", headers=admin, json={"closure_note": "done now"})
    assert r.json()["error"]["code"] == "REMEDIATION_REQUIRED"
    await ok(await client.patch(f"/compliance/findings/{f['id']}", headers=admin, json={"remediation": "Run access review; automate quarterly"}))
    r = await client.post(f"/compliance/findings/{f['id']}/close", headers=admin, json={"closure_note": "done now"})
    assert r.json()["error"]["code"] == "EVIDENCE_REQUIRED"
    await ok(await client.post(f"/compliance/findings/{f['id']}/evidence", headers=admin,
                               files={"file": ("review.pdf", PDF, "application/pdf")}), 201)
    closed = await ok(await client.post(f"/compliance/findings/{f['id']}/close", headers=admin, json={"closure_note": "Evidence attached"}))
    assert closed["status"] == "closed" and closed["closure"]["on_time"] is True
    assert (await client.post(f"/compliance/findings/{f['id']}/close", headers=admin, json={"closure_note": "again!"})).status_code == 409
    stats = await run_reminders()
    assert stats["certificates"] >= 1
    assert (await run_reminders())["certificates"] == 0  # idempotent
    rep = await ok(await client.get("/compliance/reports/findings", headers=admin))
    assert rep["summary"]["high"]["closed"] >= 1


async def test_audit_pack_job(client, admin):
    from app.shared.files import read_bytes
    r = await client.post("/compliance/audit-packs", headers=S["h_e"], json={"standard": "NABH"})
    assert r.status_code == 403
    job = await ok(await client.post("/compliance/audit-packs", headers=admin, json={
        "standard": "NABH", "facility_id": S["org"]["facility"]["id"]}), 201)
    assert job["status"] == "completed" and job["download_url"] and job["counts"]["credentials"] >= 1
    z = zipfile.ZipFile(io.BytesIO(await read_bytes(job["file_id"])))
    names = set(z.namelist())
    assert {"MANIFEST.txt", "credentials.csv", "trainings.csv", "employee_documents.csv", "fitness_blocks.csv"} <= names
    assert "KNC-123A" in z.read("credentials.csv").decode("utf-8-sig")
    got = await ok(await client.get(f"/compliance/audit-packs/{job['id']}", headers=admin))
    assert got["status"] == "completed"
    assert await db.outbox.find_one({"event": "auditpack.ready", "payload.job_id": job["id"]})


async def test_retention_and_legal_hold(client, admin):
    old = utcnow() - dt.timedelta(days=365 * 10)
    ids = {}
    for key, eid in (("held", S["e"]["id"]), ("free", S["e2"]["id"])):
        ids[key] = new_id()
        await db.acknowledgements.insert_one({"_id": ids[key], "campaign_id": f"legacy-{key}", "document_id": "legacy",
                                              "document_version_id": "legacy", "employee_id": eid, "status": "acknowledged",
                                              "created_at": old})
    await ok(await client.post("/compliance/retention/policies", headers=admin, json={
        "name": "Acks 7y", "record_type": "acknowledgements", "retain_years": 7}), 201)
    await ok(await client.post("/compliance/legal-holds", headers=admin, json={
        "reason": "Litigation case 42", "employee_id": S["e"]["id"], "record_type": "acknowledgements"}), 201)
    dry = await ok(await client.post("/compliance/retention/run", headers=admin, json={"dry_run": True,
                                                                                     "record_types": ["acknowledgements"]}))
    rep = dry["report"][0]
    assert rep["eligible"] == 1 and rep["purged"] == 0 and rep["skipped_hold"][0]["record_id"] == ids["held"]
    assert not (await db.acknowledgements.find_one({"_id": ids["free"]})).get("purged")
    real = await ok(await client.post("/compliance/retention/run", headers=admin, json={"dry_run": False,
                                                                                      "record_types": ["acknowledgements"]}))
    assert real["report"][0]["purged"] == 1
    assert (await db.acknowledgements.find_one({"_id": ids["free"]}))["purged"] is True
    assert not (await db.acknowledgements.find_one({"_id": ids["held"]})).get("purged")


async def test_expiry_engine_and_reports(client, admin):
    from app.modules.compliance.jobs import run_expiry_engine
    cid = new_id()
    await db.employee_credentials.insert_one({"_id": cid, "employee_id": S["e2"]["id"], "type": "certification", "name": "ACLS",
                                              "expiry_date": _iso(5), "verification_status": "verified", "superseded": False,
                                              "created_at": utcnow()})
    s1 = await run_expiry_engine()
    assert s1["alerts"] >= 1 and s1["escalations"] >= 1
    s2 = await run_expiry_engine()
    assert s2["alerts"] == 0 and s2["escalations"] == 0
    assert await db.outbox.count_documents({"event": "credential.expiring", "payload.item_id": cid}) == 1
    rep = await ok(await client.get("/compliance/reports/credential-expiry", headers=admin, params={"days": 30}))
    assert any(r["credential_id"] == cid and r["bucket"] == "within_30" for r in rep["rows"])
    by_dept = await ok(await client.get("/compliance/reports/compliance-by-department", headers=admin))
    assert any(d["department_id"] == S["org"]["icu"]["id"] for d in by_dept)
    blocks = await ok(await client.get("/compliance/reports/fitness-blocks", headers=admin))
    assert any(b["cleared_by_method"] == "override" for b in blocks)
    dash = await ok(await client.get("/compliance/dashboard", headers=admin, params={"facility_id": S["org"]["facility"]["id"]}))
    assert dash["total"] >= 3 and dash["expiring_credentials"]["within_30"] >= 1
    reg = await ok(await client.get("/compliance/status", headers=admin, params={"department_id": S["org"]["icu"]["id"]}))
    assert reg["total"] >= 2


async def test_training_overdue_event(client, admin):
    from app.shared.events import publish
    await ok(await client.post("/compliance/requirements", headers=admin, json={
        "name": "BLS training", "kind": "training", "training_code": "BLS", "grace_days": 30,
        "applies_to": {"department_types": ["icu"], "designation_ids": [S["org"]["clerk"]["id"]]}}), 201)
    st = await ok(await client.get(f"/compliance/status/employees/{S['e']['id']}", headers=admin))
    assert st["state"] == "in_grace"
    await publish("training.overdue", {"employee_id": S["e"]["id"], "training_code": "BLS", "due_date": _iso(-1)})

    async def flipped():
        s = await db.compliance_status.find_one({"employee_id": S["e"]["id"]})
        return s and s["state"] == "non_compliant"
    assert await _wait(flipped)
    # non-blocking requirement -> no fitness block
    assert await db.fitness_blocks.count_documents({"employee_id": S["e"]["id"], "status": "active"}) == 0


# ---- integration endpoints (frontend contract) -------------------------------------------------------------
async def test_reference_catalogues(client, admin):
    r = await client.post("/admin/master/document_type", headers=admin, json={
        "code": "MEDFIT", "label": "Medical fitness", "attributes": {"category": "health", "sensitive": True, "has_expiry": True}})
    assert r.status_code in (201, 409), r.text
    types = await ok(await client.get("/compliance/document-types", headers=S["h_e"]))
    med = next(t for t in types if t["id"] == "MEDFIT")
    assert med["category"] == "health" and med["sensitive"] and med["has_expiry"] and med["signing"] == "none"
    creds = await ok(await client.get("/compliance/credential-types", headers=S["h_e"]))
    assert {"registration", "bls", "acls"} <= {c["key"] for c in creds}
    auths = await ok(await client.get("/compliance/authorities", headers=S["h_e"]))
    assert any(a["id"] == "aha" for a in auths)


async def test_credential_capture_resubmit_renew_and_queue(client, admin):
    e2 = S["e2"]["id"]
    pdf = {"file": ("bls.pdf", PDF, "application/pdf")}
    r = await client.post("/compliance/credentials", headers=S["h_e2"], files=pdf, data={
        "employee_id": S["e"]["id"], "cred_type": "bls", "number": "AHA-1", "issue_date": _iso(-10), "expiry_date": _iso(700)})
    assert r.status_code == 403  # self-service only for own record
    c = await ok(await client.post("/compliance/credentials", headers=S["h_e2"], files=pdf, data={
        "employee_id": e2, "cred_type": "bls", "number": "AHA-BLS-1", "issue_date": _iso(-10), "expiry_date": _iso(700),
        "authority_id": "aha"}), 201)
    assert c["cred_type"] == "bls" and c["type"] == "training" and c["name"] == "BLS" and c["status"] == "captured"
    assert c["authority_name"].startswith("American Heart") and c["evidence_file_name"] == "bls.pdf"
    assert c["can_verify"] is False and c["can_renew"] is True
    r = await client.post("/compliance/credentials", headers=S["h_e2"], files=pdf, data={
        "employee_id": e2, "cred_type": "bls", "number": "AHA-BLS-1", "issue_date": _iso(5), "expiry_date": _iso(700)})
    assert r.status_code == 422  # issue date in the future
    rej = await ok(await client.post(f"/compliance/credentials/{c['id']}/verify", headers=S["h_off"],
                                     json={"decision": "rejected", "remarks": "Blurred copy"}))
    assert rej["credential_view"]["status"] == "rejected" and rej["credential_view"]["reject_reason"] == "Blurred copy"
    again = await ok(await client.put(f"/compliance/credentials/{c['id']}", headers=S["h_e2"], data={"number": "AHA-BLS-1B"},
                                      files={"file": ("bls-clear.pdf", PDF, "application/pdf")}))
    assert again["verification_status"] == "pending" and again["number"] == "AHA-BLS-1B"
    v = await ok(await client.post(f"/compliance/credentials/{c['id']}/verify", headers=S["h_off"], json={"decision": "verified"}))
    assert v["credential_view"]["status"] == "active"
    r = await client.put(f"/compliance/credentials/{c['id']}", headers=S["h_e2"], data={"number": "X"})
    assert r.json()["error"]["code"] == "INVALID_STATE"
    r = await client.post(f"/compliance/credentials/{c['id']}/renew", headers=S["h_e2"], data={"issue_date": _iso(-1), "expiry_date": _iso(600)})
    assert r.status_code == 422  # must extend the current expiry
    ren = await ok(await client.post(f"/compliance/credentials/{c['id']}/renew", headers=S["h_e2"], files=pdf,
                                     data={"issue_date": _iso(-1), "expiry_date": _iso(1400)}), 201)
    assert ren["id"] == c["id"] and ren["pending_renewal"]["expiry_date"] == _iso(1400)
    r = await client.post(f"/compliance/credentials/{c['id']}/renew", headers=S["h_e2"], data={"issue_date": _iso(-1), "expiry_date": _iso(1500)})
    assert r.json()["error"]["code"] == "RENEWAL_PENDING"
    q = await ok(await client.get("/compliance/verification-queue", headers=S["h_off"]))
    row = next(x for x in q["credentials"] if x["id"] == c["id"])
    assert row["pending_renewal"] and row["can_verify"] is True
    assert (await client.get("/compliance/verification-queue", headers=S["h_e2"])).status_code == 403
    reg = await ok(await client.get("/compliance/credentials", headers=admin, params={"employee_id": e2}))
    assert all(x["id"] != ren["pending_renewal"]["id"] for x in reg["items"])  # renewal shown on the original only
    await ok(await client.post(f"/compliance/credentials/{ren['pending_renewal']['id']}/verify", headers=S["h_off"],
                               json={"decision": "verified"}))
    wallet = await ok(await client.get(f"/compliance/employees/{e2}/credentials", headers=S["h_e2"]))
    bls = [x for x in wallet["items"] if x["cred_type"] == "bls"]
    assert len(bls) == 1 and bls[0]["expiry_date"] == _iso(1400) and wallet["can_add"] is True
    assert any(r["name"] == "Council registration" for r in wallet["requirements"])
    act = await ok(await client.get("/compliance/credentials", headers=admin, params={"type": "bls", "status": "active"}))
    assert any(x["id"] == bls[0]["id"] for x in act["items"])
    assert (await client.get(f"/compliance/employees/{e2}/credentials", headers=S["h_e"])).status_code == 403


async def test_employee_document_library(client, admin):
    eid = S["e"]["id"]
    doc = await ok(await client.post(f"/employees/{eid}/documents", headers=S["h_off"], data={
        "document_type": "MEDFIT", "expiry_date": _iso(200), "title": "Annual health check", "reference_no": "HC-1"},
        files={"file": ("hc.pdf", PDF, "application/pdf")}), 201)
    lib = await ok(await client.get("/compliance/employee-documents", headers=S["h_off"], params={"status": "pending_verification", "q": "health"}))
    row = next(x for x in lib["items"] if x["id"] == doc["id"])
    assert row["title"] == "Annual health check" and row["type_name"] == "Medical fitness" and row["sensitive"] is True
    assert row["can_verify"] is False  # uploader
    assert (await client.get("/compliance/employee-documents", headers=S["h_e"])).status_code == 403
    mine = await ok(await client.get(f"/compliance/employees/{eid}/documents", headers=S["h_e"]))
    assert any(x["id"] == doc["id"] and x["locked"] is False for x in mine["items"]) and mine["can_upload"] is True
    r = await client.post(f"/documents/{doc['id']}/verify", headers=S["h_off"], json={"decision": "verified"})
    assert r.json()["error"]["code"] == "SELF_VERIFICATION_FORBIDDEN"
    await ok(await client.post(f"/documents/{doc['id']}/verify", headers=admin, json={"decision": "verified"}))
    v2 = await ok(await client.post(f"/employees/{eid}/documents", headers=S["h_e"], data={"document_type": "MEDFIT"},
                                    files={"file": ("hc2.pdf", PDF + b"2", "application/pdf")}), 201)
    assert v2["expiry_date"] == _iso(200) and v2["title"] == "Annual health check"  # carried to the new version
    det = await ok(await client.get(f"/compliance/employee-documents/{v2['id']}", headers=S["h_off"]))
    assert det["current_version_no"] == 2 and len(det["versions"]) == 2 and det["can_verify"] is True
    assert any("Verified" in h["action"] for h in det["history"])
    assert (await client.get(f"/compliance/employee-documents/{v2['id']}", headers=S["h_e2"])).status_code == 403


async def test_revoke_override(client, admin):
    e2 = S["e2"]["id"]
    blk = await db.fitness_blocks.find_one({"employee_id": e2, "cleared_by_method": "override"})
    active = await ok(await client.get("/compliance/fitness-blocks", headers=S["h_off"], params={"state": "active"}))
    row = next(b for b in active["items"] if b["id"] == blk["_id"])
    assert row["state"] == "overridden" and row["override_by_name"] and row["override_until"]
    r = await client.post(f"/compliance/fitness-blocks/{blk['_id']}/revoke-override", headers=S["h_e2"])
    assert r.status_code == 403
    res = await ok(await client.post(f"/compliance/fitness-blocks/{blk['_id']}/revoke-override", headers=S["h_off"]))
    assert res["state"] == "active" and res["id"] != blk["_id"]
    assert await db.fitness_blocks.count_documents({"employee_id": e2, "status": "active"}) == 1
    r = await client.post(f"/compliance/fitness-blocks/{blk['_id']}/revoke-override", headers=S["h_off"])
    assert r.status_code == 409
    assert await db.audit_logs.find_one({"action": "fitness_block.override_revoke", "entity_id": blk["_id"]})


async def test_esign_drafts_campaign_ack_and_remind(client, admin):
    sr = await ok(await client.post("/compliance/signature-requests", headers=S["h_off"], json={
        "title": "On-call allowance amendment", "mode": "sign", "routing": "sequential", "deadline": _iso(7), "send": False,
        "signers": [{"employee_id": S["e"]["id"], "order": 1}]}), 201)
    assert sr["state"] == "draft" and sr["title"] == "On-call allowance amendment" and sr["doc_hash"]
    mine = await ok(await client.get("/compliance/signature-requests", headers=S["h_e"], params={"involved": "true"}))
    assert all(x["id"] != sr["id"] for x in mine["items"])  # drafts are not visible to signers
    sent = await ok(await client.post(f"/compliance/signature-requests/{sr['id']}/send", headers=S["h_off"]))
    assert sent["state"] == "sent"
    assert (await client.post(f"/compliance/signature-requests/{sr['id']}/send", headers=S["h_off"])).status_code == 409
    mine = await ok(await client.get("/compliance/signature-requests", headers=S["h_e"], params={"involved": "true"}))
    row = next(x for x in mine["items"] if x["id"] == sr["id"])
    assert row["my_action"] == "sign" and row["created_by_name"] and row["events"]
    viewed = await ok(await client.post(f"/compliance/signature-requests/{sr['id']}/view", headers=S["h_e"]))
    assert viewed["state"] == "viewed" and viewed["signers"][0]["status"] == "viewed"
    camp = await ok(await client.post("/compliance/ack-campaigns", headers=S["h_off"], json={
        "title": "Visitor policy", "document_title": "Visitor & Access Policy", "version": "v2.1", "due_date": _iso(10),
        "cadres": ["admin"], "department_ids": [S["org"]["icu"]["id"]]}), 201)
    assert camp["issued"] >= 2
    assert (await client.get("/compliance/ack-campaigns", headers=S["h_e"])).status_code == 403
    my = await ok(await client.get("/compliance/ack-campaigns", headers=S["h_e"], params={"mine": "true"}))
    c = next(x for x in my["items"] if x["id"] == camp["id"])
    assert c["version"] == "v2.1" and c["i_am_targeted"] and not c["my_acknowledged"] and "Administrative" in c["target_label"]
    done = await ok(await client.post(f"/compliance/ack-campaigns/{camp['id']}/acknowledge", headers=S["h_e"], json={"confirm": True}))
    assert done["status"] == "acknowledged" and done["evidence"]["evidence_hash"]
    assert (await client.post(f"/compliance/ack-campaigns/{camp['id']}/acknowledge", headers=S["h_e"], json={"confirm": True})).status_code == 409
    assert (await client.post(f"/compliance/ack-campaigns/{camp['id']}/remind", headers=S["h_e"])).status_code == 403
    rem = await ok(await client.post(f"/compliance/ack-campaigns/{camp['id']}/remind", headers=S["h_off"], json={"confirm": True}))
    assert rem["reminded"] >= 1
    st = await ok(await client.get(f"/compliance/ack-campaigns/{camp['id']}/status", headers=S["h_off"]))
    assert any(d["id"] == S["e"]["id"] and d["version_acked"] == "v2.1" for d in st["done"])
    assert st["outstanding"] and all(o["reminded_at"] for o in st["outstanding"])


async def test_audit_pack_export_and_listing(client, admin):
    job = await ok(await client.post("/compliance/audit-packs", headers=admin, json={
        "name": "NABH HRM chapter", "standard": "NABH", "facility_id": S["org"]["facility"]["id"], "sections": ["staff", "credentials"]}), 201)
    lst = await ok(await client.get("/compliance/audit-packs", headers=admin))
    row = next(x for x in lst["items"] if x["id"] == job["id"])
    assert row["name"] == "NABH HRM chapter" and row["ui_status"] == "ready" and {m["name"] for m in row["manifest"]} == {"staff_register.csv", "credentials.csv"}
    exp = await ok(await client.post(f"/compliance/audit-packs/{job['id']}/export", headers=admin))
    assert exp["url"] and exp["file_name"].endswith(".zip")
    assert (await client.post(f"/compliance/audit-packs/{job['id']}/export", headers=S["h_e"])).status_code == 403
    assert await db.audit_logs.find_one({"action": "compliance.auditpack.export", "entity_id": job["id"]})


async def test_requirement_type_key_cadres_and_patch(client, admin):
    req = await ok(await client.post("/compliance/requirements", headers=admin, json={
        "name": "ACLS for nurses", "kind": "training", "type_key": "acls", "applies_to": {"cadres": ["nurse"]},
        "grace_days": 30, "validity_rule": "Every 2 years"}), 201)
    assert req["training_code"] == "ACLS"
    st = await ok(await client.get(f"/compliance/status/employees/{S['e']['id']}", headers=admin, params={"refresh": "true"}))
    assert all(i["requirement_id"] != req["id"] for i in st["items"])  # clerk is not in the nurse cadre
    await ok(await client.patch(f"/compliance/requirements/{req['id']}", headers=admin, json={
        "validity_rule": "Re-certify every 2 years", "applies_to": {"cadres": ["admin"]}}))
    lst = await ok(await client.get("/compliance/requirements", headers=admin))
    row = next(r for r in lst if r["id"] == req["id"])
    assert row["ui_kind"] == "training" and row["type_key"] == "acls" and row["version"] == 2
    assert row["validity_rule"] == "Re-certify every 2 years" and "Administrative" in row["applies_to_label"]
    assert row["applicable_count"] >= 2
    r = await client.post("/compliance/requirements", headers=admin, json={"name": "x", "kind": "training", "type_key": "nope"})
    assert r.status_code == 422


async def test_iso_owner_by_employee_and_free_text_source(client, admin):
    off = S["officer_emp"]["id"]
    item = await ok(await client.post("/compliance/items", headers=admin, json={
        "title": "Credentialing", "standard": "NABH", "control_ref": "HRM.7", "owner_employee_id": off,
        "review_frequency": "annual", "next_review_date": _iso(-2)}), 201)
    assert item["owner"]["id"] == off and item["ui_status"] == "overdue"
    f = await ok(await client.post("/compliance/findings", headers=admin, json={
        "source": "NABH mock survey", "severity": "medium", "description": "PSV evidence missing for two files",
        "owner_employee_id": off, "due_date": _iso(5), "item_id": item["id"]}), 201)
    assert f["title"] == "PSV evidence missing for two files" and f["owner_id"] == off and "HRM.7" in f["item_label"]
    cert = await ok(await client.post("/compliance/certificates", headers=admin, data={
        "title": "NABH accreditation", "issuer": "NABH", "certificate_no": "NABH-T-1", "issue_date": "2024-01-01", "expiry_date": _iso(40)}), 201)
    assert cert["title"] == "NABH accreditation" and cert["days_to_expiry"] == 40
    dash = await ok(await client.get("/compliance/dashboard", headers=admin))
    for k in ("credentials", "employees", "expiry_windows", "policy_ack", "departments", "expiring_soon", "certificates_expiring_90"):
        assert k in dash
    assert dash["certificates_expiring_90"] >= 1
