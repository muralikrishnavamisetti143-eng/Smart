"""Module 4 — device-authenticated capture API (header ``X-Device-Token``; scope ``capture.submit`` only).

A kiosk / reader can: pull its config, identify an employee, submit a punch (live or batched) and send
heartbeats. It cannot read, search or export anything else.
"""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import AliasChoices, BaseModel, Field

from app.core.errors import BusinessRuleError, Forbidden
from app.core.utils import new_id, utcnow
from app.core.database import db
from app.modules.devices import service as svc

router = APIRouter(tags=["Devices & Kiosks — device API"])


class IdentifyIn(BaseModel):
    method: Literal["pin", "qr", "card", "ref"]
    employee_code: str | None = Field(None, max_length=40)
    pin: str | None = Field(None, max_length=12)
    qr_token: str | None = Field(None, max_length=200)
    card_uid: str | None = Field(None, max_length=64)
    ref: str | None = Field(None, max_length=1000, description="identification ref returned by /capture/identify")


class CaptureIn(BaseModel):
    client_punch_id: str = Field(..., min_length=1, max_length=100)
    direction: Literal["in", "out"]
    device_time: dt.datetime
    identify: IdentifyIn


class BatchIn(BaseModel):
    logs: list[CaptureIn] = Field(..., min_length=1, validation_alias=AliasChoices("logs", "punches"))
    sent_at: dt.datetime | None = Field(None, description="Device clock when the batch was sent (clock-skew check)")
    pending_count: int | None = Field(None, ge=0, description="Punches still buffered on the device after this batch")


def _skew(sent_at: dt.datetime | None) -> float | None:
    return None if sent_at is None else (svc._aware(sent_at) - utcnow()).total_seconds()


