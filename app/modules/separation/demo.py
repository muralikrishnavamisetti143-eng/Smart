"""Separation demo plug-in: emp_022 (already on notice in Core HR) approved and in clearance; emp_023's
resignation waiting for the reporting manager (the `head` demo login). All through the real API."""
from __future__ import annotations

import datetime as dt

ORDER = 85


async def seed_demo(ctx) -> None:
    hr = await ctx.login_as("hr")
    hre = await ctx.login_as("hrexec")
    pay = await ctx.login_as("payroll")

    if "sep_1" not in ctx.ids:
        emp = await ctx.db.employees.find_one({"_id": ctx.id("emp_022")}, {"separation": 1, "lifecycle_state": 1})
        lwd = ((emp or {}).get("separation") or {}).get("last_working_day") or "2027-01-15"
        resigned = ((emp or {}).get("separation") or {}).get("effective_date") or "2026-11-16"
        sep = ctx.ok(await ctx.client.post("/separations", headers=hr, json={
            "employee_id": ctx.id("emp_022"), "separation_type": "resignation", "reason_category": "relocation",
            "reason": "Relocating to Kochi to be closer to family. Thank you for the support over the years.",
            "resignation_date": resigned, "proposed_lwd": lwd}), 201)
        sid = sep["id"]
        # step 1 (reporting manager emp_005 has no demo login) and step 2 (HR — but `hr` raised it, and nobody approves
        # their own request) are decided by the Super Admin, who may decide any step
        ctx.ok(await ctx.client.post(f"/separations/{sid}/approve", json={
            "approve": True, "comment": "Supported. Handover plan agreed with charge nurse."}))
        ctx.ok(await ctx.client.post(f"/separations/{sid}/approve", json={
            "approve": True, "confirmed_lwd": lwd, "comment": "LWD confirmed per 60-day notice."}))
        detail = ctx.ok(await ctx.client.get(f"/separations/{sid}", headers=hr))
        tasks = {t["department"]: t for t in detail["clearance_tasks"]}
        if "Admin" in tasks:
            ctx.ok(await ctx.client.patch(f"/clearance-tasks/{tasks['Admin']['id']}", headers=hre, json={
                "status": "completed", "remarks": "Locker key returned; ID card on LWD."}))
        if "Finance" in tasks:
            ctx.ok(await ctx.client.patch(f"/clearance-tasks/{tasks['Finance']['id']}", headers=pay, json={
                "status": "in_progress", "remarks": "Advance of ₹15,000 — ₹5,000 outstanding."}))
        r = await ctx.client.post(f"/separations/{sid}/clearance-tasks", headers=hr, json={
            "department": "Department", "title": "Patient-care handover and ward asset checklist",
            "owner_employee_id": ctx.id("emp_005"), "due_date": (dt.date.fromisoformat(lwd) - dt.timedelta(days=2)).isoformat()})
        if r.status_code != 201:
            ctx.log(f"department clearance task skipped: {r.text[:120]}")
        ctx.ok(await ctx.client.put(f"/separations/{sid}/exit-record", headers=hr, json={"handover_status": "in_progress"}))
        await ctx.remember("sep_1", sid, kind="separation")

    if "sep_2" not in ctx.ids:
        emp = await ctx.db.employees.find_one({"_id": ctx.id("emp_023")}, {"lifecycle_state": 1})
        if (emp or {}).get("lifecycle_state") in ("probation", "confirmed"):
            today = dt.date.today()
            sep = ctx.ok(await ctx.client.post("/separations", headers=hr, json={
                "employee_id": ctx.id("emp_023"), "separation_type": "resignation", "reason_category": "higher_studies",
                "reason": "I have secured admission for an MSc Nursing programme starting in January.",
                "resignation_date": (today - dt.timedelta(days=1)).isoformat(),
                "proposed_lwd": (today + dt.timedelta(days=40)).isoformat()}), 201)
            await ctx.remember("sep_2", sep["id"], kind="separation")
        else:
            ctx.log("emp_023 is not probation/confirmed — pending resignation not created")
    ctx.log("separations ready")
