"""Multi-company SaaS: isolation, subscriptions, Company Admin rules, sign-in across companies."""
from __future__ import annotations

import datetime as dt

from app.core.database import db, platform_db
from app.core.saas_modules import ALL_MODULES
from app.core.security import hash_password
from app.core.tenancy import company_by_code, ensure_usable, _in_window, _ip_allowed, live_companies
from app.core.tenant_context import current_company, use_company
from app.core.utils import today_local
from tests.conftest import ADMIN
from tests.helpers import employee_body, make_org, ok

S: dict = {}
PW = "Sup3r!pass"


async def _token(client, ident, password=PW, **extra) -> dict:
    r = await client.post("/auth/login", json={"email": ident, "password": password, **extra})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


async def _company(client, code, plan, **kw) -> dict:
    res = await ok(await client.post("/platform/companies", headers=S["sa"], json={
        "name": f"Company {code}", "code": code, "admin_name": "Admin", "admin_email": f"admin@{code}.example",
        "address": {"line1": "1 Road", "city": "Pune"}, "plan_id": plan, **kw}), 201)
    c = await company_by_code(code)
    with use_company(c):
        await db.users.update_one({"email": f"admin@{code}.example"}, {"$set": {"password_hash": hash_password(PW), "must_change_password": False}})
    return res


async def _add_employee(client, code, headers, designation="EXE", activate=True, n=1, manager=None) -> dict:
    org = {w: {x["code"]: x["id"] for x in (await ok(await client.get(f"/org/{w}", headers=headers, params={"page_size": 100})))["items"]}
           for w in ("departments", "designations", "grades")}
    fac = (await ok(await client.get("/org/facilities", headers=headers)))[0]["id"]
    emp = await ok(await client.post("/employees", headers=headers, json={
        "identity": {"first_name": f"Emp{n}", "last_name": code, "dob": f"1990-01-{n:02d}", "gender": "female"},
        "contact": {"personal_phone": f"98450000{n:02d}", "official_email": f"e{n}@{code}.example", "emergency": [{"name": "Kin", "phone": "9000000000"}]},
        "employment": {"facility_id": fac, "department_id": org["departments"]["ADMIN"], "designation_id": org["designations"][designation],
                       "grade_id": org["grades"]["G1"], "type": "permanent", "doj": "2026-01-05", "manager_id": manager}}), 201)
    if activate:
        await ok(await client.post(f"/employees/{emp['id']}/activate", headers=headers))
        with use_company(await company_by_code(code)):
            await db.users.update_one({"employee_id": emp["id"]}, {"$set": {"password_hash": hash_password(PW), "must_change_password": False}})
    return emp


async def _rules(client, headers, **changes) -> dict:
    cur = (await ok(await client.get("/company/access-rules", headers=headers)))["rules"]
    return await client.put("/company/access-rules", headers=headers, json=cur | changes)


# ---- platform ---------------------------------------------------------------------------------------
async def test_super_admin_creates_companies(client, admin):
    r = await ok(await client.post("/auth/login", json={"email": "superadmin@hrms.local", "password": ADMIN["password"]}))
    assert r["platform"] is True
    S["sa"] = {"Authorization": f"Bearer {r['access_token']}"}
    S["sa_refresh"] = r["refresh_token"]
    basic = await ok(await client.post("/platform/plans", headers=S["sa"], json={
        "name": "Basic", "price_per_employee": "49.00", "employee_limit": 3, "modules": ["attendance", "leave", "helpdesk"]}), 201)
    full = await ok(await client.post("/platform/plans", headers=S["sa"], json={
        "name": "Full", "price_per_employee": "99.50", "employee_limit": 50, "modules": ALL_MODULES}), 201)
    res = await _company(client, "alpha", basic["id"])
    assert res["admin_login"]["temporary_password"] and res["company"]["employees"] == {"limit": 3, "used": 0, "available": 3}
    assert res["company"]["subscription"]["amount"] == {"net": "147.00", "gst_percent": "18.00", "gst": "26.46", "total": "173.46"}
    await _company(client, "beta", full["id"])
    S["basic"], S["full"] = basic["id"], full["id"]
    S["a"], S["b"] = await _token(client, "admin@alpha.example"), await _token(client, "admin@beta.example")
    assert (await client.post("/platform/companies", headers=S["sa"], json={
        "name": "X", "code": "alpha", "admin_name": "Ad", "admin_email": "x@y.example", "address": {"line1": "aa", "city": "Pune"}, "plan_id": basic["id"]})).status_code == 422
    dup = await client.post("/platform/companies", headers=S["sa"], json={
        "name": "Other", "code": "alpha", "admin_name": "Ad", "admin_email": "x@y.example", "address": {"line1": "aa", "city": "Pune"}, "plan_id": basic["id"]})
    assert dup.status_code == 409


