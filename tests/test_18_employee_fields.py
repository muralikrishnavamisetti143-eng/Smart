"""Core HR — extra employee fields (contract section C): new identity / employment fields, sub-departments,
manual employee codes, directory stats keys, categories, resume / PAN / Aadhaar parsing."""
import io
import zipfile

from app.core.database import db
from app.core.utils import new_id
from tests.helpers import employee_body, head_of, login_as, make_active_employee, make_org, ok

S: dict = {}


def _err(r) -> str:
    return r.json()["error"]["code"]


def _pdf(lines: list[str]) -> bytes:
    from reportlab.pdfgen import canvas
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    y = 800
    for ln in lines:
        c.drawString(72, y, ln)
        y -= 16
    c.save()
    return buf.getvalue()


def _docx(paragraphs: list[str]) -> bytes:
    body = "".join(f"<w:p><w:r><w:t xml:space=\"preserve\">{p.replace('&', '&amp;')}</w:t></w:r></w:p>" for p in paragraphs)
    xml = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
           f"<w:body>{body}</w:body></w:document>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        z.writestr("word/document.xml", xml)
    return buf.getvalue()


RESUME = ["Priya Ramesh Nair", "Senior Staff Nurse", "priya.nair@example.com | +91 98450 12345", "",
          "Professional Summary", "ICU nurse with 8 years of critical-care experience.", "Trained on ventilators.", "",
          "Experience", "City Hospital 2018-2024", "Date of Birth: 12/03/1990", "Gender: Female"]


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["sub"] = await ok(await client.post("/org/departments", headers=admin, json={
        "name": "ICU Step-down", "code": "ICUSD", "facility_id": org["facility"]["id"], "type": "icu",
        "parent_department_id": org["icu"]["id"]}), 201)
    S["other_sub"] = await ok(await client.post("/org/departments", headers=admin, json={
        "name": "Front Office", "code": "ADMFO", "facility_id": org["facility"]["id"], "type": "admin",
        "parent_department_id": org["adm"]["id"]}), 201)


async def test_create_with_new_fields(client, admin):
    body = employee_body(S["org"], manager_id=S["head"]["_id"], first_name="Fields")
    body["identity"].update({"father_name": "Ramesh Nair", "mother_name": "Lata Nair", "marital_status": "single"})
    body["contact"]["present_address"] = {"city": "Kochi", "notes": "Near the bus stand"}   # line1 optional now
    body["employment"].update({"sub_department_id": S["sub"]["id"], "category": "Nursing", "job_title": "Shift Lead",
                               "job_description": "Leads the night shift", "asset_description": "Laptop #12, ID card",
                               "reports_view": True, "work_preference": "hybrid"})
    emp = await ok(await client.post("/employees", headers=admin, json=body), 201)
    assert emp["identity"]["father_name"] == "Ramesh Nair" and emp["identity"]["mother_name"] == "Lata Nair"
    assert emp["identity"]["marital_status"] == "unmarried"          # legacy 'single' normalised
    assert emp["contact"]["present_address"]["notes"] == "Near the bus stand"
    e = emp["employment"]
    assert (e["sub_department_id"], e["category"], e["job_title"], e["reports_view"], e["work_preference"]) == \
        (S["sub"]["id"], "Nursing", "Shift Lead", True, "hybrid")
    assert e["asset_description"] == "Laptop #12, ID card" and "employee_code" not in e
    got = await ok(await client.get(f"/employees/{emp['id']}", headers=admin))
    assert got["employment"]["job_description"] == "Leads the night shift"
    S["fields"] = emp

    bad = employee_body(S["org"], manager_id=S["head"]["_id"])
    bad["identity"]["marital_status"] = "complicated"
    assert (await client.post("/employees", headers=admin, json=bad)).status_code == 422
    bad = employee_body(S["org"], manager_id=S["head"]["_id"])
    bad["employment"]["work_preference"] = "beach"
    assert (await client.post("/employees", headers=admin, json=bad)).status_code == 422


