"""Core HR demo plug-in (ORDER 10): facilities + geo-fences, departments, designations, grades, the 30 demo
employees (activated, lifecycle states applied) and the 9 demo logins.

Mirrors frontend/src/lib/mock/seed/org.ts; every record is mapped in `demo_seed_map` under the frontend id
(fac_main, dep_icu, des_sn, grd_n2, emp_008, usr_nurse, ...).  See app/seed_demo.py for the plug-in contract.

Direct DB writes (no API exists) — kept to the minimum:
  * facility `code` when re-using the pre-existing facility (FacilityPatch cannot change the code);
  * `employee_code` set before activation so codes match the mock (CGH-0001 ...; activation keeps a preset code);
  * users: `username`, password hash (Demo@123) and must_change_password=False; the Super Admin is linked to emp_007
    (as in the mock) before emp_007 is activated so no second login is created.
"""
from __future__ import annotations

ORDER = 10

FACILITIES = [
    # Columns: key | code | name | type | address (line 1, city, state, PIN) | geo-fence (lat, lng, radius in metres)
    ("fac_main", "CGH", "City General Hospital", "hospital", ("12 MG Road", "Bengaluru", "Karnataka", "560001"),
     (12.9756, 77.6066, 250)),
    ("fac_north", "NWC", "Northside Women & Child Centre", "hospital",
     ("88 Hebbal Ring Road", "Bengaluru", "Karnataka", "560024"), (13.0358, 77.597, 180)),
    ("fac_clinic", "WFC", "Whitefield Clinic", "clinic", ("4 ITPL Main Road", "Bengaluru", "Karnataka", "560066"),
     (12.9698, 77.75, 120)),
]

# key, facility, code, name, backend type, clinical (informational: backend has no flag), head, bed_count
DEPARTMENTS = [
    ("dep_icu", "fac_main", "ICU", "Intensive Care Unit", "icu", True, "emp_004", 12),
    ("dep_ot", "fac_main", "OT", "Operation Theatre", "ot", True, "emp_002", None),
    ("dep_ward", "fac_main", "GW", "General Ward", "ward", True, "emp_005", 40),
    ("dep_er", "fac_main", "ER", "Emergency", "emergency", True, "emp_003", 15),
    ("dep_rad", "fac_main", "RAD", "Radiology", "radiology", True, "emp_012", None),
    ("dep_lab", "fac_main", "LAB", "Laboratory", "lab", True, "emp_013", None),
    ("dep_pha", "fac_main", "PHA", "Pharmacy", "pharmacy", True, None, None),
    ("dep_hr", "fac_main", "HR", "Human Resources", "admin", False, "emp_001", None),
    ("dep_fin", "fac_main", "FIN", "Finance & Payroll", "admin", False, "emp_006", None),
    ("dep_it", "fac_main", "IT", "Information Technology", "admin", False, "emp_007", None),
    ("dep_hk", "fac_main", "HK", "Housekeeping", "support", False, None, None),
    ("dep_sec", "fac_main", "SEC", "Security", "support", False, None, None),
    ("dep_nicu", "fac_north", "NICU", "Neonatal ICU", "icu", True, "emp_020", 10),
    ("dep_obg", "fac_north", "OBG", "Obstetrics & Gynaecology", "ward", True, None, 30),
    ("dep_opd", "fac_clinic", "OPD", "Outpatient Department", "opd", True, None, None),
]

# key, code, name, category, is_clinical, default_role_code, skills
DESIGNATIONS = [
    ("des_cmo", "CMO", "Chief Medical Officer", "doctor", True, "doctor", ["leadership"]),
    ("des_cons", "CONS", "Consultant", "doctor", True, "doctor", []),
    ("des_ro", "RMO", "Resident Medical Officer", "doctor", True, "doctor", ["emergency"]),
    ("des_ns", "NS", "Nursing Superintendent", "nurse", True, "nurse", ["icu", "nursing_admin"]),
    ("des_sn", "SN", "Staff Nurse", "nurse", True, "nurse", ["icu"]),
    ("des_cn", "CN", "Charge Nurse", "nurse", True, "nurse", ["ward"]),
    ("des_labt", "LABT", "Lab Technician", "technician", True, "technician", ["lab"]),
    ("des_radt", "RADT", "Radiographer", "technician", True, "technician", ["radiology"]),
    ("des_phar", "PHAR", "Pharmacist", "technician", True, "technician", ["pharmacy"]),
    ("des_hrm", "HRM", "HR Manager", "admin", False, "hr_manager", []),
    ("des_hre", "HRE", "HR Executive", "admin", False, "hr_executive", []),
    ("des_pay", "PAY", "Payroll Officer", "admin", False, "payroll_officer", []),
    ("des_itm", "ITM", "IT Manager", "admin", False, "system_admin", []),
    ("des_hk", "HKA", "Housekeeping Attendant", "support", False, None, []),
    ("des_sec", "SG", "Security Guard", "support", False, None, []),
]

