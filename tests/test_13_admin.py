"""Company Administration console: summary/impact, facility setup, master data, policies (meta / patch / resolve),
workflow drafts (validate / patch / publish / restore), unified templates, users (eligible, lock, MFA), roles by code,
SSO, integrations, retention, custom-field entities, directors per-contact visibility, audit actor filter + export record."""
import datetime as dt

from app.core.database import db
from app.core.utils import today_local
from tests.helpers import employee_body, login_as, make_active_employee, make_org, ok

S: dict = {}


def _d(days: int) -> str:
    return (today_local() + dt.timedelta(days=days)).isoformat()


async def _uid(employee_id: str) -> str:
    return (await db.users.find_one({"employee_id": employee_id}))["_id"]


async def test_setup(client, admin):
    S["org"] = org = await make_org(client, admin)
    S["head"] = await make_active_employee(client, admin, org, designation="head", first_name="Headadm")
    S["emp"] = await make_active_employee(client, admin, org, manager_id=S["head"]["id"], first_name="Empadm")
    S["emp_h"] = await login_as(client, S["emp"]["id"])
    S["emp_uid"] = await _uid(S["emp"]["id"])
    S["hr"] = await make_active_employee(client, admin, org, manager_id=S["head"]["id"], first_name="Hradm")
    await ok(await client.put(f"/admin/users/{await _uid(S['hr']['id'])}/roles", headers=admin,
                              json=[{"role_id": "employee"}, {"role_id": "hr_manager"}]))  # role codes accepted
    S["hr_h"] = await login_as(client, S["hr"]["id"])


async def test_summary_impact_and_facility_setup(client, admin):
    s = await ok(await client.get("/admin/summary", headers=admin))
    assert s["facilities"] >= 1 and s["master_types"] > 5 and "integrations_unhealthy" in s
    assert (await client.get("/admin/summary", headers=S["emp_h"])).status_code == 403
    fac = S["org"]["facility"]["id"]
    imp = await ok(await client.get(f"/admin/impact/facility/{fac}", headers=admin))
    assert imp["active_staff"] >= 3 and imp["blocking"] is True and imp["departments"] >= 1
    assert (await client.get(f"/admin/impact/bogus/{fac}", headers=admin)).status_code == 404
    # holiday calendar via the leave module's collection, then attach it in facility setup
    await db.holiday_calendars.insert_one({"_id": "cal_t", "facility_id": None, "year": today_local().year, "name": "Group",
                                           "holidays": [{"date": "2026-01-26", "name": "Republic Day"}], "active": True})
    cals = await ok(await client.get("/admin/holiday-calendars", headers=S["emp_h"]))
    assert any(c["id"] == "cal_t" and c["holidays"] == 1 for c in cals)
    st = {x["facility_id"]: x for x in await ok(await client.get("/admin/facilities/setup-status", headers=admin))}[fac]
    assert st["has_address"] and st["has_calendar"] and st["complete"] is False  # no policy yet
    setup = await ok(await client.get(f"/admin/facilities/{fac}/setup", headers=admin))
    assert setup["version"] == 0
    saved = await ok(await client.put(f"/admin/facilities/{fac}/setup", headers=admin, json={
        "calendar_ref": "cal_t", "default_shift_template": "Clinical 3-shift", "working_hours": "24x7", "version": 0}))
    assert saved["version"] == 1 and saved["calendar_ref"] == "cal_t"
    r = await client.put(f"/admin/facilities/{fac}/setup", headers=admin, json={"calendar_ref": None, "version": 0})
    assert r.json()["error"]["code"] == "VERSION_CONFLICT"
    r = await client.put(f"/admin/facilities/{fac}/setup", headers=admin, json={"calendar_ref": "nope"})
    assert r.status_code == 422
    lst = await ok(await client.get("/admin/facilities", headers=admin))
    assert "geofence" in lst["items"][0]


