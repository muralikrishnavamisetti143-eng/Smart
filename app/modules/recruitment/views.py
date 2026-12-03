"""UI read models for the web console + the small endpoints the console needs that the core flow lacks.

The enrich_* helpers ADD presentation fields (names, counts, allowed actions, mapped statuses) to the records the
existing endpoints return; they never remove or rename stored fields.  New endpoints here:
  GET  /recruitment/dashboard            POST /requisitions/{id}/review
  GET  /interviews                       GET  /offers          GET /offer-templates
  POST /offers/preview                   POST /offers/{id}/revise
  POST /candidates/{id}/notes            PATCH /candidates/{id}               (candidate-level note / rating)
  PATCH /onboarding/{id}/background-check
  PATCH /onboarding/{id}/documents/{key} (verify / reject by document type or id)
  POST /onboarding/{id}/credentials/{credential_id}/evidence  (attach evidence file to a credential)
"""
from __future__ import annotations

import datetime as dt
import re
from decimal import Decimal

from fastapi import APIRouter, Depends, File, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.security import decrypt
from app.core.utils import money, new_id, out, outs, today_local, utcnow
from app.modules.recruitment.common import DOC_TYPES, LICENCE_TYPES, REQ_ACTIVE, REQ_PENDING, STAGES, names
from app.shared import files as file_svc, workflow as wf
from app.shared.audit import audit
from app.shared.notifications import render

router = APIRouter(tags=["Recruitment — Console views"])

_APP_SCOPE = {"emp": "hiring_manager_employee_id", "dept": "department_id", "fac": "facility_id"}
_REQ_SCOPE = {"emp": "requested_by_employee_id", "dept": "department_id", "fac": "facility_id"}


# ---- small lookups -----------------------------------------------------------------------------
def _and(*filters: dict) -> dict:
    parts = [f for f in filters if f]
    return {} if not parts else parts[0] if len(parts) == 1 else {"$and": parts}


def _iso(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, dt.datetime):
        return (v if v.tzinfo else v.replace(tzinfo=dt.timezone.utc)).isoformat()
    return str(v)


async def emp_refs(emp_ids) -> dict[str, dict]:
    ids = list({i for i in emp_ids if i})
    if not ids:
        return {}
    docs = await db.employees.find({"_id": {"$in": ids}}, {"employee_code": 1, "identity": 1, "employment": 1}).to_list(None)
    depts = await names("departments", [d.get("employment", {}).get("department_id") for d in docs])
    dess = await names("designations", [d.get("employment", {}).get("designation_id") for d in docs])
    res = {}
    for d in docs:
        i, e = d.get("identity", {}), d.get("employment", {})
        res[d["_id"]] = {"id": d["_id"], "employee_code": d.get("employee_code") or "",
                         "name": " ".join(filter(None, [i.get("first_name"), i.get("last_name")])),
                         "department": depts.get(e.get("department_id")), "designation": dess.get(e.get("designation_id")),
                         "photo_url": None}
    return res


async def user_names(user_ids) -> dict[str, str]:
    ids = list({i for i in user_ids if i})
    if not ids:
        return {}
    users = await db.users.find({"_id": {"$in": ids}}, {"employee_id": 1, "email": 1, "username": 1}).to_list(None)
    refs = await emp_refs([u.get("employee_id") for u in users])
    return {u["_id"]: (refs.get(u.get("employee_id"), {}).get("name") or u.get("username") or u.get("email") or "User")
            for u in users}


def _has_any(p: Principal, *perms: str) -> str | None:
    return next((x for x in perms if p.has(x)), None)


def _app_filter(p: Principal) -> dict | None:
    """Applications the caller may see (None = none)."""
    return p.filter("candidate.view", **_APP_SCOPE) if p.has("candidate.view") else None


# ---- requisitions ------------------------------------------------------------------------------
_REQ_LABEL = {"draft": "Created (draft)", "submitted": "Submitted for approval", "under_review": "Taken under review",
              "approved": "Approved", "rejected": "Rejected", "open": "Published — open", "filled": "Filled — headcount reached",
              "closed": "Closed"}


def req_no(r: dict) -> str:
    rid = r.get("id") or r.get("_id") or ""
    return r.get("req_no") or f"REQ-{rid[-6:].upper()}"


