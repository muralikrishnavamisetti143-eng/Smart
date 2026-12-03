"""Recruitment reports: funnel, time-to-hire, source effectiveness, open requisitions vs budget."""
from __future__ import annotations

import datetime as dt
import statistics

from fastapi import APIRouter, Depends, Request

from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import NotFound
from app.core.rbac import Principal
from app.core.utils import today_local
from app.modules.recruitment.common import REQ_ACTIVE, REQ_PENDING, STAGES, names
from app.modules.recruitment.requisitions import budget_check
from app.shared.audit import audit

router = APIRouter(tags=["Recruitment — Reports"])

_APP_SCOPE = {"emp": "hiring_manager_employee_id", "dept": "department_id", "fac": "facility_id"}


def _period(filt: dict, field: str, date_from: str | None, date_to: str | None) -> None:
    rng = {}
    if date_from:
        rng["$gte"] = dt.datetime.fromisoformat(date_from).replace(tzinfo=dt.timezone.utc)
    if date_to:
        rng["$lt"] = dt.datetime.fromisoformat(date_to).replace(tzinfo=dt.timezone.utc) + dt.timedelta(days=1)
    if rng:
        filt[field] = rng


def _days(a, b) -> float | None:
    if not a or not b:
        return None
    a = a if a.tzinfo else a.replace(tzinfo=dt.timezone.utc)
    b = b if b.tzinfo else b.replace(tzinfo=dt.timezone.utc)
    return round((b - a).total_seconds() / 86400, 1)


def _stats(vals: list[float]) -> dict:
    vals = [v for v in vals if v is not None]
    if not vals:
        return {"count": 0, "average": None, "median": None}
    return {"count": len(vals), "average": round(sum(vals) / len(vals), 1), "median": round(statistics.median(vals), 1)}


async def funnel(filt: dict) -> dict:
    apps = await db.applications.find(filt, {"stage_history": 1, "stage": 1, "status": 1}).to_list(None)
    reached = dict.fromkeys(STAGES, 0)
    for a in apps:
        seen = {h["stage"] for h in a.get("stage_history", [])}
        for s in STAGES:
            if s in seen:
                reached[s] += 1
    rows, prev = [], None
    for s in STAGES:
        n = reached[s]
        rows.append({"stage": s, "reached": n, "current": sum(1 for a in apps if a["stage"] == s),
                     "drop_off": (prev - n) if prev is not None else 0,
                     "conversion_from_previous": round(n * 100 / prev, 1) if prev else None})
        prev = n
    return {"total_applications": len(apps), "stages": rows,
            "rejected": sum(1 for a in apps if a["status"] == "rejected"),
            "withdrawn": sum(1 for a in apps if a["status"] == "withdrawn")}


async def time_to_hire(filt: dict) -> dict:
    apps = await db.applications.find({**filt, "hired_at": {"$ne": None}}).to_list(None)
    reqs = {r["_id"]: r for r in await db.requisitions.find({"_id": {"$in": list({a["requisition_id"] for a in apps})}}).to_list(None)}
    jobs = {j["_id"]: j for j in await db.job_postings.find({"_id": {"$in": list({a["job_id"] for a in apps})}}).to_list(None)}
    rows = []
    for a in apps:
        r, j = reqs.get(a["requisition_id"], {}), jobs.get(a["job_id"], {})
        rows.append({"application_id": a["_id"], "candidate_name": a.get("candidate_name"), "job_title": a.get("job_title"),
                     "department_id": a.get("department_id"),
                     "days_application_to_hire": _days(a.get("submitted_at"), a.get("hired_at")),
                     "days_requisition_to_hire": _days(r.get("approved_at") or r.get("created_at"), a.get("hired_at")),
                     "days_posting_to_hire": _days(j.get("published_at"), a.get("hired_at")),
                     "days_requisition_to_activation": _days(r.get("approved_at") or r.get("created_at"), a.get("activated_at"))})
    return {"summary": {k: _stats([x[k] for x in rows]) for k in ("days_application_to_hire", "days_requisition_to_hire",
                                                                    "days_posting_to_hire", "days_requisition_to_activation")},
            "rows": rows}


async def source_effectiveness(filt: dict) -> dict:
    apps = await db.applications.find(filt, {"source": 1, "stage_history": 1, "status": 1}).to_list(None)
    agg: dict[str, dict] = {}
    for a in apps:
        s = agg.setdefault(a.get("source") or "unknown", {"source": a.get("source") or "unknown", "applications": 0,
                                                           "screened": 0, "interviewed": 0, "offered": 0, "hired": 0})
        seen = {h["stage"] for h in a.get("stage_history", [])}
        s["applications"] += 1
        s["screened"] += "screened" in seen
        s["interviewed"] += "interview" in seen
        s["offered"] += "offer" in seen
        s["hired"] += "hired" in seen
    rows = sorted(agg.values(), key=lambda x: -x["applications"])
    for r in rows:
        r["hire_rate"] = round(r["hired"] * 100 / r["applications"], 1) if r["applications"] else 0.0
    return {"rows": rows}