async def test_master_data_console(client, admin):
    types = await ok(await client.get("/admin/masters", headers=admin))
    bank = next(t for t in types if t["type"] == "bank")
    assert bank["label"] == "Banks" and bank["attributes"]
    v = await ok(await client.post("/admin/master/bank", headers=admin, json={
        "code": "hdfc", "label": "HDFC Bank", "effective_from": "2026-04-01", "attributes": {"ifsc_prefix": "HDFC"}}), 201)
    assert v["code"] == "HDFC" and v["active"] is True
    r = await client.post("/admin/master/bank", headers=admin, json={"code": "X1", "label": "x", "effective_from": "2026-04-02",
                                                                     "effective_to": "2026-04-01"})
    assert r.status_code == 422
    found = await ok(await client.get("/admin/master/bank", headers=admin, params={"q": "hdf"}))
    assert found["total"] == 1
    upd = await ok(await client.patch(f"/admin/master/bank/{v['id']}", headers=admin, json={
        "code": "HDFC1", "effective_to": "2027-03-31", "version": v["version"]}))
    assert upd["code"] == "HDFC1" and upd["effective_to"] == "2027-03-31"
    r = await client.patch(f"/admin/master/bank/{v['id']}", headers=admin, json={"label": "x", "version": v["version"]})
    assert r.json()["error"]["code"] == "VERSION_CONFLICT"
    await ok(await client.delete(f"/admin/master/bank/{v['id']}", headers=admin))
    assert (await ok(await client.get("/admin/master/bank", headers=admin)))["total"] == 0
    assert (await db.master_values.find_one({"_id": v["id"]}))["deleted"] is True  # soft delete
    again = await ok(await client.post("/admin/master/bank", headers=admin, json={"code": "HDFC1", "label": "HDFC"}), 201)
    assert again["id"] == v["id"] and again.get("deleted") is False  # code re-use revives the record


async def test_policies_meta_patch_resolve(client, admin):
    meta = await ok(await client.get("/admin/policies/meta", headers=admin))
    att = next(d for d in meta["definitions"] if d["key"] == "attendance.rules")
    assert att["area"] == "attendance" and any(f["name"] == "grace_minutes" and f["type"] == "number" for f in att["fields"])
    assert "department" not in att["overridable_at"]
    g = await ok(await client.post("/admin/policies", headers=admin, json={
        "key": "attendance.rules", "scope": "group", "value": {"grace_minutes": 12}, "effective_from": _d(-30),
        "notes": "baseline"}), 201)
    r = await client.post("/admin/policies", headers=admin, json={
        "key": "attendance.rules", "scope": "group", "value": {"grace_minutes": 9}, "effective_from": _d(40), "base_version": 0})
    assert r.json()["error"]["code"] == "VERSION_CONFLICT"
    fut = await ok(await client.post("/admin/policies", headers=admin, json={
        "key": "attendance.rules", "scope": "group", "value": {"grace_minutes": 9}, "effective_from": _d(40), "base_version": 1}), 201)
    edited = await ok(await client.patch(f"/admin/policies/{fut['id']}", headers=admin, json={
        "value": {"grace_minutes": 8}, "effective_from": _d(45), "notes": "tweak"}))
    assert edited["value"]["grace_minutes"] == 8 and edited["version"] == 2  # chain version unchanged
    r = await client.patch(f"/admin/policies/{g['id']}", headers=admin, json={"value": {"grace_minutes": 1}})
    assert r.json()["error"]["code"] == "EFFECTIVE_DATE_LOCKED"  # in force: history never rewritten
    r = await client.patch(f"/admin/policies/{g['id']}", headers=admin, json={"status": "inactive"})
    assert r.json()["error"]["code"] == "GROUP_DEFAULT_REQUIRED"
    await ok(await client.patch(f"/admin/policies/{fut['id']}", headers=admin, json={"status": "inactive"}))
    fac = S["org"]["facility"]["id"]
    await ok(await client.post("/admin/policies", headers=admin, json={
        "key": "attendance.rules", "scope": "facility", "scope_ref": fac, "value": {"grace_minutes": 15}, "effective_from": _d(-5)}), 201)
    res = await ok(await client.get("/admin/policies/resolve", headers=admin, params={"key": "attendance.rules", "employee_id": S["emp"]["id"]}))
    assert res["value"]["grace_minutes"] == 15 and res["source_scope"] == "facility"
    assert [c["scope"] for c in res["chain"]] == ["group", "facility"] and res["context"]["employee"]
    ctx = await ok(await client.get("/admin/policies/resolve", headers=admin, params={
        "key": "attendance.rules", "grade_id": S["org"]["grade"]["id"], "as_of": _d(0)}))
    assert ctx["value"]["grace_minutes"] == 12 and ctx["context"]["grade"] == "B2"
    st = {x["facility_id"]: x for x in await ok(await client.get("/admin/facilities/setup-status", headers=admin))}[fac]
    assert st["has_policy"] and st["complete"]