async def enrich_requisitions(items: list[dict], p: Principal) -> list[dict]:
    from app.modules.recruitment.requisitions import budget_check  # local import (cycle)
    if not items:
        return items
    facs = await names("facilities", [r.get("facility_id") for r in items])
    depts = await names("departments", [r.get("department_id") for r in items])
    dess = await names("designations", [r.get("designation_id") for r in items])
    grades = {g["_id"]: g.get("code") for g in await db.grades.find({"_id": {"$in": [r.get("grade_id") for r in items if r.get("grade_id")]}}, {"code": 1}).to_list(None)}
    refs = await emp_refs([r.get("requested_by_employee_id") for r in items])
    actors = await user_names([h.get("by") for r in items for h in r.get("status_history", [])] +
                              [r.get("approved_by") for r in items] + [r.get("rejected_by") for r in items])
    jobs: dict[str, list[str]] = {}
    for j in await db.job_postings.find({"requisition_id": {"$in": [r["id"] for r in items]}}, {"requisition_id": 1}).to_list(None):
        jobs.setdefault(j["requisition_id"], []).append(j["_id"])
    manage, creator, approver_perm = p.has("job.publish"), p.has("requisition.create"), p.has("requisition.approve")
    for r in items:
        remaining = max(r["headcount"] - r.get("hired_count", 0), 0)
        b = await budget_check(r["department_id"], r["designation_id"], remaining, exclude_req_id=r["id"])
        mine = bool(r.get("requested_by") and r["requested_by"] == p.user_id)
        approver = approver_perm and not mine
        st = r["status"]
        hist = []
        for n, h in enumerate(r.get("status_history", [])):
            note = None
            if h["status"] == "rejected":
                note = r.get("rejection_reason")
            elif h["status"] == "submitted" and r.get("over_budget"):
                note = f"Over budget — override: {r.get('override_justification')}"
            elif h["status"] == "closed":
                note = r.get("close_reason")
            hist.append({"id": f"{r['id']}-{n}", "at": _iso(h.get("at")), "by_name": actors.get(h.get("by"), "System"),
                         "action": _REQ_LABEL.get(h["status"], h["status"]), "note": note})
        last_comment = next((a.get("comment") for a in reversed(r.get("approvals") or []) if a.get("comment")), None)
        r.update({
            "req_no": req_no(r), "facility_name": facs.get(r.get("facility_id")), "department_name": depts.get(r["department_id"]),
            "designation_name": dess.get(r["designation_id"]), "grade_code": grades.get(r.get("grade_id")),
            "filled_count": r.get("hired_count", 0), "justification": r.get("justification") or "",
            "ui_budget": {"sanctioned": b["sanctioned"] or 0, "current": b["active_employees"],
                          "in_pipeline": b["open_requisitions"], "requested": remaining, "over_budget": b["over_budget"],
                          "budget_configured": b["budget_configured"]},
            "over_budget_reason": r.get("override_justification"),
            "requested_by_ref": refs.get(r.get("requested_by_employee_id")),
            "decision_comment": r.get("rejection_reason") or last_comment,
            "decided_by_name": actors.get(r.get("rejected_by") or r.get("approved_by")),
            "job_ids": jobs.get(r["id"], []), "history": hist,
            "can": {"edit": creator and st in ("draft", "rejected") and (mine or manage),
                    "submit": creator and st in ("draft", "rejected") and (mine or manage),
                    "review": approver and st == "submitted",
                    "approve": approver and st in REQ_PENDING,
                    "publish": manage and st in REQ_ACTIVE,
                    "close": (manage or approver_perm) and st in ("draft", "approved", "open")},
        })
    return items


@router.post("/requisitions/{req_id}/review", summary="Approver takes a submitted requisition under review")
async def review_requisition(req_id: str, request: Request, p: Principal = Depends(require("requisition.approve"))):
    req = await get_or_404(db.requisitions, req_id, "Requisition")
    p.ensure_access("requisition.approve", employee_id=req.get("requested_by_employee_id"),
                    department_id=req.get("department_id"), facility_id=req.get("facility_id"))
    if req.get("requested_by") == p.user_id:
        raise Forbidden("You cannot review your own requisition", code="SELF_APPROVAL_FORBIDDEN")
    if req["status"] != "submitted":
        raise BusinessRuleError(f"Only submitted requisitions can be taken under review (is {req['status']})",
                                code="INVALID_TRANSITION")
    await db.requisitions.update_one({"_id": req_id, "status": "submitted"}, {
        "$set": {"status": "under_review", "reviewed_by": p.user_id, "updated_at": utcnow()}, "$inc": {"version": 1},
        "$push": {"status_history": {"status": "under_review", "at": utcnow(), "by": p.user_id}}})
    await audit("requisition.review", "requisition", req_id, actor_id=p.user_id, before={"status": "submitted"},
                after={"status": "under_review"}, ip=client_ip(request))
    res = out(await db.requisitions.find_one({"_id": req_id}))
    return (await enrich_requisitions([res], p))[0]


# ---- jobs -------------------------------------------------------------------------------------
async def enrich_jobs(items: list[dict]) -> list[dict]:
    if not items:
        return items
    reqs = {r["_id"]: r for r in await db.requisitions.find({"_id": {"$in": [j.get("requisition_id") for j in items]}}).to_list(None)}
    depts = await names("departments", [j.get("department_id") for j in items])
    counts: dict[str, dict] = {}
    totals: dict[str, int] = {}
    async for a in db.applications.find({"job_id": {"$in": [j["id"] for j in items]}}, {"job_id": 1, "stage": 1, "status": 1}):
        totals[a["job_id"]] = totals.get(a["job_id"], 0) + 1
        if a["status"] in ("active", "hired") and a["stage"] in STAGES:
            c = counts.setdefault(a["job_id"], dict.fromkeys(STAGES, 0))
            c[a["stage"]] += 1
    for j in items:
        r = reqs.get(j.get("requisition_id"), {})
        j.update({"req_no": req_no(r) if r else None, "department_name": depts.get(j.get("department_id")),
                  "employment_type": j.get("type") or r.get("employment_type") or "permanent",
                  "requirements": j.get("requirements") or "", "location": j.get("location") or "",
                  "headcount": r.get("headcount", 1), "application_count": totals.get(j["id"], 0),
                  "stage_counts": counts.get(j["id"], dict.fromkeys(STAGES, 0))})
    return items


# ---- applications ------------------------------------------------------------------------------
_OFFER_UI = {"sent": "sent", "accepted": "accepted", "declined": "declined", "draft": "sent", "pending_approval": "sent",
             "approved": "sent", "withdrawn": "superseded", "expired": "superseded", "approval_rejected": "superseded"}


def pipeline_stage(a: dict) -> str:
    """Last real pipeline stage (rejected/withdrawn applications keep the stage they were closed at)."""
    if a.get("stage") in STAGES:
        return a["stage"]
    for h in reversed(a.get("stage_history") or []):
        if h.get("stage") in STAGES:
            return h["stage"]
    return "applied"


def _stage_action(h: dict) -> str:
    s = h.get("stage")
    if s == "applied":
        return "Applied" if not h.get("by") else "Added by recruiter"
    if s in ("rejected", "withdrawn"):
        return s.capitalize()
    return f"Moved to {s}"


