"""Foundation (auth, RBAC, audit) and Core HR end-to-end flows."""
from app.core.database import db
from tests.conftest import login
from tests.helpers import employee_body, make_active_employee, make_org, ok

S: dict = {}


async def test_auth_basics(client, admin):
    me = await ok(await client.get("/auth/me", headers=admin))
    assert me["roles"] == ["super_admin"] and me["home"] == "admin"
    r = await client.post("/auth/login", json={"email": "admin@hospital.local", "password": "wrong"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "invalid_credentials"
    assert (await client.get("/employees")).status_code == 401


async def test_org_setup(client, admin):
    S["org"] = await make_org(client, admin)
    r = await client.post("/org/departments", headers=admin, json={"name": "x", "code": "ICU", "facility_id": S["org"]["facility"]["id"]})
    assert r.json()["error"]["code"] == "DUPLICATE_CODE"


async def test_create_and_activate_head(client, admin):
    # first employee (top of hierarchy) needs no manager
    head = await make_active_employee(client, admin, S["org"], designation="head", first_name="Head")
    assert head["lifecycle_state"] == "probation" and head["employee_code"].startswith("KMH-")
    S["head"] = head
    await ok(await client.patch(f"/org/departments/{S['org']['icu']['id']}", headers=admin, json={"head_employee_id": head["id"]}))


async def test_duplicate_guard(client, admin):
    body = employee_body(S["org"], manager_id=S["head"]["id"], national_id="DUPNID0001")
    first = await ok(await client.post("/employees", headers=admin, json=body), 201)
    again = employee_body(S["org"], manager_id=S["head"]["id"], national_id="DUPNID0001")
    r = await client.post("/employees", headers=admin, json=again)
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_IDENTITY"
    S["pre"] = first


async def test_activation_blockers_and_clinical_gate(client, admin):
    nurse = await ok(await client.post("/employees", headers=admin, json=employee_body(
        S["org"], designation="nurse", manager_id=S["head"]["id"], first_name="Nina")), 201)
    r = await client.post(f"/employees/{nurse['id']}/activate", headers=admin)
    assert r.json()["error"]["code"] == "ACTIVATION_BLOCKED"
    missing = " ".join(r.json()["error"]["details"]["missing"])
    assert "registration" in missing
    await ok(await client.patch(f"/employees/{nurse['id']}", headers=admin, json={"clinical": {"registration_no": "KNC-1234", "council": "KNC"}}))
    cred = await ok(await client.post(f"/employees/{nurse['id']}/credentials", headers=admin, json={
        "type": "registration", "name": "Nursing Council Registration", "number": "KNC-1234",
        "issue_date": "2024-01-01", "expiry_date": "2029-01-01", "mandatory": True, "blocking": True}), 201)
    # submitter cannot verify own submission
    r = await client.post(f"/credentials/{cred['id']}/verify", headers=admin, json={"decision": "verified"})
    assert r.json()["error"]["code"] == "SELF_VERIFICATION_FORBIDDEN"
    # mark verified directly (second verifier is exercised in later suites)
    await db.employee_credentials.update_one({"_id": cred["id"]}, {"$set": {"verification_status": "verified"}})
    nurse = await ok(await client.post(f"/employees/{nurse['id']}/activate", headers=admin))
    assert nurse["lifecycle_state"] == "probation"
    S["nurse"] = nurse
    user = await db.users.find_one({"employee_id": nurse["id"]})
    assert user and user["must_change_password"]
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"must_change_password": False}})
    from app.core.security import hash_password
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"password_hash": hash_password("Nurse@1234")}})
    S["nurse_h"] = await login(client, user["email"], "Nurse@1234")