async def test_workflow_draft_lifecycle(client, admin):
    step = lambda o, ap, **kw: {"order": o, "name": f"Step {o}", "approver": ap, **kw}  # noqa: E731
    v = await ok(await client.post("/admin/workflows/validate", headers=admin, json={"steps": [
        step(1, {"type": "role", "role_code": "medical_director"}),
        step(2, {"type": "reporting_manager"}, extra_approvers=[{"type": "hr"}])]}))
    assert not v["valid"] and len(v["issues"]) == 2
    d = await ok(await client.post("/admin/workflows", headers=admin, json={
        "key": "travel.approval", "name": "Travel", "applies_to": "travel",
        "steps": [step(1, {"type": "reporting_manager"})]}), 201)
    assert d["status"] == "draft" and d["rev"] == 1
    r = await client.post("/admin/workflows", headers=admin, json={"key": "travel.approval", "name": "T", "applies_to": "travel",
                                                                   "steps": [step(1, {"type": "hr"})]})
    assert r.json()["error"]["code"] == "DRAFT_EXISTS"
    r = await client.patch(f"/admin/workflows/{d['id']}", headers=admin, json={"steps": [step(1, {"type": "role", "role_code": "nope"})]})
    assert r.json()["error"]["code"] == "INVALID_WORKFLOW"
    d2 = await ok(await client.patch(f"/admin/workflows/{d['id']}", headers=admin, json={"rev": 1, "steps": [
        step(1, {"type": "reporting_manager"}), step(2, {"type": "user", "employee_id": S["head"]["id"]},
                                                     condition={"field": "estimated_cost", "op": "gt", "value": 25000})]}))
    assert d2["rev"] == 2 and d2["steps"][1]["approver"]["user_id"] == await _uid(S["head"]["id"])
    r = await client.patch(f"/admin/workflows/{d['id']}", headers=admin, json={"rev": 1, "name": "x"})
    assert r.json()["error"]["code"] == "VERSION_CONFLICT"
    pub = await ok(await client.post(f"/admin/workflows/{d['id']}/publish", headers=admin, json={"notes": "first"}))
    assert pub["status"] == "published" and pub["publish_notes"] == "first"
    r = await client.patch(f"/admin/workflows/{d['id']}", headers=admin, json={"name": "x"})
    assert r.json()["error"]["code"] == "INVALID_STATE"
    restored = await ok(await client.post(f"/admin/workflows/{d['id']}/restore", headers=admin))
    assert restored["status"] == "draft" and restored["version"] == 2 and restored["restored_from"] == 1
    one = await ok(await client.get(f"/admin/workflows/{restored['id']}", headers=admin))
    assert one["in_flight"] == 0
    lst = await ok(await client.get("/admin/workflows", headers=admin, params={"key": "travel.approval"}))
    assert [x["version"] for x in lst] == [2, 1] and all("in_flight" in x for x in lst)


