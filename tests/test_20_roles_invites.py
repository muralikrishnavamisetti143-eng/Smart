"""Roles "Default for new users?" and user invitations (Users → Invite Employee / User Invite → set-password link)."""
from app.core.database import db
from tests.conftest import login
from tests.helpers import employee_body, make_org, ok

S: dict = {}
PASSWORD = "Invite@Pass123"


def _token(link: str) -> str:
    return link.rsplit("/accept-invite/", 1)[1]


async def test_setup(client, admin):
    S["org"] = await make_org(client, admin)
    S["clerk_role"] = await ok(await client.post("/admin/roles", headers=admin, json={
        "name": "Front Desk", "description": "Reception staff", "permissions": ["employee.view"], "data_scope": "self"}), 201)
    assert S["clerk_role"]["default_for_new_users"] is False


async def test_default_role_is_unique(client, admin):
    a = await ok(await client.post("/admin/roles", headers=admin, json={
        "name": "Default A", "description": "x", "permissions": ["employee.view"], "default_for_new_users": True}), 201)
    assert a["default_for_new_users"] is True
    b = await ok(await client.post("/admin/roles", headers=admin, json={
        "name": "Default B", "description": "y", "permissions": ["employee.view"]}), 201)
    b = await ok(await client.patch(f"/admin/roles/{b['id']}", headers=admin, json={"default_for_new_users": True}))
    assert b["default_for_new_users"] is True
    roles = await ok(await client.get("/admin/roles", headers=admin))
    defaults = [r["id"] for r in roles if r["default_for_new_users"]]
    assert defaults == [b["id"]]
    assert (await ok(await client.get(f"/admin/roles/{a['id']}", headers=admin)))["default_for_new_users"] is False
    # deactivating the default role clears the flag; a deactivated role cannot become default
    off = await ok(await client.patch(f"/admin/roles/{b['id']}", headers=admin, json={"active": False}))
    assert off["default_for_new_users"] is False
    r = await client.patch(f"/admin/roles/{b['id']}", headers=admin, json={"default_for_new_users": True})
    assert r.status_code == 422 and r.json()["error"]["code"] == "DEFAULT_ROLE_INACTIVE"
    r = await client.patch("/admin/roles/super_admin", headers=admin, json={"default_for_new_users": True})
    assert r.status_code == 422
    S["default_role"] = await ok(await client.patch(f"/admin/roles/{a['id']}", headers=admin, json={"default_for_new_users": True}))


async def test_user_created_without_roles_gets_default(client, admin):
    u = await ok(await client.post("/admin/users", headers=admin, json={"email": "norole@example.com"}), 201)
    assert [r["role_id"] for r in u["roles"]] == [S["default_role"]["id"]]


