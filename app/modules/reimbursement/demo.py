"""Reimbursement demo plug-in (ORDER 72): a handful of claims in every state the queues show — draft, awaiting
manager, Finance review, clarification, approved (ready to pay) and paid.  Created through the API by the demo
employees; the manager step is decided by the reporting manager (head) or the Super Admin where the manager has no
demo login; Finance steps by `payroll`.  Amounts are demo values."""
from __future__ import annotations

import datetime as dt

ORDER = 72
PDF = ("receipt.pdf", b"%PDF-1.4 demo receipt", "application/pdf")


def _d(days_ago: int) -> str:
    from app.core.utils import today_local
    return (today_local() - dt.timedelta(days=days_ago)).isoformat()


# key, login, category, amount, purpose, days ago, receipt, target state
CLAIMS = [
    ("rb_nurse_medical", "nurse", "medical", "1200", "Hepatitis B booster (occupational)", 12, True, "finance"),
    ("rb_nurse_mobile", "nurse", "mobile", "450", "On-call phone bill — October", 20, False, "clarification"),
    ("rb_nurse_internet", "nurse", "internet", "499", "Home internet for tele-ICU rounds", 25, False, "paid"),
    ("rb_doctor_books", "doctor", "books", "900", "Emergency medicine handbook", 15, True, "approved"),
    ("rb_tech_conf", "tech", "conference", "3500", "Clinical lab QA workshop registration", 9, True, "manager"),
    ("rb_staff_travel", "staff", "travel", "300", "Auto fare — night duty drop", 3, False, "draft"),
]


# Claim categories the web UI offers (src/modules/payroll/components/common.tsx CLAIM_CATEGORIES); the backend validates
# claims against active `expense_category` master values, so the demo adds the missing ones (TRAVEL exists from admin/demo.py).
CATEGORIES = [("MEDICAL", "Medical"), ("CONFERENCE", "Conference / CME"), ("BOOKS", "Books & journals"),
              ("MOBILE", "Mobile / on-call phone"), ("INTERNET", "Internet"), ("UNIFORM", "Uniform / PPE"),
              ("EDUCATION", "Education"), ("OTHER", "Other")]


async def seed_demo(ctx) -> None:
    pay, head = await ctx.login_as("payroll"), await ctx.login_as("head")
    have = {m["code"] for m in ctx.ok(await ctx.client.get("/admin/master/expense_category", params={"page_size": 200}))["items"]}
    for i, (code, label) in enumerate(CATEGORIES):
        if code not in have:
            ctx.ok(await ctx.client.post("/admin/master/expense_category", json={
                "code": code, "label": label, "attributes": {}, "sort_order": 100 + i * 10, "effective_from": "2026-04-01"}), 201)
    for key, login, cat, amount, purpose, ago, receipt, target in CLAIMS:
        h = await ctx.login_as(login)
        prev = await ctx.db.reimbursement_claims.find_one({"_id": ctx.ids[key], "deleted": {"$ne": True}}) if key in ctx.ids else None
        if prev and prev["status"] == "draft" and target != "draft":   # half-seeded earlier: discard and recreate
            ctx.ok(await ctx.client.delete(f"/reimbursements/{prev['_id']}", headers=h))
        elif prev:
            continue
        rid = ctx.ok(await ctx.client.post("/reimbursements/receipts", headers=h, files={"file": (f"{key}.pdf", PDF[1] + key.encode(), PDF[2])}), 201)["receipt_file_id"] if receipt else None
        c = ctx.ok(await ctx.client.post("/reimbursements", headers=h, json={
            "expense_date": _d(ago), "category": cat, "amount": amount, "purpose": purpose, "receipt_file_id": rid}), 201)
        await ctx.remember(key, c["id"], kind="reimbursement_claim")
        if target == "draft":
            continue
        c = ctx.ok(await ctx.client.post(f"/reimbursements/{c['id']}/submit", headers=h))
        if target == "manager":
            continue
        mgr = head if login == "nurse" else ctx.admin          # emp_008's manager is the ICU head; others' managers have no demo login
        ctx.ok(await ctx.client.post(f"/reimbursements/{c['id']}/approve", headers=mgr, json={"comment": "Business purpose confirmed"}))
        if target == "finance":
            continue
        if target == "clarification":
            ctx.ok(await ctx.client.post(f"/reimbursements/{c['id']}/clarify", headers=pay, json={
                "question": "Please attach the itemised bill showing the on-call numbers."}))
            continue
        ctx.ok(await ctx.client.post(f"/reimbursements/{c['id']}/approve", headers=pay, json={"comment": "Within policy"}))
        if target == "paid":
            ctx.ok(await ctx.client.post(f"/reimbursements/{c['id']}/mark-paid", headers=pay, json={
                "payment_reference": "NEFT-RB-26112001", "payment_date": _d(2)}))
    ctx.log(f"{len(CLAIMS)} reimbursement claims present")
