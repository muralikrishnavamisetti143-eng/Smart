"""Demo data for Reports & Analytics: saved ad-hoc reports (one shared), a distribution list, schedules (one run so
'My reports' has outputs) and an export. Everything goes through the real /reporting API; idempotent via ctx.ids."""
from __future__ import annotations

ORDER = 95  # after every data-producing module, so runs/exports have rows


async def _as(ctx, username: str, fallback: str = "admin") -> dict:
    """Headers of a demo user, or the fallback (Super Admin) when that user is missing."""
    try:
        return await ctx.login_as(username)
    except Exception:  # noqa: BLE001
        return ctx.admin if fallback == "admin" else await ctx.login_as(fallback)


async def _email(ctx, username: str) -> str | None:
    u = await ctx.db.users.find_one({"username": username}, {"email": 1})
    return (u or {}).get("email")


async def seed_demo(ctx) -> None:
    hr = await _as(ctx, "hr")
    head_emp = await ctx.db.users.find_one({"username": "head"}, {"employee_id": 1})

    # ---- saved ad-hoc reports (HR author; private until shared) ----------------------------------------------
    adhoc = [
        ("rpt_adhoc_ot_by_dept", "Overtime & lateness by department",
         "Approved overtime hours and late arrivals per department",
         {"dataset": "attendance", "dimensions": ["department_id"], "measures": ["ot_hours", "late_count", "absent_days"],
          "sort": ["-ot_hours"]}, True),
        ("rpt_adhoc_headcount_type", "Headcount by employment type",
         "Active headcount split by department and employment type",
         {"dataset": "workforce", "dimensions": ["department_id", "employment_type"], "measures": ["headcount"],
          "filters": [{"field": "lifecycle_state", "op": "in", "value": ["probation", "confirmed", "on_notice"]}]}, False),
    ]
    for key, name, desc, spec, share in adhoc:
        if key in ctx.ids:
            continue
        h = hr
        r = await ctx.client.post("/reporting/reports/adhoc", headers=h, json={"name": name, "description": desc, "spec": spec})
        if r.status_code == 403:  # HR role without report.build in this deployment -> author as admin
            h = ctx.admin
            r = await ctx.client.post("/reporting/reports/adhoc", headers=h, json={"name": name, "description": desc, "spec": spec})
        saved = ctx.ok(r, 201)
        await ctx.remember(key, saved["id"], kind="report_definition", code=saved["code"])
        if share and head_emp and head_emp.get("employee_id"):
            ctx.ok(await ctx.client.post(f"/reporting/reports/{saved['id']}/share", headers=h,
                                         json={"employee_ids": [head_emp["employee_id"]]}))
        ctx.log(f"ad-hoc report: {name}")

    # ---- distribution list (reporting admin) -------------------------------------------------------------------
    emails = [e for e in [await _email(ctx, "hr"), await _email(ctx, "head"), await _email(ctx, "payroll")] if e]
    if "rpt_dl_leadership" not in ctx.ids and emails:
        dl = ctx.ok(await ctx.client.post("/reporting/distribution-lists",
                                          json={"name": "HR & department leads", "member_emails": emails}), 201)
        await ctx.remember("rpt_dl_leadership", dl["id"], kind="distribution_list")
        ctx.log("distribution list: HR & department leads")

    # ---- schedules (owner = Super Admin) ----------------------------------------------------------------------
    hr_email = await _email(ctx, "hr")
    schedules = [
        ("rpt_sch_headcount", {"report_key": "workforce.headcount", "name": "Monthly headcount pack", "cadence": "cron",
                               "cron": "0 8 1 * *", "formats": ["pdf", "xlsx"],
                               "distribution_list_id": ctx.ids.get("rpt_dl_leadership")}, True),
        ("rpt_sch_credentials", {"report_key": "compliance.credential_expiry", "name": "Weekly credential expiry watch",
                                 "cadence": "cron", "cron": "30 7 * * 1", "formats": ["xlsx"],
                                 "recipient_emails": [hr_email] if hr_email else [], "params": {"within_days": 90}}, True),
        ("rpt_sch_absenteeism", {"report_key": "attendance.absenteeism", "name": "Absenteeism by department (burst)",
                                 "cadence": "period-end", "formats": ["pdf"], "burst_by": "department",
                                 "params": {"period": "previous"}}, False),
    ]
    for key, raw_body, run_now in schedules:
        if key in ctx.ids:
            continue
        body = {k: v for k, v in raw_body.items() if v not in (None, [])}
        if not (body.get("distribution_list_id") or body.get("recipient_emails") or body.get("burst_by")):
            continue
        sch = ctx.ok(await ctx.client.post("/reporting/schedules", json=body), 201)
        await ctx.remember(key, sch["id"], kind="scheduled_report")
        if run_now:
            ctx.ok(await ctx.client.post(f"/reporting/schedules/{sch['id']}/run"))
        ctx.log(f"schedule: {body['name']}" + (" (run once)" if run_now else ""))

    # ---- an export by HR so 'My reports' shows a manual output ---------------------------------------------------
    if "rpt_export_headcount" not in ctx.ids:
        r = await ctx.client.post("/reporting/reports/workforce.headcount/export", headers=hr,
                                  json={"params": {}, "format": "xlsx"})
        if r.status_code == 201:
            await ctx.remember("rpt_export_headcount", r.json()["output_id"], kind="report_output")
            ctx.log("export: headcount (xlsx) for HR")
