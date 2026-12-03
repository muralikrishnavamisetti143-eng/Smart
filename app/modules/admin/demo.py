"""Company Admin demo plug-in (ORDER 15): master data, policies, workflows, templates, custom fields, directors,
integrations, facility setup. Mirrors frontend/src/modules/admin/seed.ts where the backend supports it.
Idempotent: every item is looked up by its natural key first."""
from __future__ import annotations

import datetime as dt

ORDER = 15

MASTERS: dict[str, list[tuple[str, str, dict]]] = {
    "employment_type": [("PERM", "Permanent", {"probation_applicable": True}), ("CONT", "Contract", {"probation_applicable": True}),
                        ("VC", "Visiting consultant", {"probation_applicable": False}), ("LOC", "Locum", {"probation_applicable": False}),
                        ("INT", "Intern", {"probation_applicable": False})],
    "bank": [("HDFC", "HDFC Bank", {"ifsc_prefix": "HDFC", "bank_file_format": "HDFC-ENET"}),
             ("ICIC", "ICICI Bank", {"ifsc_prefix": "ICIC", "bank_file_format": "ICICI-CIB"}),
             ("SBIN", "State Bank of India", {"ifsc_prefix": "SBIN", "bank_file_format": "SBI-CMP"})],
    "leave_category": [("PAID", "Paid leave", {"paid": True}), ("UNPAID", "Unpaid leave", {"paid": False}),
                       ("STAT", "Statutory leave", {"paid": True})],
    "cost_center": [("CC-CLIN-ICU", "Clinical — ICU", {"gl_code": "5101"}), ("CC-CLIN-OT", "Clinical — Operation Theatre", {"gl_code": "5102"}),
                    ("CC-ADMIN", "Administration", {"gl_code": "6101"})],
    "location": [("CGH-A-G", "CGH Block A — Ground floor", {"facility_code": "CGH"}),
                 ("CGH-A-3", "CGH Block A — 3rd floor (ICU)", {"facility_code": "CGH"}),
                 ("NWC-MAIN", "Northside — Main building", {"facility_code": "NWC"})],
    "separation_reason": [("RES-BETTER", "Resignation — better opportunity", {"voluntary": True}),
                          ("RES-HIGHER", "Resignation — higher studies", {"voluntary": True}),
                          ("RET", "Retirement", {"voluntary": False}), ("CONT-END", "End of contract", {"voluntary": False})],
    "regularisation_reason": [("FORGOT", "Forgot to punch", {"requires_attachment": False}),
                              ("EMERG", "Emergency case — stayed back", {"requires_attachment": False}),
                              ("DEVICE", "Kiosk / device not working", {"requires_attachment": False})],
    "expense_category": [("TRAVEL", "Local travel", {"receipt_above": 200}), ("CME", "CME / conference fee", {"receipt_above": 0}),
                         ("MEAL", "Meals during extended duty", {"receipt_above": 500})],
    "complaint_category": [("WORKPLACE", "Workplace conduct", {"confidential_default": True}),
                           ("FACILITY", "Facilities & amenities", {"confidential_default": False})],
}

RM = {"type": "reporting_manager"}
WORKFLOWS = [  # key, name, applies_to, steps, publish (published ones mirror the modules' built-in default routes)
    ("leave.approval", "Leave approval", "leave_request", [
        {"order": 1, "name": "Reporting manager", "approver": RM},
        {"order": 2, "name": "Department head (long leave)", "approver": {"type": "department_head"},
         "condition": {"field": "days", "op": "gt", "value": 3}}], True),
    ("attendance.regularization", "Attendance regularisation", "regularization", [
        {"order": 1, "name": "Reporting manager", "approver": RM}], True),
    ("separation.approval", "Exit / separation", "separation", [
        {"order": 1, "name": "Reporting manager", "approver": RM},
        {"order": 2, "name": "HR confirmation", "approver": {"type": "hr"}}], True),
    # drafts: the modules keep their policy-driven default routes until HR publishes these
    ("reimbursement.approval", "Reimbursement approval", "reimbursement", [
        {"order": 1, "name": "Manager — business purpose", "approver": RM},
        {"order": 2, "name": "HR Manager (high value)", "approver": {"type": "role", "role_code": "hr_manager"},
         "condition": {"field": "amount", "op": "gt", "value": 10000}},
        {"order": 3, "name": "Finance verification", "approver": {"type": "role", "role_code": "payroll_officer"}}], False),
    ("travel.approval", "Travel request", "travel", [
        {"order": 1, "name": "Reporting manager", "approver": RM},
        {"order": 2, "name": "Finance (high cost)", "approver": {"type": "role", "role_code": "payroll_officer"},
         "condition": {"field": "estimated_cost", "op": "gt", "value": 25000}}], False),
]

