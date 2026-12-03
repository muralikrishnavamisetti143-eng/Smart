"""Candidates, applications (ATS pipeline), notes, ratings and interviews."""
from __future__ import annotations

import datetime as dt
import re
from collections import Counter

from fastapi import APIRouter, Depends, File, Request, UploadFile
from pydantic import BaseModel, EmailStr, Field
from pymongo.errors import DuplicateKeyError

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.core_hr.service import employee_brief
from app.modules.recruitment.common import (MANUAL_NEXT, RESUME_TYPES, STAGES, TERMINAL_STAGES, email_candidate,
                                            norm_phone)
from app.shared import files as file_svc, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

router = APIRouter(tags=["Recruitment — Candidates & pipeline"])

_SCOPE = {"emp": "hiring_manager_employee_id", "dept": "department_id", "fac": "facility_id"}


def _ensure_app(p: Principal, perm: str, app: dict) -> None:
    p.ensure_access(perm, employee_id=app.get("hiring_manager_employee_id"), department_id=app.get("department_id"),
                    facility_id=app.get("facility_id"))


# ---- candidate de-duplication ---------------------------------------------------------------
async def find_candidate(email: str | None, phone: str | None) -> dict | None:
    ors = []
    if email:
        ors.append({"email_lower": email.lower().strip()})
    if norm_phone(phone):
        ors.append({"phone_norm": norm_phone(phone)})
    if not ors:
        return None
    return await db.candidates.find_one({"$or": ors, "erased": {"$ne": True}})


async def fuzzy_candidates(name: str) -> list[dict]:
    parts = [p for p in re.split(r"\s+", name.lower().strip()) if len(p) > 1]
    if not parts:
        return []
    rx = "^" + re.escape(parts[0]) + r".*" + (re.escape(parts[-1]) if len(parts) > 1 else "")
    docs = await db.candidates.find({"name_lower": {"$regex": rx}}, {"name": 1, "email": 1}).to_list(10)
    return [{"candidate_id": d["_id"], "name": d["name"]} for d in docs]


async def _employee_match(email: str | None, phone: str | None) -> dict | None:
    ors = []
    if email:
        rx = {"$regex": f"^{re.escape(email.strip())}$", "$options": "i"}
        ors += [{"contact.personal_email": rx}, {"contact.official_email": rx}]
    if phone:
        ors += [{"contact.personal_phone": phone}, {"contact.official_phone": phone}]
    if not ors:
        return None
    return await db.employees.find_one({"$or": ors}, {"lifecycle_state": 1})


async def upsert_candidate(*, name: str, email: str, phone: str | None, source: str, consent_version: str | None,
                           resume_file_id: str | None, actor_id: str | None) -> tuple[dict, bool]:
    """One record per person (email/phone). Returns (candidate, created). Flags rehire / internal movers."""
    existing = await find_candidate(email, phone)
    now = utcnow()
    if existing:
        sets = {"updated_at": now, "name": name, "name_lower": name.lower().strip()}
        if phone and not existing.get("phone"):
            sets.update(phone=phone, phone_norm=norm_phone(phone))
        if resume_file_id:
            sets["resume_file_id"] = resume_file_id
        if consent_version:
            sets.update(consent_version=consent_version, consent_at=now)
        await db.candidates.update_one({"_id": existing["_id"]}, {"$set": sets})
        return {**existing, **sets}, False
    emp = await _employee_match(email, phone)
    cand = {"_id": new_id(), "name": name, "name_lower": name.lower().strip(), "email": email.strip(),
            "email_lower": email.lower().strip(), "phone": phone, "phone_norm": norm_phone(phone),
            "resume_file_id": resume_file_id, "source": source, "consent_version": consent_version,
            "consent_at": now if consent_version else None,
            "prior_employee_id": emp["_id"] if emp and emp.get("lifecycle_state") == "separated" else None,
            "internal_employee_id": emp["_id"] if emp and emp.get("lifecycle_state") in EMPLOYED_STATES else None,
            "created_at": now, "created_by": actor_id, "updated_at": now}
    await db.candidates.insert_one(cand)
    return cand, True