async def test_new_company_is_ready_to_use(client):
    me = await ok(await client.get("/auth/me", headers=S["a"]))
    assert me["company"]["code"] == "alpha" and me["is_company_admin"]
    assert "leave" in me["modules"] and "payroll" not in me["modules"]
    assert (await ok(await client.get("/org/departments", headers=S["a"])))["total"] == 8
    assert len(await ok(await client.get("/leave/types", headers=S["a"]))) > 3


async def test_platform_and_company_tokens_do_not_mix(client):
    assert (await client.get("/employees", headers=S["sa"])).status_code == 401       # Super Admin cannot read staff data
    assert (await client.get("/platform/companies", headers=S["a"])).status_code == 401
    assert (await client.get("/platform/companies")).status_code == 401
    r = await ok(await client.post("/auth/refresh", json={"refresh_token": S["sa_refresh"]}))
    assert r["platform"] and (await client.post("/auth/refresh", json={"refresh_token": S["sa_refresh"]})).status_code == 401   # single use


# ---- isolation ----------------------------------------------------------------------------------------
async def test_companies_cannot_see_each_other(client, admin):
    S["a1"] = await _add_employee(client, "alpha", S["a"], "HRMGR", n=1)
    S["b1"] = await _add_employee(client, "beta", S["b"], "HRMGR", n=1)
    org = await make_org(client, admin)
    main = await ok(await client.post("/employees", headers=admin, json=employee_body(org)), 201)
    for hdr, own, others in ((S["a"], S["a1"], (S["b1"], main)), (S["b"], S["b1"], (S["a1"], main)), (admin, main, (S["a1"], S["b1"]))):
        ids = {e["id"] for e in (await ok(await client.get("/employees", headers=hdr, params={"page_size": 200})))["items"]}
        assert own["id"] in ids
        for o in others:
            assert o["id"] not in ids
            assert (await client.get(f"/employees/{o['id']}", headers=hdr)).status_code == 404
            assert (await client.patch(f"/employees/{o['id']}", headers=hdr, json={"contact": {"personal_phone": "9999999999"}})).status_code in (404, 422)


async def test_headers_cannot_switch_company(client):
    r = await ok(await client.get("/auth/me", headers=S["a"] | {"X-Company": "beta"}, params={"company": "beta"}))
    assert r["company"]["code"] == "alpha"


async def test_signed_file_link_opens_only_its_company(client):
    from app.shared import files
    with use_company(await company_by_code("beta")):
        f = await files.save_bytes(b"beta secret", filename="b.txt", content_type="text/plain", owner_type="x", owner_id=None, uploaded_by=None)
        url = files.signed_url(f["_id"])
    assert f["storage_key"].startswith((await company_by_code("beta"))["_id"])
    path = url.removeprefix("/api/v1")
    assert (await client.get(path)).content == b"beta secret"
    assert (await client.get(path.rsplit(".", 1)[0] + "." + "0" * 64)).status_code in (401, 404)


async def test_same_login_in_two_companies(client):
    for code in ("alpha", "beta"):
        with use_company(await company_by_code(code)):
            from app.modules.auth.service import create_user
            await create_user(email="shared@x.example", password=PW if code == "alpha" else PW + "2", must_change_password=False)
    me = await ok(await client.get("/auth/me", headers=await _token(client, "shared@x.example", PW + "2")))
    assert me["company"]["code"] == "beta"            # the password decides
    with use_company(await company_by_code("beta")):
        await db.users.update_one({"email": "shared@x.example"}, {"$set": {"password_hash": hash_password(PW)}})
    r = await client.post("/auth/login", json={"email": "shared@x.example", "password": PW})
    assert r.status_code == 409 and {c["code"] for c in r.json()["error"]["details"]["companies"]} == {"alpha", "beta"}
    me = await ok(await client.get("/auth/me", headers=await _token(client, "shared@x.example", company_code="alpha")))
    assert me["company"]["code"] == "alpha"
    r = await client.post("/auth/login", json={"email": "shared@x.example", "password": "wrong"})
    assert r.status_code == 401 and "companies" not in r.text