async def test_unified_templates(client, admin):
    mf = await ok(await client.get("/admin/templates/merge-fields", headers=admin))
    assert any(f["key"] == "employee.name" for f in mf["fields"]) and mf["events"]
    r = await client.post("/admin/templates", headers=admin, json={"kind": "notification", "name": "Payslip", "event": "payslip.ready",
                                                                   "channel": "email", "body": "Hi"})
    assert r.status_code == 422 and "subject" in r.json()["error"]["details"]
    t = await ok(await client.post("/admin/templates", headers=admin, json={
        "kind": "notification", "name": "Payslip", "event": "payslip.ready", "channel": "email", "locale": "en",
        "subject": "Payslip {{payslip.month}}", "body": "Dear {{employee.first_name}}, {{bogus.field}}"}), 201)
    assert t["status"] == "draft" and t["kind"] == "notification" and "bogus.field" in t["merge_fields"]
    r = await client.post(f"/admin/templates/{t['id']}/activate", headers=admin, json={"version": t["version"]})
    assert r.json()["error"]["code"] == "UNRESOLVED_MERGE_FIELD"
    t2 = await ok(await client.patch(f"/admin/templates/{t['id']}", headers=admin, json={
        "body": "Dear {{employee.first_name}}", "version": t["version"]}))
    act = await ok(await client.post(f"/admin/templates/{t['id']}/activate", headers=admin, json={"version": t2["version"]}))
    assert act["status"] == "active"
    doc = await ok(await client.post("/admin/templates", headers=admin, json={
        "kind": "document", "name": "Offer", "doc_type": "offer", "body": "Dear {{candidate.name}}"}), 201)
    assert doc["doc_type"] == "offer" and doc["type"] == "offer_letter"
    lst = await ok(await client.get("/admin/templates", headers=admin, params={"kind": "document"}))
    assert [i["id"] for i in lst["items"]] == [doc["id"]]
    assert (await ok(await client.get("/admin/templates", headers=admin, params={"status": "active"})))["total"] == 1
    assert (await ok(await client.get(f"/admin/templates/{doc['id']}", headers=admin)))["kind"] == "document"
    sent = await ok(await client.post(f"/admin/templates/{t['id']}/test-send", headers=admin))
    assert sent["ok"] and sent["missing_fields"] == []
    # the legacy per-kind lists still work
    assert len(await ok(await client.get("/admin/templates/notifications", headers=admin))) == 1