GRADES = [  # key, code, name, band, rank
    ("grd_m1", "M1", "Medical Senior", "M", 1), ("grd_m2", "M2", "Medical", "M", 2),
    ("grd_n1", "N1", "Nursing Senior", "N", 3), ("grd_n2", "N2", "Nursing", "N", 4),
    ("grd_t1", "T1", "Technical", "T", 5), ("grd_a1", "A1", "Administrative Senior", "A", 6),
    ("grd_a2", "A2", "Administrative", "A", 7), ("grd_s1", "S1", "Support", "S", 8),
]

RAW = [  # id, code, first, last, gender, dept, desig, grade, type, doj, manager, status
    ("emp_001", "CGH-0001", "Ananya", "Rao", "female", "dep_hr", "des_hrm", "grd_a1", "permanent", "2016-04-11", None, "active"),
    ("emp_002", "CGH-0002", "Vikram", "Menon", "male", "dep_ot", "des_cmo", "grd_m1", "permanent", "2012-07-02", None, "active"),
    ("emp_003", "CGH-0003", "Farah", "Siddiqui", "female", "dep_er", "des_cons", "grd_m1", "permanent", "2015-01-19", "emp_002", "active"),
    ("emp_004", "CGH-0004", "Meera", "Iyer", "female", "dep_icu", "des_ns", "grd_n1", "permanent", "2014-09-08", "emp_002", "active"),
    ("emp_005", "CGH-0005", "Joseph", "Mathew", "male", "dep_ward", "des_cn", "grd_n1", "permanent", "2017-03-27", "emp_004", "active"),
    ("emp_006", "CGH-0006", "Rahul", "Kapoor", "male", "dep_fin", "des_pay", "grd_a1", "permanent", "2018-06-04", None, "active"),
    ("emp_007", "CGH-0007", "Sanjay", "Gupta", "male", "dep_it", "des_itm", "grd_a1", "permanent", "2019-02-11", None, "active"),
    ("emp_008", "CGH-0008", "Priya", "Nair", "female", "dep_icu", "des_sn", "grd_n2", "permanent", "2020-08-17", "emp_004", "active"),
    ("emp_009", "CGH-0009", "Arjun", "Reddy", "male", "dep_er", "des_ro", "grd_m2", "permanent", "2021-05-03", "emp_003", "active"),
    ("emp_010", "CGH-0010", "Kavya", "Sharma", "female", "dep_hr", "des_hre", "grd_a2", "permanent", "2022-01-10", "emp_001", "active"),
    ("emp_011", "CGH-0011", "Lakshmi", "Pillai", "female", "dep_icu", "des_sn", "grd_n2", "permanent", "2021-11-22", "emp_004", "active"),
    ("emp_012", "CGH-0012", "Imran", "Khan", "male", "dep_rad", "des_radt", "grd_t1", "permanent", "2018-10-01", "emp_002", "active"),
    ("emp_013", "CGH-0013", "Deepa", "Kulkarni", "female", "dep_lab", "des_labt", "grd_t1", "permanent", "2019-07-15", "emp_002", "active"),
    ("emp_014", "CGH-0014", "Ravi", "Shankar", "male", "dep_hk", "des_hk", "grd_s1", "outsourced", "2023-02-06", None, "active"),
    ("emp_015", "CGH-0015", "Sunita", "Das", "female", "dep_icu", "des_sn", "grd_n2", "contract", "2024-06-03", "emp_004", "probation"),
    ("emp_016", "CGH-0016", "Mohammed", "Ali", "male", "dep_sec", "des_sec", "grd_s1", "outsourced", "2022-09-12", None, "active"),
    ("emp_017", "CGH-0017", "Neha", "Joshi", "female", "dep_ward", "des_sn", "grd_n2", "permanent", "2020-12-01", "emp_005", "active"),
    ("emp_018", "CGH-0018", "Karthik", "Subramanian", "male", "dep_ot", "des_cons", "grd_m1", "visiting_consultant", "2023-04-17", "emp_002", "active"),
    ("emp_019", "CGH-0019", "Aisha", "Fernandes", "female", "dep_pha", "des_phar", "grd_t1", "permanent", "2021-03-08", None, "active"),
    ("emp_020", "NWC-0020", "Rekha", "Bhat", "female", "dep_nicu", "des_ns", "grd_n1", "permanent", "2016-08-22", None, "active"),
    ("emp_021", "NWC-0021", "Pooja", "Hegde", "female", "dep_nicu", "des_sn", "grd_n2", "permanent", "2022-07-04", "emp_020", "active"),
    ("emp_022", "CGH-0022", "Suresh", "Babu", "male", "dep_ward", "des_sn", "grd_n2", "permanent", "2019-05-20", "emp_005", "notice"),
    ("emp_023", "CGH-0023", "Divya", "Krishnan", "female", "dep_icu", "des_sn", "grd_n2", "permanent", "2023-09-11", "emp_004", "active"),
    ("emp_024", "CGH-0024", "Nikhil", "Verma", "male", "dep_er", "des_ro", "grd_m2", "locum", "2025-01-06", "emp_003", "active"),
    ("emp_025", "CGH-0025", "Swathi", "Gowda", "female", "dep_icu", "des_sn", "grd_n2", "intern", "2026-07-01", "emp_004", "probation"),
    ("emp_026", "WFC-0026", "Harish", "Patel", "male", "dep_opd", "des_cons", "grd_m1", "permanent", "2020-02-03", None, "active"),
    ("emp_027", "CGH-0027", "Fatima", "Sheikh", "female", "dep_lab", "des_labt", "grd_t1", "contract", "2024-11-18", "emp_013", "active"),
    ("emp_028", "CGH-0028", "Ganesh", "Murthy", "male", "dep_hk", "des_hk", "grd_s1", "outsourced", "2025-03-03", None, "active"),
    ("emp_029", "CGH-0029", "Shalini", "Raj", "female", "dep_ot", "des_sn", "grd_n2", "permanent", "2018-01-29", "emp_002", "active"),
    ("emp_030", "CGH-0030", "Tarun", "Malhotra", "male", "dep_icu", "des_ro", "grd_m2", "permanent", "2022-10-10", "emp_004", "suspended"),
]