async def test_jobs_run_inside_each_company():
    from app.core.scheduler import _wrap
    seen = []

    async def fn():
        seen.append(current_company()["code"])
        if len(seen) == 1:
            raise RuntimeError("one company failing must not stop the others")
    await _wrap(fn, "t")()
    assert {"alpha", "beta"} <= set(seen) and len(seen) == len(await live_companies())


# ---- subscription ------------------------------------------------------------------------------------------
async def test_modules_outside_the_plan_are_refused(client):
    for path in ("/payroll/runs", "/rosters", "/perf/cycles", "/requisitions", "/reimbursements/mine"):
        r = await client.get(path, headers=S["a"])
        assert r.status_code == 403 and r.json()["error"]["code"] == "MODULE_NOT_SUBSCRIBED", path
    assert (await client.get("/payroll/runs", headers=S["b"])).status_code == 200
    assert (await client.get("/portal/jobs", headers={"X-Company": "alpha"})).status_code == 403
    assert (await client.get("/portal/jobs", headers={"X-Company": "beta"})).status_code == 200
    assert (await client.get("/portal/jobs", headers={"X-Company": "nope"})).status_code == 404


async def test_employee_limit(client):
    S["a2"] = await _add_employee(client, "alpha", S["a"], n=2, manager=S["a1"]["id"])
    await _add_employee(client, "alpha", S["a"], n=3, activate=False)
    org = await ok(await client.get("/org/departments", headers=S["a"]))
    r = await client.post("/employees", headers=S["a"], json={
        "identity": {"first_name": "Four", "last_name": "Th", "dob": "1991-01-01", "gender": "male"},
        "contact": {"personal_phone": "9845011111", "official_email": "e4@alpha.example", "emergency": [{"name": "K", "phone": "9000000000"}]},
        "employment": {"facility_id": org["items"][0]["facility_id"], "department_id": org["items"][0]["id"], "designation_id": "x", "grade_id": "x",
                       "type": "permanent", "doj": "2026-01-05"}})
    assert r.status_code == 409 and r.json()["error"]["code"] == "EMPLOYEE_LIMIT_REACHED"
    # ask for more seats -> Super Admin approves -> limit raised
    assert (await client.post("/company/seat-requests", headers=S["a"], json={"employee_limit": 3})).status_code == 422
    req = await ok(await client.post("/company/seat-requests", headers=S["a"], json={"employee_limit": 10}), 201)
    assert (await client.post("/company/seat-requests", headers=S["a"], json={"employee_limit": 12})).status_code == 409
    await ok(await client.post(f"/platform/requests/{req['id']}/decide", headers=S["sa"], json={"decision": "approve"}))
    assert (await ok(await client.get("/company/account", headers=S["a"])))["employees"] == {"limit": 10, "used": 3, "available": 7}
    c = await company_by_code("alpha")
    r = await client.put(f"/platform/companies/{c['_id']}/subscription", headers=S["sa"], json={"employee_limit": 2})
    assert r.json()["error"]["code"] == "LIMIT_BELOW_USAGE"


async def test_payment_extends_subscription(client):
    c = await company_by_code("beta")
    body = {"company_id": c["_id"], "paid_on": today_local().isoformat(), "method": "upi", "reference": "UTR1"}
    p = await ok(await client.post("/platform/payments", headers=S["sa"], json=body), 201)
    assert p["net"] == "4975.00" and p["gst"] == "895.50" and p["total"] == "5870.50"
    assert p["period"]["from"] == (dt.date.fromisoformat(c["subscription"]["ends_on"]) + dt.timedelta(days=1)).isoformat()
    assert (await company_by_code("beta"))["subscription"]["ends_on"] == p["period"]["to"]
    assert (await client.post("/platform/payments", headers=S["sa"], json=body)).status_code == 409
    assert (await ok(await client.get("/company/account", headers=S["a"])))["payments"] == []   # only own payments
    d = await ok(await client.get("/platform/dashboard", headers=S["sa"]))
    assert d["companies"] == 3 and d["collections"][-1]["amount"] == "5870.50"


