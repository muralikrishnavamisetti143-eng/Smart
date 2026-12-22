"""HR Management: onboarding requests with the public joiner form, and Policies Management."""
import base64
from urllib.parse import parse_qs, urlparse

from app.core.database import db
from app.core.security import decrypt
from tests.helpers import login_as, make_active_employee, make_org, ok

S: dict = {}
PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
DATA_URL = "data:application/pdf;base64," + base64.b64encode(PDF).decode()


def _token(link: str) -> tuple[str, str | None]:
    u = urlparse(link)
    assert u.path.startswith("/join/")
    return u.path.removeprefix("/join/"), (parse_qs(u.query).get("c") or [None])[0]


async def test_setup(client, admin):
    S["org"] = await make_org(client, admin)
    S["emp"] = await make_active_employee(client, admin, S["org"], first_name="Polly")
    S["emp_h"] = await login_as(client, S["emp"]["id"])


async def test_create_request_and_public_form(client, admin):
    org = S["org"]
    r = await client.post("/onboarding-requests", headers=admin, json={"first_name": "Joiner", "last_name": "One", "email": "bad"})
    assert r.status_code == 422
    req = await ok(await client.post("/onboarding-requests", headers=admin, json={
        "first_name": "Joiner", "last_name": "One", "email": "Joiner.One@example.com", "gender": "female",
        "job_title": "Ward Nurse", "designation_id": org["nurse"]["id"], "facility_id": org["facility"]["id"],
        "department_id": org["icu"]["id"], "doj": "2027-01-04", "message": "Welcome aboard"}), 201)
    assert req["status"] == "pending" and req["name"] == "Joiner One" and req["email"] == "joiner.one@example.com"
    assert req["work_location"] == org["facility"]["name"] and req["link"].startswith("/join/")
    token, company = _token(req["link"])
    assert company == "main"
    S["req"], S["token"] = req, token
    r = await client.post("/onboarding-requests", headers=admin, json={"first_name": "Again", "email": "joiner.one@example.com"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_REQUEST"

    # public: no sign-in, no company header (the signed token names the company)
    view = await ok(await client.get(f"/public/onboarding/{token}"))
    assert view["status"] == "pending" and view["request"]["job_title"] == "Ward Nurse" and view["company"]["name"]
    assert view["form"]["identity"]["first_name"] == "Joiner" and view["form"]["contact"]["personal_email"] == "joiner.one@example.com"
    # with the company header too (what the frontend sends)
    await ok(await client.get(f"/public/onboarding/{token}", headers={"X-Company": company}))
    await ok(await client.get(f"/public/onboarding/{token}", params={"company": company}))
    assert (await client.get("/public/onboarding/not-a-token")).status_code == 404

    # invalid values are reported per field
    r = await client.put(f"/public/onboarding/{token}", json={"bank": {"ifsc": "BAD", "account_number": "12ab"},
                                                               "statutory": {"pan": "123"}})
    assert r.status_code == 422
    assert set(r.json()["error"]["details"]) == {"bank.ifsc", "bank.account_number", "statutory.pan"}
    # draft save
    form = {"identity": {"first_name": "Joiner", "middle_name": "", "last_name": "One", "dob": "1996-05-20", "gender": "female",
                         "marital_status": "unmarried", "father_name": "Ravi One", "mother_name": "Sita One", "blood_group": "O+"},
            "contact": {"personal_phone": "9876501234", "personal_email": "joiner.one@example.com",
                        "address": {"line1": "12 Lake Rd", "city": "Bengaluru", "state": "KA", "postal_code": "560001"}},
            "statutory": {"pan": "abcde1234f", "aadhaar": "1234 5678 9012", "uan": "100200300400"}}
    view = await ok(await client.put(f"/public/onboarding/{token}", json=form))
    assert view["status"] == "pending" and view["form"]["statutory"]["pan"] == "XXXXXX234F"
    assert view["form"]["statutory"]["aadhaar"] == "XXXXXXXX9012" and "emergency.name" in view["missing_fields"]
    raw = await db.onboarding_requests.find_one({"_id": req["id"]})
    assert "pan" not in raw["form"]["statutory"] and decrypt(raw["form"]["statutory"]["pan_enc"]) == "ABCDE1234F"
    # submit with missing details -> 422, nothing submitted
    r = await client.put(f"/public/onboarding/{token}", json={"submit": True})
    assert r.status_code == 422 and "bank.account_number" in r.json()["error"]["details"]
    # complete + submit; masked values sent back unchanged keep the stored number
    view = await ok(await client.put(f"/public/onboarding/{token}", json={
        "emergency": {"name": "Ravi One", "relationship": "Father", "phone": "9000011111"},
        "bank": {"ifsc": "hdfc0001234", "bank_name": "HDFC Bank", "branch": "MG Road", "account_holder_name": "Joiner One",
                 "account_number": "50100123456789"},
        "statutory": {"pan": "XXXXXX234F", "aadhaar": None, "uan": ""}, "identity": {"father_name": None}, "submit": True}))
    assert view["status"] == "submitted" and view["submitted_at"] and view["form"]["bank"]["account_number"] == "XXXXXXXXXX6789"
    raw = await db.onboarding_requests.find_one({"_id": req["id"]})
    assert decrypt(raw["form"]["statutory"]["pan_enc"]) == "ABCDE1234F" and raw["form"]["statutory"]["aadhaar_last4"] == "9012"
    assert raw["form"]["statutory"]["uan"] == "100200300400" and raw["form"]["identity"]["father_name"] == "Ravi One"
    r = await client.put(f"/public/onboarding/{token}", json={"identity": {"first_name": "Changed"}})
    assert r.status_code == 409 and r.json()["error"]["code"] == "FORM_LOCKED"


async def test_hr_detail_and_approve(client, admin):
    org, rid = S["org"], S["req"]["id"]
    d = await ok(await client.get(f"/onboarding-requests/{rid}", headers=admin))
    assert d["status"] == "submitted" and d["form"]["bank"]["account_number"] == "XXXXXXXXXX6789"
    assert d["form"]["statutory"]["pan"] == "XXXXXX234F" and d["form"]["statutory"]["aadhaar"] == "XXXXXXXX9012"
    assert "account_number_enc" not in d["form"]["bank"] and d["missing_fields"] == {}
    r = await client.post(f"/onboarding-requests/{rid}/approve", headers=admin, json={"type": "permanent"})
    assert r.status_code == 422 and "employment.grade_id" in r.json()["error"]["details"]
    res = await ok(await client.post(f"/onboarding-requests/{rid}/approve", headers=admin, json={
        "grade_id": org["grade"]["id"], "type": "permanent", "doj": "2027-01-04"}))
    assert res["employee_id"] and res["bank_status"] == "pending_verification" and res["request"]["status"] == "approved"
    emp = await db.employees.find_one({"_id": res["employee_id"]})
    assert emp["lifecycle_state"] == "pre_boarding" and emp["identity"]["first_name"] == "Joiner"
    assert emp["employment"]["designation_id"] == org["nurse"]["id"] and emp["employment"]["doj"] == "2027-01-04"
    assert emp["contact"]["present_address"]["line1"] == "12 Lake Rd" and emp["contact"]["emergency"][0]["phone"] == "9000011111"
    assert decrypt(emp["identity"]["national_id_enc"]) == "123456789012" and decrypt(emp["statutory"]["pan_enc"]) == "ABCDE1234F"
    assert emp["statutory"]["uan"] == "100200300400" and emp["source"]["onboarding_request_id"] == rid
    bank = await db.employee_bank_details.find_one({"employee_id": res["employee_id"]})
    assert bank["verification_status"] == "pending" and bank["ifsc"] == "HDFC0001234" and bank["account_last4"] == "6789"
    again = await ok(await client.post(f"/onboarding-requests/{rid}/approve", headers=admin, json={}))
    assert again["already_approved"] and again["employee_id"] == res["employee_id"]
    # the link still shows the outcome but the form is locked
    view = await ok(await client.get(f"/public/onboarding/{S['token']}"))
    assert view["status"] == "approved"


async def test_cancel_resend_reject_and_counts(client, admin):
    a = await ok(await client.post("/onboarding-requests", headers=admin, json={"first_name": "Cancel", "email": "cancel.me@example.com"}), 201)
    tok_a, _ = _token(a["link"])
    resent = await ok(await client.post(f"/onboarding-requests/{a['id']}/resend", headers=admin))
    tok_new, _ = _token(resent["link"])
    assert tok_new != tok_a
    r = await client.get(f"/public/onboarding/{tok_a}")
    assert r.status_code == 410 and r.json()["error"]["code"] == "LINK_REPLACED"
    await ok(await client.get(f"/public/onboarding/{tok_new}"))
    c = await ok(await client.post(f"/onboarding-requests/{a['id']}/cancel", headers=admin))
    assert c["status"] == "cancelled" and c["link"] is None
    r = await client.get(f"/public/onboarding/{tok_new}")
    assert r.status_code == 410 and r.json()["error"]["code"] == "LINK_CANCELLED"
    assert (await client.put(f"/public/onboarding/{tok_new}", json={"submit": False})).status_code == 410
    assert (await client.post(f"/onboarding-requests/{a['id']}/cancel", headers=admin)).status_code == 422

    b = await ok(await client.post("/onboarding-requests", headers=admin, json={"first_name": "Reject", "email": "reject.me@example.com"}), 201)
    assert (await client.post(f"/onboarding-requests/{b['id']}/reject", headers=admin, json={"reason": ""})).status_code == 422
    rj = await ok(await client.post(f"/onboarding-requests/{b['id']}/reject", headers=admin, json={"reason": "Position withdrawn"}))
    assert rj["status"] == "rejected" and rj["reject_reason"] == "Position withdrawn"
    await ok(await client.post("/onboarding-requests", headers=admin, json={"first_name": "Waiting", "email": "waiting@example.com"}), 201)

    page = await ok(await client.get("/onboarding-requests", headers=admin))
    assert page["counts"] == {"pending": 1, "submitted": 0, "approved": 1, "rejected": 1, "cancelled": 1} and page["total"] == 4
    page = await ok(await client.get("/onboarding-requests", headers=admin, params={"status": "pending"}))
    assert [i["name"] for i in page["items"]] == ["Waiting"] and page["counts"]["approved"] == 1
    page = await ok(await client.get("/onboarding-requests", headers=admin, params={"q": "reject"}))
    assert page["total"] == 1 and page["counts"]["rejected"] == 1 and page["counts"]["pending"] == 0
    # employees without the permission cannot use the HR endpoints
    assert (await client.get("/onboarding-requests", headers=S["emp_h"])).status_code == 403


async def test_policies_crud_file_and_ack(client, admin):
    emp_h = S["emp_h"]
    r = await client.post("/hr-policies", headers=admin, json={"title": "Leave policy", "category": "Nope"})
    assert r.status_code == 422
    r = await client.post("/hr-policies", headers=admin, json={"title": "Bad file", "category": "HR", "file_data": "data:text/plain;base64,aGk="})
    assert r.status_code == 422
    pol = await ok(await client.post("/hr-policies", headers=admin, json={
        "title": "Leave policy", "category": "Leave", "description": "How leave works", "content": "# Leave\nApply 3 days ahead.",
        "effective_from": "2027-01-01", "requires_ack": True, "published": False, "file_data": DATA_URL, "file_name": "leave.pdf"}), 201)
    assert pol["version"] == 1 and pol["file"] == {"name": "leave.pdf", "mime": "application/pdf", "size": len(PDF)}
    assert pol["published"] is False and pol["ack_count"] == 0 and pol["employee_count"] >= 1
    assert (await client.post("/hr-policies", headers=emp_h, json={"title": "Mine", "category": "HR"})).status_code == 403

    # unpublished: hidden from employees
    assert pol["id"] not in [i["id"] for i in (await ok(await client.get("/hr-policies", headers=emp_h)))["items"]]
    assert (await client.get(f"/hr-policies/{pol['id']}", headers=emp_h)).status_code == 404
    assert (await client.get(f"/hr-policies/{pol['id']}/file", headers=emp_h)).status_code == 404
    assert (await client.post(f"/hr-policies/{pol['id']}/acknowledge", headers=emp_h)).status_code == 404
    assert pol["id"] in [i["id"] for i in (await ok(await client.get("/hr-policies", headers=admin)))["items"]]

    pub = await ok(await client.patch(f"/hr-policies/{pol['id']}", headers=admin, json={"published": True}))
    assert pub["published"] and pub["version"] == 1
    items = (await ok(await client.get("/hr-policies", headers=emp_h, params={"category": "Leave"})))["items"]
    assert [i["id"] for i in items] == [pol["id"]] and items[0]["acknowledged"] is False
    assert (await ok(await client.get("/hr-policies", headers=emp_h, params={"q": "nothing-like-this"})))["items"] == []
    f = await client.get(f"/hr-policies/{pol['id']}/file", headers=emp_h)
    assert f.status_code == 200 and f.content == PDF and f.headers["content-type"] == "application/pdf"

    ack = await ok(await client.post(f"/hr-policies/{pol['id']}/acknowledge", headers=emp_h))
    assert ack["acknowledged"] and ack["ack_count"] == 1
    await ok(await client.post(f"/hr-policies/{pol['id']}/acknowledge", headers=emp_h))   # idempotent
    acks = await ok(await client.get(f"/hr-policies/{pol['id']}/acknowledgements", headers=admin))
    assert len(acks) == 1 and acks[0]["employee_id"] == S["emp"]["id"] and acks[0]["name"].startswith("Polly")
    assert acks[0]["code"] == S["emp"]["employee_code"] and acks[0]["acknowledged_at"]
    assert (await client.get(f"/hr-policies/{pol['id']}/acknowledgements", headers=emp_h)).status_code == 403
    # admin login has no employee profile
    r = await client.post(f"/hr-policies/{pol['id']}/acknowledge", headers=admin)
    assert r.status_code == 422 and r.json()["error"]["code"] == "NO_EMPLOYEE_PROFILE"

    # content change -> new version, acknowledgement needed again; flag-only changes keep the version
    upd = await ok(await client.patch(f"/hr-policies/{pol['id']}", headers=admin, json={"content": "# Leave\nApply 5 days ahead."}))
    assert upd["version"] == 2 and upd["ack_count"] == 0
    upd = await ok(await client.patch(f"/hr-policies/{pol['id']}", headers=admin, json={"requires_ack": False}))
    assert upd["version"] == 2 and upd["requires_ack"] is False
    mine = (await ok(await client.get("/hr-policies", headers=emp_h)))["items"][0]
    assert mine["acknowledged"] is False
    upd = await ok(await client.patch(f"/hr-policies/{pol['id']}", headers=admin, json={"remove_file": True}))
    assert upd["file"] is None and upd["version"] == 3
    assert (await client.get(f"/hr-policies/{pol['id']}/file", headers=admin)).status_code == 404

    assert (await client.delete(f"/hr-policies/{pol['id']}", headers=admin)).status_code == 204
    assert (await client.get(f"/hr-policies/{pol['id']}", headers=admin)).status_code == 404
    assert await db.hr_policy_acks.count_documents({"policy_id": pol["id"]}) == 0
    assert await ok(await client.get("/hr-policies/categories", headers=emp_h)) == [
        "HR", "Leave", "Attendance", "Code of Conduct", "IT & Security", "Health & Safety", "Payroll", "Other"]