async def open_requisitions(p: Principal) -> dict:
    filt = p.filter("requisition.create", emp="requested_by_employee_id", dept="department_id", fac="facility_id") \
        if p.has("requisition.create") else {"department_id": "__none__"}
    filt["status"] = {"$in": list(REQ_ACTIVE + REQ_PENDING)}
    reqs = await db.requisitions.find(filt).to_list(None)
    depts = await names("departments", [r["department_id"] for r in reqs])
    dess = await names("designations", [r["designation_id"] for r in reqs])
    today = today_local()
    rows = []
    for r in reqs:
        b = await budget_check(r["department_id"], r["designation_id"], 0)
        created = r["created_at"].date() if r.get("created_at") else today
        rows.append({"requisition_id": r["_id"], "title": r["title"], "status": r["status"],
                     "department": depts.get(r["department_id"]), "designation": dess.get(r["designation_id"]),
                     "headcount": r["headcount"], "filled": r.get("hired_count", 0),
                     "remaining": max(r["headcount"] - r.get("hired_count", 0), 0), "ageing_days": (today - created).days,
                     "sanctioned": b["sanctioned"], "active_employees": b["active_employees"],
                     "committed_open": b["open_requisitions"], "budget_available": b["available"],
                     "over_budget": r.get("over_budget", False)})
    return {"rows": rows, "totals": {"headcount": sum(x["headcount"] for x in rows), "filled": sum(x["filled"] for x in rows),
                                     "remaining": sum(x["remaining"] for x in rows)}}


async def offer_acceptance(filt: dict) -> dict:
    app_ids = await db.applications.distinct("_id", filt)
    offers = await db.offers.find({"application_id": {"$in": app_ids}, "status": {"$nin": ["withdrawn"]}}).to_list(None)
    dess = await names("designations", [o.get("designation_id") for o in offers])
    agg: dict[str, dict] = {}
    for o in offers:
        role = dess.get(o.get("designation_id")) or o.get("role") or "-"
        r = agg.setdefault(role, {"role": role, "sent": 0, "accepted": 0, "declined": 0, "pending": 0})
        r["sent"] += 1
        r["accepted"] += o["status"] == "accepted"
        r["declined"] += o["status"] == "declined"
        r["pending"] += o["status"] in ("sent", "draft", "pending_approval", "approved")
    rows = sorted(agg.values(), key=lambda x: -x["sent"])
    for r in rows:
        r["acceptance_rate"] = round(r["accepted"] * 100 / r["sent"], 1) if r["sent"] else 0.0
    return {"rows": rows}


async def rejections(filt: dict) -> dict:
    apps = await db.applications.find({**filt, "status": {"$in": ["rejected", "withdrawn"]}},
                                      {"candidate_name": 1, "job_title": 1, "status": 1, "stage_history": 1, "closed_reason": 1}).to_list(None)
    rows = []
    for a in apps:
        at = next((h.get("from") for h in reversed(a.get("stage_history") or []) if h.get("stage") in ("rejected", "withdrawn")), None)
        rows.append({"application_id": a["_id"], "candidate": a.get("candidate_name"), "job": a.get("job_title"),
                     "outcome": a["status"], "stage": at, "reason": a.get("closed_reason")})
    return {"rows": rows}


REPORTS = ("funnel", "time-to-hire", "source-effectiveness", "open-requisitions", "offers", "rejections")


@router.get("/recruitment/reports/{key}", summary=f"Reports: {', '.join(REPORTS)}")
async def report(key: str, request: Request, job_id: str | None = None, requisition_id: str | None = None,
                 department_id: str | None = None, date_from: str | None = None, date_to: str | None = None,
                 p: Principal = Depends(require("candidate.view"))):
    if key not in REPORTS:
        raise NotFound(f"Unknown report; available: {REPORTS}")
    filt: dict = p.filter("candidate.view", **_APP_SCOPE)
    for k, v in (("job_id", job_id), ("requisition_id", requisition_id), ("department_id", department_id)):
        if v:
            filt[k] = v
    _period(filt, "submitted_at", date_from, date_to)
    if key == "funnel":
        res = await funnel(filt)
    elif key == "time-to-hire":
        res = await time_to_hire(filt)
    elif key == "source-effectiveness":
        res = await source_effectiveness(filt)
    elif key == "offers":
        res = await offer_acceptance(filt)
    elif key == "rejections":
        res = await rejections(filt)
    else:
        res = await open_requisitions(p)
    await audit("recruitment.report.view", "report", key, actor_id=p.user_id,
                meta={"job_id": job_id, "requisition_id": requisition_id, "from": date_from, "to": date_to}, ip=client_ip(request))
    return {"report": key, **res}


@router.post("/recruitment/reports/{key}/export", summary="Record a report export (the console builds the CSV)")
async def report_export(key: str, request: Request, p: Principal = Depends(require("candidate.view"))):
    if key not in REPORTS:
        raise NotFound(f"Unknown report; available: {REPORTS}")
    await audit("recruitment.report.export", "report", key, actor_id=p.user_id, ip=client_ip(request))
    return {"ok": True}
