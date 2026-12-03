"""Section 31 extended modules: separation, travel, helpdesk (tickets / assistance / cases), reimbursement,
directors contact book, birthdays & announcements, custom fields."""
import datetime as dt

from app.core.database import db
from app.core.utils import today_local, utcnow
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}
PDF = ("receipt.pdf", b"%PDF-1.4 test receipt", "application/pdf")


def _d(days: int) -> str:
    return (today_local() + dt.timedelta(days=days)).isoformat()


async def _uid(employee_id: str) -> str:
    return (await db.users.find_one({"employee_id": employee_id}))["_id"]


async def _set_roles(client, admin, employee_id: str, codes: list[str]) -> None:
    roles = {r["code"]: r["id"] for r in await ok(await client.get("/admin/roles", headers=admin))}
    await ok(await client.put(f"/admin/users/{await _uid(employee_id)}/roles", headers=admin,
                              json=[{"role_id": roles[c]} for c in codes]))


async def _emp(client, admin, name: str, manager_id: str) -> tuple[dict, dict]:
    e = await make_active_employee(client, admin, S["org"], manager_id=manager_id, first_name=name)
    return e, await login_as(client, e["id"])


# ---- setup ---------------------------------------------------------------------------------
async def test_setup(client, admin):
    S["org"] = org = await make_org(client, admin)
    head = await head_of(client, admin, org)
    S["head"] = head
    S["head_h"] = await login_as(client, head["_id"])
    S["head_uid"] = await _uid(head["_id"])
    for key in ("emp", "emp_r", "emp2", "hr", "fin", "it"):
        S[key], S[key + "_h"] = await _emp(client, admin, key.replace("_", "").capitalize() + "x", head["_id"])
        S[key + "_uid"] = await _uid(S[key]["id"])
    # it_agent is a seeded system role (ticket.create + ticket.agent)
    await _set_roles(client, admin, S["hr"]["id"], ["employee", "hr_manager"])
    await _set_roles(client, admin, S["fin"]["id"], ["employee", "payroll_officer"])
    await _set_roles(client, admin, S["it"]["id"], ["employee", "it_agent"])


# ---- 31.1 separation ------------------------------------------------------------------------
async def test_separation_end_to_end(client, admin):
    from app.modules.separation.service import revoke_due_access
    eh, hh, fh, mh = S["emp_h"], S["hr_h"], S["fin_h"], S["head_h"]
    emp_id = S["emp"]["id"]
    r = await client.post("/separations", headers=eh, json={"separation_type": "termination", "reason_category": "other",
                                                            "proposed_lwd": _d(30)})
    assert r.status_code == 403  # employees may only resign
    sep = await ok(await client.post("/separations", headers=eh, json={
        "reason_category": "personal", "reason": "relocating", "proposed_lwd": _d(30)}), 201)
    assert sep["status"] == "submitted" and sep["initiated_by_type"] == "employee"
    assert (await db.employees.find_one({"_id": emp_id}))["lifecycle_state"] == "on_notice"
    r = await client.post("/separations", headers=eh, json={"reason_category": "personal", "proposed_lwd": _d(30)})
    assert r.status_code == 409 and r.json()["error"]["code"] == "SEPARATION_EXISTS"
    r = await client.post(f"/separations/{sep['id']}/approve", headers=eh, json={"approve": True})
    assert r.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"
    # HR is not the step-1 approver (reporting manager is)
    r = await client.post(f"/separations/{sep['id']}/approve", headers=hh, json={"approve": True})
    assert r.status_code == 403
    s1 = await ok(await client.post(f"/separations/{sep['id']}/approve", headers=mh,
                                    json={"approve": True, "confirmed_lwd": _d(0), "comment": "notice waived"}))
    assert s1["status"] == "submitted"
    s2 = await ok(await client.post(f"/separations/{sep['id']}/approve", headers=hh, json={"approve": True}))
    assert s2["status"] == "approved" and s2["confirmed_lwd"] == _d(0)
    assert (await db.employees.find_one({"_id": emp_id}))["separation"]["last_working_day"] == _d(0)
    detail = await ok(await client.get(f"/separations/{sep['id']}", headers=hh))
    tasks = {t["department"]: t for t in detail["clearance_tasks"]}
    assert set(tasks) == {"IT", "Finance", "Admin"}
    assert S["fin_uid"] in tasks["Finance"]["owner_user_ids"]
    # access not yet revoked: revocation is at 00:00 after the LWD (future)
    assert (await db.users.find_one({"_id": S["emp_uid"]}))["status"] == "active"

    r = await client.post(f"/separations/{sep['id']}/complete", headers=hh, json={})
    assert r.json()["error"]["code"] == "CLEARANCE_PENDING"
    assert (await client.patch(f"/clearance-tasks/{tasks['Finance']['id']}", headers=eh, json={"status": "completed"})).status_code == 403
    assert (await client.patch(f"/clearance-tasks/{tasks['Finance']['id']}", headers=S["it_h"], json={"status": "completed"})).status_code == 403
    mine = await ok(await client.get("/clearance-tasks/mine", headers=fh))
    assert any(t["id"] == tasks["Finance"]["id"] for t in mine)
    t = await ok(await client.patch(f"/clearance-tasks/{tasks['Finance']['id']}", headers=fh,
                                    json={"status": "completed", "remarks": "no dues"}))
    assert t["status"] == "completed" and t["completed_by"] == S["fin_uid"]
    r = await client.patch(f"/clearance-tasks/{tasks['IT']['id']}", headers=fh, json={"status": "waived"})
    assert r.status_code == 403
    for dep in ("IT", "Admin"):
        await ok(await client.patch(f"/clearance-tasks/{tasks[dep]['id']}", headers=hh, json={"status": "completed"}))
    await ok(await client.post(f"/separations/{sep['id']}/exit-interview", headers=hh, json={
        "conducted_on": _d(0), "primary_reason": "relocation", "feedback": "good team", "rating": 4}))
    await ok(await client.post(f"/separations/{sep['id']}/documents", headers=hh, params={"document_type": "relieving_letter"},
                               files={"file": PDF}), 201)
    own = await ok(await client.get(f"/separations/{sep['id']}", headers=eh))
    assert "exit_interview" not in own["exit"] and len(own["exit"]["document_refs"]) == 1
    assert (await ok(await client.get(f"/separations/{sep['id']}", headers=hh)))["exit"]["exit_interview"]["rating"] == 4

    done = await ok(await client.post(f"/separations/{sep['id']}/complete", headers=hh, json={"remarks": "exit done"}))
    assert done["status"] == "completed" and done["exit"]["separation_date"] == _d(0)
    emp = await db.employees.find_one({"_id": emp_id})
    assert emp["lifecycle_state"] == "separated"  # record retained, never deleted
    assert await db.outbox.find_one({"event": "separation.completed", "payload.separation_id": sep["id"]})
    # revocation happens at the approved time (future) — job does nothing yet
    assert await revoke_due_access() == 0
    await ok(await client.get("/auth/me", headers=eh))
    await db.separations.update_one({"_id": sep["id"]}, {"$set": {"access_revoke_at": utcnow() - dt.timedelta(minutes=1)}})
    assert await revoke_due_access() == 1
    assert (await db.users.find_one({"_id": S["emp_uid"]}))["status"] == "inactive"
    r = await client.get("/auth/me", headers=eh)
    assert r.status_code == 401
    assert await revoke_due_access() == 0  # idempotent
    assert await db.audit_logs.find_one({"action": "separation.access_revoked", "entity_id": sep["id"]})
    hist = await ok(await client.get(f"/employees/{emp_id}/history", headers=hh))
    assert {"resign", "exit_complete"} <= {h["event_type"] for h in hist["items"]}