async def enrich_applications(items: list[dict]) -> list[dict]:
    if not items:
        return items
    ids = [a["id"] for a in items]
    cands = {c["_id"]: c for c in await db.candidates.find({"_id": {"$in": [a["candidate_id"] for a in items]}}).to_list(None)}
    depts = await names("departments", [a.get("department_id") for a in items])
    per_cand: dict[str, int] = {}
    async for x in db.applications.find({"candidate_id": {"$in": list(cands)}}, {"candidate_id": 1}):
        per_cand[x["candidate_id"]] = per_cand.get(x["candidate_id"], 0) + 1
    ivs: dict[str, list] = {}
    async for iv in db.interviews.find({"application_id": {"$in": ids}, "status": {"$ne": "cancelled"}},
                                       {"application_id": 1, "interviewer_ids": 1, "feedback.interviewer_id": 1, "status": 1}):
        ivs.setdefault(iv["application_id"], []).append(iv)
    offers: dict[str, dict] = {}
    async for o in db.offers.find({"application_id": {"$in": ids}}, {"application_id": 1, "status": 1, "revision": 1}).sort("revision", 1):
        offers[o["application_id"]] = o
    actors = await user_names([h.get("by") for a in items for h in a.get("stage_history", [])])
    for a in items:
        c = cands.get(a["candidate_id"], {})
        mine = ivs.get(a["id"], [])
        pending = sum(len(set(i["interviewer_ids"]) - {f["interviewer_id"] for f in i.get("feedback", [])})
                      for i in mine if i["status"] != "no_show")
        o = offers.get(a["id"])
        hist = a.get("stage_history") or []
        a.update({
            "candidate": {"id": a["candidate_id"], "name": c.get("name") or a.get("candidate_name") or "Unknown",
                          "email": c.get("email"), "phone": c.get("phone"), "current_role": c.get("current_role"),
                          "experience_years": c.get("experience_years"), "rating": c.get("rating")},
            "department_name": depts.get(a.get("department_id")), "pipeline_stage": pipeline_stage(a),
            "stage_entered_at": _iso(a.get("stage_changed_at") or a.get("submitted_at")),
            "flags": {"duplicate": per_cand.get(a["candidate_id"], 0) > 1, "rehire": bool(a.get("rehire"))},
            "close_reason": a.get("closed_reason"), "interviews_total": len(mine), "feedback_pending": pending,
            "offer_status": _OFFER_UI.get(o["status"]) if o else None,
            "history": [{"id": f"{a['id']}-{n}", "at": _iso(h.get("at")),
                         "by_name": actors.get(h.get("by"), "Candidate" if h.get("stage") == "applied" else "System"),
                         "action": _stage_action(h), "note": h.get("reason")} for n, h in enumerate(hist)],
        })
    return items


# ---- interviews --------------------------------------------------------------------------------
async def enrich_interviews(items: list[dict], p: Principal | None) -> list[dict]:
    from app.shared import policy
    if not items:
        return items
    apps = {a["_id"]: a for a in await db.applications.find({"_id": {"$in": [i["application_id"] for i in items]}},
                                                             {"candidate_id": 1, "candidate_name": 1, "job_title": 1}).to_list(None)}
    refs = await emp_refs([e for i in items for e in i.get("interviewer_ids", [])])
    hr = bool(p and p.has("interview.schedule") and p.scope_of("interview.schedule") != "self")
    blind = (await policy.value("recruitment.interview")).get("blind_feedback", True)
    me = p.employee_id if p else None
    for i in items:
        a = apps.get(i["application_id"], {})
        fb = i.get("feedback") or []
        given = {f["interviewer_id"] for f in fb}
        visible = fb if (hr or not blind or i["status"] == "completed") else [f for f in fb if f["interviewer_id"] == me]
        scores = [s for f in fb for s in f["scores"].values()]
        mine = bool(me and me in i.get("interviewer_ids", []))
        i.update({
            "candidate_id": a.get("candidate_id") or i.get("candidate_id"), "candidate_name": a.get("candidate_name") or "Unknown",
            "job_title": a.get("job_title") or "—", "round_no": i.get("round"),
            "round": i.get("title") or f"Round {i.get('round')}", "duration_min": i.get("duration_minutes", 60),
            "interviewers": [refs[e] for e in i.get("interviewer_ids", []) if e in refs],
            "feedback": [{"interviewer_id": f["interviewer_id"], "interviewer_name": refs.get(f["interviewer_id"], {}).get("name", ""),
                          "scores": f["scores"], "comments": f.get("comments") or "", "recommendation": f["recommendation"],
                          "submitted_at": _iso(f.get("submitted_at"))} for f in visible],
            "feedback_pending": [refs.get(e, {}).get("name", e) for e in i.get("interviewer_ids", []) if e not in given],
            "average_score": round(sum(scores) / len(scores), 1) if hr and scores else None,
            "my_feedback_due": mine and i["status"] == "scheduled" and me not in given,
            "is_my_interview": mine,
        })
    return items


