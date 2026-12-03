"""Module 4 — Devices & Kiosks: admin API (registry, kiosk config, enrolment, cards, monitoring, quarantine).

All routes here are user (JWT + RBAC) routes. Device-authenticated capture routes live in capture_router.py.
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, utcnow
from app.modules.core_hr.service import employee_brief
from app.modules.devices import service as svc
from app.modules.devices import views
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(tags=["Devices & Kiosks"])

_HIDDEN = ("token_hash", "previous_token_hashes")


def device_out(d: dict, status: dict | None = None, offline_after: int | None = None) -> dict:
    o = out({k: v for k, v in d.items() if k not in _HIDDEN})
    if status is not None:
        seen = svc.last_seen(status)
        online = bool(seen and offline_after is not None and utcnow() - seen <= dt.timedelta(minutes=offline_after))
        o["health"] = {"online": online, "last_heartbeat": status.get("last_heartbeat"), "last_sync": status.get("last_sync"),
                       "pending_count": status.get("pending_count"), "battery": status.get("battery"),
                       "version": status.get("version"), "offline_since": status.get("offline_since")}
    return o


def enrol_out(e: dict) -> dict:
    o = out({k: v for k, v in e.items() if k not in ("pin_hash", "qr_token_hash", "qr_secret")})
    o["pin_set"] = bool(e.get("pin_hash"))
    return o


def card_out(c: dict) -> dict:
    o = out(c)
    o["card_uid"] = svc.mask_uid(c.get("card_uid"))
    return o


def _dev_access(p: Principal, perm: str, dev: dict) -> None:
    p.ensure_access(perm, facility_id=dev.get("facility_id"), employee_id=dev.get("employee_id"))


def _emp_access(p: Principal, perm: str, emp: dict) -> None:
    e = emp.get("employment") or {}
    p.ensure_access(perm, employee_id=emp["_id"], department_id=e.get("department_id"), facility_id=e.get("facility_id"))


async def _validate_assignment(facility_id: str | None, department_id: str | None, fence_ids: list[str] | None) -> None:
    if facility_id:
        await get_or_404(db.facilities, facility_id, "Facility")
    if department_id:
        dept = await get_or_404(db.departments, department_id, "Department")
        if facility_id and dept.get("facility_id") not in (None, facility_id):
            raise BusinessRuleError("Department belongs to another facility", code="VALIDATION_ERROR")
    for fid in fence_ids or []:
        f = await db.geo_fences.find_one({"_id": fid, "active": True})
        if not f:
            raise BusinessRuleError(f"Geo-fence {fid} not found or inactive", code="VALIDATION_ERROR")
        if f.get("type") == "facility" and facility_id and f.get("facility_id") != facility_id:
            raise BusinessRuleError("Geo-fence belongs to another facility", code="VALIDATION_ERROR")


# ---- device registry ------------------------------------------------------------------------------
class DeviceIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=100)
    type: Literal["kiosk", "reader", "app"]
    serial_no: str | None = None
    facility_id: str | None = None
    entry_point: str | None = None
    department_id: str | None = None
    geo_fence_ids: list[str] = Field(default_factory=list)
    employee_id: str | None = Field(None, description="App installs: the person the device is assigned to")
    app_version: str | None = None
    notes: str | None = None


@router.post("/devices", status_code=201, summary="Register a device; the device token is returned once")
async def register_device(body: DeviceIn, request: Request, p: Principal = Depends(require("device.manage"))):
    if body.facility_id:
        p.ensure_access("device.manage", facility_id=body.facility_id)
    await _validate_assignment(body.facility_id, body.department_id, body.geo_fence_ids)
    if body.type == "app" and not body.employee_id:
        raise BusinessRuleError("An app install must be assigned to an employee", code="VALIDATION_ERROR")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "status": "active", "decommissioned": False,
                     "token_status": "none", "token_hash": None, "previous_token_hashes": []}, p.user_id)
    doc["device_id"] = doc["_id"]
    await db.devices.insert_one(doc)
    if body.type == "kiosk":
        await db.kiosks.insert_one(stamp_new({"_id": new_id(), "device_id": doc["_id"], "identification_methods": ["pin", "qr", "card"],
                                              "lockdown": True, "display_photo": True, "require_confirmation": True,
                                              "assigned_entry_point": body.entry_point}, p.user_id))
    await audit("device.register", "device", doc["_id"], actor_id=p.user_id,
                after={k: v for k, v in doc.items() if k not in _HIDDEN}, ip=client_ip(request))
    token = await svc.issue_token(doc, p.user_id, client_ip(request))
    await publish("device.registered", {"device_id": doc["_id"], "type": body.type, "facility_id": body.facility_id})
    dev = await db.devices.find_one({"_id": doc["_id"]})
    return {**device_out(dev), "device_token": token, "token_notice": "Store this token now; it is not shown again."}


@router.get("/devices", summary="List devices (facility-scoped)")
async def list_devices(facility_id: str | None = None, type: str | None = None, status: str | None = None,
                       q: str | None = None, params: PageParams = Depends(page_params),
                       p: Principal = Depends(require("device.manage", "device.monitor", any_of=True))):
    """Items also carry `health_state` (online/offline/degraded/never_seen/decommissioned), `issues`, the sync
    status (`health`), the kiosk configuration and the assigned employee (app installs)."""
    perm = "device.manage" if p.has("device.manage") else "device.monitor"
    filt = {**p.filter(perm, emp="employee_id", dept=None, fac="facility_id"),
            **clean({"facility_id": facility_id, "type": type, "status": status})}
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        filt["$or"] = [{"name": rx}, {"serial_no": rx}, {"entry_point": rx}]
    page = await paginate(db.devices, filt, params, default_sort="name", projection=dict.fromkeys(_HIDDEN, 0))
    await _enrich_devices(page["items"])
    return page


async def _enrich_devices(items: list[dict]) -> None:
    raw = [{**i, "_id": i["id"]} for i in items]
    states = await views.device_states(raw)
    kiosks = {k["device_id"]: k for k in await db.kiosks.find({"device_id": {"$in": [i["id"] for i in items]}}).to_list(None)}
    emps = await employee_brief([i["employee_id"] for i in items if i.get("employee_id")])
    for i in items:
        s = states[i["id"]]
        st = s["status"]
        i["health_state"], i["issues"] = s["state"], s["issues"]
        i["health"] = {"last_heartbeat": st.get("last_heartbeat"), "last_sync": st.get("last_sync"),
                       "pending_count": st.get("pending_count"), "battery": st.get("battery"), "version": st.get("version")}
        k = kiosks.get(i["id"])
        i["kiosk"] = out(k) if k else None
        i["employee"] = {"id": i["employee_id"], **emps[i["employee_id"]]} if i.get("employee_id") in emps else None


@router.get("/devices/health", summary="Monitoring dashboard: online/offline, last heartbeat / sync, backlog")
async def devices_health(facility_id: str | None = None, p: Principal = Depends(require("device.monitor"))):
    filt = {"status": "active", **p.filter("device.monitor", emp="employee_id", dept=None, fac="facility_id"),
            **clean({"facility_id": facility_id})}
    devs = await db.devices.find(filt, dict.fromkeys(_HIDDEN, 0)).sort("name", 1).to_list(None)
    ids = [d["_id"] for d in devs]
    statuses = {s["device_id"]: s for s in await db.device_sync_status.find({"device_id": {"$in": ids}}).to_list(None)}
    backlog = {r["_id"]: r["n"] for r in await (await db.capture_logs.aggregate([
        {"$match": {"device_id": {"$in": ids}, "status": "quarantined", "resolution": None}},
        {"$group": {"_id": "$device_id", "n": {"$sum": 1}}}])).to_list(None)}
    c = await svc.cfg(facility_id)
    off = int(c["offline_after_minutes"])
    states = await views.device_states(devs)
    kiosks = {k["device_id"]: k for k in await db.kiosks.find({"device_id": {"$in": ids}}).to_list(None)}
    items = []
    for d in devs:
        o = device_out(d, statuses.get(d["_id"], {}), off)
        o["health"]["quarantine_backlog"] = backlog.get(d["_id"], 0)
        o["health_state"], o["issues"] = states[d["_id"]]["state"], states[d["_id"]]["issues"]
        o["kiosk"] = out(kiosks[d["_id"]]) if d["_id"] in kiosks else None
        items.append(o)
    since = utcnow() - dt.timedelta(hours=24)
    vol = await (await db.capture_logs.aggregate([
        {"$match": {"server_time": {"$gte": since}, **p.filter("device.monitor", emp="employee_id", dept=None, fac="facility_id")}},
        {"$group": {"_id": "$channel", "n": {"$sum": 1}}}])).to_list(None)
    app_vol = await db.attendance_events.count_documents({"server_received_at": {"$gte": since}, "source": {"$in": ["mobile", "web"]},
                                                          **p.filter("device.monitor", emp="employee_id", dept=None, fac="facility_id")})
    versions = [i["health"]["version"] for i in items if i["health"].get("version")]
    return {"items": items, "summary": {"total": len(items), "online": sum(1 for i in items if i["health"]["online"]),
                                        "offline": sum(1 for i in items if not i["health"]["online"]),
                                        "quarantine_backlog": sum(backlog.values()),
                                        **{k: sum(1 for i in items if i["health_state"] == k) for k in ("degraded", "never_seen")}},
            "offline_after_minutes": off, "as_of": utcnow(),
            "latest_version": c.get("min_app_version") or (max(versions, key=views._ver) if versions else None),
            "channel_volume": [{"channel": r["_id"], "count": r["n"]} for r in vol] + [{"channel": "mobile/web", "count": app_vol}]}


@router.get("/devices/{device_id}")
async def get_device(device_id: str, p: Principal = Depends(require("device.manage", "device.monitor", any_of=True))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "device.manage" if p.has("device.manage") else "device.monitor", dev)
    st = await db.device_sync_status.find_one({"device_id": device_id}) or {}
    o = device_out(dev, st, int((await svc.cfg(dev.get("facility_id")))["offline_after_minutes"]))
    k = await db.kiosks.find_one({"device_id": device_id})
    o["kiosk"] = out(k) if k else None
    return o


class DevicePatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=100)
    serial_no: str | None = None
    app_version: str | None = None
    notes: str | None = None


@router.patch("/devices/{device_id}")
async def update_device(device_id: str, body: DevicePatch, request: Request, p: Principal = Depends(require("device.manage"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "device.manage", dev)
    changes = clean(body.model_dump())
    if not changes:
        return device_out(dev)
    await db.devices.update_one({"_id": device_id}, {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id},
                                                     "$inc": {"version": 1}})
    await audit("device.update", "device", device_id, actor_id=p.user_id, before={k: dev.get(k) for k in changes},
                after=changes, ip=client_ip(request))
    return device_out(await db.devices.find_one({"_id": device_id}))


class AssignIn(BaseModel):
    facility_id: str
    entry_point: str | None = None
    department_id: str | None = None
    geo_fence_ids: list[str] = Field(default_factory=list, description="Fence(s) of the entry point; passed to attendance")
    employee_id: str | None = None


@router.put("/devices/{device_id}/assignment", summary="Assign to facility + entry point + department + geo-fence")
async def assign_device(device_id: str, body: AssignIn, request: Request, p: Principal = Depends(require("device.assign"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    if dev.get("status") == "decommissioned":
        raise BusinessRuleError("Device is decommissioned", code="DEVICE_REVOKED")
    if dev.get("facility_id"):
        _dev_access(p, "device.assign", dev)
    p.ensure_access("device.assign", facility_id=body.facility_id)
    await _validate_assignment(body.facility_id, body.department_id, body.geo_fence_ids)
    changes = body.model_dump()
    before = {k: dev.get(k) for k in changes}
    await db.devices.update_one({"_id": device_id}, {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id},
                                                     "$inc": {"version": 1}})
    if dev["type"] == "kiosk":
        await db.kiosks.update_one({"device_id": device_id}, {"$set": {"assigned_entry_point": body.entry_point}})
    await audit("device.assign", "device", device_id, actor_id=p.user_id, before=before, after=changes, ip=client_ip(request))
    return device_out(await db.devices.find_one({"_id": device_id}))


@router.post("/devices/{device_id}/token", summary="Issue / rotate the device token (old token stops working)")
async def rotate_token(device_id: str, request: Request, p: Principal = Depends(require("device.manage"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "device.manage", dev)
    if dev.get("status") == "decommissioned":
        raise BusinessRuleError("Device is decommissioned", code="DEVICE_REVOKED")
    token = await svc.issue_token(dev, p.user_id, client_ip(request))
    return {"device_id": device_id, "device_token": token, "token_notice": "Store this token now; it is not shown again."}


class ReasonIn(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


@router.post("/devices/{device_id}/revoke-token", summary="Revoke the device token (submissions -> DEVICE_REVOKED)")
async def revoke_token(device_id: str, body: ReasonIn, request: Request, p: Principal = Depends(require("device.manage"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "device.manage", dev)
    await db.devices.update_one({"_id": device_id}, {"$set": {"token_status": "revoked", "token_revoked_at": utcnow(),
                                                              "updated_at": utcnow(), "updated_by": p.user_id}})
    await audit("device.token.revoked", "device", device_id, actor_id=p.user_id, after={"reason": body.reason}, ip=client_ip(request))
    return {"ok": True}


@router.post("/devices/{device_id}/decommission", summary="Retire a device: token revoked, history retained")
async def decommission(device_id: str, body: ReasonIn, request: Request, p: Principal = Depends(require("device.manage"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "device.manage", dev)
    await db.devices.update_one({"_id": device_id}, {"$set": {
        "status": "decommissioned", "decommissioned": True, "decommissioned_at": utcnow(), "decommission_reason": body.reason,
        "token_status": "revoked", "updated_at": utcnow(), "updated_by": p.user_id}})
    await audit("device.decommission", "device", device_id, actor_id=p.user_id, before={"status": dev.get("status")},
                after={"status": "decommissioned", "reason": body.reason}, ip=client_ip(request))
    return device_out(await db.devices.find_one({"_id": device_id}))


@router.post("/devices/{device_id}/resync", summary="Ask the device to re-send its buffer on next heartbeat")
async def force_resync(device_id: str, request: Request, p: Principal = Depends(require("device.sync"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "device.sync", dev)
    await db.devices.update_one({"_id": device_id}, {"$set": {"resync_requested": True, "resync_requested_at": utcnow()}})
    await audit("device.resync.requested", "device", device_id, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}


@router.get("/devices/{device_id}/sync-status")
async def sync_status(device_id: str, p: Principal = Depends(require("device.monitor"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "device.monitor", dev)
    st = await db.device_sync_status.find_one({"device_id": device_id}) or {}
    backlog = await db.capture_logs.count_documents({"device_id": device_id, "status": "quarantined", "resolution": None})
    history = await db.device_health_log.find({"device_id": device_id}).sort("at", -1).limit(20).to_list(None)
    return {"device_id": device_id, "last_sync": st.get("last_sync"), "last_heartbeat": st.get("last_heartbeat"),
            "pending_count": st.get("pending_count"), "quarantine_backlog": backlog, "online": st.get("online"),
            "last_batch": st.get("last_batch"), "battery": st.get("battery"), "version": st.get("version"),
            "history": [out(h) for h in history]}


# ---- kiosk configuration ------------------------------------------------------------------------------
class KioskIn(BaseModel):
    identification_methods: list[Literal["pin", "qr", "card"]] = Field(..., min_length=1)
    lockdown: bool = True
    display_photo: bool = True
    require_confirmation: bool = True
    assigned_entry_point: str | None = None
    auto_reset_seconds: int = Field(8, ge=3, le=120, description="Return to the identify screen after a result")


@router.put("/devices/{device_id}/kiosk", summary="Configure kiosk mode & identification methods")
async def configure_kiosk(device_id: str, body: KioskIn, request: Request, p: Principal = Depends(require("kiosk.configure"))):
    dev = await get_or_404(db.devices, device_id, "Device")
    _dev_access(p, "kiosk.configure", dev)
    if dev["type"] != "kiosk":
        raise BusinessRuleError("Only kiosk devices have a kiosk configuration", code="VALIDATION_ERROR")
    before = await db.kiosks.find_one({"device_id": device_id})
    sets = {**body.model_dump(), "identification_methods": sorted(set(body.identification_methods)),
            "updated_at": utcnow(), "updated_by": p.user_id}
    await db.kiosks.update_one({"device_id": device_id}, {"$set": sets, "$setOnInsert": {"_id": new_id(), "created_at": utcnow()},
                                                          "$inc": {"version": 1}}, upsert=True)
    await audit("kiosk.configure", "kiosk", device_id, actor_id=p.user_id, before=before, after=sets, ip=client_ip(request))
    return out(await db.kiosks.find_one({"device_id": device_id}))


# ---- channel enrolment ------------------------------------------------------------------------------------
class EnrolIn(BaseModel):
    employee_id: str
    channel: Literal["kiosk_pin", "qr"]
    pin: str | None = Field(None, description="Required for kiosk_pin; stored hashed only")


@router.post("/channel-enrollments", status_code=201, summary="Enrol an employee on a kiosk channel (PIN / QR)")
async def enrol(body: EnrolIn, request: Request, p: Principal = Depends(require("channel.enrol"))):
    emp = await get_or_404(db.employees, body.employee_id, "Employee")
    _emp_access(p, "channel.enrol", emp)
    if emp.get("lifecycle_state") not in svc.ACTIVE_STATES:
        raise BusinessRuleError("Only active employees can be enrolled", code="NOT_ACTIVE")
    fac = (emp.get("employment") or {}).get("facility_id")
    doc = {"_id": new_id(), "employee_id": emp["_id"], "channel": body.channel, "status": "active", "facility_id": fac,
           "failed_attempts": 0, "locked_until": None, "pin_hash": None, "qr_token_hash": None}
    if body.channel == "kiosk_pin":
        if not body.pin:
            raise BusinessRuleError("pin is required for kiosk_pin", code="VALIDATION_ERROR")
        await svc.validate_pin(body.pin, fac)
        doc["pin_hash"] = svc.hash_pin(body.pin)
        doc["pin_set_at"] = utcnow()
    if await db.channel_enrollments.find_one({"employee_id": emp["_id"], "channel": body.channel, "status": "active"}):
        raise Conflict("Employee is already enrolled on this channel; reset the PIN instead", code="ALREADY_ENROLLED")
    await db.channel_enrollments.insert_one(stamp_new(doc, p.user_id))
    await audit("channel.enrol", "employee", emp["_id"], actor_id=p.user_id, after={"channel": body.channel}, ip=client_ip(request))
    await notify("channel.enrolled", employee_ids=[emp["_id"]], title="Kiosk enrolment",
                 body=f"You have been enrolled for {body.channel.replace('_', ' ')} at the attendance kiosk",
                 dedupe_key=f"enrol-{doc['_id']}")
    return enrol_out(doc)


@router.get("/channel-enrollments")
async def list_enrollments(employee_id: str | None = None, channel: str | None = None, status: str | None = None,
                           q: str | None = None, params: PageParams = Depends(page_params),
                           p: Principal = Depends(require("channel.enrol"))):
    """status=locked -> active PIN enrolments currently locked out. Items carry `pin_set` and `locked`."""
    filt = {**p.filter("channel.enrol", emp="employee_id", dept=None, fac="facility_id"),
            **clean({"employee_id": employee_id, "channel": channel})}
    if status == "locked":
        filt.update(status="active", locked_until={"$gt": utcnow()})
    elif status:
        filt["status"] = status
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        ids = await db.employees.distinct("_id", {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]})
        filt["employee_id"] = employee_id if employee_id else {"$in": ids}
    res = await paginate(db.channel_enrollments, filt, params, transform=lambda e: {
        **{k: v for k, v in e.items() if k not in ("pin_hash", "qr_token_hash", "qr_secret")}, "pin_set": bool(e.get("pin_hash"))})
    brief = await employee_brief([i["employee_id"] for i in res["items"]])
    users = await _user_names([i.get("created_by") for i in res["items"]])
    now = utcnow()
    for i in res["items"]:
        i["employee"] = {"id": i["employee_id"], **brief[i["employee_id"]]} if i["employee_id"] in brief else None
        i["locked"] = bool(i.get("locked_until") and i["locked_until"] > now)
        i["enrolled_by_name"] = users.get(i.get("created_by") or "")
    return res


async def _user_names(user_ids: list[str | None]) -> dict[str, str]:
    from app.modules.attendance.views import user_briefs
    return {k: v.get("name") for k, v in (await user_briefs([u for u in user_ids if u])).items()}


class PinResetIn(BaseModel):
    pin: str


async def _enrollment_for(enrollment_id: str, p: Principal) -> dict:
    enr = await get_or_404(db.channel_enrollments, enrollment_id, "Enrolment")
    emp = await get_or_404(db.employees, enr["employee_id"], "Employee")
    _emp_access(p, "channel.enrol", emp)
    return enr


@router.post("/channel-enrollments/{enrollment_id}/reset-pin", summary="Reset PIN (also clears lockout)")
async def reset_pin(enrollment_id: str, body: PinResetIn, request: Request, p: Principal = Depends(require("channel.enrol"))):
    enr = await _enrollment_for(enrollment_id, p)
    if enr["channel"] != "kiosk_pin" or enr["status"] != "active":
        raise BusinessRuleError("Not an active PIN enrolment", code="VALIDATION_ERROR")
    await svc.validate_pin(body.pin, enr.get("facility_id"))
    await db.channel_enrollments.update_one({"_id": enrollment_id}, {"$set": {
        "pin_hash": svc.hash_pin(body.pin), "pin_set_at": utcnow(), "failed_attempts": 0, "locked_until": None,
        "updated_at": utcnow(), "updated_by": p.user_id}})
    await audit("channel.pin.reset", "employee", enr["employee_id"], actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True, **enrol_out(await db.channel_enrollments.find_one({"_id": enrollment_id}))}


@router.post("/channel-enrollments/{enrollment_id}/revoke")
async def revoke_enrollment(enrollment_id: str, body: ReasonIn, request: Request, p: Principal = Depends(require("channel.enrol"))):
    enr = await _enrollment_for(enrollment_id, p)
    await db.channel_enrollments.update_one({"_id": enrollment_id, "status": "active"}, {"$set": {
        "status": "revoked", "revoked_at": utcnow(), "revoked_reason": body.reason, "pin_hash": None, "qr_token_hash": None}})
    await audit("channel.revoke", "employee", enr["employee_id"], actor_id=p.user_id,
                after={"channel": enr["channel"], "reason": body.reason}, ip=client_ip(request))
    return {"ok": True, **enrol_out(await db.channel_enrollments.find_one({"_id": enrollment_id}))}


@router.post("/me/kiosk-qr", summary="Employee: get a short-lived, single-use QR token to show at a kiosk")
async def my_kiosk_qr(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise Forbidden("Only employees can request a kiosk QR", code="FORBIDDEN")
    enr = await db.channel_enrollments.find_one({"employee_id": p.employee_id, "channel": "qr", "status": "active"})
    if not enr:
        raise NotFound("You are not enrolled for kiosk QR", code="NOT_ENROLLED")
    token, exp = await svc.issue_qr_token(enr, enr.get("facility_id"))
    return {"qr_token": token, "expires_at": exp}


# ---- access cards ---------------------------------------------------------------------------------------------
class CardIn(BaseModel):
    card_uid: str = Field(..., min_length=4, max_length=64)
    employee_id: str
    revoke_existing: bool = Field(True, description="Re-issue: revoke the employee's other active card(s)")


@router.post("/access-cards", status_code=201, summary="Map an access card to an employee")
async def map_card(body: CardIn, request: Request, p: Principal = Depends(require("card.manage"))):
    emp = await get_or_404(db.employees, body.employee_id, "Employee")
    _emp_access(p, "card.manage", emp)
    if emp.get("lifecycle_state") not in svc.ACTIVE_STATES:
        raise BusinessRuleError("Only active employees can be issued a card", code="NOT_ACTIVE")
    uid = svc.normalize_uid(body.card_uid)
    if await db.access_cards.find_one({"card_uid": uid}):
        raise Conflict("This card is already mapped (or was revoked) and cannot be re-used", code="CARD_IN_USE")
    revoked = 0
    if body.revoke_existing:
        r = await db.access_cards.update_many({"employee_id": emp["_id"], "status": "active"},
                                              {"$set": {"status": "revoked", "revoked_at": utcnow(), "revoked_reason": "reissued"}})
        revoked = r.modified_count
    doc = stamp_new({"_id": new_id(), "card_uid": uid, "employee_id": emp["_id"], "status": "active", "issued_at": utcnow(),
                     "facility_id": (emp.get("employment") or {}).get("facility_id")}, p.user_id)
    try:
        await db.access_cards.insert_one(doc)
    except Exception as exc:  # unique race
        raise Conflict("This card is already mapped", code="CARD_IN_USE") from exc
    await audit("card.map", "access_card", doc["_id"], actor_id=p.user_id,
                after={"employee_id": emp["_id"], "card": svc.mask_uid(uid), "revoked_previous": revoked}, ip=client_ip(request))
    await notify("card.issued", employee_ids=[emp["_id"]], title="Access card issued", body="An access card was mapped to you",
                 dedupe_key=f"card-{doc['_id']}")
    return card_out(doc)


@router.get("/access-cards")
async def list_cards(employee_id: str | None = None, status: str | None = None, q: str | None = None,
                     params: PageParams = Depends(page_params), p: Principal = Depends(require("card.manage"))):
    filt = {**p.filter("card.manage", emp="employee_id", dept=None, fac="facility_id"),
            **clean({"employee_id": employee_id, "status": status})}
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        ids = await db.employees.distinct("_id", {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]})
        filt["employee_id"] = employee_id if employee_id else {"$in": ids}
    res = await paginate(db.access_cards, filt, params, transform=lambda c: {**c, "card_uid": svc.mask_uid(c.get("card_uid"))})
    brief = await employee_brief([i["employee_id"] for i in res["items"]])
    for i in res["items"]:
        i["employee"] = {"id": i["employee_id"], **brief[i["employee_id"]]} if i["employee_id"] in brief else None
    return res


@router.post("/access-cards/{card_ref}/revoke", summary="Revoke a card (lost / cloned) by card id or UID; later swipes are quarantined")
async def revoke_card(card_ref: str, body: ReasonIn, request: Request, p: Principal = Depends(require("card.manage"))):
    card = await db.access_cards.find_one({"_id": card_ref})  # lists only show masked UIDs -> revoke by id
    uid = card["card_uid"] if card else svc.normalize_uid(card_ref)
    card = card or await db.access_cards.find_one({"card_uid": uid})
    if not card:
        raise NotFound("Card not found", code="NOT_FOUND")
    emp = await db.employees.find_one({"_id": card["employee_id"]})
    if emp:
        _emp_access(p, "card.manage", emp)
    await db.access_cards.update_one({"_id": card["_id"]}, {"$set": {"status": "revoked", "revoked_at": utcnow(),
                                                                      "revoked_reason": body.reason, "updated_by": p.user_id}})
    await audit("card.revoke", "access_card", card["_id"], actor_id=p.user_id,
                after={"card": svc.mask_uid(uid), "reason": body.reason}, ip=client_ip(request))
    return {"ok": True, **card_out(await db.access_cards.find_one({"_id": card["_id"]}))}


# ---- capture logs & quarantine ---------------------------------------------------------------------------------
def cap_out(c: dict) -> dict:
    o = out(c)
    if "card_uid" in c:
        o["card_uid"] = svc.mask_uid(c.get("card_uid"))
    return o


async def _enrich_captures(items: list[dict]) -> list[dict]:
    """Attach employee brief (incl. the resolution's employee), device name and resolver name."""
    emp_ids = [i.get("employee_id") for i in items] + [(i.get("resolution") or {}).get("employee_id") for i in items]
    brief = await employee_brief([e for e in emp_ids if e])
    devs = {d["_id"]: d for d in await db.devices.find({"_id": {"$in": list({i["device_id"] for i in items if i.get("device_id")})}},
                                                       {"name": 1, "serial_no": 1}).to_list(None)}
    users = await _user_names([(i.get("resolution") or {}).get("by") for i in items])
    ref = lambda eid: {"id": eid, **brief[eid]} if eid in brief else None  # noqa: E731
    for i in items:
        i["employee"] = ref(i.get("employee_id"))
        i["device_name"] = (devs.get(i.get("device_id")) or {}).get("name")
        if i.get("resolution"):
            i["resolution"] = {**i["resolution"], "employee": ref(i["resolution"].get("employee_id")),
                               "by_name": users.get(i["resolution"].get("by") or "")}
    return items


def _capture_q(q: str | None) -> dict:
    if not q:
        return {}
    rx = {"$regex": re.escape(q.strip()), "$options": "i"}
    return {"$or": [{"client_punch_id": rx}, {"attempted_employee_code": rx}]}


@router.get("/capture/logs", summary="Raw capture logs (IT/admin only)")
async def capture_logs(device_id: str | None = None, employee_id: str | None = None, status: str | None = None,
                       channel: str | None = None, q: str | None = None,
                       params: PageParams = Depends(page_params), p: Principal = Depends(require("device.sync"))):
    filt = {**p.filter("device.sync", emp="employee_id", dept=None, fac="facility_id"),
            **clean({"device_id": device_id, "employee_id": employee_id, "status": status, "channel": channel}), **_capture_q(q)}
    if q:  # also match the identified employee by name / code
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        ids = await db.employees.distinct("_id", {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]})
        filt["$or"] = filt["$or"] + [{"employee_id": {"$in": ids}}]
    res = await paginate(db.capture_logs, filt, params, default_sort="-server_time", transform=lambda c: {
        **c, "card_uid": svc.mask_uid(c.get("card_uid"))})
    await _enrich_captures(res["items"])
    return res