async def test_sub_department_validation(client, admin):
    body = employee_body(S["org"], manager_id=S["head"]["_id"])
    body["employment"]["sub_department_id"] = S["other_sub"]["id"]        # child of ADM, employee is in ICU
    r = await client.post("/employees", headers=admin, json=body)
    assert r.status_code == 422 and _err(r) == "INVALID_SUB_DEPARTMENT"
    body["employment"]["sub_department_id"] = S["org"]["adm"]["id"]        # not a sub-department at all
    assert _err(await client.post("/employees", headers=admin, json=body)) == "INVALID_SUB_DEPARTMENT"
    body["employment"]["sub_department_id"] = "nope"
    assert (await client.post("/employees", headers=admin, json=body)).status_code == 422
    # PATCH: wrong sub-department refused; moving department clears the old sub-department
    eid = S["fields"]["id"]
    r = await client.patch(f"/employees/{eid}", headers=admin, json={"employment": {"sub_department_id": S["other_sub"]["id"]}})
    assert _err(r) == "INVALID_SUB_DEPARTMENT"
    moved = await ok(await client.patch(f"/employees/{eid}", headers=admin, json={"employment": {"department_id": S["org"]["adm"]["id"]}}))
    assert moved["employment"]["department_id"] == S["org"]["adm"]["id"] and moved["employment"]["sub_department_id"] is None
    back = await ok(await client.patch(f"/employees/{eid}", headers=admin, json={"employment": {
        "department_id": S["org"]["icu"]["id"], "sub_department_id": S["sub"]["id"]}}))
    assert back["employment"]["sub_department_id"] == S["sub"]["id"]


async def test_patch_noncore_fields_by_hr_executive(client, admin):
    hr = await make_active_employee(client, admin, S["org"], manager_id=S["head"]["_id"], first_name="Hrexec")
    role = await db.roles.find_one({"code": "hr_executive"})
    user = await db.users.find_one({"employee_id": hr["id"]})
    await db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": role["_id"], "assigned_by": None, "scope": {}})
    h = await login_as(client, hr["id"])
    eid = S["fields"]["id"]
    res = await ok(await client.patch(f"/employees/{eid}", headers=h, json={
        "employment": {"category": "Support", "job_title": "Coordinator", "work_preference": "remote", "reports_view": False},
        "identity": {"father_name": "R. Nair", "marital_status": "married"}}))
    assert res["employment"]["category"] == "Support" and res["employment"]["work_preference"] == "remote"
    assert res["identity"]["father_name"] == "R. Nair" and res["identity"]["marital_status"] == "married"
    # core employment fields still need employee.edit.core
    r = await client.patch(f"/employees/{eid}", headers=h, json={"employment": {"category": "Admin", "grade_id": S["org"]["grade"]["id"]}})
    assert r.status_code == 403
    r = await client.patch(f"/employees/{eid}", headers=admin, json={"employment": {"work_preference": "moon"}})
    assert r.status_code == 422 and _err(r) == "VALIDATION_ERROR"
    r = await client.patch(f"/employees/{eid}", headers=admin, json={"identity": {"marital_status": "x"}})
    assert r.status_code == 422
    # the edit form clears text fields with null and also sends statutory + custom_fields
    res = await ok(await client.patch(f"/employees/{eid}", headers=admin, json={
        "employment": {"job_description": None, "asset_description": None, "reports_view": None},
        "identity": {"father_name": None},
        "statutory": {"pan": "ABCDE1234F", "uan": "100200300400", "pf_no": None, "esi_no": None},
        "custom_fields": {"opening_leaves": 4}}))
    assert res["employment"]["job_description"] is None and res["employment"]["reports_view"] is False
    assert res["identity"]["father_name"] is None and res["custom_fields"]["opening_leaves"] == 4
    assert res["statutory"]["uan"] == "100200300400" and res["statutory"]["pan"]
    res = await ok(await client.patch(f"/employees/{eid}", headers=admin, json={"statutory": {"pan": None}}))
    assert not res["statutory"]["pan"]


