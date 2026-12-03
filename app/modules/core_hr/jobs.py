"""Core HR background jobs: expiry scanner, scheduled lifecycle applier, probation-due detection."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import today_local, utcnow
from app.modules.core_hr.documents import credential_status
from app.modules.core_hr.service import apply_due_scheduled_changes, full_name
from app.shared import policy
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role


async def _recipients(employee_id: str) -> tuple[list[str], list[str]]:
    emp = await db.employees.find_one({"_id": employee_id}, {"employment.manager_id": 1, "employment.facility_id": 1})
    emp_ids = [employee_id] + ([emp["employment"]["manager_id"]] if emp and emp["employment"].get("manager_id") else [])
    hr_users = await users_with_role("hr_manager", (emp or {}).get("employment", {}).get("facility_id"))
    return emp_ids, hr_users


@job("core_hr.expiry_scan", cron="15 1 * * *")
async def expiry_scan() -> dict:
    """Reminders at lead times (one per recipient per lead time) and Expired marking on the due date."""
    leads = (await policy.value("document.expiry_lead_days")).get("days", [90, 60, 30])
    today = today_local()
    stats = {"reminders": 0, "expired": 0}
    horizon = (today + dt.timedelta(days=max(leads))).isoformat()
    for coll, kind in ((db.employee_credentials, "credential"), (db.employee_documents, "document")):
        cursor = coll.find({"expiry_date": {"$ne": None, "$lte": horizon}, "superseded": {"$ne": True}, "deleted": {"$ne": True}})
        async for item in cursor:
            exp = dt.date.fromisoformat(item["expiry_date"])
            days_left = (exp - today).days
            label = item.get("name") or item.get("document_label") or item.get("document_type")
            emp_ids, hr = await _recipients(item["employee_id"])
            if days_left < 0:
                if kind == "credential":
                    new_status = credential_status(item)
                    if item.get("status") != new_status:
                        await coll.update_one({"_id": item["_id"]}, {"$set": {"status": new_status, "expired_at": utcnow()}})
                        await publish("credential.expired", {"employee_id": item["employee_id"], "credential_id": item["_id"],
                                                             "blocking": item.get("blocking", False), "mandatory": item.get("mandatory", False)})
                        stats["expired"] += 1
                elif item.get("verification_status") != "expired":
                    await coll.update_one({"_id": item["_id"]}, {"$set": {"verification_status": "expired"}})
                    stats["expired"] += 1
                continue
            for lead in sorted(leads):
                if days_left <= lead:
                    sent = await notify(f"{kind}.expiring", employee_ids=emp_ids, user_ids=hr, channels=("in_app", "email", "push"),
                                        title=f"{label} expires in {days_left} days", body=f"Expiry date: {item['expiry_date']}",
                                        data={"employee_id": item["employee_id"], "item_id": item["_id"], "days_left": days_left},
                                        dedupe_key=f"{kind}-exp-{item['_id']}-{lead}")
                    if sent:
                        await publish(f"{kind}.expiring", {"employee_id": item["employee_id"], "item_id": item["_id"],
                                                           "expiry_date": item["expiry_date"], "lead_days": lead})
                        stats["reminders"] += sent
                    if kind == "credential" and item.get("status") != credential_status(item):
                        await coll.update_one({"_id": item["_id"]}, {"$set": {"status": credential_status(item)}})
                    break
    return stats


@job("core_hr.scheduled_changes", cron="5 0 * * *")
async def scheduled_changes() -> int:
    return await apply_due_scheduled_changes()


@job("core_hr.probation_due", cron="30 1 * * *")
async def probation_due() -> int:
    """Prompt HR + manager 30 days before probation ends; flag overdue confirmations."""
    today = today_local()
    soon = (today + dt.timedelta(days=30)).isoformat()
    n = 0
    async for emp in db.employees.find({"lifecycle_state": "probation", "employment.probation_end": {"$lte": soon}}):
        end = emp["employment"]["probation_end"]
        overdue = end < today.isoformat()
        emp_ids, hr = await _recipients(emp["_id"])
        n += await notify("probation.due", employee_ids=emp_ids[1:], user_ids=hr, channels=("in_app", "email"),
                          title=("Overdue: " if overdue else "") + f"Probation confirmation for {full_name(emp)}",
                          body=f"Probation ends {end}", data={"employee_id": emp["_id"], "probation_end": end},
                          dedupe_key=f"probation-{emp['_id']}-{end}-{'overdue' if overdue else 'due'}")
        if not overdue:
            await publish("probation.due", {"employee_id": emp["_id"], "probation_end": end})
    return n