# ---- Company Admin rules --------------------------------------------------------------------------------------
async def test_module_switched_off_for_company(client):
    emp = await _token(client, "e2@alpha.example")
    assert (await client.get("/leave/types", headers=emp)).status_code == 200
    await ok(await _rules(client, S["a"], disabled_modules=["leave"]))
    for h in (emp, S["a"]):   # signed-in users are affected at once, the Company Admin too
        r = await client.get("/leave/types", headers=h)
        assert r.status_code == 403 and r.json()["error"]["code"] == "MODULE_DISABLED"
    assert "leave" not in (await ok(await client.get("/auth/me", headers=emp)))["modules"]
    await ok(await _rules(client, S["a"], disabled_modules=[]))
    assert (await client.get("/leave/types", headers=emp)).status_code == 200
    assert (await _rules(client, S["a"], disabled_modules=["core_hr"])).status_code == 422


async def test_module_blocked_for_a_role(client):
    emp, hr = await _token(client, "e2@alpha.example"), await _token(client, "e1@alpha.example")
    await ok(await _rules(client, S["a"], role_blocks={"employee": ["helpdesk"]}))
    assert (await client.get("/tickets/mine", headers=emp)).status_code == 403
    assert (await client.get("/tickets/mine", headers=hr)).status_code == 200      # HR also has the base role; not affected
    await ok(await _rules(client, S["a"], role_blocks={"hr_manager": ["helpdesk"]}))
    assert (await client.get("/tickets/mine", headers=emp)).status_code == 200
    assert (await client.get("/tickets/mine", headers=hr)).status_code == 403
    assert (await _rules(client, S["a"], role_blocks={"super_admin": ["leave"]})).status_code == 422
    await ok(await _rules(client, S["a"], role_blocks={}))


async def test_employee_actions_can_be_restricted(client):
    emp = await _token(client, "e2@alpha.example")
    body = {"leave_type_code": "CL", "type_code": "CL", "from_date": "2027-03-01", "to_date": "2027-03-01", "reason": "x"}
    await ok(await _rules(client, S["a"], employee_restrictions=["leave.apply.self", "attendance.punch.self"]))
    r = await client.post("/leave/requests", headers=emp, json=body)
    assert r.status_code == 403
    assert (await client.post("/attendance/punch", headers=emp, json={"direction": "in", "source": "web", "client_punch_id": "p1"})).status_code == 403
    assert "leave.apply.self" not in (await ok(await client.get("/auth/me", headers=emp)))["permissions"]
    assert (await client.get("/leave/balances/me", headers=emp)).status_code == 200   # viewing still works
    await ok(await _rules(client, S["a"], employee_restrictions=[]))
    assert (await client.post("/leave/requests", headers=emp, json=body)).status_code != 403


async def test_login_rules(client):
    today = today_local().weekday()
    closed = {"enabled": True, "start": "00:00", "end": "23:59", "days": [(today + 2) % 7]}
    await ok(await _rules(client, S["a"], login_window=closed))
    r = await client.post("/auth/login", json={"email": "e2@alpha.example", "password": PW})
    assert r.status_code == 403 and r.json()["error"]["code"] == "LOGIN_OUTSIDE_HOURS"
    await _token(client, "admin@alpha.example")      # a Company Admin can never lock themselves out
    await ok(await _rules(client, S["a"], login_window=closed | {"enabled": False}, allowed_ips=["10.1.0.0/16"]))
    r = await client.post("/auth/login", json={"email": "e2@alpha.example", "password": PW})
    assert r.json()["error"]["code"] == "LOGIN_NETWORK_BLOCKED"
    await ok(await _rules(client, S["a"], allowed_ips=[]))
    assert (await _rules(client, S["a"], allowed_ips=["not-an-ip"])).status_code == 422
    assert _ip_allowed("10.1.2.3", ["10.1.0.0/16"]) and not _ip_allowed("10.2.0.1", ["10.1.0.0/16"]) and not _ip_allowed(None, ["0.0.0.0/0"])
    assert _in_window({"start": "00:00", "end": "23:59", "days": list(range(7))})


async def test_suspended_employee_is_signed_out(client):
    emp = await _token(client, "e2@alpha.example")
    with use_company(await company_by_code("alpha")):
        await db.employees.update_one({"_id": S["a2"]["id"]}, {"$set": {"lifecycle_state": "suspended"}})
    assert (await client.get("/auth/me", headers=emp)).status_code == 401
    r = await client.post("/auth/login", json={"email": "e2@alpha.example", "password": PW})
    assert r.json()["error"]["code"] == "LOGIN_BLOCKED_STATUS"
    with use_company(await company_by_code("alpha")):
        await db.employees.update_one({"_id": S["a2"]["id"]}, {"$set": {"lifecycle_state": "confirmed"}})
    assert (await client.get("/auth/me", headers=emp)).status_code == 200