@router.get("/interviews", summary="Interviews visible to the caller (own panels + scoped pipeline)")
async def list_interviews(status: str | None = None, mine: bool = False, application_id: str | None = None,
                          params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    ors = [{"interviewer_ids": p.employee_id}] if p.employee_id else []
    if not mine:
        af = _app_filter(p)
        if af is not None:
            ors.append({} if not af else {"application_id": {"$in": await db.applications.distinct("_id", af)}})
    if not ors:
        return {"items": [], "total": 0, "page": params.page, "page_size": params.page_size}
    filt: dict = {} if {} in ors else {"$or": ors}
    if status:
        filt = _and(filt, {"status": {"$in": status.split(",")}})
    if application_id:
        filt = _and(filt, {"application_id": application_id})
    total = await db.interviews.count_documents(filt)
    docs = await db.interviews.find(filt).sort("scheduled_at", -1).skip(params.skip).limit(params.page_size).to_list(None)
    return {"items": await enrich_interviews(outs(docs), p), "total": total, "page": params.page, "page_size": params.page_size}


# ---- offers ------------------------------------------------------------------------------------
async def enrich_offers(items: list[dict]) -> list[dict]:
    if not items:
        return items
    apps = {a["_id"]: a for a in await db.applications.find({"_id": {"$in": [o["application_id"] for o in items]}},
                                                             {"candidate_name": 1, "job_title": 1}).to_list(None)}
    dess = await names("designations", [o.get("designation_id") for o in items])
    depts = await names("departments", [o.get("department_id") for o in items])
    actors = await user_names([o.get("created_by") for o in items])
    for o in items:
        a = apps.get(o["application_id"], {})
        o.update({"candidate_name": a.get("candidate_name") or "Unknown", "job_title": a.get("job_title") or o.get("role") or "—",
                  "designation": dess.get(o.get("designation_id")) or o.get("role") or "",
                  "department_name": depts.get(o.get("department_id")), "ctc": str(money(o["ctc"])) if o.get("ctc") is not None else "0.00",
                  "letter": o.get("letter_text") or "", "ui_status": _OFFER_UI.get(o["status"], o["status"]),
                  "version": o.get("revision", 1), "sent_at": _iso(o.get("sent_at") or o.get("created_at")),
                  "responded_at": _iso(o.get("responded_at")), "created_by_name": actors.get(o.get("created_by"))})
        o.pop("response_nonce", None)
    return items


@router.get("/offers", summary="Offers (latest revisions; withdrawn/expired hidden unless asked for)")
async def list_offers(status: str | None = None, application_id: str | None = None, params: PageParams = Depends(page_params),
                      p: Principal = Depends(require("offer.manage", "candidate.view", any_of=True))):
    perm = "offer.manage" if p.has("offer.manage") else "candidate.view"
    filt = p.filter(perm, **_APP_SCOPE)
    filt = _and(filt, {"status": {"$in": status.split(",")}} if status else {"status": {"$nin": ["withdrawn", "expired", "approval_rejected"]}})
    if application_id:
        filt = _and(filt, {"application_id": application_id})
    total = await db.offers.count_documents(filt)
    docs = await db.offers.find(filt).sort("created_at", -1).skip(params.skip).limit(params.page_size).to_list(None)
    return {"items": await enrich_offers(outs(docs)), "total": total, "page": params.page, "page_size": params.page_size}


@router.get("/offer-templates", summary="Active offer-letter templates (document templates of type offer_letter)")
async def offer_templates(_p: Principal = Depends(require("offer.manage"))):
    docs = await db.document_templates.find({"type": "offer_letter", "status": {"$nin": ["draft", "archived", "inactive"]}}).to_list(None)
    docs.sort(key=lambda d: (not d.get("active"), d.get("name") or ""))   # the active (default) template first
    return [{"id": d["_id"], "name": d.get("name") + (" (default)" if d.get("active") else ""), "body": d.get("body") or "", "merge_fields": d.get("merge_fields") or
             sorted(set(re.findall(r"\{\{\s*([\w.]+)\s*\}\}", d.get("body") or "")))} for d in docs]


class PreviewIn(BaseModel):
    application_id: str
    template_id: str | None = None
    joining_date: dt.date
    ctc: Decimal = Field(..., gt=0)
    currency: str = "INR"
    designation_id: str | None = None
    grade_id: str | None = None
    terms: dict = Field(default_factory=dict)


@router.post("/offers/preview", summary="Render the offer letter without saving")
async def preview_offer(body: PreviewIn, p: Principal = Depends(require("offer.manage"))):
    from app.modules.recruitment import offers as offer_svc, pipeline
    app = await get_or_404(db.applications, body.application_id, "Application")
    pipeline._ensure_app(p, "offer.manage", app)
    tpl = await offer_svc.find_template(body.template_id)
    req = await db.requisitions.find_one({"_id": app["requisition_id"]}) or {}
    cand = await get_or_404(db.candidates, app["candidate_id"], "Candidate")
    from app.shared import policy
    data = body.model_dump(mode="json")
    data["ctc"] = money(body.ctc)
    data["designation_id"] = data.get("designation_id") or req.get("designation_id")
    data["grade_id"] = data.get("grade_id") or req.get("grade_id")
    data["employment_type"] = req.get("employment_type")
    days = int((await policy.value("recruitment.offer")).get("validity_days", 7))
    data["expires_on"] = (today_local() + dt.timedelta(days=days)).isoformat()
    text, missing = render(tpl["body"], await offer_svc._merge_data(app, cand, data, req))
    return {"letter": text, "missing": sorted(set(missing)), "template_id": tpl["_id"]}


@router.post("/offers/{offer_id}/revise", status_code=201, summary="Withdraw/supersede an offer and send a revised one")
async def revise_offer(offer_id: str, request: Request, p: Principal = Depends(require("offer.manage"))):
    from app.modules.recruitment import offers as offer_svc, pipeline
    o = await get_or_404(db.offers, offer_id, "Offer")
    pipeline._ensure_app(p, "offer.manage", o)
    body = offer_svc.OfferIn(**{"template_id": o.get("template_id"), "terms": o.get("terms") or {},
                                "designation_id": o.get("designation_id"), "grade_id": o.get("grade_id"),
                                **((await request.json()) if await request.body() else {})})
    reverted = None
    if o["status"] in offer_svc.LIVE:
        await wf.cancel_for_record(offer_svc.WF_KEY, offer_id, p.user_id, "offer revised")
        await db.offers.update_one({"_id": offer_id}, {"$set": {"status": "withdrawn", "withdrawn_at": utcnow(),
                                                                "withdraw_reason": "superseded by a revised offer"}})
        reverted = o["status"]
    elif o["status"] not in ("declined", "expired", "approval_rejected"):
        raise BusinessRuleError(f"An {o['status']} offer cannot be revised", code="INVALID_TRANSITION")
    try:
        new = await offer_svc.create_offer(o["application_id"], body, request, p)
    except Exception:
        if reverted:
            await db.offers.update_one({"_id": offer_id}, {"$set": {"status": reverted}, "$unset": {"withdrawn_at": "", "withdraw_reason": ""}})
        raise
    if new["status"] in ("draft", "approved"):
        new = await offer_svc.send_offer(new["id"], request, p)
    await audit("offer.revise", "offer", new["id"], actor_id=p.user_id, after={"supersedes": offer_id}, ip=client_ip(request))
    return new


# ---- candidates --------------------------------------------------------------------------------
class CandNoteIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)


