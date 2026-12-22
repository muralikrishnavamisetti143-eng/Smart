"""Geo Approvals: employee requests to work from home / from another location / excuse a GPS failure.

A request covers 1-31 dates; each date is decided on its own (`date_status`), so a manager can approve
part of a multi-day request. Approvers are the employee's reporting manager or anyone holding the
regularisation-approve permission whose data scope covers the employee (same rule as regularisations).

`active_override(employee_id, work_date)` is read by the punch engine: an approved WFH date turns the day
into a work-from-home day, an approved location change adds an extra allowed circle.
"""
from __future__ import annotations

import datetime as dt
import logging
import re

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, field_validator
from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal
from app.core.errors import BusinessRuleError, Forbidden
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.scheduler import job
from app.core.utils import new_id, out, today_local, utcnow
from app.shared import policy
from app.shared.audit import audit
from app.shared.notifications import notify

log = logging.getLogger("hrms.attendance.geo_requests")
router = APIRouter(prefix="/attendance/geo-requests", tags=["Attendance & Geo-fencing"])

register_indexes("geo_requests", [
    IndexModel([("employee_id", ASCENDING), ("created_at", DESCENDING)]),
    IndexModel([("status", ASCENDING), ("created_at", DESCENDING)]),
    IndexModel([("employee_id", ASCENDING), ("dates", ASCENDING)]),
])

PERM = "attendance.regularize.approve"   # same approver permission as regularisations
KINDS = ("wfh", "location_change", "gps_issue")
KIND_LABEL = {"wfh": "Work From Home", "location_change": "Location Change", "gps_issue": "GPS Issue"}
MODE_LABEL = {"office": "Office", "work_from_home": "Work From Home", "hybrid": "Hybrid", "anywhere": "Anywhere",
              "field": "Field", "remote": "Work From Home"}
# kinds that cannot both be pending/approved for the same date
CONFLICT_GROUP = {"wfh": ("wfh", "location_change"), "location_change": ("wfh", "location_change"), "gps_issue": ("gps_issue",)}
GPS_BACKDATE_DAYS = 7
POLICY_KEY = "attendance.geo_requests"
DEFAULT_EXPIRE_DAYS = 3
STATUS_FILTERS = {"pending": ["pending"], "approved": ["approved", "partially_approved"], "rejected": ["rejected"],
                  "expired": ["expired"], "cancelled": ["cancelled"], "partially_approved": ["partially_approved"]}


# ---- helpers ---------------------------------------------------------------------------------
def overall_status(date_status: dict[str, str]) -> str:
    vals = set(date_status.values())
    if "pending" in vals:
        return "pending"
    if len(vals) == 1:
        return vals.pop()
    if "approved" in vals:
        return "partially_approved"
    if "rejected" in vals:
        return "rejected"
    return "expired" if "expired" in vals else "cancelled"


def _counts_of(date_status: dict[str, str]) -> dict[str, int]:
    c = {"pending": 0, "approved": 0, "rejected": 0, "expired": 0, "cancelled": 0}
    for s in date_status.values():
        c[s] = c.get(s, 0) + 1
    return c


def _name(emp: dict) -> str:
    i = emp.get("identity") or {}
    return " ".join(x for x in (i.get("first_name"), i.get("last_name")) if x) or emp.get("employee_code") or ""


async def _mode_of(emp: dict, date: str) -> tuple[str, str | None]:
    """(mode, policy name): the employee's geo policy (G1) when available, else the assigned work mode."""
    try:
        from app.modules.attendance.geo_policies import policy_for  # type: ignore[attr-defined]
    except ImportError:
        policy_for = None
    if policy_for is not None:
        try:
            pol, _cfg = await policy_for(emp, date)
            if pol:
                return pol.get("mode") or "office", pol.get("name")
        except Exception:  # noqa: BLE001 - a policy lookup problem must never break the approvals list
            log.exception("geo policy lookup failed for %s", emp.get("_id"))
    from app.modules.attendance.service import work_mode_for
    return (await work_mode_for(emp["_id"], date)).get("mode") or "office", None