TEMPLATES = [
    {"kind": "notification", "name": "Payslip ready — email", "event": "payslip.ready", "channel": "email",
     "subject": "Your payslip for {{payslip.month}} is ready",
     "body": "Dear {{employee.first_name}},\n\nYour payslip for {{payslip.month}} is available. Net pay: {{payslip.net_pay}}.\n\n"
             "View it here: {{payslip.link}}\n\nPayroll Team, {{org.name}}", "activate": True},
    {"kind": "notification", "name": "Leave decided — push", "event": "leave.decided", "channel": "push",
     "subject": "Leave {{approval.status}}",
     "body": "Your {{leave.type}} from {{leave.from}} to {{leave.to}} was {{approval.status}} by {{approval.approver}}.", "activate": True},
    {"kind": "notification", "name": "Leave submitted — in-app (to approver)", "event": "leave.submitted", "channel": "in_app",
     "subject": "Leave request awaiting approval",
     "body": "{{employee.name}} — {{leave.type}}, {{leave.days}} day(s) from {{leave.from}}. {{approval.link}}", "activate": True},
    {"kind": "notification", "name": "Credential expiring — email", "event": "credential.expiring", "channel": "email",
     "subject": "Action needed: {{credential.name}} expires on {{credential.expiry_date}}",
     "body": "Dear {{employee.name}},\n\nYour {{credential.name}} expires on {{credential.expiry_date}}. Please upload the renewed "
             "document.\n\nHR, {{org.name}}", "activate": True},
    {"kind": "notification", "name": "Approval escalated — WhatsApp", "event": "approval.escalated", "channel": "whatsapp",
     "subject": None, "body": "Reminder: a request from {{employee.name}} was escalated to you. Open: {{approval.link}}", "activate": False},
    {"kind": "document", "name": "Offer letter — clinical", "doc_type": "offer", "subject": "Offer of employment — {{offer.position}}",
     "body": "{{today}}\n\nDear {{candidate.name}},\n\nWe are pleased to offer you the position of {{offer.position}} at {{org.name}}, "
             "with an annual CTC of {{offer.ctc}}. Your expected date of joining is {{offer.joining_date}}; this offer is valid until "
             "{{offer.expiry_date}}.\n\nHuman Resources, {{org.name}}", "activate": True},
    {"kind": "document", "name": "Experience certificate", "doc_type": "experience", "subject": "To whom it may concern",
     "body": "This is to certify that {{employee.name}} ({{employee.code}}) worked with {{org.name}} as {{employee.designation}} "
             "from {{employee.date_of_joining}} to {{separation.last_working_day}}.\n\nHuman Resources", "activate": True},
    {"kind": "document", "name": "Relieving letter", "doc_type": "relieving", "subject": "Relieving letter",
     "body": "Dear {{employee.name}},\n\nYou are relieved from your duties as {{employee.designation}} at the close of business on "
             "{{separation.last_working_day}}.\n\n{{org.name}}", "activate": False},
]

CUSTOM_FIELDS = [
    {"entity_type": "employee", "field_key": "locker_number", "label": "Locker number", "data_type": "text", "section": "Facilities",
     "validation_rule": {"max_length": 10, "regex": "^[A-Z]-[0-9]{1,4}$"}, "help_text": "Format: block letter, dash, number (e.g. B-112).",
     "visibility_roles": ["hr_manager", "hr_executive", "department_head"], "editable_roles": ["hr_manager", "hr_executive"], "sort_order": 10},
    {"entity_type": "employee", "field_key": "scrub_size", "label": "Scrub / uniform size", "data_type": "select", "section": "Facilities",
     "options": [{"code": "S", "label": "Small"}, {"code": "M", "label": "Medium"}, {"code": "L", "label": "Large"}, {"code": "XL", "label": "Extra large"}],
     "sort_order": 20},
    {"entity_type": "employee", "field_key": "languages_spoken", "label": "Languages spoken", "data_type": "multiselect", "section": "Skills",
     "options": [{"code": "en", "label": "English"}, {"code": "kn", "label": "Kannada"}, {"code": "hi", "label": "Hindi"},
                 {"code": "ta", "label": "Tamil"}, {"code": "ml", "label": "Malayalam"}],
     "help_text": "Used for patient-language matching on rosters.", "editable_roles": ["hr_manager", "hr_executive"], "sort_order": 40},
    {"entity_type": "leave_request", "field_key": "covering_colleague", "label": "Covering colleague (name)", "data_type": "text",
     "validation_rule": {"max_length": 80}, "help_text": "Who will cover your duties?", "sort_order": 10},
    {"entity_type": "reimbursement", "field_key": "cme_hours", "label": "CME credit hours", "data_type": "number",
     "validation_rule": {"min": 0, "max": 50}, "help_text": "Only for CME / conference claims.", "sort_order": 10},
]