async def test_separation_rejection_restores_state(client, admin):
    rh, mh = S["emp_r_h"], S["head_h"]
    sep = await ok(await client.post("/separations", headers=rh, json={"reason_category": "higher studies", "proposed_lwd": _d(20)}), 201)
    assert (await db.employees.find_one({"_id": S["emp_r"]["id"]}))["lifecycle_state"] == "on_notice"
    r = await client.post(f"/separations/{sep['id']}/approve", headers=mh, json={"approve": False})
    assert r.json()["error"]["code"] == "REASON_REQUIRED"
    res = await ok(await client.post(f"/separations/{sep['id']}/approve", headers=mh, json={"approve": False, "comment": "retain"}))
    assert res["status"] == "rejected"
    assert (await db.employees.find_one({"_id": S["emp_r"]["id"]}))["lifecycle_state"] == "probation"


async def test_separation_portal_views_and_exit_record(client, admin):
    hh, mh = S["hr_h"], S["head_h"]
    e, eh = await _emp(client, admin, "Leaver", S["head"]["_id"])
    # Core HR already put the employee on notice: HR records the separation without re-applying `resign`
    from app.modules.core_hr import service as core
    await core.apply_transition(e["id"], "resign", {"effective_date": _d(0), "last_working_day": _d(20),
                                                    "reason": "captured in Core HR"}, S["hr_uid"])
    assert (await db.employees.find_one({"_id": e["id"]}))["lifecycle_state"] == "on_notice"
    r = await client.post("/separations", headers=eh, json={"reason_category": "personal", "proposed_lwd": _d(20)})
    assert r.json()["error"]["code"] == "INVALID_TRANSITION"  # self-initiation still needs probation / confirmed
    sep = await ok(await client.post("/separations", headers=hh, json={
        "employee_id": e["id"], "reason_category": "relocation", "reason": "moving", "proposed_lwd": _d(20)}), 201)
    assert sep["core_hr_transition"] == "resign" and sep["sep_no"].startswith("SEP-")
    assert sep["employee"]["id"] == e["id"] and sep["approval"]["step_no"] == 1 and sep["approval"]["total_steps"] == 2
    await ok(await client.post(f"/separations/{sep['id']}/approve", headers=mh, json={"approve": True, "comment": "ok"}))
    await ok(await client.post(f"/separations/{sep['id']}/approve", headers=admin, json={"approve": True}))
    r = await client.post(f"/separations/{sep['id']}/clearance-tasks", headers=hh, json={"template": True})
    assert r.status_code == 409 and r.json()["error"]["code"] == "CLEARANCE_EXISTS"  # defaults created on approval
    task = await ok(await client.post(f"/separations/{sep['id']}/clearance-tasks", headers=hh, json={
        "department": "Department", "title": "Handover", "owner_employee_id": S["head"]["_id"], "due_date": _d(18)}), 201)
    assert task["owner_user_ids"] == [S["head_uid"]]
    tasks = await ok(await client.get(f"/separations/{sep['id']}/clearance-tasks", headers=hh))
    dept = next(t for t in tasks if t["department"] == "Department")
    assert dept["owner"]["id"] == S["head_uid"] and dept["employee"]["id"] == e["id"]
    rec = await ok(await client.put(f"/separations/{sep['id']}/exit-record", headers=hh, json={
        "handover_status": "completed", "document_refs": ["Resignation letter.pdf"],
        "exit_interview": {"conducted_on": _d(0), "primary_reason": "Relocation", "would_rejoin": "yes", "rating": 5}}))
    assert rec["exit"]["handover_status"] == "completed" and rec["exit"]["exit_interview"]["would_rejoin_choice"] == "yes"
    assert rec["exit"]["document_refs"][0]["filename"] == "Resignation letter.pdf"
    assert any(ev["title"] == "Exit interview recorded" for ev in rec["events"])
    assert (await client.put(f"/separations/{sep['id']}/exit-record", headers=eh, json={"handover_status": "completed"})).status_code == 403
    own = await ok(await client.get(f"/separations/{sep['id']}", headers=eh))
    assert "exit_interview" not in own["exit"] and own["clearance"]["total"] == 4
    lst = await ok(await client.get("/separations", headers=hh, params={"status": "approved"}))
    assert next(s for s in lst["items"] if s["id"] == sep["id"])["employee"]["name"].startswith("Leaver")
    mine = await ok(await client.get("/separations/mine", headers=eh))
    assert mine[0]["id"] == sep["id"] and mine[0]["events"]


