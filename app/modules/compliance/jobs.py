"""Module 12 background jobs: expiry/renewal engine + compliance evaluation, e-sign & ISO reminders.

All jobs are idempotent: alerts are keyed in `compliance_alerts` (one per item x lead time) and use the
same notification dedupe keys as Core HR's scanner (`credential-exp-{id}-{lead}`), so the two scanners never
double-notify; `credential.expiring` is published only if nobody (incl. Core HR) published it for that lead.
"""
from __future__ import annotations

import datetime as dt

from pymongo.errors import DuplicateKeyError

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import parse_date, today_local, utcnow
from app.modules.compliance import engine
from app.shared import policy
from app.shared.events import publish
from app.shared.notifications import notify


async def _alert_once(key: str, payload: dict) -> bool:
    try:
        await db.compliance_alerts.insert_one({"_id": key, **payload, "at": utcnow()})
        return True
    except DuplicateKeyError:
        return False


async def run_expiry_engine(today: dt.date | None = None) -> dict:
    today = today or today_local()
    leads = sorted(int(x) for x in (await policy.value("compliance.expiry_lead_days")).get("days", [90, 60, 30, 7]))
    esc = await policy.value("compliance.escalation")
    esc_days = int(esc.get("escalate_within_days", 7))
    horizon = (today + dt.timedelta(days=max(leads))).isoformat()
    stats = {"alerts": 0, "escalations": 0}
    for coll, kind in ((db.employee_credentials, "credential"), (db.employee_documents, "document")):
        async for item in coll.find({"expiry_date": {"$ne": None, "$gte": today.isoformat(), "$lte": horizon},
                                     "superseded": {"$ne": True}, "deleted": {"$ne": True}, "purged": {"$ne": True}}):
            days_left = (parse_date(item["expiry_date"]) - today).days
            lead = next(ld for ld in leads if days_left <= ld)
            emp = await db.employees.find_one({"_id": item["employee_id"]})
            if not emp:
                continue
            label = item.get("name") or item.get("document_label") or item.get("document_type")
            emp_ids, officers = await engine.recipients(emp)
            if await _alert_once(f"{kind}.expiring:{item['_id']}:{lead}", {"employee_id": emp["_id"], "lead": lead}):
                stats["alerts"] += await notify(
                    f"{kind}.expiring", employee_ids=emp_ids, user_ids=officers, channels=("in_app", "email", "push"),
                    title=f"{label} expires in {days_left} days", body=f"Expiry date: {item['expiry_date']}. Please renew.",
                    data={"employee_id": emp["_id"], "item_id": item["_id"], "days_left": days_left},
                    dedupe_key=f"{kind}-exp-{item['_id']}-{lead}")
                already = await db.outbox.find_one({"event": f"{kind}.expiring", "payload.item_id": item["_id"],
                                                    "payload.lead_days": lead})
                if not already:
                    await publish(f"{kind}.expiring", {"employee_id": emp["_id"], "item_id": item["_id"],
                                                       "expiry_date": item["expiry_date"], "lead_days": lead, "source": "compliance"})
            # escalation: close to expiry and no renewal submitted -> manager's head + compliance officers
            if days_left <= esc_days and kind == "credential" and not await coll.find_one({"renews": item["_id"]}):
                head = await engine._department_head(emp.get("employment", {}).get("department_id"))
                if await _alert_once(f"{kind}.escalation:{item['_id']}:{lead}", {"employee_id": emp["_id"]}):
                    stats["escalations"] += await notify(
                        f"{kind}.expiry_escalated", employee_ids=[x for x in [head] if x] + emp_ids[1:], user_ids=officers,
                        channels=("in_app", "email"), title=f"Escalation: {label} expires in {days_left} days, no renewal submitted",
                        body=f"Employee {emp.get('employee_code')}; expiry {item['expiry_date']}",
                        data={"employee_id": emp["_id"], "item_id": item["_id"]}, dedupe_key=f"{kind}-esc-{item['_id']}-{lead}")
    return stats


@job("compliance.expiry_engine", cron="45 1 * * *")
async def expiry_engine() -> dict:
    """Runs after Core HR's 01:15 scan (which marks statuses expired), then re-derives every employee's status."""
    stats = await run_expiry_engine()
    stats["evaluation"] = await engine.evaluate_population()
    return stats


