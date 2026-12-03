"""Helpdesk jobs: SLA breach flagging + team notification."""
from __future__ import annotations

from app.core.database import db
from app.core.scheduler import job
from app.core.utils import utcnow
from app.modules.helpdesk.service import OPEN_STATES, add_event
from app.shared.events import publish
from app.shared.notifications import notify


async def flag_sla_breaches() -> int:
    n = 0
    async for t in db.tickets.find({"status": {"$in": list(OPEN_STATES)}, "sla_breached": {"$ne": True},
                                    "due_at": {"$lt": utcnow()}}):
        res = await db.tickets.update_one({"_id": t["_id"], "sla_breached": {"$ne": True}}, {"$set": {"sla_breached": True}})
        if not res.modified_count:
            continue
        n += 1
        await add_event(t["_id"], "sla_breached", actor_id=None, actor_role="system", visibility="internal")
        await publish("ticket.sla_breached", {"ticket_id": t["_id"], "kind": t["kind"], "team": t.get("assigned_team")})
        team = await db.ticket_teams.find_one({"code": t.get("assigned_team")})
        recipients = [t["assigned_to"]] if t.get("assigned_to") else list((team or {}).get("member_user_ids", []))
        await notify("ticket.sla_breached", user_ids=recipients, title=f"SLA breached: {t['ticket_no']}",
                     body="Confidential item" if t.get("hr_private") or t["kind"] in ("complaint", "feedback") else t["subject"],
                     data={"ticket_id": t["_id"]}, dedupe_key=f"sla-{t['_id']}-{t.get('reopen_count', 0)}")
    return n


@job("helpdesk.sla_scan", minutes=15)
async def sla_scan() -> int:
    return await flag_sla_breaches()
