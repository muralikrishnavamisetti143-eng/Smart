"""SaaS demo plug-in (ORDER 5): Super Admin login, three plans, the hospital as company `citycare` and a second,
deliberately restricted company `sunrise` (Starter plan) with its own admin and employees.

Logins (password = DEMO_PASSWORD): `superadmin`, `sunriseadmin`, `sunrisehr`, `sunrisestaff`.
"""
from __future__ import annotations

import datetime as dt

ORDER = 5

STARTER = ["attendance", "leave", "helpdesk", "engagement", "reports"]
PROFESSIONAL = [*STARTER, "devices", "roster", "payroll", "expenses", "separation"]
PLANS = [("Starter", "Small clinics: attendance and leave", "49.00", 25, STARTER),
         ("Professional", "Hospitals: rosters, payroll and claims", "99.00", 100, PROFESSIONAL),
         ("Enterprise", "Every module for hospital groups", "149.00", 500, None)]


async def seed_demo(ctx) -> None:
    from app.core.database import db, platform_db
    from app.core.saas_modules import ALL_MODULES
    from app.core.security import hash_password
    from app.core.tenancy import company_by_code, default_company
    from app.core.tenant_context import use_company
    from app.core.config import settings
    from app.core.utils import today_local

    pdb = platform_db()
    await pdb.users.update_one({"email": settings.SEED_PLATFORM_EMAIL}, {"$set": {
        "username": "superadmin", "password_hash": hash_password(ctx.password), "must_change_password": False, "failed_logins": 0, "locked_until": None}})
    login = ctx.ok(await ctx.client.post("/auth/login", json={"email": "superadmin", "password": ctx.password}, headers={"Authorization": ""}))
    sa = {"Authorization": f"Bearer {login['access_token']}"}

    plans = {p["name"]: p for p in ctx.ok(await ctx.client.get("/platform/plans", headers=sa))}
    for name, desc, price, seats, modules in PLANS:
        if name not in plans:
            plans[name] = ctx.ok(await ctx.client.post("/platform/plans", headers=sa, json={
                "name": name, "description": desc, "price_per_employee": price, "billing_cycle": "monthly", "employee_limit": seats,
                "modules": modules or ALL_MODULES}))

    # The existing hospital becomes the first company.
    main = await default_company()
    if main["code"] == "main":
        ends = today_local() + dt.timedelta(days=180)
        await pdb.companies.update_one({"_id": main["_id"]}, {"$set": {
            "code": "citycare", "name": "City Care Hospitals", "admin_email": settings.SEED_ADMIN_EMAIL.lower(),
            "contact": {"name": "Sanjay Gupta", "email": settings.SEED_ADMIN_EMAIL.lower(), "phone": None},
            "subscription": {"plan_id": plans["Enterprise"]["id"], "plan_name": "Enterprise", "billing_cycle": "monthly", "price_per_employee": "149.00",
                             "employee_limit": 100, "status": "active", "starts_on": today_local().isoformat(), "ends_on": ends.isoformat()}}})
        await db.groups.update_one({}, {"$set": {"name": "City Care Hospitals"}})

    if not await company_by_code("sunrise"):
        ctx.ok(await ctx.client.post("/platform/companies", headers=sa, json={
            "name": "Sunrise Clinic", "code": "sunrise", "admin_name": "Nisha Rao", "admin_email": "admin@sunrise.example", "contact_phone": "+91 80 4000 2200",
            "address": {"line1": "12 Lake Road", "city": "Mysuru", "state": "Karnataka", "postal_code": "570001"},
            "plan_id": plans["Starter"]["id"], "employee_limit": 10}), 201)
    company = await company_by_code("sunrise")
    if company["contact"].get("demo_ready"):
        return ctx.log("companies: City Care Hospitals, Sunrise Clinic")
    await pdb.companies.update_one({"_id": company["_id"]}, {"$set": {"branding.color": "#0f766e"}})

    async def set_login(email: str, username: str) -> None:
        with use_company(company):
            await db.users.update_one({"email": email}, {"$set": {"username": username, "password_hash": hash_password(ctx.password), "must_change_password": False}})

    async def headers(username: str) -> dict:
        t = ctx.ok(await ctx.client.post("/auth/login", json={"email": username, "password": ctx.password}, headers={"Authorization": ""}))
        return {"Authorization": f"Bearer {t['access_token']}"}

    await set_login("admin@sunrise.example", "sunriseadmin")
    ca = await headers("sunriseadmin")
    fac = ctx.ok(await ctx.client.get("/org/facilities", headers=ca))[0]["id"]
    by_code = {}
    for what in ("departments", "designations", "grades"):
        by_code[what] = {x["code"]: x["id"] for x in ctx.ok(await ctx.client.get(f"/org/{what}", headers=ca, params={"page_size": 200}))["items"]}
    manager = None
    for first, last, gender, dep, des, grade, username in (
            ("Anil", "Verma", "male", "HR", "HRMGR", "G3", "sunrisehr"), ("Kiran", "Das", "female", "ADMIN", "EXE", "G1", "sunrisestaff"),
            ("Ramesh", "Naik", "male", "HK", "ATT", "G1", "sunriseramesh")):
        email = f"{first}.{last}@sunrise.example".lower()
        emp = ctx.ok(await ctx.client.post("/employees", headers=ca, json={
            "identity": {"first_name": first, "last_name": last, "dob": "1990-05-14", "gender": gender},
            "contact": {"personal_phone": "9845012345", "official_email": email, "emergency": [{"name": "Family", "phone": "9845054321"}]},
            "employment": {"facility_id": fac, "department_id": by_code["departments"][dep], "designation_id": by_code["designations"][des],
                           "grade_id": by_code["grades"][grade], "type": "permanent", "doj": today_local().replace(day=1).isoformat(), "manager_id": manager}}), 201)
        ctx.ok(await ctx.client.post(f"/employees/{emp['id']}/activate", headers=ca))
        manager = manager or emp["id"]
        await set_login(email, username)
    # A visible example of company rules: employees here cannot open Reports or submit complaints.
    rules = ctx.ok(await ctx.client.get("/company/access-rules", headers=ca))["rules"]
    ctx.ok(await ctx.client.put("/company/access-rules", headers=ca, json=rules | {
        "role_blocks": {"employee": ["reports"]}, "employee_restrictions": ["case.submit"]}))
    await pdb.companies.update_one({"_id": company["_id"]}, {"$set": {"contact.demo_ready": True}})
    ctx.log("companies: City Care Hospitals, Sunrise Clinic (logins superadmin, sunriseadmin, sunrisehr, sunrisestaff)")