async def test_only_company_admin_changes_rules_and_branding(client):
    emp, hr = await _token(client, "e2@alpha.example"), await _token(client, "e1@alpha.example")
    for h in (emp, hr):
        assert (await client.get("/company/access-rules", headers=h)).status_code == 403
        assert (await client.get("/company/account", headers=h)).status_code == 403
        assert (await client.put("/company/profile", headers=h, json={"name": "Hacked"})).status_code == 403
    r = await ok(await client.put("/company/profile", headers=S["a"], json={"name": "Alpha Care", "color": "#0f766e"}))
    assert r["branding"]["color"] == "#0f766e"
    for bad in ("data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,PHNjcmlwdD4=", "https://evil.example/x.png"):
        assert (await client.put("/company/profile", headers=S["a"], json={"logo": bad})).status_code == 422
    assert (await ok(await client.get("/company/public", params={"code": "alpha"})))["name"] == "Alpha Care"
    stale = (await ok(await client.get("/company/access-rules", headers=S["a"])))["rules"]
    await ok(await _rules(client, S["a"], employee_restrictions=[]))
    assert (await client.put("/company/access-rules", headers=S["a"], json=stale)).status_code == 409
    o = await ok(await client.get("/company/overview", headers=emp))
    assert "on_leave_count" in o and "on_leave" not in o      # colleagues' absences are not listed to employees


# ---- suspension -------------------------------------------------------------------------------------------------
async def test_suspending_a_company_stops_it(client, admin):
    c = await company_by_code("alpha")
    login = await ok(await client.post("/auth/login", json={"email": "admin@alpha.example", "password": PW}))
    await ok(await client.post(f"/platform/companies/{c['_id']}/suspend", headers=S["sa"], json={"reason": "Unpaid"}))
    r = await client.get("/employees", headers=S["a"])
    assert r.status_code == 403 and r.json()["error"]["code"] == "COMPANY_SUSPENDED"
    assert (await client.post("/auth/login", json={"email": "admin@alpha.example", "password": PW})).json()["error"]["code"] == "COMPANY_SUSPENDED"
    assert (await client.post("/auth/login", json={"email": "admin@alpha.example", "password": "bad"})).status_code == 401   # status is not leaked
    assert (await client.post("/auth/refresh", json={"refresh_token": login["refresh_token"]})).status_code == 403
    assert (await client.get("/employees", headers=S["b"])).status_code == 200 and (await client.get("/employees", headers=admin)).status_code == 200
    await ok(await client.post(f"/platform/companies/{c['_id']}/activate", headers=S["sa"]))
    assert (await client.get("/employees", headers=S["a"])).status_code == 200


async def test_expired_subscription(client):
    c = await company_by_code("alpha")
    past = (today_local() - dt.timedelta(days=3)).isoformat()
    ensure_usable({**c, "subscription": {**c["subscription"], "ends_on": past}})       # grace period
    await platform_db().companies.update_one({"_id": c["_id"]}, {"$set": {"subscription.ends_on": (today_local() - dt.timedelta(days=8)).isoformat()}})
    assert (await client.get("/auth/me", headers=S["a"])).status_code in (200, 403)
    assert (await client.get("/employees", headers=S["a"])).json()["error"]["code"] == "SUBSCRIPTION_EXPIRED"


async def test_failed_provisioning_leaves_nothing_behind(client, monkeypatch):
    from app.modules.platform import service
    from app.core.database import get_client

    async def boom(*a, **k):
        raise RuntimeError("boom")
    before = set(await get_client().list_database_names())
    monkeypatch.setattr(service, "_starter_setup", boom)
    try:
        await client.post("/platform/companies", headers=S["sa"], json={
            "name": "Gamma", "code": "gamma", "admin_name": "Ad", "admin_email": "a@gamma.example", "address": {"line1": "aa", "city": "Pune"}, "plan_id": S["full"]})
    except RuntimeError:
        pass
    assert await company_by_code("gamma") is None and set(await get_client().list_database_names()) == before