# frontend status -> backend lifecycle_state
TARGET_STATE = {"active": "confirmed", "probation": "probation", "notice": "on_notice", "suspended": "suspended"}
PROBATION_END = "2027-01-15"          # mock: probation_end_date for probation staff
RESIGN = {"effective_date": "2026-11-16", "last_working_day": "2027-01-15"}   # emp_022
SUSPEND_DATE = "2026-11-25"           # emp_030

# username -> (frontend user id, employee key or None for the Super Admin, extra roles beyond activation defaults)
DEMO_USERS = [
    ("admin", "usr_admin", "emp_007", []),
    ("hr", "usr_hr", "emp_001", []),
    ("hrexec", "usr_hre", "emp_010", []),
    ("payroll", "usr_pay", "emp_006", []),
    ("head", "usr_head", "emp_004", ["department_head"]),
    ("doctor", "usr_doc", "emp_003", []),
    ("nurse", "usr_nurse", "emp_008", []),
    ("tech", "usr_tech", "emp_013", []),
    ("staff", "usr_emp", "emp_014", []),
]

COUNCIL = {"doctor": "Karnataka Medical Council", "nurse": "Karnataka State Nursing Council",
           "technician": "Karnataka State Allied & Healthcare Council"}
DES = {d[0]: d for d in DESIGNATIONS}


