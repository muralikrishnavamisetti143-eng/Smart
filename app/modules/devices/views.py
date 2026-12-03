"""Devices & Kiosks read models: derived health state, issues and alerts (no writes)."""
from __future__ import annotations

import datetime as dt

from app.core.database import db
from app.core.utils import utcnow
from app.modules.devices import service as svc

LOW_BATTERY = 20


def _ver(v: str | None) -> tuple:
    return tuple(int(x) if x.isdigit() else 0 for x in (v or "").split("."))


def health_state(dev: dict, st: dict | None, c: dict) -> tuple[str, list[dict]]:
    """('online'|'offline'|'degraded'|'never_seen'|'decommissioned', issues) for one device.

    Each issue: {type, severity, message, since} — the same rules the alerts list uses."""
    if dev.get("status") == "decommissioned":
        return "decommissioned", []
    st = st or {}
    seen = svc.last_seen(st)
    if not seen:
        return "never_seen", []
    now = utcnow()
    issues: list[dict] = []
    offline = now - seen > dt.timedelta(minutes=int(c["offline_after_minutes"]))
    if offline:
        issues.append({"type": "offline", "severity": "critical", "since": st.get("offline_since") or seen,
                       "message": f"No heartbeat for {int((now - seen).total_seconds() // 60)} min"})
    pending = int(st.get("pending_count") or 0)
    last_sync = st.get("last_sync")
    if not offline and pending and (not last_sync or now - last_sync > dt.timedelta(minutes=int(c["stale_sync_minutes"]))):
        issues.append({"type": "stale_sync", "severity": "warning", "since": last_sync,
                       "message": f"{pending} punch(es) buffered; last sync {'never' if not last_sync else last_sync.strftime('%d %b %H:%M UTC')}"})
    if pending >= int(c["stale_pending_count"]):
        issues.append({"type": "large_buffer", "severity": "critical", "since": last_sync,
                       "message": f"{pending} unsynced punches on the device"})
    if st.get("battery") is not None and int(st["battery"]) < LOW_BATTERY:
        issues.append({"type": "low_battery", "severity": "warning", "since": st.get("last_heartbeat"),
                       "message": f"Battery at {st['battery']}%"})
    min_v = c.get("min_app_version")
    if min_v and st.get("version") and _ver(st["version"]) < _ver(min_v):
        issues.append({"type": "outdated_version", "severity": "warning", "since": None,
                       "message": f"App {st['version']} is older than the required {min_v}"})
    if offline:
        return "offline", issues
    return ("degraded" if issues else "online"), issues


async def device_states(devs: list[dict]) -> dict[str, dict]:
    """device id -> {state, issues, status} using each device's facility config."""
    ids = [d["_id"] for d in devs]
    statuses = {s["device_id"]: s for s in await db.device_sync_status.find({"device_id": {"$in": ids}}).to_list(None)}
    cfgs: dict = {}
    res = {}
    for d in devs:
        fid = d.get("facility_id")
        if fid not in cfgs:
            cfgs[fid] = await svc.cfg(fid)
        state, issues = health_state(d, statuses.get(d["_id"]), cfgs[fid])
        res[d["_id"]] = {"state": state, "issues": issues, "status": statuses.get(d["_id"]) or {}}
    return res
