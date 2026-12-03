"""Helpdesk demo plug-in: IT / HR teams + categories (matching the web form's subcategories), tickets in every
state (one HR-private) and three complaint / feedback cases. Everything goes through the real API as the demo
requester / agent, so SLA, events, audit and notifications are produced exactly as in use."""
from __future__ import annotations

ORDER = 80

IT_SUBS = ["Hardware", "Software / HIS", "Network & Wi-Fi", "Email & Accounts", "Access request", "Printer",
           "Kiosk / ID card", "Other"]
HR_SUBS = ["Payroll query", "Leave & attendance", "Letters & certificates", "Policy clarification",
           "Benefits & insurance", "Personal / confidential", "Other"]
CASE_SUBS = ["Workplace conduct", "Facilities & safety", "Patient-care process", "Workload & staffing", "Pay & benefits",
             "Canteen & amenities", "IT & equipment", "Training & development", "Other"]

# key, requester login, category, subcategory, subject, description, priority, final state, hr_private
TICKETS = [
    ("tkt_1", "tech", "IT", "Printer", "Lab specimen label printer keeps jamming",
     "The label printer at the lab reception jams every few prints. We need it for specimen labels during the morning run.",
     "medium", "open", False),
    ("tkt_2", "head", "IT", "Access request", "HIS access for ICU medication module for new staff",
     "Two nurses moved to medication rounds in ICU need access to the HIS medication administration module.",
     "high", "assigned", False),
    ("tkt_3", "tech", "IT", "Software / HIS", "PACS viewer very slow in reading room",
     "Loading CT studies takes over 2 minutes on reading room workstation RR-2. Other workstations are fine.",
     "high", "in_progress", False),
    ("tkt_4", "nurse", "HR", "Payroll query", "Night shift allowance missing in November payslip",
     "I worked 6 night shifts in November but my payslip does not show the night shift allowance.",
     "medium", "awaiting_info", False),
    ("tkt_5", "nurse", "HR", "Letters & certificates", "Experience letter for nursing council renewal",
     "Please issue an experience letter covering my ICU tenure for the nursing council registration renewal.",
     "low", "resolved", False),
    ("tkt_6", "staff", "IT", "Email & Accounts", "Cannot log in to staff email",
     "My staff email password expired and the reset link is not arriving.", "medium", "closed", False),
    ("tkt_7", "tech", "HR", "Personal / confidential", "Request for a confidential discussion about a personal matter",
     "I would like to discuss a personal family situation that may affect my shift availability. Please keep this confidential.",
     "medium", "open", True),
    ("tkt_8", "staff", "IT", "Kiosk / ID card", "ID card not recognised at Block A kiosk",
     "My staff ID card is not accepted at the Block A kiosk since Monday. The PIN option works.", "high", "in_progress", False),
    ("tkt_9", "doctor", "IT", "Hardware", "ER cubicle 4 workstation not booting",
     "Workstation in ER cubicle 4 shows a blank screen after power on. Needed urgently for triage notes.",
     "urgent", "resolved", False),
]

# key, submitter login, category code, subcategory, subject, description, confidentiality, anonymous, final state
CASES = [
    ("case_11", "nurse", "COMPLAINT", "Facilities & safety", "Block B service lift out of order — delays patient transfers",
     "The Block B service lift has been out of order for 5 days. Patients are being moved via the main lift, causing "
     "20–30 minute delays for OT transfers.", "normal", False, "under_review"),
    ("case_12", "tech", "COMPLAINT", "Workplace conduct", "Repeated inappropriate remarks during night shift",
     "During night shifts over the last month, a colleague has repeatedly made inappropriate remarks. I would like this "
     "handled confidentially.", "confidential", False, "submitted"),
    ("case_13", "staff", "SUGGESTION", "Canteen & amenities", "Keep the staff canteen open for night shift breaks",
     "Night shift staff have no hot food after 11 PM. A limited menu between 1 AM and 3 AM would help a lot.",
     "normal", True, "action_taken"),
]


async def _setup(ctx) -> None:
    db = ctx.db
    admin_uid = (await db.users.find_one({"_id": ctx.id("usr_admin")}, {"_id": 1}) or {}).get("_id")
    teams = [
        {"code": "it", "name": "IT Service Desk", "private": False, "member_user_ids": [admin_uid]},
        {"code": "hr", "name": "HR Help Desk", "private": True, "member_user_ids": [ctx.id("usr_hr"), ctx.id("usr_hre")]},
        {"code": "cases", "name": "Case Review", "private": True, "member_user_ids": [ctx.id("usr_hr")]},
    ]
    for t in teams:
        if not await db.ticket_teams.find_one({"code": t["code"]}):
            ctx.ok(await ctx.client.post("/admin/ticket-teams", json=t), 201)
    cats = [
        {"code": "IT", "name": "IT support", "kind": "it", "team_code": "it", "subcategories": [{"code": s, "name": s} for s in IT_SUBS]},
        {"code": "HR", "name": "HR help desk", "kind": "hr", "team_code": "hr", "subcategories": [{"code": s, "name": s} for s in HR_SUBS]},
        {"code": "COMPLAINT", "name": "Complaint", "kind": "complaint", "team_code": "cases",
         "subcategories": [{"code": s, "name": s} for s in CASE_SUBS]},
        {"code": "FEEDBACK", "name": "Feedback", "kind": "feedback", "team_code": "cases",
         "subcategories": [{"code": s, "name": s} for s in CASE_SUBS]},
        {"code": "SUGGESTION", "name": "Suggestion", "kind": "feedback", "team_code": "cases",
         "subcategories": [{"code": s, "name": s} for s in CASE_SUBS]},
    ]
    for c in cats:
        if not await db.ticket_categories.find_one({"code": c["code"]}):
            ctx.ok(await ctx.client.post("/admin/ticket-categories", json=c), 201)


