"""Engagement demo plug-in: published announcements (mirrors the web mock) + birthday preferences."""
from __future__ import annotations

import datetime as dt

ORDER = 80

# key, author login, title, body, category, priority, audience (type, [frontend ids]), pinned, expires in days
ANNOUNCEMENTS = [
    ("ann_1", "hr", "Fire safety mock drill — Block A, Thursday 3 PM",
     "A fire evacuation mock drill will be held in Block A on Thursday at 3:00 PM.\n\nClinical areas will receive a "
     "10-minute advance call. ICU and OT will continue care in place per the drill plan. Please make sure you know your "
     "nearest assembly point (marked on every floor).", "safety", "important", ("facility", ["fac_main"]), True, 4),
    ("ann_2", "hr", "Revised hand-hygiene audit schedule for December",
     "Infection Control will run weekly hand-hygiene audits across all wards in December. Results will be shared at the "
     "monthly quality meeting. Thank you for keeping compliance above 90%.", "clinical", "normal", ("all", []), False, None),
    ("ann_3", "admin", "HIS downtime: Sunday 2–4 AM (planned upgrade)",
     "The Hospital Information System will be unavailable on Sunday between 2:00 and 4:00 AM for a planned upgrade. Use "
     "downtime paper forms (available at every nursing station) and back-enter within 24 hours.", "it", "urgent",
     ("all", []), True, 6),
    ("ann_4", "head", "ICU team huddle moved to 7:45 AM",
     "From Monday, the ICU morning huddle will start at 7:45 AM in the ICU seminar room to align with the new shift "
     "handover time.", "clinical", "normal", ("department", ["dep_icu"]), False, None),
    ("ann_5", "hr", "Annual staff health check-up camp",
     "The annual staff health check-up camp runs 10–14 December in the OPD block. Book a slot via HR Help Desk (category: "
     "Benefits & insurance). Fasting required for blood tests.", "hr", "normal", ("all", []), False, None),
    ("ann_6", "hr", "Christmas celebration at Northside Centre",
     "Join us for carols and cake in the Northside atrium on 24 December, 4 PM. Families of NICU patients are welcome.",
     "event", "normal", ("facility", ["fac_north"]), False, None),
]


async def seed_demo(ctx) -> None:
    now = dt.datetime.now(dt.timezone.utc)
    for key, who, title, body, cat, prio, (atype, aids), pinned, exp in ANNOUNCEMENTS:
        if key in ctx.ids:
            continue
        headers = ctx.admin if who == "admin" else await ctx.login_as(who)
        payload = {"title": title, "body": body, "category": cat, "priority": prio, "pinned": pinned,
                   "audience": {"type": atype, "ids": [ctx.id(i) for i in aids]},
                   "expires_at": (now + dt.timedelta(days=exp)).isoformat() if exp else None}
        r = await ctx.client.post("/announcements", headers=headers, json=payload)
        if r.status_code == 403:  # author lacks announcement.manage for this audience: HR publishes it instead
            headers = await ctx.login_as("hr")
            r = await ctx.client.post("/announcements", headers=headers, json=payload)
        a = ctx.ok(r, 201)
        ctx.ok(await ctx.client.post(f"/announcements/{a['id']}/publish", headers=headers))
        await ctx.remember(key, a["id"], kind="announcement")

    # emp_016 hides their birthday (no endpoint edits another employee's preference -> direct write, as the mock seed)
    await ctx.db.employee_preferences.update_one(
        {"employee_id": ctx.id("emp_016")},
        {"$set": {"birthday": {"opt_out": True, "visibility": "none", "notify_me": False}},
         "$setOnInsert": {"_id": f"demo-bday-{ctx.id('emp_016')}"}}, upsert=True)
    ctx.log("announcements + birthday preferences ready")