async def test_scoping_and_masking(client, admin):
    nh = S["nurse_h"]
    me = await ok(await client.get("/auth/me", headers=nh))
    assert set(me["roles"]) == {"employee", "nurse"}
    lst = await ok(await client.get("/employees", headers=nh))
    assert lst["total"] == 1 and lst["items"][0]["id"] == S["nurse"]["id"]
    r = await client.get(f"/employees/{S['head']['id']}", headers=nh)
    assert r.status_code == 403
    own = await ok(await client.get(f"/employees/{S['nurse']['id']}", headers=nh))
    assert own["identity"]["national_id"].startswith("X")  # masked for self
    full = await ok(await client.get(f"/employees/{S['nurse']['id']}", headers=admin))
    assert not full["identity"]["national_id"].startswith("XXXX")
    # employee must use change requests for own profile
    r = await client.patch(f"/employees/{S['nurse']['id']}", headers=nh, json={"contact": {"personal_phone": "1"}})
    assert r.status_code == 403


async def test_me_stats_and_profile_extras(client, admin):
    nh = S["nurse_h"]
    me = await ok(await client.get("/employees/me", headers=nh))
    assert me["id"] == S["nurse"]["id"] and me["viewer"]["is_self"] and me["allowed_actions"] == []
    assert me["viewer"]["can_edit_personal"] is False and me["clinical_access"] == "active"
    assert (await client.get("/employees/me", headers=admin)).json()["error"]["code"] == "NO_EMPLOYEE_RECORD"
    det = await ok(await client.get(f"/employees/{S['nurse']['id']}", headers=admin))
    assert det["viewer"]["can_edit_core"] and not det["viewer"]["lifecycle_initiate_only"]
    assert "confirm" in det["allowed_actions"] and "reinstate" not in det["allowed_actions"]
    assert det["manager"]["id"] == S["head"]["id"]
    pre = await ok(await client.get(f"/employees/{S['pre']['id']}", headers=admin))
    assert isinstance(pre["activation_blockers"], list)
    st = await ok(await client.get("/employees/stats", headers=admin))
    assert st["total"] >= 2 and st["pre_boarding"] >= 1 and st["clinical"] >= 1
    own = await ok(await client.get("/employees/stats", headers=nh))
    assert own["total"] == 1  # self scope


async def test_change_request_inbox(client, admin):
    nh = S["nurse_h"]
    cr = await ok(await client.post(f"/employees/{S['nurse']['id']}/change-requests", headers=nh,
                                    json={"changes": {"identity.blood_group": "O+"}, "reason": "lab report"}), 201)
    inbox = await ok(await client.get("/change-requests", headers=admin, params={"status": "pending"}))
    row = next(i for i in inbox["items"] if i["id"] == cr["id"])
    assert row["employee"]["name"].startswith("Nina") and row["employee"]["department"] == "ICU"
    assert (await ok(await client.get("/employees/stats", headers=admin)))["pending_change_requests"] >= 1
    mine = await ok(await client.get("/change-requests", headers=nh))  # self scope: own only
    assert mine["items"] and all(i["employee_id"] == S["nurse"]["id"] for i in mine["items"])
    r = await client.post(f"/change-requests/{cr['id']}/approve", headers=admin, json={"decision": "rejected"})
    assert r.json()["error"]["code"] == "REASON_REQUIRED"
    done = await ok(await client.post(f"/change-requests/{cr['id']}/approve", headers=admin,
                                      json={"decision": "rejected", "reason": "attach the report"}))
    assert done["status"] == "rejected" and done["decision_reason"] == "attach the report" and done["decided_by_name"]
    rejected = await ok(await client.get("/change-requests", headers=admin, params={"status": "rejected"}))
    assert any(i["id"] == cr["id"] for i in rejected["items"])


async def test_change_request_flow(client, admin):
    nh = S["nurse_h"]
    cr = await ok(await client.post(f"/employees/{S['nurse']['id']}/change-requests", headers=nh,
                                    json={"changes": {"contact.personal_phone": "9111111111"}, "reason": "new number"}), 201)
    bad = await client.post(f"/employees/{S['nurse']['id']}/change-requests", headers=nh, json={"changes": {"employment.grade_id": "x"}})
    assert bad.json()["error"]["code"] == "FIELD_NOT_ALLOWED"
    pending = await ok(await client.get("/approvals/mine", headers=admin))
    assert any(i["record_id"] == cr["id"] for i in pending["items"])
    await ok(await client.post(f"/approvals/{cr['workflow_instance_id']}/approve", headers=admin, json={"comment": "ok"}))
    emp = await db.employees.find_one({"_id": S["nurse"]["id"]})
    assert emp["contact"]["personal_phone"] == "9111111111"