def _manager_ids(emp: dict, dept: dict | None) -> list[str]:
    ids = {(emp.get("employment") or {}).get("manager_id"), (dept or {}).get("head_employee_id")}
    return [i for i in ids if i and i != emp["_id"]]


def can_decide(p: Principal, doc: dict, emp: dict | None) -> bool:
    if not emp or doc["employee_id"] == p.employee_id:
        return False
    if p.employee_id and (emp.get("employment") or {}).get("manager_id") == p.employee_id:
        return True
    e = emp.get("employment") or {}
    return p.can_access(PERM, employee_id=emp["_id"], department_id=e.get("department_id"), facility_id=e.get("facility_id"))


async def _scope_filter(p: Principal) -> dict:
    """Requests the caller may see as an approver: scope of the approve permission + direct reports."""
    ors: list[dict] = []
    if p.has(PERM):
        f = p.filter(PERM)
        if not f:
            return {}
        ors.append(f)
    if p.employee_id:
        reports = await db.employees.distinct("_id", {"employment.manager_id": p.employee_id})
        if reports:
            ors.append({"employee_id": {"$in": reports}})
    if not ors:
        raise Forbidden(f"Missing permission: {PERM}", code="FORBIDDEN")
    return ors[0] if len(ors) == 1 else {"$or": ors}


async def views(docs: list[dict], p: Principal) -> list[dict]:
    emp_ids = list({d["employee_id"] for d in docs})
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": emp_ids}}).to_list(None)}
    dept_ids = list({(e.get("employment") or {}).get("department_id") for e in emps.values()} - {None})
    depts = {d["_id"]: d.get("name") for d in await db.departments.find({"_id": {"$in": dept_ids}}, {"name": 1}).to_list(None)}
    users = list({d.get("decided_by") for d in docs if d.get("decided_by")})
    unames: dict[str, str] = {}
    if users:
        for u in await db.users.find({"_id": {"$in": users}}, {"employee_id": 1, "email": 1}).to_list(None):
            e = await db.employees.find_one({"_id": u.get("employee_id") or "__none__"}, {"identity": 1, "employee_code": 1})
            unames[u["_id"]] = _name(e) if e else u.get("email", "")
    today = today_local().isoformat()
    modes: dict[str, tuple[str, str | None]] = {}
    for eid, e in emps.items():
        modes[eid] = await _mode_of(e, today)
    res = []
    for d in docs:
        o = out(d)
        emp = emps.get(d["employee_id"]) or {}
        e = emp.get("employment") or {}
        ds = d.get("date_status") or {}
        counts = _counts_of(ds)
        loc = d.get("location") or None
        mode, pol_name = modes.get(d["employee_id"], ("office", None))
        o.update({
            "employee": {"id": d["employee_id"], "name": _name(emp), "employee_code": emp.get("employee_code"),
                         "department_id": e.get("department_id")} if emp else None,
            "employee_name": _name(emp) if emp else None,
            "employee_code": emp.get("employee_code"),
            "department_id": e.get("department_id"),
            "department": depts.get(e.get("department_id")),
            "mode": mode, "mode_label": MODE_LABEL.get(mode, mode.replace("_", " ").title()), "policy_name": pol_name,
            "kind_label": KIND_LABEL.get(d["kind"], d["kind"]),
            "days": [{"date": x, "status": ds.get(x, "pending")} for x in d.get("dates", [])],
            "requested_location": (loc or {}).get("label") or (KIND_LABEL["wfh"] if d["kind"] == "wfh" else None),
            "lat": (loc or {}).get("lat"), "lng": (loc or {}).get("lng"), "radius_m": (loc or {}).get("radius_m"),
            "pending_count": counts["pending"], "approved_count": counts["approved"], "rejected_count": counts["rejected"],
            "expired_count": counts["expired"],
            "decided_by_name": unames.get(d.get("decided_by") or ""),
            "can_decide": counts["pending"] > 0 and can_decide(p, d, emp or None),
            "can_cancel": d["employee_id"] == p.employee_id and any(
                s == "pending" or (s == "approved" and x > today) for x, s in ds.items()),
        })
        res.append(o)
    return res