async def test_users_roles_access(client, admin):
    elig = await ok(await client.get("/admin/users/eligible-employees", headers=admin))
    assert all(e["id"] != S["emp"]["id"] for e in elig)  # already has a login
    body = employee_body(S["org"], manager_id=S["head"]["id"], first_name="Nologin")
    body["identity"]["last_name"] = "Person"
    body["contact"]["official_email"] = "nologin@kmhospital.in"
    pre = await ok(await client.post("/employees", headers=admin, json=body), 201)
    elig = await ok(await client.get("/admin/users/eligible-employees", headers=admin, params={"q": "nolog"}))
    assert elig[0]["id"] == pre["id"] and elig[0]["work_email"] == "nologin@kmhospital.in"
    u = await ok(await client.post("/admin/users", headers=admin, json={
        "email": "nologin@kmhospital.in", "username": "nologin", "employee_id": pre["id"], "mfa_enabled": True,
        "roles": [{"role_id": "employee"}]}), 201)
    assert u["username"] == "nologin" and u["mfa_enabled"] and u["employee"]["name"] == "Nologin Person"
    assert u["roles"][0]["code"] == "employee" and u["account_status"] == "active"
    r = await client.post("/admin/users", headers=admin, json={"email": "x2@kmhospital.in", "username": "nologin"})
    assert r.json()["error"]["code"] == "DUPLICATE_USERNAME"
    found = await ok(await client.get("/admin/users", headers=admin, params={"q": "Nologin"}))
    assert [i["id"] for i in found["items"]] == [u["id"]]
    assert (await ok(await client.get("/admin/users", headers=admin, params={"role": "hr_manager"})))["total"] == 1
    # lock -> login blocked -> unlock via status active
    await ok(await client.post(f"/admin/users/{S['emp_uid']}/status", headers=admin, json={"status": "locked", "reason": "test"}))
    assert (await ok(await client.get(f"/admin/users/{S['emp_uid']}", headers=admin)))["account_status"] == "locked"
    assert (await ok(await client.get("/admin/users", headers=admin, params={"status": "locked"})))["total"] == 1
    r = await client.post("/auth/login", json={"email": (await db.users.find_one({"_id": S["emp_uid"]}))["email"], "password": "Passw0rd!x"})
    assert r.status_code != 200
    back = await ok(await client.post(f"/admin/users/{S['emp_uid']}/status", headers=admin, json={"status": "active"}))
    assert back["user"]["account_status"] == "active"
    # MFA off/on; self-role change blocked
    off = await ok(await client.post(f"/admin/users/{u['id']}/mfa", headers=admin, json={"enabled": False}))
    assert off["mfa_enabled"] is False
    me = (await ok(await client.get("/auth/me", headers=admin)))["id"]
    r = await client.put(f"/admin/users/{me}/roles", headers=admin, json=[{"role_id": "employee"}])
    assert r.json()["error"]["code"] == "SELF_ROLE_CHANGE"
    # roles by code; grantor permissions; HR cannot grant what it lacks
    role = await ok(await client.get("/admin/roles/hr_manager", headers=admin))
    hr_uid = await _uid(S["hr"]["id"])
    assert role["system"] and any(x["id"] == hr_uid for x in role["users"])
    cat = await ok(await client.get("/admin/permissions", headers=S["hr_h"]))
    assert "user.manage" in cat["grantor_permissions"] and "role.manage" not in cat["grantor_permissions"]
    custom = await ok(await client.post("/admin/roles", headers=admin, json={
        "name": "Ward Clerk Plus", "permissions": [], "clone_from": "hr_executive", "data_scope": "facility"}), 201)
    assert custom["code"] == "ward_clerk_plus" and custom["cloned_from"] == "hr_executive" and "employee.view" in custom["permissions"]
    r = await client.post("/admin/roles", headers=admin, json={"name": "ward clerk plus", "permissions": []})
    assert r.json()["error"]["code"] == "DUPLICATE_CODE"
    r = await client.put(f"/admin/users/{u['id']}/roles", headers=S["hr_h"], json=[{"role_id": "system_admin"}])
    assert r.json()["error"]["code"] == "PERMISSION_EXCEEDS_GRANTOR"


async def test_sso_integrations_retention(client, admin):
    sso = await ok(await client.get("/admin/sso", headers=admin))
    assert sso["version"] == 0 and sso["enabled"] is False
    r = await client.put("/admin/sso", headers=admin, json={"enabled": True, "version": 0})
    assert r.json()["error"]["code"] == "SSO_INCOMPLETE"
    saved = await ok(await client.put("/admin/sso", headers=admin, json={
        "idp_name": "Entra", "saml": {"entity_id": "urn:x", "sso_url": "https://idp/x"}, "saml_certificate": "PEM...", "version": 0}))
    assert saved["saml"]["certificate_set"] and "certificate_enc" not in saved and saved["version"] == 1
    r = await client.put("/admin/sso", headers=admin, json={"fallback_password_login": False, "version": 1})
    assert r.json()["error"]["code"] == "SSO_UNTESTED"
    t = await ok(await client.post("/admin/sso/test", headers=admin))
    assert t["ok"]
    on = await ok(await client.put("/admin/sso", headers=admin, json={"enabled": True, "fallback_password_login": False, "version": 1}))
    assert on["enabled"] and on["last_test"]["ok"]
    i = await ok(await client.post("/admin/integrations", headers=admin, json={
        "type": "sms", "name": "SMS", "provider": "MSG91", "config": {"sender_id": "KMHHRM"}}), 201)
    res = await ok(await client.post(f"/admin/integrations/{i['id']}/test", headers=admin))
    assert not res["ok"] and "credentials" in res["message"]
    upd = await ok(await client.patch(f"/admin/integrations/{i['id']}", headers=admin, json={"secret": "s3cret", "version": i["version"]}))
    assert upd["secret_set"] and "secret_enc" not in upd
    res = await ok(await client.post(f"/admin/integrations/{i['id']}/test", headers=admin))
    assert res["ok"] and res["integration"]["status"] == "healthy"
    r = await client.patch(f"/admin/integrations/{i['id']}", headers=admin, json={"config": {"api_key": "x"}})
    assert r.json()["error"]["code"] == "SECRET_IN_CONFIG"
    rules = await ok(await client.get("/admin/retention", headers=admin))
    audit_rule = next(x for x in rules if x["record_type"] == "audit_log")
    r = await client.patch(f"/admin/retention/{audit_rule['id']}", headers=admin, json={"retention_years": 1})
    assert r.json()["error"]["code"] == "BELOW_STATUTORY_MINIMUM"
    r = await client.patch(f"/admin/retention/{audit_rule['id']}", headers=admin, json={"action": "delete"})
    assert r.json()["error"]["code"] == "AUDIT_APPEND_ONLY"
    ok_rule = await ok(await client.patch(f"/admin/retention/{audit_rule['id']}", headers=admin, json={"retention_years": 9, "version": 1}))
    assert ok_rule["retention_years"] == 9 and ok_rule["version"] == 2
    assert (await client.get("/admin/retention", headers=S["hr_h"])).status_code == 403