async def create_application(cand: dict, job: dict, *, source: str, consent_version: str | None,
                             actor_id: str | None, cover_note: str | None = None) -> dict:
    req = await db.requisitions.find_one({"_id": job["requisition_id"]}) or {}
    now = utcnow()
    app = {"_id": new_id(), "candidate_id": cand["_id"], "job_id": job["_id"], "requisition_id": job["requisition_id"],
           "department_id": job.get("department_id"), "facility_id": job.get("facility_id"),
           "hiring_manager_employee_id": req.get("requested_by_employee_id"),
           "candidate_name": cand["name"], "job_title": job["title"],
           "stage": "applied", "status": "active", "source": source, "consent_version": consent_version,
           "resume_file_id": cand.get("resume_file_id"), "cover_note": cover_note, "submitted_at": now,
           "stage_history": [{"stage": "applied", "at": now, "by": actor_id, "reason": None}],
           "notes": [], "ratings": [], "recommendations": [], "rehire": bool(cand.get("prior_employee_id")),
           "internal": bool(cand.get("internal_employee_id")), "version": 1, "created_at": now, "updated_at": now}
    try:
        await db.applications.insert_one(app)
    except DuplicateKeyError as exc:
        raise Conflict("This candidate has already applied for this job", code="DUPLICATE_CANDIDATE") from exc
    await publish("application.received", {"application_id": app["_id"], "job_id": job["_id"], "candidate_id": cand["_id"],
                                           "source": source})
    recruiters = await users_with_role("hr_manager", job.get("facility_id")) + await users_with_role("hr_executive", job.get("facility_id"))
    await notify("application.received", user_ids=recruiters, title=f"New application: {job['title']}",
                 body=f"{cand['name']} applied ({source})", data={"application_id": app["_id"], "job_id": job["_id"]},
                 dedupe_key=f"app-recv-{app['_id']}")
    return app


async def active_application(job_id: str, candidate_id: str) -> dict | None:
    return await db.applications.find_one({"job_id": job_id, "candidate_id": candidate_id, "status": "active"})


# ---- stage machine -------------------------------------------------------------------------
async def set_stage(app: dict, stage: str, actor_id: str | None, *, reason: str | None = None,
                    expected_version: int | None = None, ip: str | None = None) -> dict:
    """Low-level stage write (validated by the caller) with optimistic concurrency + history + event + audit."""
    now = utcnow()
    filt: dict = {"_id": app["_id"], "stage": app["stage"], "status": "active"}
    if expected_version is not None:
        filt["version"] = expected_version
    sets: dict = {"stage": stage, "updated_at": now, "stage_changed_at": now}
    if stage in ("rejected", "withdrawn"):
        sets.update(status=stage, closed_reason=reason, closed_at=now)
    elif stage == "hired":
        sets.update(status="hired", hired_at=now)
    res = await db.applications.find_one_and_update(
        filt, {"$set": sets, "$inc": {"version": 1},
               "$push": {"stage_history": {"stage": stage, "from": app["stage"], "at": now, "by": actor_id, "reason": reason}}},
        return_document=True)
    if not res:
        raise Conflict("Application was changed by someone else; reload", code="VERSION_CONFLICT")
    await publish("application.stage.changed", {"application_id": app["_id"], "from": app["stage"], "to": stage,
                                                "job_id": app["job_id"], "candidate_id": app["candidate_id"]})
    await audit("application.stage", "application", app["_id"], actor_id=actor_id, before={"stage": app["stage"]},
                after={"stage": stage, "reason": reason}, ip=ip)
    return res


async def feedback_gate(app_id: str) -> list[str]:
    cfg = await policy.value("recruitment.feedback_gate")
    ivs = await db.interviews.find({"application_id": app_id, "status": {"$ne": "cancelled"}}).to_list(None)
    problems = []
    done = [i for i in ivs if i["status"] == "completed"]
    if len(done) < int(cfg.get("min_interviews", 1)):
        problems.append(f"at least {cfg.get('min_interviews', 1)} completed interview(s) with feedback required")
    if cfg.get("require_all_panel", True):
        for i in ivs:
            if i["status"] != "completed":
                given = {f["interviewer_id"] for f in i.get("feedback", [])}
                problems.append(f"round {i['round']}: feedback pending from {len(set(i['interviewer_ids']) - given)} interviewer(s)")
    return problems


