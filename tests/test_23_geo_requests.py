"""Geo Approvals: WFH / location change / GPS issue requests, per-date decisions, scope, auto-expiry and the
punch-engine override hook."""
import datetime as dt

from app.core.database import db
from app.core.utils import today_local
from app.modules.attendance.geo_requests import active_override, expire_pending, gps_issue_approved
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}


def day(n: int) -> str:
    return (today_local() + dt.timedelta(days=n)).isoformat()


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    S["head"] = await head_of(client, admin, org)
    S["emp"] = await make_active_employee(client, admin, org, first_name="Georeq", manager_id=S["head"]["_id"])
    S["mgr2"] = await make_active_employee(client, admin, org, dept="adm", first_name="Geomgr", manager_id=S["head"]["_id"])
    S["emp2"] = await make_active_employee(client, admin, org, dept="adm", first_name="Georeqtwo", manager_id=S["mgr2"]["id"])
    S["h_head"] = await login_as(client, S["head"]["_id"])
    S["h_emp"] = await login_as(client, S["emp"]["id"])
    S["h_mgr2"] = await login_as(client, S["mgr2"]["id"])
    S["h_emp2"] = await login_as(client, S["emp2"]["id"])


async def test_create_wfh_multi_day(client, admin):
    r = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp"], json={
        "kind": "wfh", "dates": [day(3), day(1), day(2), day(1)], "reason": "Plumber visit at home"}), 201)
    S["wfh"] = r["id"]
    assert r["dates"] == [day(1), day(2), day(3)] and r["status"] == "pending" and r["pending_count"] == 3
    assert r["kind_label"] == "Work From Home" and r["requested_location"] == "Work From Home" and r["lat"] is None
    assert [d["status"] for d in r["days"]] == ["pending"] * 3 and r["can_cancel"] and not r["can_decide"]
    assert r["employee_name"].startswith("Georeq") and r["department"] == "ICU" and r["mode"] == "office"
    # overlapping WFH / location change on the same day is refused
    r = await client.post("/attendance/geo-requests", headers=S["h_emp"], json={"kind": "wfh", "dates": [day(2)], "reason": "Again"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_REQUEST"
    r = await client.post("/attendance/geo-requests", headers=S["h_emp"], json={
        "kind": "location_change", "dates": [day(3)], "reason": "Client site",
        "location": {"label": "Client", "lat": 12.9, "lng": 77.6, "radius_m": 200}})
    assert r.status_code == 409
    # bad payloads
    for body in ({"kind": "wfh", "dates": [], "reason": "x y z"}, {"kind": "wfh", "dates": [day(1)], "reason": "no"},
                 {"kind": "teleport", "dates": [day(1)], "reason": "Because"},
                 {"kind": "wfh", "dates": [day(i) for i in range(40, 72)], "reason": "Too many"},
                 {"kind": "wfh", "dates": ["2026-02-30"], "reason": "Bad date"}):
        assert (await client.post("/attendance/geo-requests", headers=S["h_emp"], json=body)).status_code == 422, body
    r = await client.post("/attendance/geo-requests", headers=S["h_emp"], json={"kind": "wfh", "dates": [day(-1)], "reason": "Past"})
    assert r.status_code == 422


async def test_location_change_validation(client, admin):
    url = "/attendance/geo-requests"
    r = await client.post(url, headers=S["h_emp"], json={"kind": "location_change", "dates": [day(5)], "reason": "Camp"})
    assert r.status_code == 422 and "Location" in r.json()["error"]["message"]
    for radius in (10, 2000):
        r = await client.post(url, headers=S["h_emp"], json={"kind": "location_change", "dates": [day(5)], "reason": "Camp",
                                                             "location": {"label": "Camp", "lat": 12.9, "lng": 77.6, "radius_m": radius}})
        assert r.status_code == 422
    r = await client.post(url, headers=S["h_emp"], json={"kind": "location_change", "dates": [day(5)], "reason": "Camp",
                                                         "location": {"label": "Camp", "lat": 95, "lng": 77.6, "radius_m": 200}})
    assert r.status_code == 422
    r = await ok(await client.post(url, headers=S["h_emp"], json={
        "kind": "location_change", "dates": [day(5), day(6)], "reason": "Health camp at Hoskote",
        "location": {"label": "Hoskote PHC", "lat": 13.07, "lng": 77.79, "radius_m": 300}}), 201)
    S["loc"] = r["id"]
    assert r["requested_location"] == "Hoskote PHC" and r["lat"] == 13.07 and r["radius_m"] == 300
    # GPS issue: up to 7 days back, never future
    assert (await client.post(url, headers=S["h_emp"], json={"kind": "gps_issue", "dates": [day(-10)], "reason": "GPS off"})).status_code == 422
    assert (await client.post(url, headers=S["h_emp"], json={"kind": "gps_issue", "dates": [day(1)], "reason": "GPS off"})).status_code == 422
    r = await ok(await client.post(url, headers=S["h_emp"], json={"kind": "gps_issue", "dates": [day(-2)], "reason": "Phone GPS failed"}), 201)
    S["gps"] = r["id"]


async def test_list_counts_and_filters(client, admin):
    url = "/attendance/geo-requests"
    r = await ok(await client.get(url, headers=S["h_head"]))
    ids = {i["id"] for i in r["items"]}
    assert {S["wfh"], S["loc"], S["gps"]} <= ids
    assert r["counts"]["total"] >= 3 and r["counts"]["pending"] >= 3 and set(r["counts"]) >= {"total", "pending", "approved", "rejected", "expired"}
    item = next(i for i in r["items"] if i["id"] == S["wfh"])
    assert item["can_decide"] and item["pending_count"] == 3 and item["employee_code"]
    r = await ok(await client.get(url, headers=S["h_head"], params={"q": "Georeq", "status": "pending"}))
    assert {i["id"] for i in r["items"]} == {S["wfh"], S["loc"], S["gps"]}
    r = await ok(await client.get(url, headers=S["h_head"], params={"date": day(5)}))
    assert [i["id"] for i in r["items"]] == [S["loc"]]
    r = await ok(await client.get(url, headers=S["h_head"], params={"department_id": S["org"]["adm"]["id"]}))
    assert not {S["wfh"], S["loc"], S["gps"]} & {i["id"] for i in r["items"]}
    r = await ok(await client.get(url, headers=S["h_head"], params={"q": "Georeq", "mode": "office"}))
    assert len(r["items"]) == 3
    r = await ok(await client.get(url, headers=S["h_head"], params={"q": "Georeq", "mode": "hybrid"}))
    assert r["items"] == [] and r["total"] == 0
    r = await ok(await client.get(url, headers=S["h_head"], params={"q": "Georeq", "status": "approved"}))
    assert r["items"] == [] and r["counts"]["pending"] == 3
    # HR (all scope) sees everything
    r = await ok(await client.get(url, headers=admin, params={"q": "Georeq"}))
    assert r["total"] == 3
    me = await ok(await client.get(f"{url}/me", headers=S["h_emp"]))
    assert me["total"] == 3 and me["counts"]["pending"] == 3
    one = await ok(await client.get(f"{url}/{S['loc']}", headers=S["h_emp"]))
    assert one["kind"] == "location_change"


async def test_partial_approve_and_reject(client, admin):
    url = f"/attendance/geo-requests/{S['wfh']}/decide"
    r = await client.post(url, headers=S["h_head"], json={"decision": "approve", "dates": [day(9)]})
    assert r.status_code == 422
    r = await ok(await client.post(url, headers=S["h_head"], json={"decision": "approve", "dates": [day(1)], "remarks": "OK"}))
    assert r["status"] == "pending" and r["approved_count"] == 1 and r["pending_count"] == 2
    assert {d["date"]: d["status"] for d in r["days"]}[day(1)] == "approved"
    r = await client.post(url, headers=S["h_head"], json={"decision": "reject"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "REASON_REQUIRED"
    r = await ok(await client.post(url, headers=S["h_head"], json={"decision": "reject", "remarks": "Ward short-staffed"}))
    assert r["status"] == "partially_approved" and r["rejected_count"] == 2 and r["remarks"] == "Ward short-staffed"
    assert len(r["decisions"]) == 2 and not r["can_decide"]
    r = await client.post(url, headers=S["h_head"], json={"decision": "approve"})
    assert r.status_code == 409
    # full approve of the location change, full reject of the GPS issue
    r = await ok(await client.post(f"/attendance/geo-requests/{S['loc']}/decide", headers=S["h_head"], json={"decision": "approve"}))
    assert r["status"] == "approved" and r["approved_count"] == 2
    r = await ok(await client.post(f"/attendance/geo-requests/{S['gps']}/decide", headers=S["h_head"],
                                   json={"decision": "reject", "remarks": "Punches look fine"}))
    assert r["status"] == "rejected"
    emp_user = await db.users.find_one({"employee_id": S["emp"]["id"]})
    head_user = await db.users.find_one({"employee_id": S["head"]["_id"]})
    assert await db.notifications.count_documents({"user_id": emp_user["_id"], "event": "attendance.geo_request.decided"}) >= 3
    assert await db.notifications.count_documents({"user_id": head_user["_id"], "event": "attendance.geo_request.new"}) >= 3
    counts = (await ok(await client.get("/attendance/geo-requests", headers=S["h_head"], params={"q": "Georeq"})))["counts"]
    assert counts["approved"] == 2 and counts["rejected"] == 1 and counts["pending"] == 0


async def test_cancel(client, admin):
    r = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp"], json={
        "kind": "wfh", "dates": [day(10), day(11)], "reason": "Family function"}), 201)
    assert (await client.post(f"/attendance/geo-requests/{r['id']}/cancel", headers=S["h_head"])).status_code == 403
    c = await ok(await client.post(f"/attendance/geo-requests/{r['id']}/cancel", headers=S["h_emp"]))
    assert c["status"] == "cancelled" and not c["can_cancel"]
    assert (await client.post(f"/attendance/geo-requests/{r['id']}/cancel", headers=S["h_emp"])).status_code == 409
    # cancelled dates free the days again
    r = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp"], json={
        "kind": "wfh", "dates": [day(10)], "reason": "Family function"}), 201)
    S["wfh10"] = r["id"]
    # approved future dates can be withdrawn too
    await ok(await client.post(f"/attendance/geo-requests/{r['id']}/decide", headers=S["h_head"], json={"decision": "approve"}))
    c = await ok(await client.post(f"/attendance/geo-requests/{r['id']}/cancel", headers=S["h_emp"]))
    assert c["status"] == "cancelled"