async def test_invite_employee_pending_accept_login(client, admin):
    emp = await ok(await client.post("/employees", headers=admin, json=employee_body(S["org"], first_name="Invitee")), 201)
    eligible = await ok(await client.get("/admin/users/eligible-employees", headers=admin, params={"q": "Invitee"}))
    row = next(e for e in eligible if e["id"] == emp["id"])
    official = row["emails"][0]["email"]
    assert row["emails"][0]["kind"] == "official"

    r = await client.post("/admin/users/invite", headers=admin, json={"employee_id": emp["id"], "email": "someone@else.com",
                                                                      "role_id": S["clerk_role"]["id"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "EMAIL_NOT_OF_EMPLOYEE"

    res = await ok(await client.post("/admin/users/invite", headers=admin, json={
        "employee_id": emp["id"], "email": official, "role_id": S["clerk_role"]["id"]}), 201)
    user, invite = res["user"], res["invite"]
    assert user["account_status"] == "pending" and user["invite"]["id"] == invite["id"]
    assert {r["code"] for r in user["roles"]} == {S["clerk_role"]["code"], "employee"}
    assert invite["status"] == "pending" and invite["kind"] == "employee"
    S["emp_user"], S["emp_link"] = user, res["invite_link"]

    # no longer eligible, listed as pending, and the stored invite holds only a hash of the token
    eligible = await ok(await client.get("/admin/users/eligible-employees", headers=admin, params={"q": "Invitee"}))
    assert emp["id"] not in [e["id"] for e in eligible]
    pending = await ok(await client.get("/admin/users", headers=admin, params={"status": "pending"}))
    assert user["id"] in [u["id"] for u in pending["items"]]
    stored = await db.user_invites.find_one({"_id": invite["id"]})
    assert _token(S["emp_link"]) not in str(stored)

    # cannot sign in before accepting
    r = await client.post("/auth/login", json={"email": official, "password": PASSWORD})
    assert r.status_code == 401

    token = _token(S["emp_link"])
    info = await ok(await client.get(f"/auth/invite/{token}"))
    assert info["email"] == official and info["name"].startswith("Invitee")
    r = await client.post("/auth/accept-invite", json={"token": token, "password": "weak"})
    assert r.status_code == 422
    await ok(await client.post("/auth/accept-invite", json={"token": token, "password": PASSWORD}))
    headers = await login(client, official, PASSWORD)
    me = await ok(await client.get("/auth/me", headers=headers))
    assert me["employee"]["id"] == emp["id"] and me["must_change_password"] is False

    u = await ok(await client.get(f"/admin/users/{user['id']}", headers=admin))
    assert u["account_status"] == "active" and u["invite"] is None
    accepted = await ok(await client.get("/admin/users/invites", headers=admin, params={"status": "accepted"}))
    assert invite["id"] in [i["id"] for i in accepted]
    # the link is spent
    r = await client.post("/auth/accept-invite", json={"token": token, "password": PASSWORD})
    assert r.status_code == 401 and r.json()["error"]["code"] == "invite_invalid"


async def test_user_invite_non_employee_default_role(client, admin):
    r = await client.post("/admin/users/invite", headers=admin, json={"email": "auditor@external.com"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "NAME_REQUIRED"
    res = await ok(await client.post("/admin/users/invite", headers=admin, json={
        "email": "Auditor@External.com", "name": "Outside Auditor"}), 201)
    assert res["user"]["email"] == "auditor@external.com" and res["user"]["name"] == "Outside Auditor"
    assert res["user"]["employee"] is None and res["invite"]["kind"] == "user"
    assert [r["role_id"] for r in res["user"]["roles"]] == [S["default_role"]["id"]]   # no role chosen → default
    r = await client.post("/admin/users/invite", headers=admin, json={"email": "auditor@external.com", "name": "Again"})
    assert r.status_code == 409
    S["ext"] = res


async def test_resend_and_revoke(client, admin):
    inv_id, old_token = S["ext"]["invite"]["id"], _token(S["ext"]["invite_link"])
    res = await ok(await client.post(f"/admin/users/invites/{inv_id}/resend", headers=admin))
    assert res["invite"]["sent_count"] == 2
    new_token = _token(res["invite_link"])
    assert new_token != old_token
    r = await client.get(f"/auth/invite/{old_token}")
    assert r.status_code == 401        # the previous link stops working
    await ok(await client.get(f"/auth/invite/{new_token}"))

    open_ = await ok(await client.get("/admin/users/invites", headers=admin))
    assert inv_id in [i["id"] for i in open_]
    await ok(await client.post(f"/admin/users/invites/{inv_id}/revoke", headers=admin))
    r = await client.post("/auth/accept-invite", json={"token": new_token, "password": PASSWORD})
    assert r.status_code == 401 and r.json()["error"]["code"] == "invite_invalid"
    assert await db.users.find_one({"email": "auditor@external.com"}) is None    # the unused login is removed
    revoked = await ok(await client.get("/admin/users/invites", headers=admin, params={"status": "revoked"}))
    assert inv_id in [i["id"] for i in revoked]
    r = await client.post(f"/admin/users/invites/{inv_id}/resend", headers=admin)
    assert r.status_code == 409
    # the address is free again
    await ok(await client.post("/admin/users/invite", headers=admin, json={"email": "auditor@external.com", "name": "Outside Auditor",
                                                                           "role_id": S["clerk_role"]["id"]}), 201)


async def test_expired_invite(client, admin):
    res = await ok(await client.post("/admin/users/invite", headers=admin, json={"email": "late@external.com", "name": "Late"}), 201)
    import datetime as dt
    await db.user_invites.update_one({"_id": res["invite"]["id"]},
                                     {"$set": {"expires_at": dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=1)}})
    r = await client.post("/auth/accept-invite", json={"token": _token(res["invite_link"]), "password": PASSWORD})
    assert r.status_code == 401 and r.json()["error"]["code"] == "invite_expired"
    expired = await ok(await client.get("/admin/users/invites", headers=admin, params={"status": "expired"}))
    assert res["invite"]["id"] in [i["id"] for i in expired]
    res2 = await ok(await client.post(f"/admin/users/invites/{res['invite']['id']}/resend", headers=admin))
    assert res2["invite"]["status"] == "pending"
    await ok(await client.post("/auth/accept-invite", json={"token": _token(res2["invite_link"]), "password": PASSWORD}))
    await login(client, "late@external.com", PASSWORD)