async def run_reminders(today: dt.date | None = None) -> dict:
    today = today or today_local()
    t = today.isoformat()
    cfg = await policy.value("compliance.reminders")
    stats = {"acks": 0, "signatures_expired": 0, "certificates": 0, "reviews": 0, "findings": 0}
    soon = (today + dt.timedelta(days=int(cfg.get("ack_reminder_days_before_due", 3)))).isoformat()
    # outstanding acknowledgements: one reminder per person per day once within the reminder window
    async for ack in db.acknowledgements.find({"status": "pending", "due_date": {"$lte": soon}}):
        stats["acks"] += await notify("acknowledgement.reminder", employee_ids=[ack["employee_id"]], channels=("in_app", "push"),
                                      title=("Overdue: " if ack["due_date"] < t else "") + "Acknowledgement pending",
                                      body=f"Due {ack['due_date']}", data={"acknowledgement_id": ack["_id"]},
                                      dedupe_key=f"ack-rem-{ack['_id']}-{t}")
    # signature deadlines
    res = await db.signature_requests.update_many({"state": {"$in": ["sent", "viewed"]}, "deadline": {"$ne": None, "$lt": t}},
                                                  {"$set": {"state": "expired", "expired_at": utcnow()}})
    stats["signatures_expired"] = res.modified_count
    # ISO certificates at lead times
    leads = sorted(int(x) for x in (await policy.value("compliance.expiry_lead_days")).get("days", [90, 60, 30, 7]))
    horizon = (today + dt.timedelta(days=max(leads))).isoformat()
    async for c in db.compliance_certificates.find({"superseded": {"$ne": True}, "expiry_date": {"$ne": None, "$lte": horizon}}):
        left = (parse_date(c["expiry_date"]) - today).days
        lead = "expired" if left < 0 else next(ld for ld in leads if left <= ld)
        if await _alert_once(f"certificate:{c['_id']}:{lead}", {}):
            stats["certificates"] += await notify("compliance.certificate.expiring", user_ids=[c["owner_user_id"]],
                                                  channels=("in_app", "email"),
                                                  title=f"Certificate {c['certificate_no']} ({c['issuer']}) " +
                                                        ("has expired" if left < 0 else f"expires in {left} days"),
                                                  data={"certificate_id": c["_id"]}, dedupe_key=f"cert-{c['_id']}-{lead}")
    # control reviews due (7 days ahead) or overdue
    async for it in db.compliance_items.find({"status": {"$ne": "retired"},
                                              "next_review_date": {"$lte": (today + dt.timedelta(days=7)).isoformat()}}):
        tag = "overdue" if it["next_review_date"] < t else "due"
        stats["reviews"] += await notify("compliance.review.due", user_ids=[it["owner_user_id"]], channels=("in_app", "email"),
                                         title=f"Review {tag}: {it['title']}", body=f"Review date {it['next_review_date']}",
                                         data={"item_id": it["_id"]}, dedupe_key=f"review-{it['_id']}-{it['next_review_date']}-{tag}")
    # findings approaching / past due
    for d in cfg.get("finding_reminder_days", [7, 1]):
        target = (today + dt.timedelta(days=int(d))).isoformat()
        async for f in db.compliance_findings.find({"status": {"$ne": "closed"}, "due_date": target}):
            stats["findings"] += await notify("compliance.finding.due", user_ids=[f["owner_user_id"]], channels=("in_app", "email"),
                                              title=f"Finding due in {d} day(s): {f['title']}", data={"finding_id": f["_id"]},
                                              dedupe_key=f"finding-{f['_id']}-due-{d}")
    async for f in db.compliance_findings.find({"status": {"$ne": "closed"}, "due_date": {"$lt": t}}):
        stats["findings"] += await notify("compliance.finding.overdue", user_ids=[f["owner_user_id"]], channels=("in_app", "email"),
                                          title=f"Finding overdue: {f['title']}", data={"finding_id": f["_id"]},
                                          dedupe_key=f"finding-{f['_id']}-overdue-{t}")
    return stats


@job("compliance.reminders", cron="0 8 * * *")
async def reminders() -> dict:
    return await run_reminders()