async def test_scope(client, admin):
    r = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp"], json={
        "kind": "wfh", "dates": [day(14)], "reason": "Internet install"}), 201)
    # another manager (not the reporting manager, no approver scope) cannot decide or view it
    assert (await client.post(f"/attendance/geo-requests/{r['id']}/decide", headers=S["h_mgr2"], json={"decision": "approve"})).status_code == 403
    assert (await client.get(f"/attendance/geo-requests/{r['id']}", headers=S["h_mgr2"])).status_code == 403
    # the employee cannot approve their own request
    assert (await client.post(f"/attendance/geo-requests/{r['id']}/decide", headers=S["h_emp"], json={"decision": "approve"})).status_code == 403
    # an employee with no reports and no approver permission has no inbox
    assert (await client.get("/attendance/geo-requests", headers=S["h_emp"])).status_code == 403
    r2 = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp2"], json={
        "kind": "wfh", "dates": [day(14)], "reason": "Internet install"}), 201)
    lst = await ok(await client.get("/attendance/geo-requests", headers=S["h_mgr2"]))
    assert [i["id"] for i in lst["items"]] == [r2["id"]] and lst["items"][0]["can_decide"]
    # ICU head has no scope over the ADM employee
    assert (await client.post(f"/attendance/geo-requests/{r2['id']}/decide", headers=S["h_head"], json={"decision": "approve"})).status_code == 403
    d = await ok(await client.post(f"/attendance/geo-requests/{r2['id']}/decide", headers=S["h_mgr2"], json={"decision": "approve"}))
    assert d["status"] == "approved" and d["decided_by_name"].startswith("Geomgr")