async def _notify_employee(doc: dict, title: str, body: str) -> None:
    try:
        await notify("attendance.geo_request.decided", employee_ids=[doc["employee_id"]], channels=("in_app", "push"),
                     title=title, body=body, link="/attendance/my-requests", data={"request_id": doc["_id"]})
    except Exception:  # noqa: BLE001 - notification failures never undo a decision
        log.exception("geo request notification failed")


async def _recompute(employee_id: str, dates: list[str]) -> None:
    today = today_local().isoformat()
    try:
        from app.modules.attendance.service import recompute_daily
        for d in dates:
            if d <= today:
                await recompute_daily(employee_id, d)
    except Exception:  # noqa: BLE001
        log.exception("recompute after geo approval failed")


# ---- schemas ---------------------------------------------------------------------------------
class LocationIn(BaseModel):
    label: str = Field(..., min_length=2, max_length=120)
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    radius_m: int = Field(..., ge=25, le=1000)


class GeoRequestIn(BaseModel):
    kind: str = Field(..., pattern="^(wfh|location_change|gps_issue)$")
    dates: list[str] = Field(..., min_length=1, max_length=31)
    location: LocationIn | None = None
    reason: str = Field(..., min_length=3, max_length=1000)

    @field_validator("dates")
    @classmethod
    def _dates(cls, v: list[str]) -> list[str]:
        res = sorted(set(v))
        for d in res:
            try:
                dt.date.fromisoformat(d)
            except ValueError:
                raise ValueError(f"Invalid date {d!r} (use YYYY-MM-DD)") from None
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d):
                raise ValueError(f"Invalid date {d!r} (use YYYY-MM-DD)")
        return res


class DecideIn(BaseModel):
    decision: str = Field(..., pattern="^(approve|reject)$")
    dates: list[str] | None = Field(None, description="Subset of the pending dates; default all pending")
    remarks: str | None = Field(None, max_length=1000)