def _person(n: int, first: str, last: str) -> dict:
    """Same derived personal data as seedEmployees() in the mock (n = 1-based position)."""
    areas = ["Indiranagar", "Koramangala", "Jayanagar", "HSR Layout", "Malleshwaram"]
    towns = ["Mysuru", "Mangaluru", "Kochi", "Chennai", "Hyderabad"]
    return {
        "dob": f"19{80 + (n % 18)}-{(n % 12) + 1:02d}-{(n % 27) + 1:02d}",
        "blood_group": ["A+", "B+", "O+", "AB+", "O-", "A-"][n % 6],
        "marital_status": "unmarried" if n % 3 == 0 else "married",
        "national_id": f"5{n:03d}0000" + str(1000 + n * 37)[-4:],
        "work_email": f"{first.lower()}.{last.lower()}@cityhospital.example",
        "personal_email": f"{first.lower()}{n}@mail.example",
        "phone": f"+91 98{str(45000000 + n * 1371)[:8]}",
        "present": f"{10 + n}, {areas[n % 5]}",
        "permanent": f"{10 + n}, {towns[n % 5]}",
        "emergency": {"name": f"{['Ramesh', 'Lata', 'Vijay', 'Anita', 'Prakash'][n % 5]} {last}",
                      "relationship": ["spouse", "parent", "sibling"][n % 3],
                      "phone": f"+91 97{str(31000000 + n * 997)[:8]}"},
    }


async def _find(ctx, path: str, code: str, params: dict | None = None) -> dict | None:
    """First record at `path` whose `code` matches."""
    r = await ctx.client.get(path, params={"page_size": 200, **(params or {})})
    body = ctx.ok(r, 200)
    items = body["items"] if isinstance(body, dict) and "items" in body else body
    return next((x for x in items if x["code"] == code), None)


async def _mapped(ctx, key: str, coll: str) -> str | None:
    """Backend id for `key` if the mapping exists AND the record still exists."""
    bid = ctx.ids.get(key)
    if bid and await ctx.db[coll].find_one({"_id": bid}, {"_id": 1}):
        return bid
    if bid:
        await ctx.forget(key)
    return None


# ---- org structure ----------------------------------------------------------------------
async def _facilities(ctx) -> None:
    for key, code, name, ftype, (line1, city, state, pin), (lat, lng, radius) in FACILITIES:
        address = {"line1": line1, "city": city, "state": state, "postal_code": pin, "country": "IN"}
        fid = await _mapped(ctx, key, "facilities")
        if not fid:
            fac = await _find(ctx, "/admin/facilities", code)
            if not fac and key == "fac_main":
                # Re-use the single pre-existing facility (fresh install) as City General Hospital.
                all_facs = ctx.ok(await ctx.client.get("/admin/facilities", params={"page_size": 200}))["items"]
                if len(all_facs) == 1 and not await ctx.db.employees.count_documents({"employment.facility_id": all_facs[0]["id"]}):
                    fac = all_facs[0]
                    # No API can change a facility code: direct write (only on this untouched facility).
                    await ctx.db.facilities.update_one({"_id": fac["id"]}, {"$set": {"code": code}})
                    ctx.log(f"re-using facility {fac['code']} as {code}")
            if not fac:
                fac = ctx.ok(await ctx.client.post("/admin/facilities", json={
                    "name": name, "code": code, "type": ftype, "address": address, "timezone": "Asia/Kolkata"}), 201)
                ctx.log(f"facility {code} created")
            fid = await ctx.remember(key, fac["id"], kind="facility", code=code)
        ctx.ok(await ctx.client.patch(f"/admin/facilities/{fid}", json={
            "name": name, "type": ftype, "address": address, "timezone": "Asia/Kolkata"}))
        fences = ctx.ok(await ctx.client.get("/attendance/geofences", params={"facility_id": fid, "type": "facility"}))
        if not fences:
            fence = ctx.ok(await ctx.client.post("/attendance/geofences", json={
                "type": "facility", "name": f"{name} campus", "facility_id": fid, "center": {"lat": lat, "lng": lng},
                "radius_m": radius, "effective_from": "2026-01-01"}), 201)
            await ctx.remember(f"{key}:geofence", fence["id"], kind="geo_fence")
        else:
            await ctx.remember(f"{key}:geofence", fences[0]["id"], kind="geo_fence")


async def _departments(ctx) -> None:
    for key, fac, code, name, dtype, _clinical, _head, beds in DEPARTMENTS:
        if await _mapped(ctx, key, "departments"):
            continue
        fid = ctx.id(fac)
        dep = await _find(ctx, "/org/departments", code, {"facility_id": fid})
        if not dep:
            body = {"name": name, "code": code, "facility_id": fid, "type": dtype}
            if beds is not None:
                body["bed_count"] = beds
            dep = ctx.ok(await ctx.client.post("/org/departments", json=body), 201)
        await ctx.remember(key, dep["id"], kind="department", code=code)


