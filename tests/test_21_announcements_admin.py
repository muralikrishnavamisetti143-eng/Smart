"""Administration → Announcements: categories / priorities / department audience, admin list with search and
paging, publish / unpublish toggle, soft delete, and the employee feed hiding what is not live."""
from app.core.database import db
from tests.helpers import head_of, login_as, make_active_employee, make_org, ok

S: dict = {}


async def _feed_ids(client, headers) -> set[str]:
    return {a["id"] for a in await ok(await client.get("/announcements", headers=headers))}


async def test_setup(client, admin):
    org = S["org"] = await make_org(client, admin)
    head = await head_of(client, admin, org)
    S["icu_emp"] = await make_active_employee(client, admin, org, first_name="AnnIcu", dept="icu", manager_id=head["_id"])
    S["adm_emp"] = await make_active_employee(client, admin, org, first_name="AnnAdm", dept="adm", manager_id=head["_id"])
    S["icu_h"] = await login_as(client, S["icu_emp"]["id"])
    S["adm_h"] = await login_as(client, S["adm_emp"]["id"])


async def test_categories_and_validation(client, admin):
    meta = await ok(await client.get("/announcements/categories", headers=S["icu_h"]))
    labels = {c["label"] for c in meta["categories"]}
    assert {"Events", "HR Policy", "General", "Holiday", "Celebration", "Training", "Safety", "IT"} <= labels
    assert [p["key"] for p in meta["priorities"]] == ["high", "medium", "low"]
    r = await client.post("/announcements", headers=admin, json={"title": "Bad cat", "body": "x", "category": "gossip"})
    assert r.status_code == 422
    r = await client.post("/announcements", headers=admin, json={"title": "Bad prio", "body": "x", "priority": "extreme"})
    assert r.status_code == 422
    # labels and the earlier vocabulary are accepted and normalised
    a = await ok(await client.post("/announcements", headers=admin, json={
        "title": "Policy update AnnT", "body": "New leave policy", "category": "HR Policy", "priority": "urgent"}), 201)
    assert a["category"] == "hr" and a["priority"] == "high" and a["category_label"] == "HR Policy"
    assert a["status"] == "draft" and a["audience_label"] == "All Departments"
    S["policy"] = a


async def test_create_department_audience(client, admin):
    org = S["org"]
    a = await ok(await client.post("/announcements", headers=admin, json={
        "title": "ICU training AnnT", "body": "Ventilator refresher on Friday", "category": "training", "priority": "medium",
        "audience": {"type": "department", "ids": [org["icu"]["id"]]}, "require_ack": True}), 201)
    assert a["audience_label"] == org["icu"]["name"] and a["priority_label"] == "Medium" and a["require_ack"] is True
    S["icu_ann"] = a
    two = await ok(await client.post("/announcements", headers=admin, json={
        "title": "Holiday list AnnT", "body": "2027 holidays", "category": "holiday", "priority": "low",
        "audience": {"type": "department", "ids": [org["icu"]["id"], org["adm"]["id"]]}}), 201)
    assert set(two["audience_names"]) == {org["icu"]["name"], org["adm"]["name"]}
    S["two"] = two
    r = await client.post("/announcements", headers=admin, json={"title": "Nobody AnnT", "body": "x",
                                                                 "audience": {"type": "department", "ids": []}})
    assert r.status_code == 422


async def test_manage_list_search_and_paging(client, admin):
    for i in range(3):
        await ok(await client.post("/announcements", headers=admin, json={
            "title": f"Paging AnnT {i}", "body": "filler", "category": "general"}), 201)
    page = await ok(await client.get("/announcements/manage", headers=admin, params={"q": "AnnT", "page_size": 2}))
    assert page["total"] >= 6 and len(page["items"]) == 2 and page["page"] == 1 and page["page_size"] == 2
    p2 = await ok(await client.get("/announcements/manage", headers=admin, params={"q": "AnnT", "page_size": 2, "page": 2}))
    assert not {i["id"] for i in p2["items"]} & {i["id"] for i in page["items"]}
    hit = await ok(await client.get("/announcements/manage", headers=admin, params={"q": "ventilator"}))  # body search
    assert [i["id"] for i in hit["items"]] == [S["icu_ann"]["id"]]
    cat = await ok(await client.get("/announcements/manage", headers=admin, params={"q": "AnnT", "category": "holiday"}))
    assert [i["id"] for i in cat["items"]] == [S["two"]["id"]]
    pri = await ok(await client.get("/announcements/manage", headers=admin, params={"q": "AnnT", "priority": "high"}))
    assert [i["id"] for i in pri["items"]] == [S["policy"]["id"]]
    drafts = await ok(await client.get("/announcements/manage", headers=admin, params={"q": "AnnT", "status": "draft"}))
    assert drafts["total"] == page["total"]
    assert (await client.get("/announcements/manage", headers=S["icu_h"])).status_code == 403