# ---- employee side ---------------------------------------------------------------------------
@router.post("", status_code=201, summary="Raise a WFH / location change / GPS issue request (self)")
async def create_request(body: GeoRequestIn, request: Request, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise BusinessRuleError("Only employees can raise geo requests", code="NOT_AN_EMPLOYEE")
    emp = await get_or_404(db.employees, p.employee_id, "Employee")
    today = today_local()
    if body.kind == "gps_issue":
        oldest = (today - dt.timedelta(days=GPS_BACKDATE_DAYS)).isoformat()
        if body.dates[0] < oldest:
            raise BusinessRuleError(f"GPS issue requests can go back at most {GPS_BACKDATE_DAYS} days", code="VALIDATION_ERROR")
        if body.dates[-1] > today.isoformat():
            raise BusinessRuleError("A GPS issue cannot be reported for a future date", code="VALIDATION_ERROR")
    elif body.dates[0] < today.isoformat():
        raise BusinessRuleError("Dates in the past cannot be requested", code="VALIDATION_ERROR")
    if body.kind == "location_change":
        if not body.location:
            raise BusinessRuleError("Location (label, latitude, longitude, radius) is required for a location change",
                                    code="VALIDATION_ERROR")
        location = body.location.model_dump()
    else:
        location = None
    clash = await db.geo_requests.find_one({
        "employee_id": emp["_id"], "kind": {"$in": list(CONFLICT_GROUP[body.kind])},
        "$or": [{f"date_status.{d}": {"$in": ["pending", "approved"]}} for d in body.dates]})
    if clash:
        same = sorted(d for d in body.dates if (clash.get("date_status") or {}).get(d) in ("pending", "approved"))
        raise BusinessRuleError(f"You already have a {KIND_LABEL[clash['kind']]} request for {', '.join(same)}",
                                code="DUPLICATE_REQUEST", status_code=409)
    e = emp.get("employment") or {}
    now = utcnow()
    doc = {"_id": new_id(), "employee_id": emp["_id"], "kind": body.kind, "dates": body.dates,
           "date_status": dict.fromkeys(body.dates, "pending"), "location": location, "reason": body.reason.strip(),
           "status": "pending", "department_id": e.get("department_id"), "facility_id": e.get("facility_id"),
           "raised_by": p.user_id, "created_at": now, "updated_at": now, "decided_by": None, "decided_at": None,
           "remarks": None, "decisions": []}
    await db.geo_requests.insert_one(doc)
    await audit("attendance.geo_request.raise", "geo_request", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    dept = await db.departments.find_one({"_id": e.get("department_id") or "__none__"}, {"head_employee_id": 1})
    mgrs = _manager_ids(emp, dept)
    if mgrs:
        n = len(body.dates)
        try:
            await notify("attendance.geo_request.new", employee_ids=mgrs, channels=("in_app", "push"),
                         title=f"{KIND_LABEL[body.kind]} request",
                         body=f"{_name(emp)} requested {KIND_LABEL[body.kind]} for {n} day{'s' if n != 1 else ''}"
                              f" ({body.dates[0]}{' to ' + body.dates[-1] if n > 1 else ''})",
                         link="/attendance/geo-approvals", data={"request_id": doc["_id"]}, dedupe_key=f"geo-req-{doc['_id']}")
        except Exception:  # noqa: BLE001
            log.exception("geo request manager notification failed")
    return (await views([doc], p))[0]


@router.get("/me", summary="My geo requests")
async def my_requests(status: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    base = {"employee_id": p.employee_id or "__none__"}
    filt = dict(base)
    if status and status != "all":
        filt["status"] = {"$in": STATUS_FILTERS.get(status, [status])}
    total = await db.geo_requests.count_documents(filt)
    docs = await db.geo_requests.find(filt).sort([("created_at", -1)]).skip(params.skip).limit(params.page_size).to_list(None)
    return {"items": await views(docs, p), "total": total, "page": params.page, "page_size": params.page_size,
            "counts": await _counts(base)}


@router.post("/{req_id}/cancel", summary="Withdraw pending dates (and approved future dates) of my request")
async def cancel_request(req_id: str, request: Request, p: Principal = Depends(get_principal)):
    doc = await get_or_404(db.geo_requests, req_id, "Geo request")
    if doc["employee_id"] != p.employee_id and doc.get("raised_by") != p.user_id:
        raise Forbidden("Only the employee can withdraw this request", code="FORBIDDEN")
    today = today_local().isoformat()
    ds = dict(doc.get("date_status") or {})
    cancel = [d for d, s in ds.items() if s == "pending" or (s == "approved" and d > today)]
    if not cancel:
        raise BusinessRuleError(f"Request is already {doc['status']}", code="ALREADY_DECIDED", status_code=409)
    for d in cancel:
        ds[d] = "cancelled"
    sets = {"date_status": ds, "status": overall_status(ds), "cancelled_at": utcnow(), "cancelled_by": p.user_id,
            "updated_at": utcnow()}
    res = await db.geo_requests.update_one({"_id": req_id, "date_status": doc.get("date_status")}, {"$set": sets})
    if not res.modified_count:
        raise BusinessRuleError("Request changed concurrently; reload", code="CONFLICT", status_code=409)
    await audit("attendance.geo_request.cancel", "geo_request", req_id, actor_id=p.user_id,
                before={"date_status": doc.get("date_status")}, after={"date_status": ds}, ip=client_ip(request))
    return (await views([await db.geo_requests.find_one({"_id": req_id})], p))[0]


# ---- manager / HR side -----------------------------------------------------------------------
async def _counts(filt: dict) -> dict:
    cur = await db.geo_requests.aggregate([{"$match": filt}, {"$group": {"_id": "$status", "n": {"$sum": 1}}}])
    rows = await cur.to_list(None)
    by = {r["_id"]: r["n"] for r in rows}
    return {"total": sum(by.values()), "pending": by.get("pending", 0),
            "approved": by.get("approved", 0) + by.get("partially_approved", 0), "rejected": by.get("rejected", 0),
            "expired": by.get("expired", 0), "cancelled": by.get("cancelled", 0)}


@router.get("", summary="Geo approvals inbox (reporting manager / HR)")
async def list_requests(date: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"), status: str | None = None,
                        department_id: str | None = None, mode: str | None = None, kind: str | None = None,
                        q: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    conds: list[dict] = []
    scope = await _scope_filter(p)
    if scope:
        conds.append(scope)
    if date:
        conds.append({"dates": date})
    if department_id:
        conds.append({"department_id": department_id})
    if kind:
        conds.append({"kind": kind})
    if q and q.strip():
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        ids = await db.employees.distinct("_id", {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx},
                                                          {"employee_code": rx}]})
        conds.append({"employee_id": {"$in": ids}})
    if mode:
        base = {"$and": conds} if conds else {}
        today = today_local().isoformat()
        keep = []
        for e in await db.employees.find({"_id": {"$in": await db.geo_requests.distinct("employee_id", base)}}).to_list(None):
            m, _ = await _mode_of(e, today)
            if m == mode or (mode == "work_from_home" and m == "remote"):
                keep.append(e["_id"])
        conds.append({"employee_id": {"$in": keep}})
    base = {"$and": conds} if conds else {}
    filt = dict(base)
    if status and status != "all":
        filt = {"$and": [*conds, {"status": {"$in": STATUS_FILTERS.get(status, [status])}}]}
    total = await db.geo_requests.count_documents(filt)
    docs = await db.geo_requests.find(filt).sort(params.sort_spec("-created_at")).skip(params.skip).limit(params.page_size).to_list(None)
    return {"items": await views(docs, p), "total": total, "page": params.page, "page_size": params.page_size,
            "counts": await _counts(base)}


@router.get("/{req_id}", summary="One geo request (employee, or an approver in scope)")
async def get_request(req_id: str, p: Principal = Depends(get_principal)):
    doc = await get_or_404(db.geo_requests, req_id, "Geo request")
    if doc["employee_id"] != p.employee_id:
        emp = await db.employees.find_one({"_id": doc["employee_id"]})
        if not can_decide(p, doc, emp):
            raise Forbidden("You do not have access to this record", code="FORBIDDEN")
    return (await views([doc], p))[0]


@router.post("/{req_id}/decide", summary="Approve / reject all or some of the pending dates")
async def decide_request(req_id: str, body: DecideIn, request: Request, p: Principal = Depends(get_principal)):
    doc = await get_or_404(db.geo_requests, req_id, "Geo request")
    emp = await db.employees.find_one({"_id": doc["employee_id"]})
    if doc["employee_id"] == p.employee_id:
        raise Forbidden("You cannot decide your own request", code="FORBIDDEN")
    if not can_decide(p, doc, emp):
        raise Forbidden("Only the reporting manager or an attendance approver can decide this request", code="FORBIDDEN")
    ds = dict(doc.get("date_status") or {})
    pending = [d for d, s in ds.items() if s == "pending"]
    if not pending:
        raise BusinessRuleError(f"Request is already {doc['status']}", code="ALREADY_DECIDED", status_code=409)
    dates = sorted(set(body.dates)) if body.dates else sorted(pending)
    bad = [d for d in dates if d not in pending]
    if bad:
        raise BusinessRuleError(f"Not pending on this request: {', '.join(bad)}", code="VALIDATION_ERROR")
    remarks = (body.remarks or "").strip() or None
    if body.decision == "reject" and (not remarks or len(remarks) < 3):
        raise BusinessRuleError("Remarks are required to reject", code="REASON_REQUIRED")
    new = "approved" if body.decision == "approve" else "rejected"
    for d in dates:
        ds[d] = new
    now = utcnow()
    entry = {"dates": dates, "decision": new, "by": p.user_id, "at": now, "remarks": remarks}
    sets = {"date_status": ds, "status": overall_status(ds), "decided_by": p.user_id, "decided_at": now,
            "remarks": remarks, "updated_at": now}
    res = await db.geo_requests.update_one({"_id": req_id, "date_status": doc.get("date_status")},
                                           {"$set": sets, "$push": {"decisions": entry}})
    if not res.modified_count:
        raise BusinessRuleError("Request changed concurrently; reload", code="CONFLICT", status_code=409)
    await audit(f"attendance.geo_request.{body.decision}", "geo_request", req_id, actor_id=p.user_id,
                before={"date_status": doc.get("date_status")}, after={"date_status": ds, "remarks": remarks}, ip=client_ip(request))
    if new == "approved":
        await _recompute(doc["employee_id"], dates)
    n = len(dates)
    await _notify_employee(doc, f"{KIND_LABEL[doc['kind']]} request {new}",
                           f"Your {KIND_LABEL[doc['kind']]} request was {new} for {n} day{'s' if n != 1 else ''}"
                           f" ({', '.join(dates)}){'. Remarks: ' + remarks if remarks else ''}")
    return (await views([await db.geo_requests.find_one({"_id": req_id})], p))[0]


# ---- punch engine hook -----------------------------------------------------------------------
async def active_override(employee_id: str, work_date: str | dt.date) -> dict | None:
    """Approved WFH / location change for that date -> {kind, center, radius_m, label, request_id}; else None."""
    d = work_date if isinstance(work_date, str) else work_date.isoformat()
    doc = await db.geo_requests.find_one({"employee_id": employee_id, "kind": {"$in": ["wfh", "location_change"]},
                                          f"date_status.{d}": "approved"}, sort=[("decided_at", -1)])
    if not doc:
        return None
    if doc["kind"] == "wfh":
        return {"kind": "wfh", "center": None, "radius_m": None, "label": None, "request_id": doc["_id"]}
    loc = doc.get("location") or {}
    center = {"lat": loc["lat"], "lng": loc["lng"]} if loc.get("lat") is not None and loc.get("lng") is not None else None
    return {"kind": "location_change", "center": center, "radius_m": loc.get("radius_m"), "label": loc.get("label"),
            "request_id": doc["_id"]}


async def gps_issue_approved(employee_id: str, work_date: str | dt.date) -> bool:
    """True when a GPS-issue request is approved for that date (grid treats the day as present if any punch exists)."""
    d = work_date if isinstance(work_date, str) else work_date.isoformat()
    return bool(await db.geo_requests.find_one({"employee_id": employee_id, "kind": "gps_issue",
                                                f"date_status.{d}": "approved"}, {"_id": 1}))


# ---- background job --------------------------------------------------------------------------
async def expire_pending(today: dt.date | None = None) -> int:
    """Pending dates more than `expire_days` days in the past -> expired; also drops request coordinates past retention."""
    today = today or today_local()
    days = int((await policy.value(POLICY_KEY)).get("expire_days", DEFAULT_EXPIRE_DAYS))
    cutoff = (today - dt.timedelta(days=days)).isoformat()
    n = 0
    async for doc in db.geo_requests.find({"status": "pending", "dates": {"$lt": cutoff}}):
        ds = dict(doc.get("date_status") or {})
        gone = [d for d, s in ds.items() if s == "pending" and d < cutoff]
        if not gone:
            continue
        for d in gone:
            ds[d] = "expired"
        res = await db.geo_requests.update_one({"_id": doc["_id"], "date_status": doc.get("date_status")},
                                               {"$set": {"date_status": ds, "status": overall_status(ds), "updated_at": utcnow()},
                                                "$push": {"decisions": {"dates": sorted(gone), "decision": "expired", "by": None,
                                                                        "at": utcnow(), "remarks": "Auto-expired"}}})
        if res.modified_count:
            n += 1
            await _notify_employee(doc, f"{KIND_LABEL[doc['kind']]} request expired",
                                   f"No decision was made in time for {', '.join(sorted(gone))}; the request expired.")
    retention = int((await policy.value("attendance.rules")).get("coordinate_retention_days", 90))
    old = (today - dt.timedelta(days=retention)).isoformat()
    await db.geo_requests.update_many({"location.lat": {"$ne": None}, "dates": {"$not": {"$gte": old}}},
                                      {"$set": {"location.lat": None, "location.lng": None, "location_minimised": True}})
    return n


@job("attendance.geo_requests_expire", cron="20 1 * * *")
async def geo_requests_expire_job() -> int:
    return await expire_pending()