LEAD = ["hr_manager", "hr_executive", "payroll_officer", "department_head"]
_FV = {"mobile": ["super_admin"], "notes": ["super_admin"]}
DIRECTORS = [
    {"name": "Dr. Ramesh Chandra", "designation": "Chairman & Managing Director", "company": "City General Hospital Group", "department": "Board",
     "official_email": "cmd@cityhospital.example", "official_phone": "+91 80 4000 1001", "mobile": "+91 98450 10001",
     "office_location": "CGH Admin Block, 5th floor", "assistant_name": "Shobha K (+91 80 4000 1002)",
     "notes": "Prefers email; board meetings first Monday of the month.", "field_visibility": _FV, "sort_order": 10},
    {"name": "Dr. Vikram Menon", "designation": "Chief Medical Officer & Director — Clinical", "company": "City General Hospital Group",
     "department": "Medical Administration", "official_email": "cmo@cityhospital.example", "official_phone": "+91 80 4000 1010",
     "mobile": "+91 98450 10010", "office_location": "CGH Block B, 2nd floor", "assistant_name": "Nisha R (+91 80 4000 1011)",
     "field_visibility": _FV, "sort_order": 20},
    {"name": "Ms. Lalitha Narayan", "designation": "Director — Finance", "company": "City General Hospital Group", "department": "Finance",
     "official_email": "finance.director@cityhospital.example", "official_phone": "+91 80 4000 1020", "mobile": "+91 98450 10020",
     "office_location": "CGH Admin Block, 4th floor", "notes": "Approves payroll above ₹1 Cr.", "visibility": "restricted",
     "visible_roles": LEAD, "field_visibility": {**_FV, "official_phone": LEAD}, "sort_order": 30},
    {"name": "Dr. Kamala Prasad", "designation": "Director — Northside Women & Child Centre", "company": "Northside Women & Child Centre",
     "department": "Facility Administration", "official_email": "director.nwc@cityhospital.example", "official_phone": "+91 80 4100 2000",
     "mobile": "+91 98450 20000", "office_location": "NWC Main building, 3rd floor", "field_visibility": _FV, "sort_order": 40},
    {"name": "Mr. Arvind Sethi", "designation": "Independent Director", "company": "City General Hospital Group", "department": "Board",
     "official_email": "a.sethi@board.cityhospital.example", "mobile": "+91 99000 30000", "notes": "Contact via Company Secretary.",
     "visibility": "restricted", "visible_roles": [], "field_visibility": {**_FV, "official_email": LEAD}, "sort_order": 50},
]

INTEGRATIONS = [
    ("sms", "SMS gateway", "MSG91", {"sender_id": "CGHHRM", "route": "transactional"}),
    ("email", "Transactional email", "Amazon SES", {"from_address": "no-reply@cityhospital.example", "region": "ap-south-1"}),
    ("whatsapp", "WhatsApp Business", "Gupshup", {"business_number": "+91 80 4000 1234"}),
    ("push", "Mobile push", "Firebase Cloud Messaging", {"project_id": "cgh-hrms"}),
    ("bank", "Salary bank file (H2H)", "HDFC ENet", {"corporate_id": "CGH001", "file_format": "HDFC-ENET"}),
    ("accounting", "Accounting journal export", "Tally Prime", {"company": "CGH Group FY26-27", "voucher_type": "Journal"}),
]


