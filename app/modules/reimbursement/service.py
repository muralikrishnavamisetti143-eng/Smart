"""Reimbursement claims (31.9) — domain helpers and the Payroll contract.

Collection `reimbursement_claims` (contract relied on by Payroll):
  employee_id, claim_no, category, claimed_amount (Decimal), approved_amount (Decimal | None),
  status: draft | submitted | approved | rejected | paid,
  payout_via: "payroll" | "direct", payroll_period ("YYYY-MM" | None), paid_at (UTC | None)
plus expense_date, currency, purpose, cost_center, receipt_file_id, payment_reference, payment_date, paid_by.

Payroll picks up `status == "approved" and payout_via == "payroll"` claims and, once the run is
locked/paid, calls `mark_paid_via_payroll(claim_ids, payroll_period, actor_id)`.
Events: reimbursement.submitted | reimbursement.approved | reimbursement.rejected | reimbursement.paid
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes, transaction
from app.core.utils import utcnow
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish

register_indexes("reimbursement_claims", [
    IndexModel([("claim_no", ASCENDING)], unique=True),
    IndexModel([("employee_id", ASCENDING), ("status", ASCENDING), ("created_at", DESCENDING)]),
    IndexModel([("employee_id", ASCENDING), ("expense_date", ASCENDING), ("claimed_amount", ASCENDING), ("category", ASCENDING)]),
    IndexModel([("status", ASCENDING), ("payout_via", ASCENDING), ("payroll_period", ASCENDING)]),
])

# Placeholders pending Finance confirmation (31.9 Confirm items) — override via /admin/policies.
policy.DEFAULTS.setdefault("reimbursement.general", {
    # used only when no active `expense_category` master values exist
    "categories": ["medical", "conveyance", "travel", "telephone", "mobile", "internet", "meals", "books_journals", "books",
                   "conference", "uniform", "education", "other"],
    "receipt_required_above": "500",
    "finance_approval_above": "0",   # amount above which Finance approves after the manager
    "max_backdated_days": 90,
    "currency": "INR",
    "payout_via": "direct",          # direct | payroll
    "block_duplicates": True,
})

STATUSES = ("draft", "submitted", "clarification", "approved", "rejected", "paid", "cancelled")


def plain(v: Any) -> Any:
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, list):
        return [plain(x) for x in v]
    return v


async def categories(cfg: dict) -> list[str]:
    vals = await db.master_values.find({"type": "expense_category", "active": True}, {"code": 1}).to_list(None)
    return [v["code"].lower() for v in vals] or list(cfg.get("categories", []))


async def find_duplicate(employee_id: str, expense_date: str, amount: Decimal, category: str,
                         exclude_id: str | None = None) -> dict | None:
    q: dict = {"employee_id": employee_id, "expense_date": expense_date, "claimed_amount": amount, "category": category,
               "status": {"$nin": ["rejected", "cancelled"]}, "deleted": {"$ne": True}}
    if exclude_id:
        q["_id"] = {"$ne": exclude_id}
    return await db.reimbursement_claims.find_one(q, {"claim_no": 1, "status": 1})


async def mark_paid_via_payroll(claim_ids: list[str], payroll_period: str, actor_id: str | None) -> int:
    """Called by Payroll when approved payroll-route claims have been paid in `payroll_period`."""
    n = 0
    async with transaction() as s:
        for cid in claim_ids:
            res = await db.reimbursement_claims.update_one(
                {"_id": cid, "status": "approved", "payout_via": "payroll"},
                {"$set": {"status": "paid", "payroll_period": payroll_period, "paid_at": utcnow(), "paid_by": actor_id,
                          "payment_reference": f"PAYROLL-{payroll_period}"}, "$inc": {"version": 1}}, session=s)
            if res.modified_count:
                n += 1
                await publish("reimbursement.paid", {"claim_id": cid, "payout_via": "payroll",
                                                     "payroll_period": payroll_period}, session=s)
    if n:
        await audit("reimbursement.paid_via_payroll", "reimbursement_claim", None, actor_id=actor_id,
                    meta={"claim_ids": claim_ids, "payroll_period": payroll_period, "count": n})
    return n