class CandPatch(BaseModel):
    rating: int | None = Field(None, ge=1, le=5)
    current_role: str | None = Field(None, max_length=200)
    experience_years: float | None = Field(None, ge=0, le=60)
    skills: list[str] | None = None


async def _cand_access(p: Principal, cand_id: str) -> dict:
    cand = await get_or_404(db.candidates, cand_id, "Candidate")
    if p.scope_of("candidate.view") != "all":
        apps = await db.applications.find({"candidate_id": cand_id}).to_list(None)
        if not any(p.can_access("candidate.view", employee_id=a.get("hiring_manager_employee_id"),
                                department_id=a.get("department_id"), facility_id=a.get("facility_id")) for a in apps):
            raise Forbidden("You do not have access to this candidate", code="FORBIDDEN")
    return cand


@router.post("/candidates/{cand_id}/notes", status_code=201, summary="Add a note to the candidate profile")
async def add_candidate_note(cand_id: str, body: CandNoteIn, request: Request, p: Principal = Depends(require("candidate.view"))):
    await _cand_access(p, cand_id)
    note = {"id": new_id(), "text": body.text.strip(), "by": p.user_id, "at": utcnow()}
    await db.candidates.update_one({"_id": cand_id}, {"$push": {"notes": note}, "$set": {"updated_at": utcnow()}})
    await audit("candidate.note", "candidate", cand_id, actor_id=p.user_id, ip=client_ip(request))
    return {"id": note["id"], "text": note["text"], "at": _iso(note["at"]), "by_name": (await user_names([p.user_id])).get(p.user_id)}


@router.patch("/candidates/{cand_id}", summary="Recruiter updates rating / profile fields")
async def patch_candidate(cand_id: str, body: CandPatch, request: Request, p: Principal = Depends(require("pipeline.move"))):
    cand = await _cand_access(p, cand_id) if p.has("candidate.view") else await get_or_404(db.candidates, cand_id, "Candidate")
    data = body.model_dump(exclude_none=True)
    if not data:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    await db.candidates.update_one({"_id": cand_id}, {"$set": {**data, "updated_at": utcnow()}})
    await audit("candidate.update", "candidate", cand_id, actor_id=p.user_id, before={k: cand.get(k) for k in data},
                after=data, ip=client_ip(request))
    return {"ok": True, **data}


def cand_core(c: dict) -> dict:
    return {"id": c["_id"] if "_id" in c else c["id"], "name": c.get("name"), "email": c.get("email"), "phone": c.get("phone") or "",
            "source": c.get("source") or "", "current_role": c.get("current_role"), "experience_years": c.get("experience_years"),
            "rating": c.get("rating"), "duplicate_of": None, "prior_employee_id": c.get("prior_employee_id"),
            "created_at": _iso(c.get("created_at"))}


async def enrich_candidate_rows(items: list[dict], p: Principal) -> list[dict]:
    if not items:
        return items
    af = _app_filter(p) or {}
    apps = outs(await db.applications.find(_and(af, {"candidate_id": {"$in": [c["id"] for c in items]}}),
                                           {"notes": 0, "cover_note": 0}).sort("submitted_at", -1).to_list(None))
    await enrich_applications(apps)
    by: dict[str, list] = {}
    for a in apps:
        by.setdefault(a["candidate_id"], []).append(a)
    for c in items:
        mine = by.get(c["id"], [])
        c.update({"phone": c.get("phone") or "", "created_at": _iso(c.get("created_at")),
                  "latest_application": mine[0] if mine else None, "application_count": len(mine)})
        c.pop("notes", None)
    return items


async def candidate_detail_extras(cand: dict, apps_raw: list[dict], p: Principal) -> dict:
    apps = outs([{k: v for k, v in a.items() if k not in ("notes", "cover_note")} for a in apps_raw])
    await enrich_applications(apps)
    ids = [a["id"] for a in apps]
    hr = p.scope_of("candidate.view") == "all" or p.has("pipeline.move")
    ivs = outs(await db.interviews.find({"application_id": {"$in": ids}}).sort("scheduled_at", -1).to_list(None))
    await enrich_interviews(ivs, p)
    offers = outs(await db.offers.find({"application_id": {"$in": ids}}).sort("revision", -1).to_list(None)) if p.has("offer.manage") or hr else []
    await enrich_offers(offers)
    actors = await user_names([n.get("by") for n in cand.get("notes", [])])
    notes = [{"id": n["id"], "by_name": actors.get(n.get("by"), "User"), "at": _iso(n.get("at")), "text": n["text"]}
             for n in reversed(cand.get("notes", []))]
    timeline = [{**h, "action": f"{h['action']} — {a['job_title']}"} for a in apps for h in a["history"]]
    timeline += [{"id": n["id"], "at": n["at"], "by_name": n["by_name"], "action": "Note added", "note": n["text"]} for n in notes]
    timeline.sort(key=lambda x: x.get("at") or "", reverse=True)
    resume = await db.files.find_one({"_id": cand.get("resume_file_id")}, {"filename": 1}) if cand.get("resume_file_id") else None
    confidential = p.has("pipeline.move") or p.has("credential.verify")
    return {"ui_applications": apps, "interviews": ivs, "offers": offers,
            "timeline": timeline, "notes": notes if hr or p.has("requisition.create") else [], "skills": cand.get("skills") or [],
            "resume_file_name": (resume or {}).get("filename"), "restricted": not confidential,
            "credentials": [] if confidential else None, "background_check": None, "phone": cand.get("phone") or "",
            "created_at": _iso(cand.get("created_at"))}


# ---- onboarding --------------------------------------------------------------------------------
_TASK_CAT = {"employee_code": "hr", "asset_issue": "asset", "asset": "asset", "system_access": "system_access",
             "orientation": "orientation", "induction": "induction", "hr": "hr"}