class StageIn(BaseModel):
    stage: str
    reason: str | None = Field(None, max_length=1000)
    version: int | None = None


@router.patch("/applications/{app_id}/stage", summary="Move stage: next stage only, or reject/withdraw (reason) from any stage")
async def move_stage(app_id: str, body: StageIn, request: Request, p: Principal = Depends(require("pipeline.move"))):
    app = await get_or_404(db.applications, app_id, "Application")
    _ensure_app(p, "pipeline.move", app)
    cur = app["stage"]
    if cur in TERMINAL_STAGES:
        raise BusinessRuleError(f"Application is already {cur}", code="INVALID_TRANSITION")
    if body.stage in ("rejected", "withdrawn"):
        if not body.reason:
            raise BusinessRuleError("A reason is required", code="REASON_REQUIRED")
        if cur == "offer":
            live = await db.offers.find_one({"application_id": app_id, "status": {"$in": ["draft", "pending_approval", "approved", "sent"]}})
            if live:
                await db.offers.update_one({"_id": live["_id"]}, {"$set": {"status": "withdrawn", "withdrawn_at": utcnow()}})
    elif body.stage in ("offer", "hired"):
        raise BusinessRuleError("Offer and hired stages are set by the offer flow (generate/send/accept an offer)",
                                code="INVALID_TRANSITION", details={"current": cur, "allowed": _allowed(cur)})
    elif body.stage not in STAGES or MANUAL_NEXT.get(cur) != body.stage:
        raise BusinessRuleError(f"Invalid move {cur} -> {body.stage}; stages cannot be skipped",
                                code="INVALID_TRANSITION", details={"current": cur, "allowed": _allowed(cur)})
    if body.stage == "selected":
        problems = await feedback_gate(app_id)
        if problems:
            raise BusinessRuleError("Interview feedback is incomplete", code="FEEDBACK_INCOMPLETE", details={"missing": problems})
    res = await set_stage(app, body.stage, p.user_id, reason=body.reason, expected_version=body.version, ip=client_ip(request))
    if body.stage in ("rejected", "withdrawn"):
        await db.interviews.update_many({"application_id": app_id, "status": "scheduled"}, {"$set": {"status": "cancelled"}})
    return out(res)


def _allowed(cur: str) -> list[str]:
    nxt = MANUAL_NEXT.get(cur)
    return ([nxt] if nxt else []) + ["rejected", "withdrawn"]


# ---- candidates ----------------------------------------------------------------------------
class CandidateIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: EmailStr
    phone: str | None = Field(None, pattern=r"^\+?[0-9 \-]{7,20}$")
    source: str = Field("referral", max_length=50)
    consent_version: str | None = None
    job_id: str | None = Field(None, description="Optionally create an application for this job")
    current_role: str | None = Field(None, max_length=200)
    experience_years: float | None = Field(None, ge=0, le=60)


def _cand_out(c: dict, *, restricted: bool) -> dict:
    r = out(c)
    r.pop("name_lower", None)
    r.pop("email_lower", None)
    r.pop("phone_norm", None)
    r["resume_url"] = file_svc.signed_url(c["resume_file_id"]) if c.get("resume_file_id") else None
    if not restricted:
        r.pop("prior_employee_id", None)
        r.pop("internal_employee_id", None)
    return r


@router.post("/candidates", status_code=201, summary="Add a sourced candidate (referral/agency/walk-in) with de-dup")
async def create_candidate(body: CandidateIn, request: Request, p: Principal = Depends(require("pipeline.move"))):
    existing = await find_candidate(body.email, body.phone)
    if existing:
        raise Conflict("A candidate with this email/phone already exists; use the existing record",
                       code="DUPLICATE_CANDIDATE", details={"candidate_id": existing["_id"]})
    possible = await fuzzy_candidates(body.name)
    cand, _ = await upsert_candidate(name=body.name, email=body.email, phone=body.phone, source=body.source,
                                     consent_version=body.consent_version, resume_file_id=None, actor_id=p.user_id)
    extra = {k: v for k, v in {"current_role": body.current_role, "experience_years": body.experience_years}.items() if v is not None}
    if extra:
        await db.candidates.update_one({"_id": cand["_id"]}, {"$set": extra})
        cand.update(extra)
    await audit("candidate.create", "candidate", cand["_id"], actor_id=p.user_id, after={"source": body.source}, ip=client_ip(request))
    res = _cand_out(cand, restricted=True)
    res["possible_duplicates"] = possible
    if body.job_id:
        job = await get_or_404(db.job_postings, body.job_id, "Job posting", {"status": "published"})
        res["application"] = out(await create_application(cand, job, source=body.source, consent_version=body.consent_version,
                                                          actor_id=p.user_id))
    return res