async def seed_demo(ctx) -> None:
    c = ctx.client
    today = dt.date.today()

    # ---- master data
    n = 0
    for mtype, rows in MASTERS.items():
        have = {m["code"] for m in ctx.ok(await c.get(f"/admin/master/{mtype}", params={"page_size": 200}))["items"]}
        for i, (code, label, attrs) in enumerate(rows):
            if code not in have:
                ctx.ok(await c.post(f"/admin/master/{mtype}", json={"code": code, "label": label, "attributes": attrs,
                                                                   "sort_order": (i + 1) * 10, "effective_from": "2026-04-01"}), 201)
                n += 1
    ctx.log(f"master values +{n}")

    # ---- policies (group defaults in force + facility / grade overrides + one scheduled version)
    have_pol = {(p["key"], p["scope"], p.get("scope_ref")) for p in ctx.ok(await c.get("/admin/policies", params={"page_size": 200}))["items"]}
    fac_north = ctx.ids.get("fac_north")
    pols = [
        ("attendance.rules", "group", None, {"grace_minutes": 10, "half_day_minutes": 240, "full_day_minutes": 480}, "2026-04-01"),
        ("roster.fatigue", "group", None, {"min_rest_hours": 11, "max_consecutive_nights": 3, "max_weekly_hours": 60}, "2026-04-01"),
        ("employee.probation", "group", None, {"months": 6}, "2026-04-01"),
        ("employee.notice", "group", None, {"days": 30}, "2026-04-01"),
        ("leave.general", "group", None, {"count_holidays": False, "count_weekly_offs": False, "allow_backdated_days": 7}, "2026-04-01"),
        ("payroll.general", "group", None, {"proration": "calendar_days", "rounding": "nearest_rupee", "pay_day": 1}, "2026-04-01"),
    ]
    if fac_north:
        pols.append(("attendance.rules", "facility", fac_north, {"grace_minutes": 15}, "2026-06-01"))
    n = 0
    for key, scope, ref, value, eff in pols:
        if (key, scope, ref) in have_pol:
            continue
        ctx.ok(await c.post("/admin/policies", json={"key": key, "scope": scope, "scope_ref": ref, "value": value,
                                                     "effective_from": eff, "notes": "Demo baseline (placeholder pending HR confirmation)"}), 201)
        n += 1
    if ("attendance.rules", "group", None) not in have_pol:
        nxt = (today.replace(day=1) + dt.timedelta(days=40)).replace(day=1).isoformat()
        r = await c.post("/admin/policies", json={"key": "attendance.rules", "scope": "group", "value": {"grace_minutes": 12,
                         "half_day_minutes": 240, "full_day_minutes": 480}, "effective_from": nxt, "notes": "Scheduled: grace 12 min"})
        n += r.status_code == 201
    ctx.log(f"policies +{n}")

    # ---- workflows
    existing = {w["key"] for w in ctx.ok(await c.get("/admin/workflows"))}
    for key, name, applies_to, steps, publish in WORKFLOWS:
        if key in existing:
            continue
        d = ctx.ok(await c.post("/admin/workflows", json={"key": key, "name": name, "applies_to": applies_to, "steps": steps}), 201)
        if publish:
            ctx.ok(await c.post(f"/admin/workflows/{d['id']}/publish", json={"notes": "Initial version (mirrors module default)"}))
    ctx.log("workflows ok")

    # ---- templates
    have_tpl = {t["name"] for t in ctx.ok(await c.get("/admin/templates", params={"page_size": 200}))["items"]}
    for t in TEMPLATES:
        if t["name"] in have_tpl:
            continue
        body = {k: v for k, v in t.items() if k != "activate"}
        made = ctx.ok(await c.post("/admin/templates", json={**body, "locale": "en"}), 201)
        if t["activate"]:
            ctx.ok(await c.post(f"/admin/templates/{made['id']}/activate", json={"version": made["version"]}))
    ctx.log("templates ok")

    # ---- custom fields
    have_cf = {(f["entity_type"], f["field_key"]) for f in ctx.ok(await c.get("/admin/custom-fields", params={"include_inactive": True}))}
    for f in CUSTOM_FIELDS:
        if (f["entity_type"], f["field_key"]) not in have_cf:
            ctx.ok(await c.post("/admin/custom-fields", json=f), 201)

    # ---- directors contact book
    have_dir = {d["name"] for d in ctx.ok(await c.get("/director-contacts", params={"include_inactive": True, "page_size": 200}))["items"]}
    for d in DIRECTORS:
        if d["name"] not in have_dir:
            ctx.ok(await c.post("/director-contacts", json=d), 201)

    # ---- integrations (secrets are never seeded; status stays "unknown" until tested)
    have_int = {i["name"] for i in ctx.ok(await c.get("/admin/integrations"))}
    for typ, name, provider, cfg in INTEGRATIONS:
        if name not in have_int:
            ctx.ok(await c.post("/admin/integrations", json={"type": typ, "name": name, "provider": provider, "config": cfg,
                                                             "active": typ != "whatsapp"}), 201)

    # ---- facility setup (shift template / hours); calendars come from the leave plug-in when present
    for key, tpl, hours in (("fac_main", "Clinical 3-shift (M/E/N)", "24×7"), ("fac_north", "Clinical 3-shift (M/E/N)", "24×7"),
                            ("fac_clinic", "OPD day (09:00–17:00)", "Mon–Sat 08:00–20:00")):
        fid = ctx.ids.get(key)
        if not fid:
            continue
        cur = ctx.ok(await c.get(f"/admin/facilities/{fid}/setup"))
        if not cur.get("default_shift_template"):
            ctx.ok(await c.put(f"/admin/facilities/{fid}/setup", json={"calendar_ref": cur.get("calendar_ref"),
                                                                       "default_shift_template": tpl, "working_hours": hours,
                                                                       "version": cur["version"]}))
    ctx.log("custom fields, directors, integrations, facility setup ok")