_TASK_STATUS = {"open": "pending", "in_progress": "in_progress", "done": "completed", "cancelled": "completed"}
_OWNER_TEAM = {"hr": "HR", "it": "IT", "department_head": "Department"}


def _gate_code(m: str) -> str:
    head = m.split(":", 1)[0].strip()
    return {"form": "PERSONAL_DETAILS", "employment": "PERSONAL_DETAILS", "document": "DOC_MISSING", "task": "TASK_INCOMPLETE",
            "credential": "CREDENTIAL_NOT_VERIFIED", "background check": "BACKGROUND_CHECK"}.get(head, "TASK_INCOMPLETE")


def personal_details(ob: dict) -> dict | None:
    det = ob.get("details") or {}
    i, c = det.get("identity") or {}, det.get("contact") or {}
    if not i.get("dob"):
        return None
    addr = c.get("present_address") or {}
    em = (c.get("emergency") or [{}])[0]
    return {"dob": i.get("dob"), "gender": i.get("gender"), "blood_group": i.get("blood_group"),
            "address": ", ".join(filter(None, [addr.get("line1"), addr.get("line2"), addr.get("city"), addr.get("state"),
                                               addr.get("postal_code")])) if isinstance(addr, dict) else str(addr),
            "emergency_contact_name": em.get("name"), "emergency_contact_phone": em.get("phone"),
            "emergency_contact_relation": em.get("relationship")}


async def onboarding_items(ob: dict, p: Principal | None) -> dict:
    """Documents / credentials / tasks of one onboarding record in the console's shape."""
    from app.modules.recruitment.onboarding import compute_gate
    oid = ob.get("_id") or ob.get("id")
    docs = await db.onboarding_documents.find({"onboarding_id": oid, "superseded": {"$ne": True}}).to_list(None)
    creds = await db.credential_verifications.find({"onboarding_id": oid}).sort("created_at", 1).to_list(None)
    tasks = await db.onboarding_tasks.find({"onboarding_id": oid}).sort("due_date", 1).to_list(None)
    files = {f["_id"]: f.get("filename") for f in await db.files.find(
        {"_id": {"$in": [c.get("evidence_file_id") for c in creds if c.get("evidence_file_id")]}}, {"filename": 1}).to_list(None)}
    actors = await user_names([c.get("submitted_by") for c in creds] + [c.get("verified_by") for c in creds])
    refs = await emp_refs([t.get("owner_employee_id") for t in tasks])
    dept_name = (await names("departments", [ob.get("department_id")])).get(ob.get("department_id"))
    today = today_local().isoformat()
    activated = ob.get("status") == "activated"
    by_type = {d["document_type"]: d for d in docs}
    documents = []
    for rd in ob.get("required_documents", []):
        d = by_type.get(rd["type"])
        documents.append({"id": rd["type"], "type": rd["type"], "label": rd.get("label") or rd["type"],
                          "mandatory": bool(rd.get("mandatory")), "status": d["status"] if d else "missing",
                          "file_name": d.get("filename") if d else None, "uploaded_at": _iso(d.get("uploaded_at")) if d else None,
                          "uploaded_by": ("candidate" if d.get("uploaded_via") == "portal" else "hr") if d else None,
                          "reject_reason": d.get("remarks") if d and d["status"] == "rejected" else None,
                          "document_id": d["_id"] if d else None})
    for d in docs:
        if d["document_type"] == "OTHER":
            documents.append({"id": d["_id"], "type": "OTHER", "label": d.get("label") or "Other", "mandatory": False,
                              "status": d["status"], "file_name": d.get("filename"), "uploaded_at": _iso(d.get("uploaded_at")),
                              "uploaded_by": "candidate" if d.get("uploaded_via") == "portal" else "hr",
                              "reject_reason": d.get("remarks") if d["status"] == "rejected" else None, "document_id": d["_id"]})
    # latest record per (type, name); placeholders for required credentials not submitted yet
    latest: dict[tuple, dict] = {}
    for c in creds:
        latest[(c["type"], (c.get("name") or "").lower())] = c
    can_verify_perm = bool(p and p.has("credential.verify"))
    credentials = []
    for c in latest.values():
        own = bool(p and c.get("submitted_by") and c["submitted_by"] == p.user_id)
        reason = None if can_verify_perm and not own else (
            "You do not have credential-verification permission." if not can_verify_perm else
            "You submitted this credential — another verifier must check it (maker-checker).")
        credentials.append({
            "id": c["_id"], "type": c["type"] if c["type"] in ("registration", "licence", "qualification", "certification") else "certification",
            "backend_type": c["type"], "label": c.get("name"), "issuing_body": c.get("issuing_body") or "", "number": c.get("number") or "",
            "issue_date": c.get("issue_date"), "expiry_date": c.get("expiry_date"), "mandatory": bool(c.get("mandatory")),
            "verification_status": c["verification_status"], "evidence_name": files.get(c.get("evidence_file_id")),
            "submitted_by_id": c.get("submitted_by"),
            "submitted_by_name": "Candidate (pre-boarding portal)" if c.get("submitted_via") == "portal" else
            f"{actors.get(c.get('submitted_by'), 'HR')} (on behalf of candidate)",
            "verified_by_name": actors.get(c.get("verified_by")), "verified_at": _iso(c.get("verified_at")),
            "reject_reason": c.get("remarks") if c["verification_status"] == "rejected" else None,
            "primary_source_required": bool(c.get("primary_source_required")),
            "can_verify": can_verify_perm and not own and c["verification_status"] == "pending" and not activated,
            "cannot_verify_reason": reason})
    have_types = {c["type"] for c in creds}
    for rc in ob.get("required_credentials", []):
        if rc["type"] not in have_types and not (rc["type"] in LICENCE_TYPES and have_types & set(LICENCE_TYPES)):
            credentials.insert(0, {"id": f"req:{rc['type']}", "type": rc["type"] if rc["type"] in ("registration", "licence") else "certification",
                                   "backend_type": rc["type"], "label": rc.get("name") or rc["type"], "issuing_body": "", "number": "",
                                   "issue_date": None, "expiry_date": None, "mandatory": rc.get("mandatory", True),
                                   "verification_status": "pending", "evidence_name": None, "submitted_by_id": None,
                                   "submitted_by_name": "Awaiting candidate upload", "verified_by_name": None, "verified_at": None,
                                   "reject_reason": None, "primary_source_required": rc["type"] in LICENCE_TYPES,
                                   "can_verify": False, "cannot_verify_reason": "The credential has not been submitted yet."})
    ui_tasks = [{"id": t["_id"], "onboarding_id": oid, "name": t["name"], "category": _TASK_CAT.get(t.get("category"), "other"),
                 "owner_team": t.get("owner_team") or (dept_name if t.get("owner_role") == "department_head" else _OWNER_TEAM.get(t.get("owner_role"), "HR")),
                 "owner": refs.get(t.get("owner_employee_id")), "due_date": t.get("due_date"), "mandatory": bool(t.get("mandatory", True)),
                 "status": _TASK_STATUS.get(t["status"], "pending"), "completed_at": _iso(t.get("done_at")),
                 "overdue": t["status"] in ("open", "in_progress") and bool(t.get("due_date")) and t["due_date"] < today} for t in tasks]
    bg = ob.get("background_check") or {"status": "not_started", "provider": None, "remarks": None}
    if activated:
        gate = {"passed": True, "missing": []}
    else:
        g = await compute_gate(ob if "_id" in ob else {**ob, "_id": oid})
        gate = {"passed": g["ready"], "missing": [{"code": _gate_code(m), "label": m.split(":", 1)[-1].strip()}
                                                  for m in g["missing"] + g["credentials_missing"]]}
    pd = personal_details(ob)
    m_docs = [d for d in documents if d["mandatory"]]
    m_creds = [c for c in credentials if c["mandatory"]]
    m_tasks = [t for t in ui_tasks if t["mandatory"]]
    total = len(m_docs) + len(m_creds) + len(m_tasks) + 2
    done = (sum(d["status"] in ("uploaded", "verified") for d in m_docs) + sum(c["verification_status"] == "verified" for c in m_creds)
            + sum(t["status"] == "completed" for t in m_tasks) + (1 if pd else 0) + (1 if bg.get("status") == "clear" else 0))
    started = bool(pd or docs or creds or any(t["status"] != "open" for t in tasks))
    return {"ui_documents": documents, "ui_credentials": credentials, "ui_tasks": ui_tasks, "background_check": bg,
            "gate": gate, "progress": 100 if activated else round(done * 100 / total), "personal_details": pd,
            "ui_status": "activated" if activated else ("in_progress" if started else "pre_boarding"),
            "department_name": dept_name}