async def test_manual_employee_code(client, admin):
    body = employee_body(S["org"], manager_id=S["head"]["_id"], first_name="Coded")
    body["employee_code"] = "KMH/NUR-77"
    emp = await ok(await client.post("/employees", headers=admin, json=body), 201)
    assert emp["employee_code"] == "KMH/NUR-77"
    # unique ignoring case, also when given inside `employment`
    dup = employee_body(S["org"], manager_id=S["head"]["_id"])
    dup["employment"]["employee_code"] = "kmh/nur-77"
    r = await client.post("/employees", headers=admin, json=dup)
    assert r.status_code == 409 and _err(r) == "DUPLICATE_EMPLOYEE_CODE"
    for bad_code in ("-X1", "A", "has space", "x" * 31, "a#b"):
        b = employee_body(S["org"], manager_id=S["head"]["_id"])
        b["employee_code"] = bad_code
        r = await client.post("/employees", headers=admin, json=b)
        assert r.status_code == 422 and _err(r) == "INVALID_EMPLOYEE_CODE", bad_code
    # activation keeps the manual code
    active = await ok(await client.post(f"/employees/{emp['id']}/activate", headers=admin))
    assert active["employee_code"] == "KMH/NUR-77"
    # a code cannot be changed after activation; can be set before
    r = await client.patch(f"/employees/{emp['id']}", headers=admin, json={"employee_code": "NEW-1"})
    assert _err(r) == "EMPLOYEE_CODE_LOCKED"
    pre = await ok(await client.post("/employees", headers=admin, json=employee_body(S["org"], manager_id=S["head"]["_id"])), 201)
    assert pre["employee_code"] is None
    r = await client.patch(f"/employees/{pre['id']}", headers=admin, json={"employee_code": "KMH/NUR-77"})
    assert _err(r) == "DUPLICATE_EMPLOYEE_CODE"
    upd = await ok(await client.patch(f"/employees/{pre['id']}", headers=admin, json={"employee_code": "PRE-0042"}))
    assert upd["employee_code"] == "PRE-0042"
    # an auto-generated code is still produced when none is given
    auto = await ok(await client.post(f"/employees/{S['fields']['id']}/activate", headers=admin))
    assert auto["employee_code"] and auto["employee_code"].startswith("KMH-")


async def test_stats_keys(client, admin):
    st = await ok(await client.get("/employees/stats", headers=admin))
    for k in ("total", "active", "exit_in_process", "draft", "on_notice", "pre_boarding"):
        assert k in st, k
    assert st["exit_in_process"] == st["on_notice"] and st["draft"] == st["pre_boarding"] >= 1
    assert st["active"] == st["total"] - st["on_notice"]


async def test_categories(client, admin):
    cats = await ok(await client.get("/employees/categories", headers=admin))
    assert cats[:6] == ["Clinical", "Nursing", "Paramedical", "Administrative", "Support", "Management"]
    body = employee_body(S["org"], manager_id=S["head"]["_id"])
    body["employment"]["category"] = "Housekeeping"
    await ok(await client.post("/employees", headers=admin, json=body), 201)
    cats = await ok(await client.get("/employees/categories", headers=admin))
    assert "Housekeeping" in cats and cats.count("Support") == 1


