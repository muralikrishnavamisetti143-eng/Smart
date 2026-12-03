"""Event consumers (idempotent). Domain pushes are sent by the source modules through notify(channel "push");
the app only reacts to lifecycle events that affect device access."""
from __future__ import annotations

from app.core.database import db
from app.modules.ess import service as svc
from app.shared.events import subscribe


@subscribe("employee.separated", "employee.suspended")
async def _employee_left(evt: dict) -> None:
    """A separated / suspended employee's devices are revoked and wiped (re-running is a no-op)."""
    user = await db.users.find_one({"employee_id": evt.get("employee_id")}, {"_id": 1})
    if user:
        await svc.revoke_user_devices(user["_id"], actor_id=None, reason=evt.get("event", "employee.separated"), wipe=True)