@router.post("/candidates/{candidate_id}/resume", summary="Upload / replace a candidate resume (pdf/doc/docx)")
async def upload_resume(candidate_id: str, request: Request, file: UploadFile = File(...), p: Principal = Depends(require("pipeline.move"))):
    await get_or_404(db.candidates, candidate_id, "Candidate")
    stored = await file_svc.save_upload(file, owner_type="candidate_resume", owner_id=candidate_id, uploaded_by=p.user_id,
                                        allowed_types=RESUME_TYPES)
    await db.candidates.update_one({"_id": candidate_id}, {"$set": {"resume_file_id": stored["_id"], "updated_at": utcnow()}})
    await audit("candidate.resume", "candidate", candidate_id, actor_id=p.user_id, ip=client_ip(request))
    return {"resume_file_id": stored["_id"], "resume_url": file_svc.signed_url(stored["_id"])}


@router.get("/candidates")
async def list_candidates(q: str | None = None, source: str | None = None, params: PageParams = Depends(page_params), p: Principal = Depends(require("candidate.view"))):
    filt: dict = {"erased": {"$ne": True}}
    if p.scope_of("candidate.view") != "all":
        ids = await db.applications.distinct("candidate_id", p.filter("candidate.view", **_SCOPE))
        filt["_id"] = {"$in": ids}
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        filt["$or"] = [{"name": rx}, {"email": rx}, {"phone": rx}]
    if source:
        filt["source"] = source
    page = await paginate(db.candidates, filt, params, projection={"name_lower": 0, "email_lower": 0, "phone_norm": 0})
    from app.modules.recruitment.views import enrich_candidate_rows  # local import (cycle)
    await enrich_candidate_rows(page["items"], p)
    return page


@router.get("/candidates/{candidate_id}")
async def get_candidate(candidate_id: str, request: Request, p: Principal = Depends(require("candidate.view"))):
    cand = await get_or_404(db.candidates, candidate_id, "Candidate")
    apps = await db.applications.find({"candidate_id": candidate_id}).to_list(None)
    if p.scope_of("candidate.view") != "all":
        apps = [a for a in apps if p.can_access("candidate.view", employee_id=a.get("hiring_manager_employee_id"),
                                                department_id=a.get("department_id"), facility_id=a.get("facility_id"))]
        if not apps:
            raise Forbidden("You do not have access to this candidate", code="FORBIDDEN")
    await audit("candidate.view", "candidate", candidate_id, actor_id=p.user_id, ip=client_ip(request))
    res = _cand_out(cand, restricted=p.scope_of("candidate.view") == "all")
    res["applications"] = [{k: a.get(k) for k in ("_id", "job_id", "job_title", "stage", "status", "submitted_at")} for a in apps]
    for a in res["applications"]:
        a["id"] = a.pop("_id")
    from app.modules.recruitment.views import candidate_detail_extras  # local import (cycle)
    res.update(await candidate_detail_extras(cand, apps, p))
    return res


# ---- applications ---------------------------------------------------------------------------
class ApplicationIn(BaseModel):
    candidate_id: str
    job_id: str
    source: str = Field("internal", max_length=50)