# ---- handing over logins, policy attendance ---------------------------------------------------------------
async def test_one_time_login_is_shown_only_to_the_admin(client):
    emp = await _add_employee(client, "beta", S["b"], "EXE", activate=False, n=21, manager=S["b1"]["id"])
    res = await ok(await client.post(f"/employees/{emp['id']}/activate", headers=S["b"]))
    login = res["one_time_login"]
    assert login["email"] == "e21@beta.example"
    r = await ok(await client.post("/auth/login", json={"email": login["email"], "password": login["temporary_password"]}))
    assert r["must_change_password"] is True
    assert "one_time_login" not in await ok(await client.get(f"/employees/{emp['id']}", headers=S["b"]))
    with use_company(await company_by_code("beta")):
        uid = (await db.users.find_one({"employee_id": emp["id"]}))["_id"]
    again = await ok(await client.post(f"/admin/users/{uid}/reset-password", headers=S["b"]))
    assert again["one_time_login"]["temporary_password"] != login["temporary_password"]


async def test_policy_summary(client):
    today = today_local()
    q = {"date_from": today.replace(day=1).isoformat(), "date_to": today.isoformat()}
    res = await ok(await client.get("/attendance/policy-summary", headers=S["b"], params={"mode": "office", **q}))
    assert {"items", "total", "geofences", "home_locations"} <= set(res)
    for row in res["items"]:
        assert row["present_days"] <= row["records"] and row["worked_minutes"] >= 0
    assert (await client.get("/attendance/policy-summary", headers=S["b"], params={"mode": "nonsense", **q})).status_code == 422
    assert (await client.get("/attendance/policy-summary", params={"mode": "office", **q})).status_code == 401


async def test_small_plan_company_can_be_run_by_its_hr(client):
    """HR of a company without every module can still create standard logins; starter data lets staff upload documents."""
    await _company(client, "delta", S["basic"])
    d = await _token(client, "admin@delta.example")
    await _add_employee(client, "delta", d, "HRMGR", n=1)
    plain = await _add_employee(client, "delta", d, "EXE", activate=False, n=2)
    hr = await _token(client, "e1@delta.example")
    types = (await ok(await client.get("/admin/master/document_type", headers=d, params={"page_size": 100})))["items"]
    assert {"AADHAAR", "DEGREE"} <= {t["code"] for t in types}

    # A role HR does not hold is refused, and no half-created login is left behind.
    body = {"email": "e2@delta.example", "username": "e2delta", "employee_id": plain["id"]}
    no = await client.post("/admin/users", headers=hr, json={**body, "roles": [{"role_id": "super_admin", "data_scope": "all"}]})
    assert no.status_code == 403
    with use_company(await company_by_code("delta")):
        assert await db.users.find_one({"email": "e2@delta.example"}) is None
    made = await ok(await client.post("/admin/users", headers=hr, json={**body, "roles": [{"role_id": "employee", "data_scope": "self"}]}), 201)
    assert made["username"] == "e2delta"


async def test_public_pages_show_the_right_company(client):
    assert (await ok(await client.get("/company/public", headers={"X-Company": "beta"})))["name"] == "Company beta"
    assert (await ok(await client.get("/company/public", params={"code": "delta"})))["name"] == "Company delta"
    assert (await client.get("/company/public", params={"code": "nobody"})).status_code == 404

async def test_default_role_of_a_job_title(client):
    """HR may choose the role a job title gives, but never one that is above their own."""
    d = {x["code"]: x for x in (await ok(await client.get("/org/designations", headers=S["b"], params={"page_size": 100})))["items"]}
    url = f"/org/designations/{d['ATT']['id']}"
    assert (await client.patch(url, headers=S["b"], json={"default_role_code": "no_such_role"})).status_code == 422
    assert (await ok(await client.patch(url, headers=S["b"], json={"default_role_code": "department_head"})))["default_role_code"] == "department_head"
    boss = (await ok(await client.get("/employees", headers=S["b"])))["items"][0]["id"]
    emp = await _add_employee(client, "beta", S["b"], designation="HRMGR", n=27, manager=boss)
    hr = await _token(client, "e27@beta.example")
    r = await client.patch(url, headers=hr, json={"default_role_code": "super_admin"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "PERMISSION_EXCEEDS_GRANTOR"
    r = await client.post("/org/designations", headers=hr, json={"name": "Boss", "code": "BOSS", "default_role_code": "super_admin"})
    assert r.status_code == 403
    assert (await ok(await client.patch(url, headers=S["b"], json={"default_role_code": ""})))["default_role_code"] == ""
    assert emp["id"]