async def enrich_onboarding(items: list[dict], raws: dict[str, dict], p: Principal | None) -> list[dict]:
    if not items:
        return items
    apps ={a["_id"]: a for a in await db.applications.find({"_id": {"$in": [o.get("application_id") for o in items]}},
                                                             {"job_title": 1}).to_list(None)}
    cands = {c["_id"]: c for c in await db.candidates.find({"_id": {"$in": [o.get("candidate_id") for o in items]}},
                                                           {"phone": 1, "email": 1}).to_list(None)}
    dess = await names("designations", [o.get("designation_id") for o in items])
    for o in items:
        raw = raws.get(o["id"]) or o
        extra = await onboarding_items(raw, p)
        token = decrypt(raw.get("preboarding_token_enc")) if raw.get("preboarding_nonce") and raw.get("preboarding_token_enc") else None
        o.update(extra)
        o.update({"email": raw.get("candidate_email") or cands.get(o.get("candidate_id"), {}).get("email") or "",
                  "phone": ((raw.get("details") or {}).get("contact") or {}).get("personal_phone") or cands.get(o.get("candidate_id"), {}).get("phone") or "",
                  "job_title": apps.get(o.get("application_id"), {}).get("job_title") or "—",
                  "designation_name": dess.get(o.get("designation_id")), "reporting_manager_id": raw.get("manager_id"),
                  "joining_date": raw.get("doj"), "preboarding_token": token or "",
                  "preboarding_link_sent_at": _iso(raw.get("preboarding_link_sent_at")), "activated_at": _iso(raw.get("activated_at")),
                  "created_at": _iso(raw.get("created_at"))})
    return items


class BackgroundIn(BaseModel):
    status: str = Field(..., pattern="^(not_started|in_progress|clear|flagged)$")
    provider: str | None = Field(None, max_length=200)
    remarks: str | None = Field(None, max_length=2000)


@router.patch("/onboarding/{ob_id}/background-check", summary="Record background-verification status (flagged blocks activation)")
async def background_check(ob_id: str, body: BackgroundIn, request: Request,
                           p: Principal = Depends(require("credential.verify", "onboarding.manage", any_of=True))):
    ob = await get_or_404(db.onboarding_records, ob_id, "Onboarding record")
    perm = "credential.verify" if p.has("credential.verify") else "onboarding.manage"
    p.ensure_access(perm, employee_id=ob.get("hiring_manager_employee_id"), department_id=ob.get("department_id"),
                    facility_id=ob.get("facility_id"))
    if ob["status"] == "activated":
        raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
    if body.status == "flagged" and not (body.remarks or "").strip():
        raise BusinessRuleError("Remarks are required when flagging", code="REASON_REQUIRED")
    prev = ob.get("background_check") or {}
    bg = {"status": body.status, "provider": body.provider if body.provider is not None else prev.get("provider"),
          "remarks": body.remarks if body.remarks is not None else prev.get("remarks"), "updated_by": p.user_id, "updated_at": utcnow()}
    await db.onboarding_records.update_one({"_id": ob_id}, {"$set": {"background_check": bg, "updated_at": utcnow()}, "$inc": {"version": 1}})
    await audit("onboarding.background_check", "onboarding", ob_id, actor_id=p.user_id, before={"status": prev.get("status")},
                after={"status": body.status}, ip=client_ip(request))
    return {k: (_iso(v) if k == "updated_at" else v) for k, v in bg.items()}