async def _designations_grades(ctx) -> None:
    for key, code, name, cat, clinical, role, skills in DESIGNATIONS:
        if await _mapped(ctx, key, "designations"):
            continue
        des = await _find(ctx, "/org/designations", code)
        if not des:
            des = ctx.ok(await ctx.client.post("/org/designations", json={
                "name": name, "code": code, "category": cat, "is_clinical": clinical, "default_role_code": role,
                "skills": skills}), 201)
        await ctx.remember(key, des["id"], kind="designation", code=code)
    for key, code, name, band, rank in GRADES:
        if await _mapped(ctx, key, "grades"):
            continue
        g = await _find(ctx, "/org/grades", code)
        if not g:
            g = ctx.ok(await ctx.client.post("/org/grades", json={"name": name, "code": code, "rank": rank, "band": band}), 201)
        await ctx.remember(key, g["id"], kind="grade", code=code)


# ---- employees ------------------------------------------------------------------------
async def _create_employees(ctx) -> None:
    dept_fac = {d[0]: d[1] for d in DEPARTMENTS}
    for n, (key, code, first, last, gender, dep, des, grd, etype, doj, _mgr, _status) in enumerate(RAW, start=1):
        if await _mapped(ctx, key, "employees"):
            continue
        p = _person(n, first, last)
        hit = await ctx.db.employees.find_one({"contact.official_email": p["work_email"]}, {"_id": 1})
        if hit:
            await ctx.remember(key, hit["_id"], kind="employee", employee_code=code)
            continue
        clinical = DES[des][4]
        body = {
            "identity": {"first_name": first, "last_name": last, "dob": p["dob"], "gender": gender,
                         "blood_group": p["blood_group"], "marital_status": p["marital_status"], "nationality": "IN",
                         "national_id": p["national_id"]},
            "contact": {"personal_phone": p["phone"], "official_email": p["work_email"], "personal_email": p["personal_email"],
                        "present_address": {"line1": p["present"], "city": "Bengaluru", "state": "Karnataka"},
                        "permanent_address": {"line1": p["permanent"], "city": p["permanent"].split(", ")[1]},
                        "emergency": [p["emergency"]]},
            "employment": {"facility_id": ctx.id(dept_fac[dep]), "department_id": ctx.id(dep), "designation_id": ctx.id(des),
                           "grade_id": ctx.id(grd), "type": etype, "doj": doj, "notice_days": 60 if clinical else 30,
                           "work_location": dept_fac[dep]},
        }
        if clinical:
            cat = DES[des][3]
            prefix = {"doctor": "KMC", "nurse": "KNC", "technician": "KAHC"}[cat]
            body["clinical"] = {"registration_no": f"{prefix}-{2000 + n}-{code.replace('-', '')}",
                                "council": COUNCIL[cat]}
        emp = ctx.ok(await ctx.client.post("/employees", json=body), 201)
        # Match the mock's employee codes: activation keeps a preset code (no API to set it).
        await ctx.db.employees.update_one({"_id": emp["id"], "employee_code": None}, {"$set": {"employee_code": code}})
        await ctx.remember(key, emp["id"], kind="employee", employee_code=code)
    ctx.log(f"{len(RAW)} employees present")


async def _set_demo_login(ctx, username: str, user_key: str, user_id: str) -> None:
    """Username + Demo@123 (no API sets another user's password/username) and map the user."""
    from app.core.security import hash_password
    await ctx.db.users.update_one({"_id": user_id}, {"$set": {
        "username": username, "password_hash": hash_password(ctx.password), "must_change_password": False,
        "failed_logins": 0, "locked_until": None, "status": "active"}})
    ctx._tokens.pop(username, None)
    await ctx.remember(user_key, user_id, kind="user", username=username)