async def test_auto_expire(client, admin):
    r = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp2"], json={
        "kind": "gps_issue", "dates": [day(-6), day(-1)], "reason": "GPS not locking"}), 201)
    n = await expire_pending()
    assert n >= 1
    doc = await db.geo_requests.find_one({"_id": r["id"]})
    assert doc["date_status"] == {day(-6): "expired", day(-1): "pending"} and doc["status"] == "pending"
    await expire_pending(today_local() + dt.timedelta(days=5))
    doc = await db.geo_requests.find_one({"_id": r["id"]})
    assert doc["status"] == "expired" and doc["decisions"][-1]["decision"] == "expired"
    counts = (await ok(await client.get("/attendance/geo-requests", headers=S["h_mgr2"])))["counts"]
    assert counts["expired"] == 1
    # the expiry window is a company policy
    await db.policies.insert_one({"_id": "geo-exp-test", "key": "attendance.geo_requests", "scope": "group", "scope_ref": None,
                                  "active": True, "effective_from": "2000-01-01", "version": 1, "value": {"expire_days": 10}})
    r = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp2"], json={
        "kind": "gps_issue", "dates": [day(-6)], "reason": "GPS not locking"}), 201)
    await expire_pending()
    assert (await db.geo_requests.find_one({"_id": r["id"]}))["status"] == "pending"
    await db.policies.delete_one({"_id": "geo-exp-test"})


async def test_active_override(client, admin):
    emp = S["emp"]["id"]
    assert await active_override(emp, day(1)) == {"kind": "wfh", "center": None, "radius_m": None, "label": None, "request_id": S["wfh"]}
    assert await active_override(emp, day(2)) is None          # rejected date
    assert await active_override(emp, day(10)) is None         # cancelled
    o = await active_override(emp, dt.date.fromisoformat(day(6)))
    assert o["kind"] == "location_change" and o["center"] == {"lat": 13.07, "lng": 77.79} and o["radius_m"] == 300
    assert await active_override(emp, day(30)) is None
    assert await gps_issue_approved(emp, day(-2)) is False      # rejected
    r = await ok(await client.post("/attendance/geo-requests", headers=S["h_emp"], json={
        "kind": "gps_issue", "dates": [day(-3)], "reason": "GPS failed"}), 201)
    await ok(await client.post(f"/attendance/geo-requests/{r['id']}/decide", headers=S["h_head"], json={"decision": "approve"}))
    assert await gps_issue_approved(emp, day(-3)) is True
