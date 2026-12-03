"""Job postings created from approved requisitions (internal management API)."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new
from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, today_local, utcnow
from app.modules.recruitment.common import REQ_ACTIVE, ensure, slugify
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(tags=["Recruitment — Job postings"])

VISIBILITY = ("internal", "public")


class JobIn(BaseModel):
    requisition_id: str
    title: str | None = Field(None, min_length=2, max_length=200)
    description: str = Field(..., min_length=10, max_length=20000)
    requirements: str | None = Field(None, max_length=10000)
    location: str | None = Field(None, max_length=200)
    type: str | None = Field(None, description="Employment type; defaults to the requisition's")
    channels: list[str] = Field(default_factory=lambda: ["careers_page"])
    visibility: str = Field("public", pattern="^(internal|public)$")
    closing_at: dt.date | None = None


class JobPatch(BaseModel):
    title: str | None = Field(None, min_length=2, max_length=200)
    description: str | None = Field(None, min_length=10, max_length=20000)
    requirements: str | None = Field(None, max_length=10000)
    location: str | None = None
    channels: list[str] | None = None
    visibility: str | None = Field(None, pattern="^(internal|public)$")
    closing_at: dt.date | None = None


class CloseIn(BaseModel):
    reason: str | None = None


def _check_closing(closing_at: str | None) -> None:
    if not closing_at:
        return
    today = today_local()
    d = dt.date.fromisoformat(closing_at)
    if d < today:
        raise BusinessRuleError("closing_at cannot be in the past", code="INVALID_CLOSING_DATE")
    if d > today + dt.timedelta(days=366):
        raise BusinessRuleError("closing_at must be within one year", code="INVALID_CLOSING_DATE")


def _require_approved(req: dict) -> None:
    if req["status"] not in REQ_ACTIVE:
        raise BusinessRuleError(f"Requisition is {req['status']}; only approved requisitions can be posted",
                                code="REQUISITION_NOT_APPROVED")


@router.post("/jobs", status_code=201, summary="Create a job posting (draft) from an approved requisition")
async def create_job(body: JobIn, request: Request, p: Principal = Depends(require("job.publish"))):
    req = await get_or_404(db.requisitions, body.requisition_id, "Requisition")
    ensure(p, "job.publish", req)
    _require_approved(req)
    data = body.model_dump(mode="json")
    _check_closing(data.get("closing_at"))
    jid = new_id()
    title = data.get("title") or req["title"]
    doc = stamp_new({"_id": jid, **data, "title": title, "type": data.get("type") or req.get("employment_type"),
                     "slug": f"{slugify(title)}-{jid[-6:]}", "status": "draft", "published_at": None,
                     "department_id": req["department_id"], "facility_id": req.get("facility_id"),
                     "designation_id": req["designation_id"], "requested_by_employee_id": req.get("requested_by_employee_id")},
                    p.user_id)
    await db.job_postings.insert_one(doc)
    await audit("job.create", "job_posting", jid, actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.get("/jobs")
async def list_jobs(status: str | None = None, requisition_id: str | None = None, visibility: str | None = None,
                    q: str | None = None,
                    params: PageParams = Depends(page_params),
                    p: Principal = Depends(require("job.publish", "candidate.view", any_of=True))):
    perm = "job.publish" if p.has("job.publish") else "candidate.view"
    filt: dict = p.filter(perm, emp="requested_by_employee_id", dept="department_id", fac="facility_id")
    for k, v in (("requisition_id", requisition_id), ("visibility", visibility)):
        if v:
            filt[k] = v
    if status:
        filt["status"] = {"$in": status.split(",")}
    if q:
        import re
        filt = {"$and": [filt, {"title": {"$regex": re.escape(q[:100]), "$options": "i"}}]}
    from app.modules.recruitment.views import enrich_jobs  # local import (cycle)
    page = await paginate(db.job_postings, filt, params)
    await enrich_jobs(page["items"])
    return page


@router.get("/jobs/{job_id}")
async def get_job(job_id: str, p: Principal = Depends(require("job.publish", "candidate.view", any_of=True))):
    job = await get_or_404(db.job_postings, job_id, "Job posting")
    ensure(p, "job.publish" if p.has("job.publish") else "candidate.view", job)
    res = out(job)
    res["application_counts"] = {d["_id"]: d["n"] for d in await (await db.applications.aggregate([
        {"$match": {"job_id": job_id}}, {"$group": {"_id": "$stage", "n": {"$sum": 1}}}])).to_list(None)}
    from app.modules.recruitment.views import enrich_jobs  # local import (cycle)
    return (await enrich_jobs([res]))[0]


@router.patch("/jobs/{job_id}")
async def patch_job(job_id: str, body: JobPatch, request: Request, p: Principal = Depends(require("job.publish"))):
    job = await get_or_404(db.job_postings, job_id, "Job posting")
    ensure(p, "job.publish", job)
    if job["status"] == "closed":
        raise BusinessRuleError("A closed posting cannot be edited", code="INVALID_TRANSITION")
    data = body.model_dump(mode="json", exclude_none=True)
    if "closing_at" in data:
        _check_closing(data["closing_at"])
    await db.job_postings.update_one({"_id": job_id}, {"$set": {**data, "updated_at": utcnow(), "updated_by": p.user_id},
                                                       "$inc": {"version": 1}})
    await audit("job.update", "job_posting", job_id, actor_id=p.user_id, before={k: job.get(k) for k in data}, after=data,
                ip=client_ip(request))
    return out(await db.job_postings.find_one({"_id": job_id}))


@router.post("/jobs/{job_id}/publish", summary="Publish (requires an approved requisition and a valid closing date)")
async def publish_job(job_id: str, request: Request, p: Principal = Depends(require("job.publish"))):
    job = await get_or_404(db.job_postings, job_id, "Job posting")
    ensure(p, "job.publish", job)
    if job["status"] == "published":
        return out(job)
    if job["status"] == "closed":
        raise BusinessRuleError("A closed posting cannot be re-published; create a new posting", code="INVALID_TRANSITION")
    req = await get_or_404(db.requisitions, job["requisition_id"], "Requisition")
    _require_approved(req)
    _check_closing(job.get("closing_at"))
    if not (job.get("title") and job.get("description")):
        raise BusinessRuleError("title and description are required", code="VALIDATION_ERROR")
    now = utcnow()
    await db.job_postings.update_one({"_id": job_id}, {"$set": {"status": "published", "published_at": now,
                                                                "published_by": p.user_id}, "$inc": {"version": 1}})
    if req["status"] == "approved":
        await db.requisitions.update_one({"_id": req["_id"], "status": "approved"}, {
            "$set": {"status": "open", "opened_at": now},
            "$push": {"status_history": {"status": "open", "at": now, "by": p.user_id}}})
    await audit("job.publish", "job_posting", job_id, actor_id=p.user_id, after={"visibility": job["visibility"]},
                ip=client_ip(request))
    await publish("job.published", {"job_id": job_id, "requisition_id": req["_id"], "visibility": job["visibility"],
                                    "slug": job["slug"]})
    return out(await db.job_postings.find_one({"_id": job_id}))


@router.patch("/jobs/{job_id}/close", summary="Close a posting (no further applications)")
async def close_job(job_id: str, request: Request, body: CloseIn | None = None, p: Principal = Depends(require("job.publish"))):
    job = await get_or_404(db.job_postings, job_id, "Job posting")
    ensure(p, "job.publish", job)
    if job["status"] == "closed":
        return out(job)
    reason = (body or CloseIn()).reason
    await db.job_postings.update_one({"_id": job_id}, {"$set": {"status": "closed", "closed_at": utcnow(),
                                                                "closed_by": p.user_id, "close_reason": reason},
                                                       "$inc": {"version": 1}})
    await audit("job.close", "job_posting", job_id, actor_id=p.user_id, before={"status": job["status"]},
                after={"status": "closed", "reason": reason}, ip=client_ip(request))
    return out(await db.job_postings.find_one({"_id": job_id}))