@router.post("/applications", status_code=201, summary="Add an existing candidate to a job's pipeline")
async def add_application(body: ApplicationIn, request: Request, p: Principal = Depends(require("pipeline.move"))):
    cand = await get_or_404(db.candidates, body.candidate_id, "Candidate")
    job = await get_or_404(db.job_postings, body.job_id, "Job posting")
    if job["status"] != "published":
        raise BusinessRuleError("Job posting is not open", code="JOB_NOT_OPEN")
    if await active_application(job["_id"], cand["_id"]):
        raise Conflict("This candidate is already in this job's pipeline", code="DUPLICATE_CANDIDATE")
    app = await create_application(cand, job, source=body.source, consent_version=cand.get("consent_version"), actor_id=p.user_id)
    await audit("application.create", "application", app["_id"], actor_id=p.user_id, after={"job_id": job["_id"]}, ip=client_ip(request))
    return out(app)


@router.get("/applications", summary="Pipeline list (scoped)")
async def list_applications(job_id: str | None = None, stage: str | None = None, status: str | None = None,
                            requisition_id: str | None = None, params: PageParams = Depends(page_params),
                            p: Principal = Depends(require("candidate.view"))):
    filt: dict = p.filter("candidate.view", **_SCOPE)
    for k, v in (("job_id", job_id), ("requisition_id", requisition_id)):
        if v:
            filt[k] = v
    if stage:
        filt["stage"] = {"$in": stage.split(",")}
    if status:
        filt["status"] = {"$in": status.split(",")}
    page = await paginate(db.applications, filt, params, default_sort="-submitted_at",
                          projection={"notes": 0, "cover_note": 0})
    for i in page["items"]:
        r = i.pop("ratings", []) or []
        i["avg_rating"] = round(sum(x["score"] for x in r) / len(r), 2) if r else None
    from app.modules.recruitment.views import enrich_applications  # local import (cycle)
    await enrich_applications(page["items"])
    return page


@router.get("/applications/{app_id}")
async def get_application(app_id: str, p: Principal = Depends(require("candidate.view"))):
    app = await get_or_404(db.applications, app_id, "Application")
    _ensure_app(p, "candidate.view", app)
    res = out(app)
    r = app.get("ratings") or []
    res["avg_rating"] = round(sum(x["score"] for x in r) / len(r), 2) if r else None
    res["interviews"] = outs(await db.interviews.find({"application_id": app_id}).sort("scheduled_at", 1).to_list(None))
    res["offers"] = outs(await db.offers.find({"application_id": app_id}, {"letter_text": 0}).sort("revision", 1).to_list(None))
    res["resume_url"] = file_svc.signed_url(app["resume_file_id"]) if app.get("resume_file_id") else None
    from app.modules.recruitment.views import enrich_applications  # local import (cycle)
    await enrich_applications([res])
    return res


class NoteIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)


class RatingIn(BaseModel):
    score: int = Field(..., ge=1, le=5)
    criteria: str | None = Field(None, max_length=100)
    comment: str | None = Field(None, max_length=1000)


class RecommendIn(BaseModel):
    recommendation: str = Field(..., pattern="^(advance|hold|reject)$")
    comment: str | None = Field(None, max_length=1000)


@router.post("/applications/{app_id}/notes", status_code=201)
async def add_note(app_id: str, body: NoteIn, p: Principal = Depends(require("candidate.view"))):
    app = await get_or_404(db.applications, app_id, "Application")
    _ensure_app(p, "candidate.view", app)
    note = {"id": new_id(), "text": body.text, "by": p.user_id, "at": utcnow()}
    await db.applications.update_one({"_id": app_id}, {"$push": {"notes": note}})
    return note


@router.post("/applications/{app_id}/ratings", status_code=201)
async def add_rating(app_id: str, body: RatingIn, p: Principal = Depends(require("candidate.view"))):
    app = await get_or_404(db.applications, app_id, "Application")
    _ensure_app(p, "candidate.view", app)
    rating = {"id": new_id(), **body.model_dump(), "by": p.user_id, "at": utcnow()}
    await db.applications.update_one({"_id": app_id}, {"$pull": {"ratings": {"by": p.user_id, "criteria": body.criteria}}})
    await db.applications.update_one({"_id": app_id}, {"$push": {"ratings": rating}})
    return rating