async def test_lifecycle(client, admin):
    nid = S["nurse"]["id"]
    r = await client.post(f"/employees/{nid}/lifecycle", headers=admin, json={"action": "reinstate", "effective_date": "2026-03-01", "reason": "n/a"})
    assert r.json()["error"]["code"] == "INVALID_TRANSITION"
    e = await ok(await client.post(f"/employees/{nid}/lifecycle", headers=admin, json={"action": "confirm", "effective_date": "2026-07-05", "reason": "good review"}))
    assert e["lifecycle_state"] == "confirmed"
    sched = await ok(await client.post(f"/employees/{nid}/lifecycle", headers=admin, json={
        "action": "transfer", "effective_date": "2099-01-01", "reason": "rotation", "department_id": S["org"]["adm"]["id"]}))
    assert sched["scheduled"] is True
    hist = await ok(await client.get(f"/employees/{nid}/history", headers=admin))
    assert {h["event_type"] for h in hist["items"]} >= {"created", "activated", "confirm", "profile_change"}
    # dept head can initiate but not apply
    head_user = await db.users.find_one({"employee_id": S["head"]["id"]})
    from app.core.security import hash_password
    await db.users.update_one({"_id": head_user["_id"]}, {"$set": {"password_hash": hash_password("Head@12345"), "must_change_password": False}})
    hh = await login(client, head_user["email"], "Head@12345")
    lst = await ok(await client.get("/employees", headers=hh))
    assert any(i["id"] == nid for i in lst["items"])  # department scope covers ICU
    res = await ok(await client.post(f"/employees/{nid}/lifecycle", headers=hh, json={"action": "suspend", "effective_date": "2026-08-01", "reason": "inquiry"}))
    assert res["pending_approval"] is True
    S["head_h"] = hh


async def test_profile_viewer_for_initiator_and_history_names(client, admin):
    nid = S["nurse"]["id"]
    det = await ok(await client.get(f"/employees/{nid}", headers=S["head_h"]))
    assert det["viewer"]["lifecycle_initiate_only"] and "suspend" in det["allowed_actions"]
    kinds = {(c["action"], c["status"]) for c in det["scheduled_changes"]}
    assert ("transfer", "scheduled") in kinds and ("suspend", "pending_approval") in kinds
    hist = await ok(await client.get(f"/employees/{nid}/history", headers=admin))
    assert all("actor_name" in h for h in hist["items"])


async def test_import_dry_run_rows(client, admin):
    csv_text = ("first_name,last_name,dob,gender,personal_phone,official_email,emergency_name,emergency_phone,"
                "facility_code,department_code,designation_code,grade_code,employment_type,doj\n"
                "Imp,One,1991-02-03,female,9800000001,imp.one@kmhospital.in,Kin,9000000000,KMH,ICU,CLK,B2,permanent,2026-02-01\n"
                "Imp,Two,1991-02-04,male,9800000002,,Kin,9000000000,XXX,ICU,CLK,B2,permanent,2026-02-01\n")
    rep = await ok(await client.post("/employees/import", headers=admin, params={"dry_run": "true"},
                                     files={"file": ("staff.csv", csv_text.encode(), "text/csv")}))
    assert rep["total"] == 2 and rep["valid"] == 1 and rep["imported"] == 0
    assert [r["status"] for r in rep["rows"]] == ["valid", "error"] and rep["rows"][1]["name"] == "Imp Two"
    assert rep["rows"][1]["messages"]


async def test_audit_chain(client, admin):
    v = await ok(await client.get("/admin/audit/verify", headers=admin))
    assert v["valid"] and v["checked"] > 5