# ---- 31.2 travel ---------------------------------------------------------------------------
async def test_travel_approve_and_settle(client, admin):
    e2, mh, fh = S["emp2_h"], S["head_h"], S["fin_h"]
    dep_d, ret_d = _d(-5), _d(-3)
    q = {"destination": "Mumbai", "mode": "air", "departure_date": dep_d, "return_date": ret_d}
    est = await ok(await client.get("/travel-allowance/estimate", headers=e2, params=q))
    assert est["rule_id"] is None and "No approved allowance rule" in est["note"]
    assert (await client.post("/travel-allowance/rules", headers=e2, json={})).status_code == 403
    await ok(await client.post("/travel-allowance/rules", headers=admin, json={
        "name": "Metro B2", "grade_ids": [S["org"]["grade"]["id"]], "locations": ["Mumbai"], "per_diem": "1500",
        "lodging_cap_per_night": "3000", "effective_from": "2026-01-01"}), 201)
    est = await ok(await client.get("/travel-allowance/estimate", headers=e2, params=q))
    assert est["days"] == 3 and est["per_diem_total"] == "4500.00" and est["estimated_allowance"] == "10500.00"

    body = {"purpose": "CME conference", "origin": "Bengaluru", "destination": "Mumbai",
            "departure_at": f"{dep_d}T04:00:00Z", "return_at": f"{ret_d}T12:00:00Z", "mode": "air", "estimated_cost": "60000"}
    bad = await client.post("/travel-requests", headers=e2, json={**body, "return_at": f"{dep_d}T01:00:00Z"})
    assert bad.json()["error"]["code"] == "INVALID_DATES"
    tr = await ok(await client.post("/travel-requests", headers=e2, json=body), 201)
    assert tr["status"] == "submitted" and tr["request_no"].startswith("TR-")
    assert tr["allowance_estimate"]["estimated_allowance"] == "10500.00"
    dup = await client.post("/travel-requests", headers=e2, json=body)
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "DUPLICATE_TRAVEL_REQUEST"
    assert (await client.post(f"/travel-requests/{tr['id']}/approve", headers=e2, json={})).status_code == 403
    t1 = await ok(await client.post(f"/travel-requests/{tr['id']}/approve", headers=mh, json={"approved_amount": "55000"}))
    assert t1["status"] == "submitted"  # > 50000 -> Finance step follows
    t2 = await ok(await client.post(f"/travel-requests/{tr['id']}/approve", headers=fh, json={"comment": "ok"}))
    assert t2["status"] == "approved" and t2["approved_amount"] == "55000.00" and t2["estimated_cost"] == "60000.00"

    rec = await ok(await client.post(f"/travel-requests/{tr['id']}/receipts", headers=e2, files={"file": PDF}), 201)
    air = {"expense_type": "airfare", "amount": "12000", "expense_date": dep_d, "receipt_file_id": rec["receipt_file_id"]}
    await ok(await client.post(f"/travel-requests/{tr['id']}/expenses", headers=e2, json=air), 201)
    r = await client.post(f"/travel-requests/{tr['id']}/expenses", headers=e2, json=air)
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_CLAIM"
    r = await client.post(f"/travel-requests/{tr['id']}/expenses", headers=e2,
                          json={"expense_type": "taxi", "amount": "800", "expense_date": dep_d})
    assert r.json()["error"]["code"] == "RECEIPT_REQUIRED"
    r = await client.post(f"/travel-requests/{tr['id']}/expenses", headers=e2,
                          json={"expense_type": "per_diem", "amount": "100", "expense_date": _d(-15)})
    assert r.json()["error"]["code"] == "INVALID_DATES"
    pdm = await ok(await client.post(f"/travel-requests/{tr['id']}/expenses", headers=e2,
                                     json={"expense_type": "per_diem", "amount": "4500", "expense_date": ret_d}), 201)
    r = await client.post(f"/travel-requests/{tr['id']}/settle", headers=fh, json={"payment_reference": "NEFT1"})
    assert r.json()["error"]["code"] == "INVALID_STATE"
    claim = await ok(await client.post(f"/travel-requests/{tr['id']}/submit-claim", headers=e2))
    assert claim["status"] == "claim_submitted" and claim["actual_amount"] == "16500.00"
    assert (await client.post(f"/travel-requests/{tr['id']}/settle", headers=e2, json={"payment_reference": "X1"})).status_code == 403
    st = await ok(await client.post(f"/travel-requests/{tr['id']}/settle", headers=fh, json={
        "payment_reference": "NEFT-778", "expense_adjustments": [{"expense_id": pdm["id"], "eligible_amount": "4000"}]}))
    assert st["status"] == "settled" and st["eligible_amount"] == "16000.00" and st["settled_amount"] == "16000.00"
    assert (st["estimated_cost"], st["approved_amount"], st["actual_amount"]) == ("60000.00", "55000.00", "16500.00")
    assert await db.audit_logs.find_one({"action": "travel.settle", "entity_id": tr["id"]})


async def test_travel_queues_return_and_reject(client, admin):
    e2, mh, fh = S["emp2_h"], S["head_h"], S["fin_h"]
    est = await ok(await client.get("/travel-allowance/estimate", headers=e2, params={"departure_date": _d(-12), "return_date": _d(-11)}))
    assert est["days"] == 2   # destination/mode optional
    body = {"purpose": "Vendor training", "origin": "Bengaluru", "destination": "Chennai", "mode": "train", "estimated_cost": "3000",
            "departure_at": f"{_d(-12)}T06:00:00+05:30", "return_at": f"{_d(-11)}T20:00:00+05:30"}
    tr = await ok(await client.post("/travel-requests", headers=e2, json=body), 201)
    assert tr["employee"]["name"] and tr["can_decide"] is False and tr["expenses"] == []
    queue = await ok(await client.get("/travel-requests", headers=mh, params={"queue": "approval"}))
    assert [t["id"] for t in queue["items"]] == [tr["id"]] and queue["items"][0]["can_decide"] is True
    await ok(await client.post(f"/travel-requests/{tr['id']}/approve", headers=mh, json={"approve": True}))
    await ok(await client.post(f"/travel-requests/{tr['id']}/expenses", headers=e2, json={
        "expense_type": "per_diem", "amount": "1500", "expense_date": _d(-11)}), 201)
    await ok(await client.post(f"/travel-requests/{tr['id']}/submit-claim", headers=e2))
    assert (await client.post(f"/travel-requests/{tr['id']}/return", headers=e2, json={"reason": "self"})).status_code == 403
    back = await ok(await client.post(f"/travel-requests/{tr['id']}/return", headers=fh, json={"reason": "Attach the training letter"}))
    assert back["status"] == "approved" and any(h["action"] == "return" for h in back["history"])
    await ok(await client.post(f"/travel-requests/{tr['id']}/submit-claim", headers=e2))
    st = await ok(await client.post(f"/travel-requests/{tr['id']}/settle", headers=fh, json={"payment_reference": "NEFT-9", "remarks": "ok"}))
    assert st["status"] == "settled" and st["actual_total"] == "1500.00" and st["settled_by_name"]
    settled = await ok(await client.get("/travel-requests", headers=fh, params={"queue": "settled", "q": "Chennai"}))
    assert [t["id"] for t in settled["items"]] == [tr["id"]]
    tr3 = await ok(await client.post("/travel-requests", headers=e2, json={**body, "departure_at": f"{_d(20)}T06:00:00+05:30",
                                                                           "return_at": f"{_d(21)}T20:00:00+05:30"}), 201)
    rej = await ok(await client.post(f"/travel-requests/{tr3['id']}/approve", headers=mh, json={"approve": False, "comment": "Budget"}))
    assert rej["status"] == "rejected"