async def test_publish_feed_and_department_filtering(client, admin):
    for k in ("policy", "icu_ann", "two"):
        got = await ok(await client.post(f"/announcements/{S[k]['id']}/publish", headers=admin))
        assert got["status"] == "published" and got["status_label"] == "Published"
    icu, adm = await _feed_ids(client, S["icu_h"]), await _feed_ids(client, S["adm_h"])
    assert {S["policy"]["id"], S["icu_ann"]["id"], S["two"]["id"]} <= icu
    assert S["policy"]["id"] in adm and S["two"]["id"] in adm and S["icu_ann"]["id"] not in adm
    assert (await client.get(f"/announcements/{S['icu_ann']['id']}", headers=S["adm_h"])).status_code == 404
    feed = {a["id"]: a for a in await ok(await client.get("/announcements", headers=S["icu_h"]))}
    assert feed[S["icu_ann"]["id"]]["category_label"] == "Training" and feed[S["icu_ann"]["id"]]["priority"] == "medium"
    by_dept = await ok(await client.get("/announcements/manage", headers=admin,
                                        params={"q": "AnnT", "department_id": S["org"]["adm"]["id"], "page_size": 50}))
    ids = {i["id"] for i in by_dept["items"]}
    assert S["two"]["id"] in ids and S["policy"]["id"] in ids and S["icu_ann"]["id"] not in ids


async def test_unpublish_and_republish(client, admin):
    aid = S["icu_ann"]["id"]
    got = await ok(await client.post(f"/announcements/{aid}/unpublish", headers=admin))
    assert got["status"] == "unpublished" and got["title"] == "ICU training AnnT"
    assert aid not in await _feed_ids(client, S["icu_h"])
    assert (await client.get(f"/announcements/{aid}", headers=S["icu_h"])).status_code == 404
    assert (await client.post(f"/announcements/{aid}/read", headers=S["icu_h"])).status_code == 404
    assert (await client.post(f"/announcements/{aid}/unpublish", headers=admin)).status_code == 422
    # still editable while off the feed; data kept
    ed = await ok(await client.patch(f"/announcements/{aid}", headers=admin, json={"priority": "high", "category": "safety"}))
    assert ed["priority"] == "high" and ed["category"] == "safety" and ed["body"] == "Ventilator refresher on Friday"
    back = await ok(await client.post(f"/announcements/{aid}/publish", headers=admin))
    assert back["status"] == "published"
    assert aid in await _feed_ids(client, S["icu_h"])
    # re-publishing does not notify the same employee twice
    uid = (await db.users.find_one({"employee_id": S["icu_emp"]["id"]}))["_id"]
    n = await db.notifications.count_documents({"event": "announcement.published", "data.announcement_id": aid, "user_id": uid})
    assert n == 1


async def test_edit_published(client, admin):
    aid = S["policy"]["id"]
    ed = await ok(await client.patch(f"/announcements/{aid}", headers=admin, json={"title": "Policy update AnnT v2"}))
    assert ed["status"] == "published"
    feed = {a["id"]: a for a in await ok(await client.get("/announcements", headers=S["adm_h"]))}
    assert feed[aid]["title"] == "Policy update AnnT v2"
    r = await client.patch(f"/announcements/{aid}", headers=admin, json={"expires_at": "2020-01-01T00:00:00Z"})
    assert r.status_code == 422


async def test_delete_hides_everywhere(client, admin):
    aid = S["two"]["id"]
    assert (await client.delete(f"/announcements/{aid}", headers=S["icu_h"])).status_code == 403
    await ok(await client.delete(f"/announcements/{aid}", headers=admin))
    assert aid not in await _feed_ids(client, S["icu_h"])
    assert aid not in await _feed_ids(client, S["adm_h"])
    for path in (f"/announcements/{aid}", f"/announcements/{aid}/receipts"):
        assert (await client.get(path, headers=admin)).status_code == 404
    assert (await client.patch(f"/announcements/{aid}", headers=admin, json={"title": "Again AnnT"})).status_code == 404
    assert (await client.post(f"/announcements/{aid}/publish", headers=admin)).status_code == 404
    assert (await client.delete(f"/announcements/{aid}", headers=admin)).status_code == 404
    lst = await ok(await client.get("/announcements/manage", headers=admin, params={"q": "AnnT", "page_size": 100}))
    assert aid not in {i["id"] for i in lst["items"]}
    lst = await ok(await client.get("/announcements/manage", headers=admin, params={"status": "deleted,published", "page_size": 100}))
    assert aid not in {i["id"] for i in lst["items"]}
    assert (await db.announcements.find_one({"_id": aid}))["deleted_at"]  # soft delete: kept for audit
