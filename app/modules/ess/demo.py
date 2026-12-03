"""ESS demo plug-in: explicit notification preferences for a couple of demo logins (everyone else uses the
policy defaults served by GET /me/notification-preferences)."""
from __future__ import annotations

ORDER = 90

PREFS = {
    "nurse": {"categories": [{"category": "birthdays", "channels": {"in_app": True, "email": False, "push": False, "sms": False}},
                             {"category": "roster", "channels": {"in_app": True, "email": True, "push": True, "sms": False}}],
              "quiet_hours": {"enabled": True, "start": "22:00", "end": "06:30"}},
    "head": {"categories": [{"category": "approvals", "channels": {"in_app": True, "email": True, "push": True, "sms": False}}],
             "quiet_hours": {"enabled": False, "start": "22:00", "end": "07:00"}},
}


async def seed_demo(ctx) -> None:
    for login, body in PREFS.items():
        uid = ctx.ids.get({"nurse": "usr_nurse", "head": "usr_head"}[login])
        if uid and (await ctx.db.notification_prefs.find_one({"user_id": uid}) or {}).get("category_channels"):
            continue
        ctx.ok(await ctx.client.put("/me/notification-preferences", headers=await ctx.login_as(login), json=body))
    ctx.log("notification preferences ready")