# ---- 31.3 / 31.7 / 31.8 helpdesk -------------------------------------------------------------
async def test_helpdesk_setup(client, admin):
    for team in ({"code": "it", "name": "IT Support", "member_user_ids": [S["it_uid"]]},
                 {"code": "hr", "name": "HR Desk", "private": True, "member_user_ids": [S["hr_uid"]]},
                 {"code": "cases", "name": "Case Review", "private": True, "member_user_ids": [S["hr_uid"]]}):
        await ok(await client.post("/admin/ticket-teams", headers=admin, json=team), 201)
    r = await client.post("/admin/ticket-categories", headers=admin, json={
        "code": "HR-BAD", "name": "x", "kind": "hr", "team_code": "it", "hr_private": True})
    assert r.json()["error"]["code"] == "HR_PRIVATE_TEAM_REQUIRED"
    for cat in ({"code": "IT-HW", "name": "Hardware", "kind": "it", "team_code": "it",
                 "subcategories": [{"code": "laptop", "name": "Laptop"}]},
                {"code": "HR-PAY", "name": "Payroll query", "kind": "hr", "team_code": "hr", "hr_private": True},
                {"code": "COMPLAINT", "name": "Workplace complaint", "kind": "complaint", "team_code": "cases"}):
        await ok(await client.post("/admin/ticket-categories", headers=admin, json=cat), 201)
    cats = await ok(await client.get("/ticket-categories", headers=S["emp2_h"]))
    assert {"IT-HW", "HR-PAY", "COMPLAINT"} <= {c["code"] for c in cats}


async def test_helpdesk_visibility_and_lifecycle(client, admin):
    e2, ih, hh, mh = S["emp2_h"], S["it_h"], S["hr_h"], S["head_h"]
    it_t = await ok(await client.post("/assistance-requests", headers=e2, json={
        "category_code": "IT-HW", "subcategory_code": "laptop", "subject": "Laptop broken", "description": "Screen flickers",
        "priority": "high"}), 201)
    assert it_t["ticket_no"].startswith("IT-") and it_t["due_at"] and it_t["assigned_team"] == "it"
    hr_t = await ok(await client.post("/assistance-requests", headers=e2, json={
        "category_code": "HR-PAY", "subject": "Salary short", "description": "Arrears missing"}), 201)
    assert hr_t["hr_private"] is True and hr_t["ticket_no"].startswith("HR-")
    r = await client.post("/assistance-requests", headers=e2, json={"category_code": "COMPLAINT", "subject": "abc", "description": "abc"})
    assert r.status_code == 422  # complaints go through /employee-cases

    # HR-private never visible to IT agents (nor to managers)
    it_queue = {t["id"] for t in (await ok(await client.get("/tickets/queue", headers=ih)))["items"]}
    assert it_t["id"] in it_queue and hr_t["id"] not in it_queue
    assert (await client.get(f"/tickets/{hr_t['id']}", headers=ih)).status_code == 404
    assert (await client.get(f"/assistance-requests/{hr_t['id']}/timeline", headers=ih)).status_code == 404
    assert (await client.post(f"/tickets/{hr_t['id']}/comments", headers=ih, json={"message": "peek"})).status_code == 404
    hr_queue = {t["id"] for t in (await ok(await client.get("/assistance-requests/queue", headers=hh)))["items"]}
    assert hr_t["id"] in hr_queue and it_t["id"] not in hr_queue
    assert (await client.get(f"/tickets/{hr_t['id']}", headers=mh)).status_code == 404
    assert (await client.get("/tickets/queue", headers=mh)).status_code == 403
    r = await client.post(f"/tickets/{hr_t['id']}/assign", headers=hh, json={"team_code": "it"})
    assert r.json()["error"]["code"] == "HR_PRIVATE_TEAM_REQUIRED"

    # assign, comments with visibility, timeline
    a = await ok(await client.post(f"/tickets/{it_t['id']}/assign", headers=ih, json={}))
    assert a["status"] == "assigned" and a["assigned_to"] == S["it_uid"]
    r = await client.post(f"/tickets/{it_t['id']}/assign", headers=ih, json={"assigned_to": S["hr_uid"]})
    assert r.json()["error"]["code"] == "INVALID_ASSIGNEE"
    await ok(await client.post(f"/tickets/{it_t['id']}/comments", headers=ih, json={"message": "warranty check", "visibility": "internal"}), 201)
    await ok(await client.post(f"/tickets/{it_t['id']}/comments", headers=ih, json={"message": "Bring laptop to IT"}), 201)
    assert (await client.post(f"/tickets/{it_t['id']}/comments", headers=e2, json={"message": "x", "visibility": "internal"})).status_code == 403
    req_tl = await ok(await client.get(f"/tickets/{it_t['id']}/timeline", headers=e2))
    agent_tl = await ok(await client.get(f"/tickets/{it_t['id']}/timeline", headers=ih))
    assert all(e["visibility"] == "public" for e in req_tl)
    assert "warranty check" not in [e["comment"] for e in req_tl] and "warranty check" in [e["comment"] for e in agent_tl]
    await ok(await client.post(f"/tickets/{it_t['id']}/attachments", headers=ih, params={"visibility": "internal"}, files={"file": PDF}), 201)
    assert (await ok(await client.get(f"/tickets/{it_t['id']}", headers=e2)))["attachments"] == []

    r = await client.patch(f"/tickets/{it_t['id']}/status", headers=ih, json={"status": "resolved"})
    assert r.json()["error"]["code"] == "REASON_REQUIRED"
    await ok(await client.patch(f"/tickets/{it_t['id']}/status", headers=ih, json={"status": "resolved", "note": "Replaced screen"}))
    ro = await ok(await client.post(f"/tickets/{it_t['id']}/reopen", headers=e2, json={"reason": "still flickers"}))
    assert ro["status"] == "reopened" and ro["reopen_count"] == 1
    r = await client.patch(f"/tickets/{it_t['id']}/status", headers=e2, json={"status": "closed"})
    assert r.json()["error"]["code"] == "INVALID_TRANSITION"
    await ok(await client.patch(f"/tickets/{it_t['id']}/status", headers=ih, json={"status": "resolved", "note": "new panel"}))
    closed = await ok(await client.patch(f"/tickets/{it_t['id']}/status", headers=e2, json={"status": "closed"}))
    assert closed["status"] == "closed"
    statuses = [e["new_value"] for e in await ok(await client.get(f"/tickets/{it_t['id']}/timeline", headers=ih))
                if e["event_type"] in ("status_changed", "reopened")]
    assert statuses == ["assigned", "resolved", "reopened", "resolved", "closed"]
    mine = {t["id"] for t in (await ok(await client.get("/tickets/mine", headers=e2)))["items"]}
    assert {it_t["id"], hr_t["id"]} <= mine