async def test_parse_resume_txt_docx_pdf(client, admin):
    txt = "\n".join(RESUME).encode()
    for fname, raw, mime in (("cv.txt", txt, "text/plain"),
                             ("cv.docx", _docx(RESUME), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
                             ("cv.pdf", _pdf(RESUME), "application/pdf")):
        res = await ok(await client.post("/employees/parse-resume", headers=admin, files={"file": (fname, raw, mime)}))
        assert (res["first_name"], res["middle_name"], res["last_name"]) == ("Priya", "Ramesh", "Nair"), fname
        assert res["email"] == "priya.nair@example.com" and res["phone"] == "9845012345", fname
        assert res["job_title"] == "Senior Staff Nurse", fname
        assert res["job_description"].startswith("ICU nurse with 8 years"), fname
        assert len(res["job_description"]) <= 1000
        assert res["gender"] == "female" and res["dob"] == "1990-03-12", fname
    labelled = b"Name: Arjun Mehta\nDesignation: Lab Technician\nPhone: 9876543210\nEmail: arjun@x.in\nObjective: To grow in diagnostics."
    res = await ok(await client.post("/employees/parse-resume", headers=admin, files={"file": ("a.txt", labelled, "text/plain")}))
    assert (res["first_name"], res["last_name"], res["job_title"], res["phone"]) == ("Arjun", "Mehta", "Lab Technician", "9876543210")
    assert res["job_description"] == "To grow in diagnostics."


async def test_parse_card(client, admin):
    pan_pdf = _pdf(["INCOME TAX DEPARTMENT", "GOVT. OF INDIA", "RAHUL KUMAR SHARMA", "SURESH SHARMA", "15/08/1988",
                    "Permanent Account Number", "ABCDE1234F"])
    res = await ok(await client.post("/employees/parse-card", headers=admin, params={"kind": "pan"},
                                     files={"file": ("pan.pdf", pan_pdf, "application/pdf")}))
    assert res == {"kind": "pan", "number": "ABCDE1234F", "name": "Rahul Kumar Sharma", "dob": "1988-08-15",
                   "gender": None, "father_name": "Suresh Sharma"}
    txt = b"Name: Ravi Teja\nFather's Name: Venkat Rao\nDate of Birth: 06/05/1990\nPAN: abcde1234f"
    res = await ok(await client.post("/employees/parse-card", headers=admin, params={"kind": "pan"}, files={"file": ("pan.txt", txt)}))
    assert (res["number"], res["name"], res["father_name"], res["dob"]) == ("ABCDE1234F", "Ravi Teja", "Venkat Rao", "1990-05-06")
    aad = b"Government of India\nAnita Devi\nS/O: Mohan Lal\nDOB: 01/01/1992\nFEMALE\n2345 6789 0123\nMera Aadhaar, Meri Pehchaan"
    res = await ok(await client.post("/employees/parse-card", headers=admin, params={"kind": "aadhaar"},
                                     files={"file": ("aadhaar.txt", aad, "text/plain")}))
    assert (res["number"], res["name"], res["dob"], res["gender"], res["father_name"]) == \
        ("2345 6789 0123", "Anita Devi", "1992-01-01", "female", "Mohan Lal")


async def test_parse_rejects_images_and_bad_input(client, admin):
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    for path, params in (("/employees/parse-card", {"kind": "pan"}), ("/employees/parse-resume", None)):
        r = await client.post(path, headers=admin, params=params, files={"file": ("card.png", png, "image/png")})
        assert r.status_code == 422 and _err(r) == "OCR_UNAVAILABLE"
        r = await client.post(path, headers=admin, params=params, files={"file": ("photo.jpg", b"\xff\xd8\xff\xe0abc", "application/octet-stream")})
        assert _err(r) == "OCR_UNAVAILABLE"
    # a PDF with no text layer (scanned) is also OCR_UNAVAILABLE
    r = await client.post("/employees/parse-resume", headers=admin, files={"file": ("scan.pdf", _pdf([]), "application/pdf")})
    assert _err(r) == "OCR_UNAVAILABLE"
    r = await client.post("/employees/parse-card", headers=admin, params={"kind": "voter"}, files={"file": ("a.txt", b"x")})
    assert r.status_code == 422
    big = b"a" * (5 * 1024 * 1024 + 1)
    r = await client.post("/employees/parse-resume", headers=admin, files={"file": ("big.txt", big, "text/plain")})
    assert r.status_code == 413 and _err(r) == "FILE_TOO_LARGE"
    r = await client.post("/employees/parse-resume", headers=admin, files={"file": ("x.bin", bytes(range(256)) * 4, "application/octet-stream")})
    assert _err(r) == "UNSUPPORTED_FILE"
    # plain employees cannot use the form helpers
    emp = await make_active_employee(client, admin, S["org"], manager_id=S["head"]["_id"], first_name="Plain")
    h = await login_as(client, emp["id"])
    r = await client.post("/employees/parse-resume", headers=h, files={"file": ("cv.txt", b"Priya Nair")})
    assert r.status_code == 403
