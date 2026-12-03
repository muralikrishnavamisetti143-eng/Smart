"""Module 4 — Devices & Kiosks: alerts (derived from live health), alert acknowledgement, config push,
enrolment coverage. Registered BEFORE router.py so `/devices/alerts` is not captured by `/devices/{device_id}`."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, NotFound
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.modules.attendance.views import user_briefs
from app.modules.core_hr.service import employee_brief
from app.modules.devices import service as svc
from app.modules.devices import views
from app.shared.audit import audit

router = APIRouter(tags=["Devices & Kiosks"])

register_indexes("device_alert_acks", [IndexModel([("alert_id", ASCENDING), ("since", ASCENDING)])])


def _since_key(v) -> str | None:
    return v.isoformat() if hasattr(v, "isoformat") else (str(v) if v else None)


async def _current_alerts(p: Principal) -> list[dict]:
    filt = {"status": "active", "facility_id": {"$ne": None},
            **p.filter("device.monitor", emp="employee_id", dept=None, fac="facility_id")}
    devs = await db.devices.find(filt, {"token_hash": 0, "previous_token_hashes": 0}).to_list(None)
    states = await views.device_states(devs)
    fac = {f["_id"]: f["name"] for f in await db.facilities.find({}, {"name": 1}).to_list(None)}
    alerts = []
    for d in devs:
        for i in states[d["_id"]]["issues"]:
            alerts.append({"id": f"{d['_id']}:{i['type']}", "device_id": d["_id"], "device_name": d["name"],
                           "device_code": d.get("serial_no") or d["_id"][-6:].upper(), "facility_name": fac.get(d.get("facility_id")),
                           "type": i["type"], "severity": i["severity"], "message": i["message"], "since": i["since"]})
    if alerts:
        acks = await db.device_alert_acks.find({"alert_id": {"$in": [a["id"] for a in alerts]}}).to_list(None)
        by = {(x["alert_id"], x.get("since")): x for x in acks}
        users = await user_briefs([x["by"] for x in acks])
        for a in alerts:
            ack = by.get((a["id"], _since_key(a["since"])))
            a["acknowledged"] = bool(ack)
            a["acknowledged_by"] = (users.get(ack["by"]) or {}).get("name") if ack else None
            a["acknowledged_at"] = ack["at"] if ack else None
    return alerts


@router.get("/devices/alerts", summary="Open device alerts (offline, stale sync, large buffer, low battery, outdated app)")
async def device_alerts(acknowledged: bool | None = None, p: Principal = Depends(require("device.monitor"))):
    alerts = await _current_alerts(p)
    if acknowledged is not None:
        alerts = [a for a in alerts if a["acknowledged"] == acknowledged]
    order = {"critical": 0, "warning": 1}
    return sorted(alerts, key=lambda a: (order[a["severity"]], a["device_name"]))


@router.post("/devices/alerts/{alert_id}/ack", summary="Acknowledge an alert (re-opens if the condition recurs later)")
async def ack_alert(alert_id: str, request: Request, p: Principal = Depends(require("device.monitor"))):
    alert = next((a for a in await _current_alerts(p) if a["id"] == alert_id), None)
    if not alert:
        raise NotFound("Alert not found or no longer active", code="NOT_FOUND")
    since = _since_key(alert["since"])
    if not await db.device_alert_acks.find_one({"alert_id": alert_id, "since": since}):
        await db.device_alert_acks.insert_one({"_id": new_id(), "alert_id": alert_id, "device_id": alert["device_id"],
                                               "type": alert["type"], "since": since, "by": p.user_id, "at": utcnow()})
        await audit("device.alert.ack", "device", alert["device_id"], actor_id=p.user_id, after={"type": alert["type"]},
                    ip=client_ip(request))
    return {**alert, "acknowledged": True, "acknowledged_at": utcnow()}


@router.post("/devices/{device_id}/push-config", summary="Ask the device to re-pull its configuration on the next heartbeat")
async def push_config(device_id: str, request: Request, p: Principal = Depends(require("device.sync"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    p.ensure_access("device.sync", facility_id=dev.get("facility_id"), employee_id=dev.get("employee_id"))
    if dev.get("status") == "decommissioned":
        raise BusinessRuleError("Device is decommissioned", code="DEVICE_REVOKED")
    await db.devices.update_one({"_id": device_id}, {"$set": {"config_push_requested": True, "config_push_requested_at": utcnow()}})
    await audit("device.config.push", "device", device_id, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}


@router.get("/channel-enrollments/coverage", summary="Enrolment coverage: headcount, enrolled per channel, staff without a PIN")
async def enrollment_coverage(p: Principal = Depends(require("channel.enrol"))):
    efilt = {"lifecycle_state": {"$in": list(svc.ACTIVE_STATES)},
             **p.filter("channel.enrol", emp="_id", dept="employment.department_id", fac="employment.facility_id")}
    emp_ids = await db.employees.distinct("_id", efilt)
    enr = await db.channel_enrollments.find({"employee_id": {"$in": emp_ids}, "status": "active"}, {"employee_id": 1, "channel": 1}).to_list(None)
    cards = await db.access_cards.distinct("employee_id", {"employee_id": {"$in": emp_ids}, "status": "active"})
    by_ch: dict[str, set] = {}
    for e in enr:
        by_ch.setdefault(e["channel"], set()).add(e["employee_id"])
    users = set(await db.users.distinct("employee_id", {"employee_id": {"$in": emp_ids}, "status": "active"}))
    missing = [i for i in emp_ids if i not in by_ch.get("kiosk_pin", set())]
    brief = await employee_brief(missing[:50])
    return {"headcount": len(emp_ids),
            "channels": [{"channel": "kiosk_pin", "enrolled": len(by_ch.get("kiosk_pin", ()))},
                         {"channel": "qr", "enrolled": len(by_ch.get("qr", ()))},
                         {"channel": "card", "enrolled": len(cards)},
                         {"channel": "mobile", "enrolled": len(users)}],
            "missing_pin_total": len(missing),
            "missing_pin": [{"id": i, **brief[i]} for i in missing[:50] if i in brief]}