@router.post("/applications/{app_id}/recommend", status_code=201, summary="Hiring manager recommends (cannot move stages)")
async def recommend(app_id: str, body: RecommendIn, request: Request, p: Principal = Depends(require("candidate.view"))):
    app = await get_or_404(db.applications, app_id, "Application")
    _ensure_app(p, "candidate.view", app)
    rec = {"id": new_id(), **body.model_dump(), "by": p.user_id, "at": utcnow(), "stage": app["stage"]}
    await db.applications.update_one({"_id": app_id}, {"$push": {"recommendations": rec}})
    await audit("application.recommend", "application", app_id, actor_id=p.user_id, after=body.model_dump(), ip=client_ip(request))
    return rec


# ---- interviews ------------------------------------------------------------------------------
class InterviewIn(BaseModel):
    round: int = Field(1, ge=1, le=10)
    title: str | None = Field(None, max_length=200)
    interviewer_ids: list[str] = Field(..., min_length=1, description="Employee ids of the panel")
    scheduled_at: dt.datetime
    duration_minutes: int = Field(60, ge=10, le=480)
    mode: str = Field("in_person", pattern="^(in_person|online)$")
    location: str | None = Field(None, max_length=300)
    meeting_link: str | None = Field(None, max_length=500)
    criteria: list[str] | None = None


class InterviewPatch(BaseModel):
    scheduled_at: dt.datetime | None = None
    status: str | None = Field(None, pattern="^(scheduled|cancelled|no_show)$")
    reason: str | None = Field(None, max_length=1000)
    location: str | None = None
    meeting_link: str | None = None


class FeedbackIn(BaseModel):
    scores: dict[str, int] = Field(..., description="criteria -> 1..5")
    recommendation: str = Field(..., pattern="^(proceed|hold|reject)$")
    comments: str | None = Field(None, max_length=4000)
    interviewer_id: str | None = Field(None, description="HR recording on behalf of a panel member")


def _aware(d: dt.datetime) -> dt.datetime:
    return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


async def _notify_interview(iv: dict, app: dict, cand: dict | None, what: str) -> None:
    when = _aware(iv["scheduled_at"]).isoformat()
    where = iv.get("meeting_link") if iv["mode"] == "online" else iv.get("location")
    await notify(f"interview.{what}", employee_ids=iv["interviewer_ids"], channels=("in_app", "email"),
                 title=f"Interview {what}: {app['candidate_name']} — {app['job_title']}",
                 body=f"Round {iv['round']} at {when} ({iv['mode']}) {where or ''}".strip(),
                 data={"interview_id": iv["_id"], "application_id": app["_id"]},
                 dedupe_key=f"iv-{what}-{iv['_id']}-{when}")
    if cand:
        await email_candidate(cand.get("email"), f"Interview {what} — {app['job_title']}",
                              f"Dear {cand['name']},\nYour interview (round {iv['round']}) is {what} for {when}, "
                              f"{'online: ' + (iv.get('meeting_link') or '') if iv['mode'] == 'online' else 'at ' + (iv.get('location') or 'the hospital')}.")