async def test_anonymous_and_confidential_cases(client, admin):
    e2, ih, hh, mh = S["emp2_h"], S["it_h"], S["hr_h"], S["head_h"]
    emp2_id = S["emp2"]["id"]
    case = await ok(await client.post("/employee-cases", headers=e2, json={
        "category_code": "COMPLAINT", "subject": "Harassment in ward", "description": "Details...", "anonymous": True}), 201)
    assert case["requester_id"] is None and case["ticket_no"].startswith("CASE-") and case["confidentiality"] == "confidential"
    raw = await db.tickets.find_one({"_id": case["id"]})
    assert raw["requester_id"] is None and raw.get("requester_user_id") is None and emp2_id not in str(raw)
    assert (await db.ticket_events.find_one({"ticket_id": case["id"], "event_type": "created"}))["actor_id"] is None
    assert case["id"] in {t["id"] for t in (await ok(await client.get("/employee-cases/mine", headers=e2)))["items"]}
    # IT agents and managers never see it
    assert (await client.get(f"/employee-cases/{case['id']}", headers=ih)).status_code == 404
    assert (await client.get("/employee-cases/queue", headers=ih)).status_code == 403
    assert (await client.get(f"/employee-cases/{case['id']}", headers=mh)).status_code == 404
    # reviewer sees it — without identity
    q = await ok(await client.get("/employee-cases/queue", headers=hh))
    item = next(t for t in q["items"] if t["id"] == case["id"])
    assert item["requester_id"] is None and item["requester"]["name"] == "Anonymous" and "submitter_ref_enc" not in item
    await ok(await client.post(f"/employee-cases/{case['id']}/actions", headers=hh, json={"message": "Investigating"}), 201)
    reply = await ok(await client.post(f"/employee-cases/{case['id']}/actions", headers=e2, json={"message": "More detail"}), 201)
    assert reply["actor_id"] is None
    assert (await client.post(f"/employee-cases/{case['id']}/reveal-submitter", headers=ih, json={"reason": "x" * 12})).status_code == 403
    rev = await ok(await client.post(f"/employee-cases/{case['id']}/reveal-submitter", headers=hh,
                                     json={"reason": "Formal inquiry requires identity per policy"}))
    assert rev["employee_id"] == emp2_id
    assert await db.audit_logs.find_one({"action": "case.submitter_revealed", "entity_id": case["id"], "actor_id": S["hr_uid"]})
    closed = await ok(await client.patch(f"/employee-cases/{case['id']}/close", headers=hh, json={"action_note": "Counselling done"}))
    assert closed["status"] == "closed"

    # confidential case: the submitter's manager (even with case.review) is excluded by default
    rep, rep_h = await _emp(client, admin, "Reportee", S["hr"]["id"])
    conf = await ok(await client.post("/employee-cases", headers=rep_h, json={
        "category_code": "COMPLAINT", "subject": "Concern about my manager", "description": "...",
        "confidentiality": "confidential"}), 201)
    assert conf["id"] not in {t["id"] for t in (await ok(await client.get("/employee-cases/queue", headers=hh)))["items"]}
    assert (await client.get(f"/employee-cases/{conf['id']}", headers=hh)).status_code == 404
    assert (await ok(await client.get(f"/employee-cases/{conf['id']}", headers=admin)))["view"] == "agent"


async def test_sla_breach_job(client, admin):
    from app.modules.helpdesk.jobs import flag_sla_breaches
    t = await ok(await client.post("/tickets", headers=S["emp2_h"], json={
        "category_code": "IT-HW", "subject": "Mouse", "description": "dead", "priority": "low"}), 201)
    await db.tickets.update_one({"_id": t["id"]}, {"$set": {"due_at": utcnow() - dt.timedelta(hours=1)}})
    assert await flag_sla_breaches() >= 1
    assert (await ok(await client.get(f"/tickets/{t['id']}", headers=S["it_h"])))["sla_breached"] is True


async def test_helpdesk_portal_helpers(client, admin):
    e2, ih, hh = S["emp2_h"], S["it_h"], S["hr_h"]
    agents = await ok(await client.get("/assistance-requests/agents", headers=ih, params={"team": "IT"}))
    assert [a["id"] for a in agents] == [S["it_uid"]] and agents[0]["name"].startswith("It")
    assert (await client.get("/assistance-requests/agents", headers=ih, params={"team": "hr"})).status_code == 403
    assert (await client.get("/assistance-requests/agents", headers=e2, params={"team": "it"})).status_code == 403
    q = await ok(await client.get("/assistance-requests/queue", headers=ih))
    assert q["teams"] == ["it"]
    t = await ok(await client.post("/assistance-requests", headers=e2, json={
        "category_code": "IT-HW", "subcategory_code": "laptop", "subject": "Dock", "description": "dock dead"}), 201)
    assert t["is_requester"] is True and t["assignee"] is None
    a = await ok(await client.post(f"/assistance-requests/{t['id']}/assign", headers=ih, json={}))
    assert a["assignee"]["id"] == S["it_uid"] and a["assignee"]["name"].startswith("It") and a["is_requester"] is False
    tl = await ok(await client.get(f"/assistance-requests/{t['id']}/timeline", headers=e2))
    assert tl[0]["actor_name"].startswith("Emp2")
    agent_tl = await ok(await client.get(f"/assistance-requests/{t['id']}/timeline", headers=ih))
    assert any((e.get("assignee_name") or "").startswith("It") for e in agent_tl)
    revs = await ok(await client.get("/employee-cases/reviewers", headers=hh))
    hr_rev = next(r for r in revs if r["id"] == S["hr_uid"])
    assert hr_rev["senior"] is True and hr_rev["employee_id"] == S["hr"]["id"]
    assert (await client.get("/employee-cases/reviewers", headers=ih)).status_code == 403