async def test_custom_fields_entities_and_directors(client, admin):
    ents = await ok(await client.get("/admin/custom-fields/entities", headers=S["hr_h"]))
    assert any(e["value"] == "employee" and e["label"] == "Employee profile" for e in ents)
    f = await ok(await client.post("/admin/custom-fields", headers=admin, json={
        "entity_type": "employee", "field_key": "locker_no", "label": "Locker", "data_type": "text", "section": "Facilities",
        "editable_roles": ["hr_manager"]}), 201)
    assert f["section"] == "Facilities" and f["editable_roles"] == ["hr_manager"]
    r = await client.patch(f"/admin/custom-fields/{f['id']}", headers=admin, json={"data_type": "number"})
    assert r.json()["error"]["code"] == "FIELD_TYPE_IMMUTABLE"
    assert next(e for e in await ok(await client.get("/admin/custom-fields/entities", headers=admin)) if e["value"] == "employee")["count"] == 1
    # directors: a per-contact override hides the phone from non-HR viewers
    await ok(await client.post("/admin/roles", headers=admin, json={"code": "dir_view", "name": "Dir view",
                                                                    "permissions": ["directory.view"], "data_scope": "self"}), 201)
    await ok(await client.put(f"/admin/users/{S['emp_uid']}/roles", headers=admin, json=[{"role_id": "employee"}, {"role_id": "dir_view"}]))
    emp_h = await login_as(client, S["emp"]["id"])
    c = await ok(await client.post("/director-contacts", headers=admin, json={
        "name": "Dr. Board", "designation": "Director", "company": "KMH", "official_phone": "+91 80 4000 1000",
        "field_visibility": {"official_phone": ["hr_manager"]}}), 201)
    seen = await ok(await client.get(f"/director-contacts/{c['id']}", headers=emp_h))
    assert "official_phone" not in seen and "official_phone" in seen["hidden_fields"] and "field_visibility" not in seen
    hr_seen = await ok(await client.get(f"/director-contacts/{c['id']}", headers=S["hr_h"]))
    assert hr_seen["official_phone"]
    r = await client.post("/director-contacts", headers=admin, json={"name": "X Y", "designation": "Dir",
                                                                      "field_visibility": {"salary": []}})
    assert r.status_code == 422


async def test_audit_actor_filter_and_export_record(client, admin):
    page = await ok(await client.get("/admin/audit", headers=admin, params={"page_size": 5}))
    assert page["items"] and all("actor_name" in i for i in page["items"])
    mine = await ok(await client.get("/admin/audit", headers=admin, params={"actor": "admin@hospital", "page_size": 200}))
    assert mine["total"] > 0
    await ok(await client.post("/admin/audit/export", headers=admin, json={"filters": {"entity": "user"}, "rows": 3, "sha256": "a" * 64}))
    assert await db.audit_logs.find_one({"action": "audit.export", "meta.sha256": "a" * 64})
    assert (await client.post("/admin/audit/export", headers=S["hr_h"], json={"rows": 1})).status_code == 403
