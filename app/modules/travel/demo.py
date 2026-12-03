"""Travel demo plug-in (ORDER 74): a placeholder per-diem rule and three trips — awaiting approval, expenses
submitted for settlement, and settled.  Created through the API; approvals by the reporting manager (head) or the
Super Admin where the manager has no demo login; settlement by `payroll`.  Rates are placeholders."""
from __future__ import annotations

import datetime as dt

ORDER = 74
PDF = b"%PDF-1.4 demo travel receipt "


def _d(days: int) -> str:
    from app.core.utils import today_local
    return (today_local() + dt.timedelta(days=days)).isoformat()


# key, login, purpose, destination, dep offset, return offset, mode, estimate, expenses, target
TRIPS = [
    ("tr_doctor_cme", "doctor", "Emergency medicine CME — invited faculty", "Mumbai", 9, 11, "flight", "38000", [], "submitted"),
    ("tr_nurse_training", "nurse", "ICU ventilator training (vendor)", "Chennai", -13, -12, "train", "6500",
     [("rail_fare", "1450", -13, True), ("per_diem", "3000", -12, False)], "claim_submitted"),
    ("tr_tech_audit", "tech", "NABL lab audit support", "Mysuru", -26, -25, "bus", "4000",
     [("bus_fare", "640", -26, True), ("lodging", "1800", -26, True)], "settled"),
]


async def seed_demo(ctx) -> None:
    pay, head = await ctx.login_as("payroll"), await ctx.login_as("head")
    if not await ctx.db.travel_allowance_rules.find_one({"name": "Domestic per diem (placeholder)"}):
        ctx.ok(await ctx.client.post("/travel-allowance/rules", headers=pay, json={
            "name": "Domestic per diem (placeholder)", "per_diem": "1500", "lodging_cap_per_night": "3000",
            "travel_type": "domestic", "effective_from": "2026-01-01"}), 201)
    for key, login, purpose, dest, dep, ret, mode, est, expenses, target in TRIPS:
        if key in ctx.ids and await ctx.db.travel_requests.find_one({"_id": ctx.ids[key]}):
            continue
        h = await ctx.login_as(login)
        tr = ctx.ok(await ctx.client.post("/travel-requests", headers=h, json={
            "purpose": purpose, "origin": "Bengaluru", "destination": dest, "mode": mode, "estimated_cost": est,
            "departure_at": f"{_d(dep)}T06:00:00+05:30", "return_at": f"{_d(ret)}T20:00:00+05:30"}), 201)
        await ctx.remember(key, tr["id"], kind="travel_request")
        if target == "submitted":
            continue
        ctx.ok(await ctx.client.post(f"/travel-requests/{tr['id']}/approve", headers=head if login == "nurse" else ctx.admin,
                                     json={"approve": True, "comment": "Approved — within department budget"}))
        for typ, amount, day, receipt in expenses:
            rid = None
            if receipt:
                rid = ctx.ok(await ctx.client.post(f"/travel-requests/{tr['id']}/receipts", headers=h,
                                                   files={"file": (f"{key}-{typ}.pdf", PDF + f"{key}{typ}".encode(), "application/pdf")}), 201)["receipt_file_id"]
            ctx.ok(await ctx.client.post(f"/travel-requests/{tr['id']}/expenses", headers=h, json={
                "expense_type": typ, "amount": amount, "expense_date": _d(day), "description": f"{typ.replace('_', ' ')} — {dest}",
                "receipt_file_id": rid}), 201)
        ctx.ok(await ctx.client.post(f"/travel-requests/{tr['id']}/submit-claim", headers=h))
        if target == "settled":
            ctx.ok(await ctx.client.post(f"/travel-requests/{tr['id']}/settle", headers=pay, json={
                "payment_reference": "NEFT-TR-26110901", "payment_date": _d(-20), "remarks": "Settled as claimed"}))
    ctx.log(f"{len(TRIPS)} travel requests present")
