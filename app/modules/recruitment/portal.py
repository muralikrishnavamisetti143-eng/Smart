"""Public job portal (Section 31.4) + candidate secure-link endpoints (offer response, pre-boarding).

Unauthenticated, rate-limited per client IP, strictly validated, minimal output: no internal data.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, File, Form, Request, UploadFile
from pydantic import BaseModel, EmailStr, Field, ValidationError

from app.core import ratelimit
from app.core.database import db
from app.core.deps import client_ip
from app.core.errors import BusinessRuleError, Conflict, NotFound, ValidationFailed
from app.core.utils import today_local
from app.modules.recruitment import offers as offer_svc, onboarding as ob_svc, pipeline
from app.modules.recruitment.common import RESUME_TYPES, names
from app.shared import files as file_svc, policy
from app.shared.audit import audit

router = APIRouter(prefix="/portal", tags=["Public job portal"])

_PUBLIC_FIELDS = {"_id": 1, "slug": 1, "title": 1, "location": 1, "type": 1, "closing_at": 1, "published_at": 1,
                  "department_id": 1, "facility_id": 1, "description": 1, "requirements": 1}
SOURCES = ("careers_page", "job_board", "referral", "social", "agency", "walk_in", "other")


async def _limit(request: Request, bucket: str) -> None:
    cfg = await policy.value("recruitment.portal")
    lim, win = int(cfg.get(f"{bucket}_limit", 60)), int(cfg.get(f"{bucket}_window_seconds", 60))
    ratelimit.check(f"portal.{bucket}:{client_ip(request) or 'unknown'}", lim, win)


def _open_filter() -> dict:
    today = today_local().isoformat()
    return {"status": "published", "visibility": "public",
            "$or": [{"closing_at": None}, {"closing_at": {"$exists": False}}, {"closing_at": {"$gte": today}}]}


async def _public(jobs: list[dict], *, detail: bool = False) -> list[dict]:
    depts = await names("departments", [j.get("department_id") for j in jobs])
    facs = await names("facilities", [j.get("facility_id") for j in jobs])
    res = []
    for j in jobs:
        r = {"id": j["_id"], "slug": j["slug"], "title": j["title"], "location": j.get("location") or facs.get(j.get("facility_id")),
             "department": depts.get(j.get("department_id")), "department_name": depts.get(j.get("department_id")),
             "department_id": j.get("department_id"), "facility_id": j.get("facility_id"),
             "facility_name": facs.get(j.get("facility_id")), "employment_type": j.get("type"),
             "closing_at": j.get("closing_at"), "published_at": j.get("published_at"),
             "description": j.get("description") if detail else (j.get("description") or "")[:400],
             "requirements": j.get("requirements") or ""}
        res.append(r)
    return res


@router.get("/privacy-notice", summary="Candidate privacy notice (version must be echoed back when applying)")
async def privacy_notice(request: Request):
    await _limit(request, "read")
    n = await policy.value("recruitment.privacy_notice")
    return {"version": n.get("version"), "text": n.get("text")}


@router.get("/jobs", summary="Active public job openings")
async def portal_jobs(request: Request, q: str | None = None, department_id: str | None = None,
                      facility_id: str | None = None, employment_type: str | None = None, page: int = 1, page_size: int = 20):
    await _limit(request, "read")
    page, page_size = max(page, 1), min(max(page_size, 1), 50)
    base = _open_filter()
    filt = dict(base)
    if q:
        import re
        filt["title"] = {"$regex": re.escape(q[:100]), "$options": "i"}
    for k, v in (("department_id", department_id), ("facility_id", facility_id), ("type", employment_type)):
        if v:
            filt[k] = str(v)[:64]
    total = await db.job_postings.count_documents(filt)
    jobs = await db.job_postings.find(filt, _PUBLIC_FIELDS).sort("published_at", -1).skip((page - 1) * page_size).limit(page_size).to_list(None)
    every = await db.job_postings.find(base, {"department_id": 1, "facility_id": 1}).to_list(500)
    depts = await names("departments", [j.get("department_id") for j in every])
    facs = await names("facilities", [j.get("facility_id") for j in every])
    facets = {"departments": [{"id": k, "name": v} for k, v in sorted(depts.items(), key=lambda x: x[1] or "")],
              "facilities": [{"id": k, "name": v} for k, v in sorted(facs.items(), key=lambda x: x[1] or "")]}
    return {"items": await _public(jobs), "total": total, "page": page, "page_size": page_size, "facets": facets}


@router.get("/jobs/{slug}", summary="Public job detail by slug (with the privacy notice)")
async def portal_job(slug: str, request: Request):
    await _limit(request, "read")
    job = await db.job_postings.find_one({**_open_filter(), "slug": slug[:120]})
    if not job:
        raise NotFound("Job not found or no longer open")
    res = (await _public([job], detail=True))[0]
    n = await policy.value("recruitment.privacy_notice")
    res["privacy_notice"] = {"version": n.get("version"), "text": n.get("text")}
    return res


class ApplyIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: EmailStr
    phone: str = Field(..., pattern=r"^\+?[0-9 \-]{7,20}$")
    consent: bool
    consent_version: str = Field(..., min_length=1, max_length=40)
    source: str = Field("careers_page", max_length=30)
    cover_note: str | None = Field(None, max_length=2000)


@router.post("/jobs/{job_id}/apply", status_code=201, summary="Apply with resume (pdf/doc/docx) + consent")
async def apply(job_id: str, request: Request, name: str = Form(...), email: str = Form(...), phone: str = Form(...),
                consent: bool = Form(...), consent_version: str = Form(...), source: str = Form("careers_page"),
                cover_note: str | None = Form(None), resume: UploadFile = File(...)):
    await _limit(request, "apply")
    try:
        data = ApplyIn(name=name.strip(), email=email.strip(), phone=phone.strip(), consent=consent,
                       consent_version=consent_version.strip(), source=source, cover_note=cover_note)
    except ValidationError as exc:
        raise ValidationFailed("Invalid application", code="validation_failed",
                               details=[{"loc": list(e["loc"]), "msg": e["msg"]} for e in exc.errors()]) from exc
    if data.source not in SOURCES:
        data.source = "other"
    notice = await policy.value("recruitment.privacy_notice")
    if not data.consent:
        raise BusinessRuleError("You must accept the privacy notice to apply", code="CONSENT_REQUIRED")
    if data.consent_version != notice.get("version"):
        raise BusinessRuleError("The privacy notice has changed; please review and accept the current version",
                                code="CONSENT_VERSION_MISMATCH", details={"current_version": notice.get("version")})
    job = await db.job_postings.find_one({**_open_filter(), "_id": job_id})
    if not job:
        raise NotFound("Job not found or no longer open")
    existing = await pipeline.find_candidate(data.email, data.phone)
    if existing and await pipeline.active_application(job_id, existing["_id"]):
        raise Conflict("You have already applied for this job", code="DUPLICATE_CANDIDATE")
    stored = await file_svc.save_upload(resume, owner_type="candidate_resume", owner_id=None, uploaded_by=None,
                                        allowed_types=RESUME_TYPES)
    cand, _ = await pipeline.upsert_candidate(name=data.name, email=data.email, phone=data.phone, source=data.source,
                                              consent_version=data.consent_version, resume_file_id=stored["_id"], actor_id=None)
    await db.files.update_one({"_id": stored["_id"]}, {"$set": {"owner_id": cand["_id"]}})
    app = await pipeline.create_application(cand, job, source=data.source, consent_version=data.consent_version,
                                            actor_id=None, cover_note=data.cover_note)
    await audit("portal.apply", "application", app["_id"], actor_id=None,
                after={"job_id": job_id, "source": data.source, "consent_version": data.consent_version}, ip=client_ip(request))
    return {"application_id": app["_id"], "reference": app["_id"][-8:].upper(), "status": "received", "job_title": job["title"],
            "message": "Thank you — your application has been received."}


# ---- candidate offer response (secure link) ---------------------------------------------------
class OfferRespondIn(BaseModel):
    reason: str | None = Field(None, max_length=1000)


@router.get("/offers/{token}", summary="Candidate views their offer letter")
async def portal_offer(token: str, request: Request):
    await _limit(request, "preboarding")
    o = await offer_svc.offer_from_token(token)
    return {"role": o["role"], "joining_date": o["joining_date"], "expires_on": o["expires_on"], "status": o["status"],
            "letter": o["letter_text"]}


@router.post("/offers/{token}/accept")
async def portal_offer_accept(token: str, request: Request):
    await _limit(request, "preboarding")
    o = await offer_svc.offer_from_token(token)
    res = await offer_svc.respond(o, True, via="candidate_portal", actor_user_id=None, ip=client_ip(request))
    return {"status": res["status"], "message": "Thank you — we look forward to welcoming you."}


@router.post("/offers/{token}/decline")
async def portal_offer_decline(token: str, request: Request, body: OfferRespondIn | None = None):
    await _limit(request, "preboarding")
    o = await offer_svc.offer_from_token(token)
    res = await offer_svc.respond(o, False, via="candidate_portal", actor_user_id=None,
                                  reason=(body or OfferRespondIn()).reason, ip=client_ip(request))
    return {"status": res["status"]}


# ---- pre-boarding (secure link, no account) -------------------------------------------------
@router.get("/preboarding/{token}", summary="Joiner's pre-boarding checklist and form")
async def preboarding(token: str, request: Request):
    await _limit(request, "preboarding")
    ob = await ob_svc.ob_from_token(token)
    docs = await db.onboarding_documents.find({"onboarding_id": ob["_id"], "superseded": {"$ne": True}}).to_list(None)
    by_type = {d["document_type"]: d for d in docs}
    creds = await db.credential_verifications.find({"onboarding_id": ob["_id"]}).to_list(None)
    view = ob_svc._ob_out(ob)
    from app.modules.recruitment.views import onboarding_items
    items = await onboarding_items(ob, None)
    app = await db.applications.find_one({"_id": ob.get("application_id")}, {"job_title": 1}) or {}
    return {"candidate_name": ob.get("candidate_name"), "joining_date": ob.get("doj"), "status": ob["status"],
            "form": view["details"],
            "documents": [{"type": d["type"], "label": d.get("label"), "mandatory": d.get("mandatory", False),
                           "status": by_type.get(d["type"], {}).get("status", "missing"),
                           "remarks": by_type.get(d["type"], {}).get("remarks")} for d in ob.get("required_documents", [])],
            "credentials_required": ob.get("required_credentials", []),
            "credentials": [{"id": c["_id"], "type": c["type"], "name": c["name"], "status": c["verification_status"],
                             "remarks": c.get("remarks")} for c in creds],
            # console/portal UI shape (pre-boarding page)
            "job_title": app.get("job_title"), "department_name": items["department_name"], "clinical": bool(ob.get("clinical")),
            "ui_status": items["ui_status"], "personal_details": items["personal_details"],
            "document_items": [{k: d[k] for k in ("id", "label", "mandatory", "status", "file_name", "reject_reason")}
                               for d in items["ui_documents"]],
            "credential_items": [{k: c[k] for k in ("id", "label", "issuing_body", "verification_status", "evidence_name",
                                                    "mandatory", "reject_reason")} for c in items["ui_credentials"]],
            "tasks": [{"name": t["name"], "due_date": t["due_date"], "status": t["status"]} for t in items["ui_tasks"]]}


@router.put("/preboarding/{token}/form", summary="Joiner fills / updates their details")
async def preboarding_form(token: str, body: ob_svc.PreboardingForm, request: Request):
    await _limit(request, "preboarding")
    ob = await ob_svc.ob_from_token(token)
    ob = await ob_svc.save_form(ob, body, None, "portal")
    return {"saved": True, "form": ob_svc._ob_out(ob)["details"]}


@router.post("/preboarding/{token}/documents", status_code=201, summary="Joiner uploads a document (pdf/jpeg/png)")
async def preboarding_document(token: str, request: Request, document_type: str = Form(..., max_length=40),
                               file: UploadFile = File(...)):
    await _limit(request, "preboarding")
    ob = await ob_svc.ob_from_token(token)
    doc = await ob_svc.add_document(ob, document_type, file, via="portal", actor_id=None)
    return {"id": doc["_id"], "document_type": doc["document_type"], "status": doc["status"], "version": doc["version"]}


@router.post("/preboarding/{token}/credentials", status_code=201, summary="Joiner submits a credential (+ evidence) for verification")
async def preboarding_credential(token: str, request: Request, type: str | None = Form(None), name: str | None = Form(None),
                                 credential_id: str | None = Form(None, max_length=80),
                                 issuing_body: str | None = Form(None), number: str | None = Form(None),
                                 issue_date: dt.date | None = Form(None), expiry_date: dt.date | None = Form(None),
                                 evidence: UploadFile | None = File(None)):
    await _limit(request, "preboarding")
    ob = await ob_svc.ob_from_token(token)
    if credential_id and (not type or not name):  # (re)submission against a listed item
        if credential_id.startswith("req:"):
            rc = next((x for x in ob.get("required_credentials", []) if x["type"] == credential_id[4:]), None)
            if not rc:
                raise NotFound("Credential not found")
            type, name = type or rc["type"], name or rc.get("name") or rc["type"]
        else:
            prev = await db.credential_verifications.find_one({"_id": credential_id, "onboarding_id": ob["_id"]})
            if not prev:
                raise NotFound("Credential not found")
            if prev["verification_status"] == "verified":
                raise BusinessRuleError("This credential is already verified", code="INVALID_TRANSITION")
            type, name = type or prev["type"], name or prev["name"]
    if not type or not name:
        raise BusinessRuleError("type and name are required", code="VALIDATION_ERROR")
    try:
        body = ob_svc.CredentialIn(type=type, name=name, issuing_body=issuing_body, number=number, issue_date=issue_date,
                                   expiry_date=expiry_date)
    except ValidationError as exc:
        raise ValidationFailed("Invalid credential", details=[{"loc": list(e["loc"]), "msg": e["msg"]} for e in exc.errors()]) from exc
    cred = await ob_svc.add_credential(ob, body, evidence, via="portal", actor_id=None)
    return {"id": cred["_id"], "type": cred["type"], "status": cred["verification_status"]}
