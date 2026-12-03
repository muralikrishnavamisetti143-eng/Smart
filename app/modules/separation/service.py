"""Employee separation (31.1) — exit workflow, clearance, completion and access revocation.

Core HR stays the source of truth for the employee's lifecycle state:
  * initiation of a resignation applies Core HR `resign` (-> on_notice)
  * rejection / withdrawal applies `withdraw_resignation`
  * completion applies `exit_complete` (or `terminate` for HR terminations)
Nothing is hard-deleted; the employee record and its history remain available to permitted users.
"""
from __future__ import annotations

import datetime as dt

from pymongo import ASCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.utils import new_id, org_tz, parse_date, utcnow
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

register_indexes("separations", [
    IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)]),
    IndexModel([("status", ASCENDING), ("access_revoke_at", ASCENDING)]),
])
register_indexes("separation_clearance_tasks", [
    IndexModel([("separation_id", ASCENDING)]),
    IndexModel([("owner_user_ids", ASCENDING), ("status", ASCENDING)]),
])

# Placeholders pending HR confirmation (31.1 Confirm items).
policy.DEFAULTS.setdefault("separation.general", {
    "self_initiated_types": ["resignation"],
    # when application access is revoked: "lwd_end" (00:00 org time after the confirmed LWD),
    # "on_approval" (immediately when approved) or "on_completion" (when HR completes)
    "access_revocation": "lwd_end",
    "clearance": [
        {"department": "IT", "title": "Return devices, revoke system accounts", "owner_role": "system_admin", "due_days": 0},
        {"department": "Finance", "title": "Settle advances, loans and dues", "owner_role": "payroll_officer", "due_days": 0},
        {"department": "Admin", "title": "Return ID card, keys, uniforms and assets", "owner_role": "hr_executive", "due_days": 0},
    ],
})

OPEN_STATES = ("submitted", "approved")
SEPARATION_TYPES = ("resignation", "termination", "retirement", "contract_end", "mutual", "absconding", "death")
# types that put the employee on notice at initiation (Core HR `resign`); termination is applied on completion
NOTICE_TYPES = ("resignation", "retirement", "contract_end", "mutual")


def revoke_time(policy_mode: str, confirmed_lwd: str) -> dt.datetime | None:
    if policy_mode == "lwd_end":
        local_midnight = dt.datetime.combine(parse_date(confirmed_lwd) + dt.timedelta(days=1), dt.time(0, 0), tzinfo=org_tz())
        return local_midnight.astimezone(dt.timezone.utc)
    if policy_mode == "on_approval":
        return utcnow()
    return None  # on_completion


async def revoke_access(sep: dict, actor_id: str | None, reason: str) -> bool:
    """Deactivate the employee's login and revoke every session. Idempotent."""
    from app.modules.auth.service import revoke_all_sessions

    if sep.get("access_revoked_at"):
        return False
    user = await db.users.find_one({"employee_id": sep["employee_id"]})
    if user:
        if user.get("status") != "inactive":
            await db.users.update_one({"_id": user["_id"]}, {"$set": {"status": "inactive", "deactivated_reason": reason,
                                                                      "deactivated_at": utcnow(), "updated_by": actor_id},
                                                             "$inc": {"version": 1}})
        await revoke_all_sessions(user["_id"], actor_id=actor_id)
    await db.separations.update_one({"_id": sep["_id"]}, {"$set": {"access_revoked_at": utcnow(), "access_revoked_by": actor_id}})
    await audit("separation.access_revoked", "separation", sep["_id"], actor_id=actor_id,
                after={"employee_id": sep["employee_id"], "user_id": (user or {}).get("_id"), "reason": reason})
    await publish("separation.access_revoked", {"separation_id": sep["_id"], "employee_id": sep["employee_id"],
                                                "user_id": (user or {}).get("_id")})
    return True


async def revoke_due_access() -> int:
    """Job: revoke access for approved/completed separations whose approved revocation time has passed."""
    n = 0
    async for sep in db.separations.find({"status": {"$in": ["approved", "completed"]}, "access_revoked_at": None,
                                          "access_revoke_at": {"$ne": None, "$lte": utcnow()}}):
        if await revoke_access(sep, None, "scheduled revocation at approved time"):
            n += 1
    return n


async def create_default_clearance(sep: dict, actor_id: str | None) -> list[dict]:
    cfg = await policy.value("separation.general", facility_id=sep.get("facility_id"))
    lwd = parse_date(sep["confirmed_lwd"])
    tasks = []
    for item in cfg.get("clearance", []):
        tasks.append(await add_clearance_task(sep, {
            "department": item["department"], "title": item.get("title") or f"{item['department']} clearance",
            "owner_role": item.get("owner_role"), "owner_user_id": item.get("owner_user_id"),
            "due_date": (lwd + dt.timedelta(days=int(item.get("due_days", 0)))).isoformat()}, actor_id))
    return tasks


async def add_clearance_task(sep: dict, data: dict, actor_id: str | None) -> dict:
    owners: list[str] = []
    if data.get("owner_user_id"):
        owners = [data["owner_user_id"]]
    elif data.get("owner_role"):
        owners = await users_with_role(data["owner_role"], sep.get("facility_id"))
    task = {"_id": new_id(), "separation_id": sep["_id"], "employee_id": sep["employee_id"],
            "department": data["department"], "title": data.get("title") or f"{data['department']} clearance",
            "notes": data.get("notes"), "owner_role": data.get("owner_role"), "owner_user_id": data.get("owner_user_id"),
            "owner_user_ids": owners, "due_date": data.get("due_date"), "status": "pending", "remarks": None,
            "completed_at": None, "completed_by": None, "created_at": utcnow(), "created_by": actor_id}
    await db.separation_clearance_tasks.insert_one(task)
    await audit("separation.clearance.create", "separation", sep["_id"], actor_id=actor_id,
                after={"task_id": task["_id"], "department": task["department"], "owners": owners})
    if owners:
        await notify("separation.clearance_assigned", user_ids=owners, channels=("in_app", "email"),
                     title=f"Exit clearance: {task['department']}", body=f"{task['title']} — due {task['due_date']}",
                     data={"separation_id": sep["_id"], "task_id": task["_id"]}, dedupe_key=f"clearance-{task['_id']}")
    return task