class DocActionIn(BaseModel):
    action: str = Field(..., pattern="^(verify|reject)$")
    reason: str | None = Field(None, max_length=1000)


@router.patch("/onboarding/{ob_id}/documents/{key}", summary="Verify / reject the current document of a type (or by id)")
async def document_action(ob_id: str, key: str, body: DocActionIn, request: Request, p: Principal = Depends(require("onboarding.manage"))):
    from app.modules.recruitment.onboarding import DocVerifyIn, verify_document
    doc = await db.onboarding_documents.find_one({"onboarding_id": ob_id, "_id": key}) or \
        await db.onboarding_documents.find_one({"onboarding_id": ob_id, "document_type": key.upper(), "superseded": {"$ne": True}},
                                               sort=[("version", -1)])
    if not doc:
        raise BusinessRuleError("This document has not been uploaded yet", code="INVALID_TRANSITION")
    return await verify_document(doc["_id"], DocVerifyIn(decision="verified" if body.action == "verify" else "rejected",
                                                         remarks=body.reason), request, p)


@router.post("/onboarding/{ob_id}/credentials/{cred_id}/evidence", summary="Attach / replace the evidence file of a pending credential")
async def credential_evidence(ob_id: str, cred_id: str, request: Request, file: UploadFile = File(...),
                              p: Principal = Depends(require("onboarding.manage", "credential.verify", any_of=True))):
    perm = "onboarding.manage" if p.has("onboarding.manage") else "credential.verify"
    ob = await get_or_404(db.onboarding_records, ob_id, "Onboarding record")
    p.ensure_access(perm, employee_id=ob.get("hiring_manager_employee_id"), department_id=ob.get("department_id"),
                    facility_id=ob.get("facility_id"))
    cred = await get_or_404(db.credential_verifications, cred_id, "Credential", {"onboarding_id": ob_id})
    if cred["verification_status"] != "pending" or ob["status"] == "activated":
        raise BusinessRuleError("Evidence can be attached only to a pending credential", code="INVALID_TRANSITION")
    stored = await file_svc.save_upload(file, owner_type="credential_evidence", owner_id=ob_id, uploaded_by=p.user_id,
                                        allowed_types=DOC_TYPES)
    await db.credential_verifications.update_one({"_id": cred_id}, {"$set": {"evidence_file_id": stored["_id"], "evidence_ref": stored["_id"]}})
    await audit("onboarding.credential.evidence", "credential_verification", cred_id, actor_id=p.user_id, ip=client_ip(request))
    return {"id": cred_id, "evidence_name": stored["filename"]}


# ---- dashboard ---------------------------------------------------------------------------------
@router.get("/recruitment/dashboard", summary="Recruitment overview for the caller's scope")
async def dashboard(p: Principal = Depends(require("candidate.view", "requisition.create", "requisition.approve",
                                                   "interview.schedule", any_of=True))):
    rperm = _has_any(p, "requisition.create", "requisition.approve", "job.publish")
    rfilt = p.filter(rperm, **_REQ_SCOPE) if rperm else None
    reqs = await db.requisitions.find(rfilt).to_list(None) if rfilt is not None else []
    af = _app_filter(p)
    apps = outs(await db.applications.find(af, {"notes": 0, "cover_note": 0}).sort("submitted_at", -1).to_list(None)) if af is not None else []
    app_ids = [a["id"] for a in apps]
    req_ids = [r["_id"] for r in reqs]
    jobs = await db.job_postings.count_documents({"status": "published", "requisition_id": {"$in": req_ids}}) if req_ids else 0
    offers = await db.offers.count_documents({"status": "sent", "application_id": {"$in": app_ids}}) if app_ids else 0
    onbs = await db.onboarding_records.find({"application_id": {"$in": app_ids}, "status": {"$ne": "activated"}}).to_list(None) if app_ids else []
    from app.modules.recruitment.onboarding import compute_gate
    blocked = 0
    for o in onbs:
        if not (await compute_gate(o))["ready"]:
            blocked += 1
    req_map = {r["_id"]: r for r in await db.requisitions.find({"_id": {"$in": list({a.get("requisition_id") for a in apps})}},
                                                               {"created_at": 1}).to_list(None)}
    tth = []
    for a in apps:
        r = req_map.get(a.get("requisition_id"))
        if a.get("hired_at") and r and r.get("created_at"):
            h = a["hired_at"] if a["hired_at"].tzinfo else a["hired_at"].replace(tzinfo=dt.timezone.utc)
            c = r["created_at"] if r["created_at"].tzinfo else r["created_at"].replace(tzinfo=dt.timezone.utc)
            tth.append((h - c).total_seconds() / 86400)
    ivf: dict = {"status": "scheduled", "scheduled_at": {"$gte": utcnow()}}
    ivf = _and(ivf, {"$or": [{"application_id": {"$in": app_ids}}] + ([{"interviewer_ids": p.employee_id}] if p.employee_id else [])})
    upcoming = outs(await db.interviews.find(ivf).sort("scheduled_at", 1).limit(5).to_list(None))
    await enrich_interviews(upcoming, p)
    recent = apps[:6]
    await enrich_applications(recent)
    return {
        "open_requisitions": sum(r["status"] in REQ_ACTIVE for r in reqs),
        "pending_approval": sum(r["status"] in REQ_PENDING for r in reqs),
        "published_jobs": jobs,
        "active_candidates": sum(a["status"] == "active" for a in apps),
        "offers_pending": offers, "onboarding_in_progress": len(onbs), "activation_blocked": blocked,
        "avg_time_to_hire_days": round(sum(tth) / len(tth)) if tth else None,
        "funnel": [{"stage": s, "count": sum(STAGES.index(pipeline_stage(a)) >= n and a["status"] != "withdrawn" for a in apps)}
                   for n, s in enumerate(STAGES)],
        "upcoming_interviews": upcoming, "recent_applications": recent,
    }