@router.get("/capture/config", summary="Device pulls its configuration + server time")
async def capture_config(ctx: dict = Depends(svc.device_auth)):
    dev, kiosk = ctx["device"], ctx["kiosk"]
    c = await svc.cfg(dev.get("facility_id"))
    fac = await db.facilities.find_one({"_id": dev.get("facility_id")}, {"name": 1}) if dev.get("facility_id") else None
    group = await db.groups.find_one({}, {"name": 1})
    if dev.get("config_push_requested"):
        await db.devices.update_one({"_id": dev["_id"]}, {"$set": {"config_push_requested": False, "config_pulled_at": utcnow()}})
    return {"device_id": dev["_id"], "name": dev["name"], "type": dev["type"], "facility_id": dev.get("facility_id"),
            "facility_name": (fac or {}).get("name"), "org_name": (group or {}).get("name"), "serial_no": dev.get("serial_no"),
            "entry_point": dev.get("entry_point"), "server_time": utcnow(),
            "identification_methods": svc.allowed_methods(dev, kiosk),
            "kiosk": {k: (kiosk or {}).get(k) for k in ("lockdown", "display_photo", "require_confirmation", "assigned_entry_point",
                                                         "auto_reset_seconds")} if kiosk else None,
            "pin_length": [c["pin_min_length"], c["pin_max_length"]], "max_batch": c["max_batch"],
            "heartbeat_seconds": max(30, int(c["offline_after_minutes"]) * 60 // 3), "resync_requested": bool(dev.get("resync_requested"))}


@router.post("/capture/identify", summary="Kiosk mode: identify by employee code + PIN, QR token or card")
async def identify(body: IdentifyIn, ctx: dict = Depends(svc.device_auth)):
    dev = ctx["device"]
    svc.require_assigned(dev)
    await svc.identify_rate_limit(dev)
    if body.method == "ref":
        raise BusinessRuleError("Use pin, qr or card to identify", code="VALIDATION_ERROR")
    emp, code, _ = await svc.resolve_identity(dev, ctx["kiosk"], body.model_dump(), live=True)
    if emp is None:
        raise BusinessRuleError("This card is not mapped to an active employee" if code == "UNMAPPED_CARD"
                                else "Could not identify you", code=code or "IDENTIFY_FAILED")
    ref, ttl = await svc.identify_ref(dev, emp, body.method)
    return {"ref": ref, "expires_in": ttl, "employee": await svc.display_info(emp, ctx["kiosk"]), **await _confirm_extras(emp)}


async def _confirm_extras(emp: dict) -> dict:
    """Confirmation-screen hints: suggested direction, last punch today, department / designation names."""
    from app.modules.attendance.service import resolve_work_date
    work_date, _ = await resolve_work_date(emp["_id"], utcnow())
    last = await db.attendance_events.find_one({"employee_id": emp["_id"], "work_date": work_date,
                                                "validation": {"$in": ["accepted", "flagged"]}}, sort=[("timestamp", -1)])
    e = emp.get("employment") or {}
    dept = await db.departments.find_one({"_id": e.get("department_id")}, {"name": 1}) if e.get("department_id") else None
    des = await db.designations.find_one({"_id": e.get("designation_id")}, {"name": 1}) if e.get("designation_id") else None
    return {"next_direction": "out" if last and last["direction"] == "in" else "in",
            "last_punch": {"direction": last["direction"], "timestamp": last["timestamp"]} if last else None,
            "department": (dept or {}).get("name"), "designation": (des or {}).get("name")}


@router.post("/capture/punch", status_code=201, summary="Single live punch from a kiosk / reader")
async def single_punch(body: CaptureIn, ctx: dict = Depends(svc.device_auth)):
    svc.require_assigned(ctx["device"])
    if body.identify.method != "ref":
        await svc.identify_rate_limit(ctx["device"])
    res = await svc.ingest_capture(ctx, body.model_dump(), live=True)
    if res["status"] == "rejected":
        raise BusinessRuleError(res["message"], code=res["code"])
    await svc.touch_status(ctx["device"])
    return res


async def _batch(body: BatchIn, ctx: dict) -> dict:
    dev = ctx["device"]
    svc.require_assigned(dev)
    c = await svc.cfg(dev.get("facility_id"))
    if len(body.logs) > int(c["max_batch"]):
        raise BusinessRuleError(f"At most {c['max_batch']} logs per batch", code="VALIDATION_ERROR")
    skew = _skew(body.sent_at)
    batch_id = new_id()
    results = []
    # process in device-time order so out-of-order batches converge to the same state
    for item in sorted(body.logs, key=lambda x: svc._aware(x.device_time)):
        try:
            results.append(await svc.ingest_capture(ctx, item.model_dump(), live=False, skew_seconds=skew, batch_id=batch_id))
        except Forbidden:
            raise
        except BusinessRuleError as exc:
            results.append({"client_punch_id": item.client_punch_id, "status": "rejected", "code": exc.code, "message": exc.message})
    counts = await svc.record_sync(ctx, results, pending_count=body.pending_count, batch_id=batch_id)
    if dev.get("resync_requested"):
        await db.devices.update_one({"_id": dev["_id"]}, {"$set": {"resync_requested": False, "resync_completed_at": utcnow()}})
    by_id = {r["client_punch_id"]: r for r in results}
    return {"batch_id": batch_id, "server_time": utcnow(), "clock_skew_seconds": skew,
            "clock_skew": bool(skew is not None and abs(skew) > float(c["skew_threshold_seconds"])),
            "summary": counts, "results": [by_id[x.client_punch_id] for x in body.logs if x.client_punch_id in by_id]}


@router.post("/attendance/devices/logs", summary="Batch push of buffered device punches; per-item acknowledgement")
async def device_logs(body: BatchIn, ctx: dict = Depends(svc.device_auth)):
    return await _batch(body, ctx)


@router.post("/capture/sync", summary="Alias of POST /attendance/devices/logs (spec path)")
async def capture_sync(body: BatchIn, ctx: dict = Depends(svc.device_auth)):
    return await _batch(body, ctx)


class HeartbeatIn(BaseModel):
    battery: int | None = Field(None, ge=0, le=100)
    app_version: str | None = None
    pending_count: int | None = Field(None, ge=0)
    device_time: dt.datetime | None = None


@router.post("/devices/{device_id}/heartbeat", summary="Device liveness ping")
async def heartbeat(device_id: str, body: HeartbeatIn, ctx: dict = Depends(svc.device_auth)):
    dev = ctx["device"]
    if dev["_id"] != device_id:
        raise Forbidden("Token does not belong to this device", code="FORBIDDEN")
    extra = {k: v for k, v in {"battery": body.battery, "version": body.app_version, "pending_count": body.pending_count}.items()
             if v is not None}
    skew = _skew(body.device_time)
    if skew is not None:
        extra["clock_skew_seconds"] = skew
    await svc.touch_status(dev, heartbeat=True, extra=extra)
    c = await svc.cfg(dev.get("facility_id"))
    min_v = c.get("min_app_version")
    update_required = bool(min_v and body.app_version and _ver(body.app_version) < _ver(min_v))
    return {"server_time": utcnow(), "resync_requested": bool(dev.get("resync_requested")), "update_required": update_required,
            "config_push_requested": bool(dev.get("config_push_requested")),
            "clock_skew": bool(skew is not None and abs(skew) > float(c["skew_threshold_seconds"]))}


def _ver(v: str) -> tuple:
    return tuple(int(x) if x.isdigit() else 0 for x in v.split("."))