@router.post("/applications/{app_id}/interviews", status_code=201, summary="Schedule an interview with a panel")
async def schedule_interview(app_id: str, body: InterviewIn, request: Request, p: Principal = Depends(require("interview.schedule"))):
    app = await get_or_404(db.applications, app_id, "Application")
    _ensure_app(p, "interview.schedule", app)
    if app["status"] != "active" or app["stage"] not in ("screened", "interview"):
        raise BusinessRuleError("Interviews can be scheduled once the candidate is screened", code="INVALID_TRANSITION")
    if _aware(body.scheduled_at) <= utcnow():
        raise BusinessRuleError("scheduled_at must be in the future", code="VALIDATION_ERROR")
    if body.mode == "online" and not body.meeting_link:
        raise BusinessRuleError("meeting_link is required for online interviews", code="VALIDATION_ERROR")
    panel = list(dict.fromkeys(body.interviewer_ids))
    found = await db.employees.count_documents({"_id": {"$in": panel}, "lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
    if found != len(panel):
        raise BusinessRuleError("Every interviewer must be an active employee", code="VALIDATION_ERROR")
    criteria = body.criteria or (await policy.value("recruitment.interview")).get("criteria", [])
    iv = {"_id": new_id(), "application_id": app_id, "job_id": app["job_id"], "candidate_id": app["candidate_id"],
          "round": body.round, "title": body.title, "interviewer_ids": panel, "scheduled_at": _aware(body.scheduled_at),
          "duration_minutes": body.duration_minutes, "mode": body.mode, "location": body.location,
          "meeting_link": body.meeting_link, "criteria": criteria, "status": "scheduled", "feedback": [], "outcome": None,
          "reschedules": [], "scheduled_by": p.user_id, "created_at": utcnow()}
    await db.interviews.insert_one(iv)
    if app["stage"] == "screened":  # scheduling the first interview moves a screened candidate to Interview
        app = await set_stage(app, "interview", p.user_id, reason=f"{body.title or f'round {body.round}'} interview scheduled",
                              ip=client_ip(request))
    await audit("interview.schedule", "interview", iv["_id"], actor_id=p.user_id,
                after={"application_id": app_id, "round": body.round, "panel": panel}, ip=client_ip(request))
    await publish("interview.scheduled", {"interview_id": iv["_id"], "application_id": app_id, "interviewer_ids": panel,
                                          "scheduled_at": iv["scheduled_at"].isoformat()})
    await _notify_interview(iv, app, await db.candidates.find_one({"_id": app["candidate_id"]}), "scheduled")
    return out(iv)


@router.patch("/interviews/{iv_id}", summary="Reschedule (e.g. after a no-show) or cancel")
async def patch_interview(iv_id: str, body: InterviewPatch, request: Request, p: Principal = Depends(require("interview.schedule"))):
    iv = await get_or_404(db.interviews, iv_id, "Interview")
    app = await get_or_404(db.applications, iv["application_id"], "Application")
    _ensure_app(p, "interview.schedule", app)
    if iv["status"] in ("completed", "cancelled"):
        raise BusinessRuleError(f"Interview already {iv['status']}", code="INVALID_TRANSITION")
    sets: dict = dict(body.model_dump(exclude_none=True, exclude={"scheduled_at", "reason"}).items())
    push = None
    if body.scheduled_at:
        if _aware(body.scheduled_at) <= utcnow():
            raise BusinessRuleError("scheduled_at must be in the future", code="VALIDATION_ERROR")
        sets.update(scheduled_at=_aware(body.scheduled_at), status="scheduled")
        push = {"reschedules": {"from": iv["scheduled_at"], "to": _aware(body.scheduled_at), "reason": body.reason,
                                "by": p.user_id, "at": utcnow()}}
    upd: dict = {"$set": {**sets, "updated_at": utcnow()}}
    if push:
        upd["$push"] = push
    await db.interviews.update_one({"_id": iv_id}, upd)
    await audit("interview.update", "interview", iv_id, actor_id=p.user_id, before={"status": iv["status"]}, after=sets,
                ip=client_ip(request))
    new = await db.interviews.find_one({"_id": iv_id})
    if body.scheduled_at:
        await _notify_interview(new, app, await db.candidates.find_one({"_id": app["candidate_id"]}), "rescheduled")
    return out(new)


def _consolidate(iv: dict) -> dict:
    fb = iv["feedback"]
    all_scores = [s for f in fb for s in f["scores"].values()]
    recs = Counter(f["recommendation"] for f in fb)
    top = recs.most_common()
    rec = "reject" if recs.get("reject", 0) * 2 > len(fb) else (top[0][0] if top and (len(top) == 1 or top[0][1] > top[1][1]) else "hold")
    return {"average_score": round(sum(all_scores) / len(all_scores), 2) if all_scores else None,
            "recommendation": rec, "votes": dict(recs)}


@router.post("/interviews/{iv_id}/feedback", status_code=201, summary="Interviewer submits own structured feedback")
async def submit_feedback(iv_id: str, body: FeedbackIn, request: Request, p: Principal = Depends(get_principal)):
    iv = await get_or_404(db.interviews, iv_id, "Interview")
    if body.interviewer_id and body.interviewer_id != p.employee_id:
        app = await get_or_404(db.applications, iv["application_id"], "Application")
        p.require("interview.schedule")
        _ensure_app(p, "interview.schedule", app)
        interviewer = body.interviewer_id
    else:
        interviewer = p.employee_id
    if not interviewer or interviewer not in iv["interviewer_ids"]:
        raise Forbidden("Only an assigned interviewer can submit feedback for this interview", code="FORBIDDEN")
    if iv["status"] not in ("scheduled",):
        raise BusinessRuleError(f"Interview is {iv['status']}", code="INVALID_TRANSITION")
    if any(f["interviewer_id"] == interviewer for f in iv["feedback"]):
        raise Conflict("Feedback already submitted", code="FEEDBACK_ALREADY_SUBMITTED")
    bad = {k: v for k, v in body.scores.items() if not 1 <= int(v) <= 5}
    if bad or not body.scores:
        raise BusinessRuleError("Scores must be 1..5 for each criterion", code="VALIDATION_ERROR", details=bad or None)
    missing = [c for c in iv.get("criteria", []) if c not in body.scores]
    if missing:
        raise BusinessRuleError("Score every configured criterion", code="VALIDATION_ERROR", details={"missing": missing})
    entry = {"interviewer_id": interviewer, "scores": body.scores, "recommendation": body.recommendation,
             "comments": body.comments, "submitted_by": p.user_id, "submitted_at": utcnow()}
    res = await db.interviews.find_one_and_update({"_id": iv_id, "status": "scheduled", "feedback.interviewer_id": {"$ne": interviewer}},
                                                  {"$push": {"feedback": entry}}, return_document=True)
    if not res:
        raise Conflict("Feedback already submitted", code="FEEDBACK_ALREADY_SUBMITTED")
    if {f["interviewer_id"] for f in res["feedback"]} >= set(res["interviewer_ids"]):
        outcome = _consolidate(res)
        await db.interviews.update_one({"_id": iv_id}, {"$set": {"status": "completed", "outcome": outcome, "completed_at": utcnow()}})
    await audit("interview.feedback", "interview", iv_id, actor_id=p.user_id,
                after={"interviewer_id": interviewer, "recommendation": body.recommendation}, ip=client_ip(request))
    return await _iv_view(await db.interviews.find_one({"_id": iv_id}), p)


async def _iv_view(iv: dict, p: Principal) -> dict:
    """Interviewers see only their own feedback until the panel is complete (blind, configurable)."""
    r = out(iv)
    hr = p.has("interview.schedule") and p.scope_of("interview.schedule") != "self"
    blind = (await policy.value("recruitment.interview")).get("blind_feedback", True)
    if not hr and blind and iv["status"] != "completed":
        r["feedback"] = [f for f in iv["feedback"] if f["interviewer_id"] == p.employee_id]
    return r


@router.get("/interviews/mine", summary="Interviews assigned to me (minimal candidate data)")
async def my_interviews(status: str | None = None, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        return []
    filt: dict = {"interviewer_ids": p.employee_id}
    if status:
        filt["status"] = {"$in": status.split(",")}
    ivs = await db.interviews.find(filt).sort("scheduled_at", 1).to_list(200)
    apps = {a["_id"]: a for a in await db.applications.find({"_id": {"$in": [i["application_id"] for i in ivs]}},
                                                             {"candidate_name": 1, "job_title": 1, "resume_file_id": 1}).to_list(None)}
    res = []
    for iv in ivs:
        v = await _iv_view(iv, p)
        a = apps.get(iv["application_id"], {})
        v["candidate_name"], v["job_title"] = a.get("candidate_name"), a.get("job_title")
        v["resume_url"] = file_svc.signed_url(a["resume_file_id"]) if a.get("resume_file_id") else None
        v["my_feedback_submitted"] = any(f["interviewer_id"] == p.employee_id for f in iv["feedback"])
        res.append(v)
    return res


@router.get("/interviews/{iv_id}")
async def get_interview(iv_id: str, p: Principal = Depends(get_principal)):
    iv = await get_or_404(db.interviews, iv_id, "Interview")
    if p.employee_id not in iv["interviewer_ids"]:
        app = await get_or_404(db.applications, iv["application_id"], "Application")
        p.require("interview.schedule")
        _ensure_app(p, "interview.schedule", app)
    v = await _iv_view(iv, p)
    v["panel"] = await employee_brief(iv["interviewer_ids"])
    return v