async def _ensure_credential(ctx, key: str, verifier: dict) -> None:
    """Clinical activation gate: a verified registration credential (added by admin, verified by HR)."""
    eid = ctx.id(key)
    if await ctx.db.employee_credentials.find_one({"employee_id": eid, "type": "registration",
                                                   "verification_status": "verified", "superseded": {"$ne": True}}):
        return
    emp = await ctx.db.employees.find_one({"_id": eid})
    raw = next(r for r in RAW if r[0] == key)
    cred = ctx.ok(await ctx.client.post(f"/employees/{eid}/credentials", json={
        "type": "registration", "name": f"{emp['clinical'].get('council')} registration",
        "issuing_body": emp["clinical"].get("council"), "number": emp["clinical"].get("registration_no"),
        "issue_date": raw[9], "expiry_date": "2029-03-31", "mandatory": True, "blocking": True}), 201)
    ctx.ok(await ctx.client.post(f"/credentials/{cred['id']}/verify", headers=verifier, json={
        "decision": "verified", "remarks": "Demo data: verified against council register", "primary_source_confirmed": True}))


async def _activate_all(ctx) -> None:
    from app.core.config import settings
    raw = {r[0]: r for r in RAW}
    admin_user = await ctx.db.users.find_one({"email": settings.SEED_ADMIN_EMAIL.lower()})

    async def state(key):
        return (await ctx.db.employees.find_one({"_id": ctx.id(key)}, {"lifecycle_state": 1}))["lifecycle_state"]

    # Activation order: emp_001 (HR, the first root: no manager needed while nobody is employed), then anyone whose
    # manager is already active. Roots in the mock (manager null) get emp_001 as a temporary manager — activation
    # requires a manager once someone is employed — which is cleared again right after activation.
    order, done = ["emp_001"], {"emp_001"}
    while len(order) < len(RAW):
        for r in RAW:
            if r[0] not in done and (r[10] is None or r[10] in done):
                order.append(r[0])
                done.add(r[0])
    hr_headers = None
    for key in order:
        eid = ctx.id(key)
        des, mgr = raw[key][6], raw[key][10]
        if await state(key) == "pre_boarding":
            if key == "emp_007" and admin_user and not admin_user.get("employee_id"):
                # Mock: the admin login belongs to Sanjay Gupta (IT). Link before activation so no 2nd login is made.
                await ctx.db.users.update_one({"_id": admin_user["_id"]}, {"$set": {"employee_id": eid}})
            if DES[des][4]:
                await _ensure_credential(ctx, key, hr_headers)
            emp = await ctx.db.employees.find_one({"_id": eid})
            want_mgr = ctx.id(mgr) if mgr else (None if key == "emp_001" else ctx.id("emp_001"))
            if want_mgr and emp["employment"].get("manager_id") != want_mgr:
                ctx.ok(await ctx.client.patch(f"/employees/{eid}", json={"employment": {"manager_id": want_mgr}}))
            ctx.ok(await ctx.client.post(f"/employees/{eid}/activate"))
        if key == "emp_001" and hr_headers is None:
            user = await ctx.db.users.find_one({"employee_id": eid})
            await _set_demo_login(ctx, "hr", "usr_hr", user["_id"])
            hr_headers = await ctx.login_as("hr")
    # Mock roots have no reporting manager: clear the temporary one through the API.
    for r in RAW:
        if r[10] is None:
            emp = await ctx.db.employees.find_one({"_id": ctx.id(r[0])}, {"employment.manager_id": 1})
            if emp["employment"].get("manager_id"):
                ctx.ok(await ctx.client.patch(f"/employees/{ctx.id(r[0])}", json={"employment": {"manager_id": None}}))
    ctx.log("all employees activated")


async def _lifecycle_action(ctx, eid: str, actor: dict, action: str, **body) -> None:
    ctx.ok(await ctx.client.post(f"/employees/{eid}/lifecycle", headers=actor,
                                 json={"action": action, "reason": "Demo data", **body}))


async def _lifecycle(ctx) -> None:
    """Bring each employee to the mock's state via POST /employees/{id}/lifecycle (applied by HR; by the Super
    Admin for HR's own record, since nobody may approve their own change)."""
    hr = await ctx.login_as("hr")
    for key, *_mid, doj, _mgr, status in RAW:
        eid = ctx.id(key)
        target = TARGET_STATE[status]
        actor = ctx.admin if key == "emp_001" else hr
        emp =await ctx.db.employees.find_one({"_id": eid})
        cur = emp["lifecycle_state"]
        if target == "probation":
            if cur == "probation" and emp["employment"].get("probation_end") != PROBATION_END:
                await _lifecycle_action(ctx, eid, actor,"extend_probation", effective_date=doj, probation_end=PROBATION_END)
            continue
        if cur == "probation":
            await _lifecycle_action(ctx, eid, actor,"confirm", effective_date=doj)        # mock: confirmation_date = date of joining
            cur = "confirmed"
        if target == "on_notice" and cur == "confirmed":
            await _lifecycle_action(ctx, eid, actor,"resign", **RESIGN)
        elif target == "suspended" and cur == "confirmed":
            await _lifecycle_action(ctx, eid, actor,"suspend", effective_date=SUSPEND_DATE)
    states = {}
    async for e in ctx.db.employees.find({"_id": {"$in": [ctx.id(r[0]) for r in RAW]}}, {"lifecycle_state": 1}):
        states[e["lifecycle_state"]] = states.get(e["lifecycle_state"], 0) + 1
    ctx.log(f"lifecycle states: {states}")