@router.get("/capture/quarantine", summary="Quarantined captures for review (resolved=true: already resolved / dismissed)")
async def quarantine(facility_id: str | None = None, reason: str | None = None, resolved: bool = False,
                     params: PageParams = Depends(page_params), p: Principal = Depends(require("device.sync"))):
    filt = {"status": "quarantined", "resolution": {"$ne": None} if resolved else None,
            **p.filter("device.sync", emp="employee_id", dept=None, fac="facility_id"),
            **clean({"facility_id": facility_id, "reason": reason})}
    res = await paginate(db.capture_logs, filt, params, default_sort="-server_time", transform=lambda c: {
        **c, "card_uid": svc.mask_uid(c.get("card_uid"))})
    await _enrich_captures(res["items"])
    return res


class ResolveIn(BaseModel):
    action: Literal["assign", "dismiss"]
    employee_id: str | None = None
    corrected_time: dt.datetime | None = Field(None, description="For CLOCK_SKEW captures: the true punch time")
    notes: str = Field(..., min_length=3, max_length=1000)
    map_card: bool = Field(False, description="For UNMAPPED_CARD: also map this card to the employee")


@router.post("/capture/quarantine/{capture_id}/resolve", summary="Resolve (assign to employee + forward) or dismiss")
async def resolve(capture_id: str, body: ResolveIn, request: Request, p: Principal = Depends(require("device.sync"))):
    cap = await get_or_404(db.capture_logs, capture_id, "Capture")
    p.ensure_access("device.sync", facility_id=cap.get("facility_id"))
    emp = None
    if body.action == "assign":
        emp_id = body.employee_id or cap.get("employee_id")  # CLOCK_SKEW captures already know the employee
        if not emp_id:
            raise BusinessRuleError("employee_id is required to assign a capture", code="VALIDATION_ERROR")
        emp = await get_or_404(db.employees, emp_id, "Employee")
        if emp_id == p.employee_id:
            raise Forbidden("You cannot resolve a capture onto yourself", code="SELF_APPROVAL_FORBIDDEN")
    doc = await svc.resolve_quarantine(cap, action=body.action, employee=emp, corrected_time=body.corrected_time,
                                       notes=body.notes, actor_id=p.user_id, ip=client_ip(request))
    wants_mapping = body.map_card and emp and cap.get("card_uid") and p.has("card.manage")
    if wants_mapping and not await db.access_cards.find_one({"card_uid": cap["card_uid"]}):
        card = stamp_new({"_id": new_id(), "card_uid": cap["card_uid"], "employee_id": emp["_id"], "status": "active",
                          "issued_at": utcnow(), "facility_id": (emp.get("employment") or {}).get("facility_id")}, p.user_id)
        await db.access_cards.insert_one(card)
        await audit("card.map", "access_card", card["_id"], actor_id=p.user_id,
                    after={"employee_id": emp["_id"], "card": svc.mask_uid(cap["card_uid"]), "from_capture": capture_id},
                    ip=client_ip(request))
    return (await _enrich_captures([cap_out(doc)]))[0]