async def _status(ctx, path: str, headers: dict, status: str, note: str | None = None) -> None:
    ctx.ok(await ctx.client.patch(f"{path}/status", headers=headers, json={"status": status, "note": note}))


async def seed_demo(ctx) -> None:
    await _setup(ctx)
    hre = await ctx.login_as("hrexec")
    hr = await ctx.login_as("hr")
    it_agent = ctx.admin  # the Super Admin is the IT manager (emp_007) and the IT desk member
    for key, who, cat, sub, subject, desc, prio, state, private in TICKETS:
        if key in ctx.ids:
            continue
        req = await ctx.login_as(who)
        t = ctx.ok(await ctx.client.post("/assistance-requests", headers=req, json={
            "category_code": cat, "subcategory_code": sub, "subject": subject, "description": desc, "priority": prio,
            "hr_private": private}), 201)
        path = f"/assistance-requests/{t['id']}"
        agent = it_agent if cat == "IT" else hre
        if state != "open":
            ctx.ok(await ctx.client.post(f"{path}/assign", headers=agent, json={}))
        if state in ("in_progress", "awaiting_info", "resolved", "closed"):
            await _status(ctx, path, agent, "in_progress")
        if key == "tkt_3":
            ctx.ok(await ctx.client.post(f"{path}/comments", headers=agent, json={
                "message": "Checked RR-2 — the local cache disk is almost full. Scheduling a cleanup tonight after 10 PM."}), 201)
            ctx.ok(await ctx.client.post(f"{path}/comments", headers=agent, json={
                "message": "Vendor ticket raised for cache policy change (ref PACS-88231).", "visibility": "internal"}), 201)
        if key == "tkt_8":
            ctx.ok(await ctx.client.post(f"{path}/comments", headers=agent, json={
                "message": "Card re-encoding scheduled — please visit the IT desk (ground floor) any time today."}), 201)
        if state == "awaiting_info":
            ctx.ok(await ctx.client.post(f"{path}/comments", headers=agent, json={
                "message": "Could you share the dates of the night shifts? The roster shows 4 nights — 2 may have been swapped."}), 201)
            await _status(ctx, path, agent, "awaiting_info", "More information requested from the requester")
        if state in ("resolved", "closed"):
            note = {"tkt_5": "Experience letter signed and uploaded to My Documents.",
                    "tkt_6": "Password reset done at the IT desk; reset SMS gateway issue fixed.",
                    "tkt_9": "Faulty RAM module replaced."}.get(key, "Resolved")
            await _status(ctx, path, agent, "resolved", note)
        if state == "closed":
            await _status(ctx, path, req, "closed", "Working now, thanks.")
        await ctx.remember(key, t["id"], kind="ticket", ticket_no=t["ticket_no"])

    for key, who, cat, sub, subject, desc, conf, anon, state in CASES:
        if key in ctx.ids:
            continue
        req = await ctx.login_as(who)
        c = ctx.ok(await ctx.client.post("/employee-cases", headers=req, json={
            "category_code": cat, "subcategory_code": sub, "subject": subject, "description": desc,
            "confidentiality": conf, "anonymous": anon}), 201)
        path = f"/employee-cases/{c['id']}"
        if state in ("under_review", "action_taken"):
            ctx.ok(await ctx.client.post(f"{path}/assign", headers=hr, json={}))
            await _status(ctx, path, hr, "in_progress")
        if key == "case_11":
            ctx.ok(await ctx.client.post(f"{path}/actions", headers=hr, json={
                "message": "Spoke to Facilities — lift vendor spare part arrives Thursday.", "visibility": "internal"}), 201)
            ctx.ok(await ctx.client.post(f"{path}/actions", headers=hr, json={
                "message": "Thank you for raising this. Facilities has escalated with the lift vendor; repair expected this week. "
                           "Interim: porters assigned to Block B for OT transfers."}), 201)
        if state == "action_taken":
            await _status(ctx, path, hr, "resolved", "Pilot approved: limited canteen menu 1–3 AM from next Monday for 4 weeks.")
        await ctx.remember(key, c["id"], kind="case", ticket_no=c["ticket_no"])
    ctx.log(f"tickets/cases ready ({sum(k in ctx.ids for k, *_ in TICKETS + CASES)})")