async def _heads(ctx) -> None:
    for key, *_mid, head, _beds in DEPARTMENTS:
        if not head:
            continue
        did, hid = ctx.id(key), ctx.id(head)
        dep = await ctx.db.departments.find_one({"_id": did}, {"head_employee_id": 1})
        if dep.get("head_employee_id") != hid:
            ctx.ok(await ctx.client.patch(f"/org/departments/{did}", json={"head_employee_id": hid}))


async def _demo_users(ctx) -> None:
    roles = {r["code"]: r["_id"] for r in await ctx.db.roles.find({}, {"code": 1}).to_list(None)}
    for username, user_key, emp_key, extra in DEMO_USERS:
        user = await ctx.db.users.find_one({"employee_id": ctx.id(emp_key)})
        if not user:
            raise RuntimeError(f"no login for {emp_key} ({username})")
        if extra:  # extra roles go through PUT /admin/users/{id}/roles (replaces the set, so send current + extra)
            have = {a["role_id"] for a in await ctx.db.user_roles.find({"user_id": user["_id"]}).to_list(None)}
            wanted = have | {roles[c] for c in extra}
            if wanted != have:
                ctx.ok(await ctx.client.put(f"/admin/users/{user['_id']}/roles", json=[{"role_id": rid} for rid in sorted(wanted)]))
        await _set_demo_login(ctx, username, user_key, user["_id"])
    ctx.log("demo logins ready: " + ", ".join(u[0] for u in DEMO_USERS))
    await _finance_approver(ctx, roles)
    await _other_staff_logins(ctx)


async def _other_staff_logins(ctx) -> None:
    """Every other seeded employee gets a usable demo login: username = first name (lower case), password Demo@123."""
    named = {emp_key for _, _, emp_key, _ in DEMO_USERS}
    done = []
    for row in RAW:
        key = row[0]
        if key in named:
            continue
        user = await ctx.db.users.find_one({"employee_id": ctx.id(key)})
        if not user:
            continue
        username = row[2].lower()
        await _set_demo_login(ctx, username, f"usr_{key}", user["_id"])
        done.append(username)
    ctx.log(f"{len(done)} more staff logins ready (first name / {ctx.password})")


async def _finance_approver(ctx, roles: dict) -> None:
    """`finance` — Finance Approver (payroll checker). Not linked to an employee: the payroll maker (emp_006)
    must never approve their own runs, and no other seeded employee is in Finance."""
    from app.modules.auth.service import create_user
    user = await ctx.db.users.find_one({"username": "finance"}) or await ctx.db.users.find_one({"email": "finance.approver@cityhospital.example"})
    if not user:
        user = await create_user(email="finance.approver@cityhospital.example", password=ctx.password, must_change_password=False)
    if not await ctx.db.user_roles.find_one({"user_id": user["_id"], "role_id": roles["finance_approver"]}):
        from app.core.utils import new_id
        await ctx.db.user_roles.insert_one({"_id": new_id(), "user_id": user["_id"], "role_id": roles["finance_approver"],
                                            "assigned_by": None, "scope": {}})
    await _set_demo_login(ctx, "finance", "usr_finance", user["_id"])
    ctx.log("demo login ready: finance (Finance Approver)")


async def seed_demo(ctx) -> None:
    await _facilities(ctx)
    await _departments(ctx)
    await _designations_grades(ctx)
    ctx.log("org: 3 facilities (+geo-fences), 15 departments, 15 designations, 8 grades")
    await _create_employees(ctx)
    await _activate_all(ctx)
    await _lifecycle(ctx)
    await _heads(ctx)
    await _demo_users(ctx)