# ---- 31.9 reimbursement -----------------------------------------------------------------------
async def test_reimbursement_flow(client, admin):
    from app.modules.reimbursement.service import mark_paid_via_payroll
    e2, mh, fh = S["emp2_h"], S["head_h"], S["fin_h"]
    await ok(await client.post("/admin/policies", headers=admin, json={
        "key": "reimbursement.general", "scope": "group", "value": {"finance_approval_above": "1000"},
        "effective_from": "2026-01-01"}), 201)
    a = await ok(await client.post("/reimbursements", headers=e2, json={
        "expense_date": _d(-2), "category": "conveyance", "amount": "400", "purpose": "Patient transfer cab"}), 201)
    assert a["status"] == "draft" and a["claim_no"].startswith("RB-") and a["claimed_amount"] == "400.00"
    r = await client.post("/reimbursements", headers=e2, json={
        "expense_date": _d(-2), "category": "conveyance", "amount": "400.00", "purpose": "again"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_CLAIM"
    r = await client.post("/reimbursements", headers=e2, json={"expense_date": _d(2), "category": "conveyance",
                                                               "amount": "10", "purpose": "future"})
    assert r.json()["error"]["code"] == "INVALID_DATES"
    a = await ok(await client.post(f"/reimbursements/{a['id']}/submit", headers=e2))
    inst = await db.workflow_instances.find_one({"_id": a["workflow_instance_id"]})
    assert [s["status"] for s in inst["steps"]] == ["pending", "waiting"]
    r = await client.post(f"/reimbursements/{a['id']}/approve", headers=mh, json={"approved_amount": "450"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"  # cannot approve more than claimed
    a = await ok(await client.post(f"/reimbursements/{a['id']}/approve", headers=mh, json={"approved_amount": "350"}))
    assert a["status"] == "approved" and a["approved_amount"] == "350.00" and a["claimed_amount"] == "400.00"
    inst = await db.workflow_instances.find_one({"_id": a["workflow_instance_id"]})
    assert inst["steps"][1]["status"] == "skipped"  # below the Finance threshold

    b = await ok(await client.post("/reimbursements", headers=e2, json={
        "expense_date": _d(-3), "category": "medical", "amount": "2500", "purpose": "Vaccination"}), 201)
    r = await client.post(f"/reimbursements/{b['id']}/submit", headers=e2)
    assert r.json()["error"]["code"] == "RECEIPT_REQUIRED"
    rec = await ok(await client.post("/reimbursements/receipts", headers=e2, files={"file": PDF}), 201)
    await ok(await client.patch(f"/reimbursements/{b['id']}", headers=e2, json={"receipt_file_id": rec["receipt_file_id"]}))
    b = await ok(await client.post(f"/reimbursements/{b['id']}/submit", headers=e2))
    b = await ok(await client.post(f"/reimbursements/{b['id']}/approve", headers=mh, json={}))
    assert b["status"] == "submitted"  # above threshold: Finance must approve too
    assert (await client.post(f"/reimbursements/{b['id']}/approve", headers=mh, json={})).status_code == 403
    b = await ok(await client.post(f"/reimbursements/{b['id']}/approve", headers=fh, json={"comment": "policy ok"}))
    assert b["status"] == "approved" and b["approved_amount"] == "2500.00"

    assert (await client.post(f"/reimbursements/{a['id']}/mark-paid", headers=mh, json={"payment_reference": "X"})).status_code == 403
    assert (await client.post(f"/reimbursements/{a['id']}/mark-paid", headers=e2, json={"payment_reference": "X"})).status_code == 403
    paid = await ok(await client.post(f"/reimbursements/{a['id']}/mark-paid", headers=fh, json={"payment_reference": "UTR998877"}))
    assert paid["status"] == "paid" and paid["payment_reference"] == "UTR998877" and paid["paid_at"]
    assert await db.audit_logs.find_one({"action": "reimbursement.mark_paid", "entity_id": a["id"], "actor_id": S["fin_uid"]})
    r = await client.post(f"/reimbursements/{a['id']}/mark-paid", headers=fh, json={"payment_reference": "again"})
    assert r.json()["error"]["code"] == "INVALID_STATE"

    # Payroll contract
    doc = await db.reimbursement_claims.find_one({"_id": b["id"]})
    for f in ("employee_id", "claim_no", "category", "claimed_amount", "approved_amount", "status", "payout_via",
              "payroll_period", "paid_at"):
        assert f in doc
    await db.reimbursement_claims.update_one({"_id": b["id"]}, {"$set": {"payout_via": "payroll"}})
    r = await client.post(f"/reimbursements/{b['id']}/mark-paid", headers=fh, json={"payment_reference": "x1"})
    assert r.json()["error"]["code"] == "PAYOUT_VIA_PAYROLL"
    assert await mark_paid_via_payroll([b["id"]], "2026-12", S["fin_uid"]) == 1
    doc = await db.reimbursement_claims.find_one({"_id": b["id"]})
    assert doc["status"] == "paid" and doc["payroll_period"] == "2026-12"
    mine = await ok(await client.get("/reimbursements/mine", headers=e2))
    assert {i["status"] for i in mine["items"]} == {"paid"}


async def test_reimbursement_clarify_cancel_queues(client, admin):
    e2, mh, fh = S["emp2_h"], S["head_h"], S["fin_h"]
    dup = await ok(await client.post("/reimbursements/check-duplicate", headers=e2, json={"expense_date": _d(-2), "category": "conveyance", "amount": "400"}))
    assert [d["status"] for d in dup["duplicates"]] == ["paid"]
    rec = await ok(await client.post("/reimbursements/receipts", headers=e2, files={"file": ("bill.pdf", b"%PDF-1.4 phone bill", "application/pdf")}), 201)
    c = await ok(await client.post("/reimbursements", headers=e2, json={
        "expense_date": _d(-4), "category": "mobile", "amount": "1500", "purpose": "On-call phone bill", "receipt_file_id": rec["receipt_file_id"]}), 201)
    c = await ok(await client.post(f"/reimbursements/{c['id']}/submit", headers=e2))
    assert c["stage"] == "manager" and c["receipt"]["name"] == "bill.pdf"
    mq = await ok(await client.get("/reimbursements", headers=mh, params={"queue": "manager"}))
    assert [x["id"] for x in mq["items"]] == [c["id"]] and mq["items"][0]["can_decide"] is True
    # manager decides through the shared approvals engine (workflow instance id)
    await ok(await client.post(f"/approvals/{c['workflow_instance_id']}/approve", headers=mh, json={"comment": "ok"}))
    fq = await ok(await client.get("/reimbursements", headers=fh, params={"queue": "finance", "q": c["claim_no"]}))
    assert [x["id"] for x in fq["items"]] == [c["id"]] and fq["items"][0]["stage"] == "finance"
    assert (await client.post(f"/reimbursements/{c['id']}/clarify", headers=e2, json={"question": "self question"})).status_code == 403
    c = await ok(await client.post(f"/reimbursements/{c['id']}/clarify", headers=fh, json={"question": "Attach the itemised bill please"}))
    assert c["status"] == "clarification" and c["clarification_question"]
    assert (await client.post(f"/reimbursements/{c['id']}/approve", headers=fh, json={})).json()["error"]["code"] == "INVALID_STATE"
    c = await ok(await client.post(f"/reimbursements/{c['id']}/respond", headers=e2, json={"response": "Uploaded with the claim"}))
    assert c["status"] == "submitted" and c["clarification_response"]
    c = await ok(await client.post(f"/reimbursements/{c['id']}/approve", headers=fh, json={"approved_amount": "1200", "comment": "Policy cap"}))
    assert c["status"] == "approved" and c["approved_amount"] == "1200.00" and c["finance_note"] == "Policy cap"
    c = await ok(await client.post(f"/reimbursements/{c['id']}/queue-payroll", headers=fh, json={}))
    assert c["payout_via"] == "payroll"
    c = await ok(await client.post(f"/reimbursements/{c['id']}/queue-payroll", headers=fh, json={"undo": True}))
    assert c["payout_via"] == "direct" and {"clarify", "respond", "route"} <= {h["action"] for h in c["history"]}
    payable = await ok(await client.get("/reimbursements", headers=fh, params={"queue": "payable"}))
    assert c["id"] in [x["id"] for x in payable["items"]]
    w = await ok(await client.post("/reimbursements", headers=e2, json={"expense_date": _d(-1), "category": "meals", "amount": "250", "purpose": "Night duty meal"}), 201)
    w = await ok(await client.post(f"/reimbursements/{w['id']}/submit", headers=e2))
    w = await ok(await client.post(f"/reimbursements/{w['id']}/cancel", headers=e2))
    assert w["status"] == "cancelled"
    assert (await db.workflow_instances.find_one({"_id": w["workflow_instance_id"]}))["status"] == "cancelled"
    assert (await client.post(f"/reimbursements/{w['id']}/cancel", headers=e2)).json()["error"]["code"] == "INVALID_STATE"


# ---- 31.5 directors contact book -----------------------------------------------------------
async def test_directory_field_visibility(client, admin):
    await ok(await client.post("/admin/roles", headers=admin, json={
        "code": "dir_viewer", "name": "Directory viewer", "permissions": ["directory.view"], "data_scope": "self"}), 201)
    await _set_roles(client, admin, S["emp2"]["id"], ["employee", "dir_viewer"])
    e2, hh = S["emp2_h"], S["hr_h"]
    body = {"name": "Dr. A. Rao", "designation": "Managing Director", "company": "KMH Group",
            "official_email": "md@kmhospital.in", "official_phone": "+91 80 1234 5678", "mobile": "+91 98450 00000",
            "notes": "Prefers email"}
    # View-only users cannot edit; HR Manager holds directory.manage (granted at integration) and can.
    assert (await client.post("/director-contacts", headers=e2, json=body)).status_code == 403
    c = await ok(await client.post("/director-contacts", headers=admin, json=body), 201)
    restricted = await ok(await client.post("/director-contacts", headers=admin, json={
        "name": "Mr. B. Shah", "designation": "Board Member", "visibility": "restricted", "visible_roles": ["hr_manager"]}), 201)
    item = (await ok(await client.get("/director-contacts", headers=e2)))["items"]
    mine = next(i for i in item if i["id"] == c["id"])
    assert mine["official_email"] == "md@kmhospital.in" and "mobile" not in mine and "notes" not in mine
    assert restricted["id"] not in {i["id"] for i in item}
    hr_items = (await ok(await client.get("/director-contacts", headers=hh)))["items"]
    assert next(i for i in hr_items if i["id"] == c["id"])["mobile"] == "+91 98450 00000"
    assert restricted["id"] in {i["id"] for i in hr_items}
    # All staff may view the book (directory.view is self-service); restricted entries stay hidden from them.
    it_items = (await ok(await client.get("/director-contacts", headers=S["it_h"])))["items"]
    assert restricted["id"] not in {i["id"] for i in it_items}
    await ok(await client.put("/director-contacts/field-visibility", headers=admin,
                              json={"fields": {"official_email": ["hr_manager"], "mobile": ["hr_manager"]}}))
    assert "official_email" not in await ok(await client.get(f"/director-contacts/{c['id']}", headers=e2))
    await ok(await client.patch(f"/director-contacts/{c['id']}", headers=admin, json={"office_location": "Block A"}))
    assert await db.audit_logs.find_one({"action": "directory.update", "entity_id": c["id"]})
    await ok(await client.delete(f"/director-contacts/{c['id']}", headers=admin))
    assert (await client.get(f"/director-contacts/{c['id']}", headers=e2)).status_code == 404
    assert (await db.director_contacts.find_one({"_id": c["id"]}))["active"] is False  # soft delete


# ---- 31.6 birthdays & announcements ------------------------------------------------------------
async def test_birthdays_dedupe_and_privacy(client, admin):
    today = today_local()
    other = "1990-01-01" if (today.month, today.day) != (1, 1) else "1990-01-02"
    await db.employees.update_many({}, {"$set": {"identity.dob": other}})
    bday, bday_h = await _emp(client, admin, "Birthday", S["head"]["_id"])
    opt, opt_h = await _emp(client, admin, "Optout", S["head"]["_id"])
    dob = f"1990-{today.month:02d}-{today.day:02d}" if (today.month, today.day) != (2, 29) else "1992-02-29"
    await db.employees.update_many({"_id": {"$in": [bday["id"], opt["id"]]}}, {"$set": {"identity.dob": dob}})
    pref = await ok(await client.patch("/employees/me/birthday-preference", headers=opt_h, json={"opt_out": True}))
    assert pref == {"opt_out": True, "visibility": "all", "notify_me": True}

    stats = await ok(await client.post("/admin/birthdays/run", headers=admin))
    assert stats["birthdays"] == 2 and stats["suppressed"] == 1 and stats["notifications"] > 0
    again = await ok(await client.post("/admin/birthdays/run", headers=admin))
    assert again["notifications"] == 0  # once per recipient per year
    notes = await db.notifications.find({"user_id": S["emp2_uid"], "event": "birthday.reminder"}).to_list(None)
    assert len(notes) == 1 and notes[0]["data"]["employee_id"] == bday["id"]
    assert "dob" not in notes[0]["data"] and "1990" not in str(notes[0])
    assert not await db.notifications.find_one({"event": "birthday.reminder", "data.employee_id": opt["id"]})

    up = await ok(await client.get("/birthdays/upcoming", headers=S["emp2_h"], params={"days": 0}))
    hit = next(u for u in up if u["employee_id"] == bday["id"])
    assert hit["day"] == today.day and hit["month"] == today.month and "dob" not in hit and "1990" not in str(hit)
    assert opt["id"] not in {u["employee_id"] for u in up}
    await ok(await client.patch("/employees/me/birthday-preference", headers=bday_h, json={"visibility": "manager"}))
    assert bday["id"] not in {u["employee_id"] for u in await ok(await client.get("/birthdays/upcoming", headers=S["emp2_h"], params={"days": 0}))}
    assert bday["id"] in {u["employee_id"] for u in await ok(await client.get("/birthdays/upcoming", headers=S["head_h"], params={"days": 0}))}
    # employee list for a self-scoped user never carries the DOB of others
    lst = await ok(await client.get("/employees/directory", headers=S["emp2_h"]))
    assert all("dob" not in (i.get("identity") or {}) for i in lst["items"])


async def test_announcements_and_receipts(client, admin):
    e2 = S["emp2_h"]
    assert (await client.post("/announcements", headers=e2, json={"title": "x", "body": "y"})).status_code == 403
    icu = await ok(await client.post("/announcements", headers=admin, json={
        "title": "Fire drill Friday", "body": "3 pm, all ICU staff", "audience": {"type": "department", "ids": [S["org"]["icu"]["id"]]}}), 201)
    adm = await ok(await client.post("/announcements", headers=admin, json={
        "title": "Admin block audit", "body": "...", "audience": {"type": "department", "ids": [S["org"]["adm"]["id"]]}}), 201)
    assert icu["id"] not in {a["id"] for a in await ok(await client.get("/announcements", headers=e2))}  # still draft
    for a in (icu, adm):
        await ok(await client.post(f"/announcements/{a['id']}/publish", headers=admin))
    feed = {a["id"]: a for a in await ok(await client.get("/announcements", headers=e2))}
    assert icu["id"] in feed and adm["id"] not in feed and feed[icu["id"]]["read"] is False
    assert (await client.post(f"/announcements/{adm['id']}/read", headers=e2)).status_code == 404
    await ok(await client.post(f"/announcements/{icu['id']}/read", headers=e2))
    await ok(await client.post(f"/announcements/{icu['id']}/read", headers=e2))  # idempotent
    rc = await ok(await client.get(f"/announcements/{icu['id']}/receipts", headers=admin))
    assert rc["read_count"] == 1 and rc["audience_count"] >= 2 and rc["readers"][0]["employee_id"] == S["emp2"]["id"]
    assert await db.notifications.find_one({"user_id": S["emp2_uid"], "event": "announcement.published"})


async def test_portal_birthdays_and_announcement_fields(client, admin):
    e2 = S["emp2_h"]
    a = await ok(await client.post("/announcements", headers=admin, json={
        "title": "HIS downtime", "body": "Sunday 2-4 AM", "category": "it", "pinned": True, "priority": "urgent"}), 201)
    await ok(await client.post(f"/announcements/{a['id']}/publish", headers=admin))
    feed = {x["id"]: x for x in await ok(await client.get("/announcements", headers=e2))}
    got = feed[a["id"]]
    assert got["category"] == "it" and got["pinned"] is True and got["author_name"] and "created_by" not in got
    assert (await ok(await client.get(f"/announcements/{a['id']}", headers=e2)))["author_name"] == got["author_name"]
    w = await ok(await client.get("/birthdays", headers=e2))
    assert set(w) == {"today", "upcoming", "next_upcoming"}
    for entry in w["today"] + w["upcoming"]:
        assert entry["days_away"] <= 7 and len(entry["day_month"]) == 6 and "1990" not in str(entry)
    pref = await ok(await client.patch("/employees/me/birthday-preference", headers=e2, json={"notify_me": False}))
    assert pref["notify_me"] is False


# ---- 31.11 custom fields ---------------------------------------------------------------------
async def test_custom_field_validation(client, admin):
    from app.modules.customfields.service import validate_custom_fields
    e2 = S["emp2_h"]
    await ok(await client.post("/admin/master/location", headers=admin, json={"code": "BLR", "label": "Bengaluru"}), 201)
    assert (await client.post("/admin/custom-fields", headers=e2, json={})).status_code in (403, 422)
    fields = [
        {"entity_type": "separation", "field_key": "asset_tag", "label": "Asset tag", "data_type": "text", "required": True,
         "validation_rule": {"regex": r"AT-\d{4}"}},
        {"entity_type": "separation", "field_key": "handover_score", "label": "Handover score", "data_type": "number",
         "validation_rule": {"min": 1, "max": 5}},
        {"entity_type": "separation", "field_key": "site", "label": "Site", "data_type": "select", "options_ref": "location"},
        {"entity_type": "separation", "field_key": "hr_note", "label": "HR note", "data_type": "textarea",
         "visibility_roles": ["hr_manager"]},
        {"entity_type": "ticket", "field_key": "asset_no", "label": "Asset no", "data_type": "text",
         "validation_rule": {"max_length": 6}},
    ]
    ids = {}
    for f in fields:
        ids[f["field_key"]] = (await ok(await client.post("/admin/custom-fields", headers=admin, json=f), 201))["id"]
    r = await client.post("/admin/custom-fields", headers=admin, json=fields[0])
    assert r.status_code == 409
    r = await client.post("/admin/custom-fields", headers=admin, json={**fields[0], "field_key": "bad_type", "data_type": "blob"})
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"

    r = await client.post("/admin/custom-fields/validate", headers=e2, json={"entity_type": "separation", "values": {
        "handover_score": 9, "site": "MUM", "unknown": 1}})
    assert r.status_code == 422 and r.json()["error"]["code"] == "CUSTOM_FIELD_INVALID"
    errs = {e["field"]: e["error"] for e in r.json()["error"]["details"]}
    assert set(errs) == {"handover_score", "site", "unknown", "asset_tag"} and errs["asset_tag"] == "is required"
    r = await client.post("/admin/custom-fields/validate", headers=e2, json={"entity_type": "separation",
                                                                            "values": {"asset_tag": "XX-1"}})
    assert r.json()["error"]["details"][0]["field"] == "asset_tag"
    good = await ok(await client.post("/admin/custom-fields/validate", headers=e2, json={"entity_type": "separation", "values": {
        "asset_tag": "AT-0042", "handover_score": "4", "site": "BLR"}}))
    assert good["values"] == {"asset_tag": "AT-0042", "handover_score": 4, "site": "BLR"}
    assert await validate_custom_fields("separation", {"asset_tag": "AT-1234"}) == {"asset_tag": "AT-1234"}

    visible = {f["field_key"] for f in await ok(await client.get("/admin/custom-fields", headers=e2, params={"entity_type": "separation"}))}
    assert "hr_note" not in visible and "asset_tag" in visible
    assert "hr_note" in {f["field_key"] for f in await ok(await client.get("/admin/custom-fields", headers=S["hr_h"],
                                                                            params={"entity_type": "separation"}))}
    # deactivate (no schema change, no hard delete) -> values for it are rejected, requirement lifted
    await ok(await client.patch(f"/admin/custom-fields/{ids['asset_tag']}", headers=admin, json={"active": False}))
    r = await client.post("/admin/custom-fields/validate", headers=e2, json={"entity_type": "separation", "values": {"asset_tag": "AT-0001"}})
    assert r.json()["error"]["details"][0]["error"] == "custom field is inactive"
    await ok(await client.post("/admin/custom-fields/validate", headers=e2, json={"entity_type": "separation", "values": {}}))
    # modules call the same validator (ticket form)
    r = await client.post("/tickets", headers=e2, json={"category_code": "IT-HW", "subject": "Dock", "description": "broken",
                                                        "custom_fields": {"asset_no": "TOO-LONG-1"}})
    assert r.json()["error"]["code"] == "CUSTOM_FIELD_INVALID"
    t = await ok(await client.post("/tickets", headers=e2, json={"category_code": "IT-HW", "subject": "Dock", "description": "broken",
                                                                 "custom_fields": {"asset_no": "A1"}}), 201)
    assert t["custom_fields"] == {"asset_no": "A1"}
