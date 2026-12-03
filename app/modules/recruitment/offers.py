"""Offers: template-generated letter, optional approval, send, accept/decline with expiry."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, Conflict, Unauthorized
from app.core.rbac import Principal
from app.core.security import random_token, sign_payload, verify_signed
from app.core.utils import money, new_id, out, today_local, utcnow
from app.modules.recruitment import pipeline
from app.modules.recruitment.common import email_candidate
from app.modules.recruitment.requisitions import register_hire
from app.shared import files as file_svc, policy, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify, render

router = APIRouter(tags=["Recruitment — Offers"])

WF_KEY = "offer.approval"
LIVE = ("draft", "pending_approval", "approved", "sent")


class OfferIn(BaseModel):
    joining_date: dt.date
    ctc: Decimal = Field(..., gt=0, description="Annual cost to company")
    currency: str = Field("INR", max_length=3)
    designation_id: str | None = None
    grade_id: str | None = None
    employment_type: str | None = None
    expires_on: dt.date | None = None
    terms: dict = Field(default_factory=dict)
    require_approval: bool | None = None
    notes: str | None = Field(None, max_length=2000)
    template_id: str | None = Field(None, description="offer_letter document template; default = the active one")


class RespondIn(BaseModel):
    reason: str | None = Field(None, max_length=1000)
    close_application: bool = Field(False, description="On decline: close the application instead of allowing a revised offer")


def _offer_out(o: dict) -> dict:
    r = out(o)
    r.pop("response_nonce", None)
    r["letter_url"] = file_svc.signed_url(o["letter_file_id"]) if o.get("letter_file_id") else None
    return r


async def _merge_data(app: dict, cand: dict, body: dict, req: dict) -> dict:
    des = await db.designations.find_one({"_id": body.get("designation_id") or req.get("designation_id")}) or {}
    dept = await db.departments.find_one({"_id": app.get("department_id")}) or {}
    fac = await db.facilities.find_one({"_id": app.get("facility_id")}) or {}
    grade = await db.grades.find_one({"_id": body.get("grade_id") or req.get("grade_id")}) or {}
    return {"candidate": {"name": cand["name"], "email": cand.get("email")},
            "job": {"title": app["job_title"]},
            "designation": {"name": des.get("name")}, "department": {"name": dept.get("name")},
            "facility": {"name": fac.get("name")}, "grade": {"name": grade.get("name")},
            "org": {"name": (await db.groups.find_one({}, {"name": 1}) or {}).get("name") or fac.get("name")},
            "offer": {"joining_date": body["joining_date"], "ctc": str(money(body["ctc"])), "currency": body.get("currency"),
                      "expires_on": body.get("expires_on"), "expiry_date": body.get("expires_on"),
                      "position": des.get("name") or app["job_title"], "employment_type": body.get("employment_type"),
                      **{k: str(v) for k, v in (body.get("terms") or {}).items()}},
            "today": today_local().isoformat()}


async def find_template(template_id: str | None) -> dict:
    filt: dict = {"type": "offer_letter", "active": True}
    if template_id:  # any selectable (non-draft, non-archived) offer template; default = the active one
        filt = {"type": "offer_letter", "_id": template_id, "status": {"$nin": ["draft", "archived", "inactive"]}}
    tpl = await db.document_templates.find_one(filt)
    if not tpl:
        raise BusinessRuleError("No active offer_letter document template; configure one under /admin/templates/documents",
                                code="TEMPLATE_NOT_FOUND")
    return tpl


@router.post("/applications/{app_id}/offer", status_code=201, summary="Generate an offer (letter from the active offer_letter template)")
async def create_offer(app_id: str, body: OfferIn, request: Request, p: Principal = Depends(require("offer.manage"))):
    app = await get_or_404(db.applications, app_id, "Application")
    pipeline._ensure_app(p, "offer.manage", app)
    if app["status"] != "active" or app["stage"] not in ("selected", "offer"):
        raise BusinessRuleError("An offer can be made only to a selected candidate", code="INVALID_TRANSITION",
                                details={"stage": app["stage"]})
    if await db.offers.find_one({"application_id": app_id, "status": {"$in": list(LIVE)}}):
        raise Conflict("An offer is already in progress; withdraw it before revising", code="OFFER_ALREADY_ACTIVE")
    req = await db.requisitions.find_one({"_id": app["requisition_id"]}) or {}
    if req and req.get("hired_count", 0) >= req.get("headcount", 0):
        raise BusinessRuleError("The requisition's approved headcount is already filled; re-approval needed",
                                code="OVER_BUDGET", details={"headcount": req.get("headcount"), "hired": req.get("hired_count")})
    if body.joining_date < today_local():
        raise BusinessRuleError("joining_date cannot be in the past", code="VALIDATION_ERROR")
    cfg = await policy.value("recruitment.offer")
    data = body.model_dump(mode="json")
    data["ctc"] = money(body.ctc)
    data["expires_on"] = data.get("expires_on") or (today_local() + dt.timedelta(days=int(cfg.get("validity_days", 7)))).isoformat()
    data["designation_id"] = data.get("designation_id") or req.get("designation_id")
    data["grade_id"] = data.get("grade_id") or req.get("grade_id")
    data["employment_type"] = data.get("employment_type") or req.get("employment_type")
    if data["expires_on"] < today_local().isoformat():
        raise BusinessRuleError("expires_on cannot be in the past", code="VALIDATION_ERROR")
    tpl = await find_template(body.template_id)
    cand = await get_or_404(db.candidates, app["candidate_id"], "Candidate")
    text, missing = render(tpl["body"], await _merge_data(app, cand, data, req))
    if missing:
        raise BusinessRuleError(f"Offer letter has unresolved merge fields: {sorted(set(missing))}",
                                code="UNRESOLVED_MERGE_FIELDS", details={"missing": sorted(set(missing))})
    prev = await db.offers.find_one({"application_id": app_id}, sort=[("revision", -1)])
    oid = new_id()
    stored = await file_svc.save_bytes(text.encode(), filename=f"offer-letter-{oid}.txt", content_type="text/plain",
                                       owner_type="offer", owner_id=oid, uploaded_by=p.user_id)
    approval = cfg.get("approval_required", False) if body.require_approval is None else body.require_approval
    offer = {"_id": oid, "application_id": app_id, "candidate_id": app["candidate_id"], "job_id": app["job_id"],
             "requisition_id": app["requisition_id"], "department_id": app.get("department_id"),
             "facility_id": app.get("facility_id"), "hiring_manager_employee_id": app.get("hiring_manager_employee_id"),
             "role": app["job_title"], **{k: data[k] for k in ("joining_date", "ctc", "currency", "designation_id", "grade_id",
                                                               "employment_type", "expires_on", "terms", "notes")},
             "template_id": tpl["_id"], "letter_text": text, "letter_file_id": stored["_id"], "letter_ref": stored["_id"],
             "revision": (prev or {}).get("revision", 0) + 1, "supersedes": (prev or {}).get("_id"),
             "status": "pending_approval" if approval else "draft", "approval_required": bool(approval),
             "workflow_instance_id": None, "created_by": p.user_id, "created_at": utcnow(), "updated_at": utcnow()}
    await db.offers.insert_one(offer)
    if approval:
        inst = await wf.start(WF_KEY, record_id=oid, requester_user_id=p.user_id, requester_employee_id=p.employee_id,
                              context={"ctc": float(offer["ctc"]), "department_id": offer["department_id"]},
                              summary=f"Offer for {cand['name']} — {app['job_title']} ({offer['currency']} {offer['ctc']})",
                              default_steps=[{"order": 1, "name": "HR approval", "approver": {"type": "hr"}}])
        await db.offers.update_one({"_id": oid}, {"$set": {"workflow_instance_id": inst["_id"]}})
    await audit("offer.create", "offer", oid, actor_id=p.user_id,
                after={"application_id": app_id, "revision": offer["revision"], "ctc": str(offer["ctc"])}, ip=client_ip(request))
    return _offer_out(await db.offers.find_one({"_id": oid}))


@wf.on_decision(WF_KEY)
async def _offer_decided(inst: dict, status: str, actor: str | None) -> None:
    await db.offers.update_one({"_id": inst["record_id"], "status": "pending_approval"},
                               {"$set": {"status": "approved" if status == "approved" else "approval_rejected",
                                         "approval_decided_by": actor, "approval_decided_at": utcnow()}})
    await audit(f"offer.approval.{status}", "offer", inst["record_id"], actor_id=actor)


@router.get("/offers/{offer_id}")
async def get_offer(offer_id: str, p: Principal = Depends(require("offer.manage"))):
    o = await get_or_404(db.offers, offer_id, "Offer")
    pipeline._ensure_app(p, "offer.manage", o)
    from app.modules.recruitment.views import enrich_offers  # local import (cycle)
    return (await enrich_offers([_offer_out(o)]))[0]


@router.get("/applications/{app_id}/offers")
async def list_offers(app_id: str, p: Principal = Depends(require("offer.manage"))):
    app = await get_or_404(db.applications, app_id, "Application")
    pipeline._ensure_app(p, "offer.manage", app)
    return [_offer_out(o) for o in await db.offers.find({"application_id": app_id}).sort("revision", 1).to_list(None)]


def offer_token(offer: dict) -> str:
    exp = dt.date.fromisoformat(offer["expires_on"])
    ttl = max(int((dt.datetime.combine(exp + dt.timedelta(days=1), dt.time()) - dt.datetime.now()).total_seconds()), 3600)
    return sign_payload({"offer": offer["_id"], "n": offer["response_nonce"]}, ttl)


@router.post("/offers/{offer_id}/send", summary="Send the offer to the candidate (email with a secure response link)")
async def send_offer(offer_id: str, request: Request, p: Principal = Depends(require("offer.manage"))):
    o = await get_or_404(db.offers, offer_id, "Offer")
    pipeline._ensure_app(p, "offer.manage", o)
    if o["status"] not in ("draft", "approved"):
        raise BusinessRuleError(f"Offer is {o['status']}; only draft/approved offers can be sent", code="INVALID_TRANSITION")
    if o["expires_on"] < today_local().isoformat():
        raise BusinessRuleError("Offer validity has passed; create a revised offer", code="OFFER_EXPIRED")
    app = await get_or_404(db.applications, o["application_id"], "Application")
    if app["status"] != "active":
        raise BusinessRuleError(f"Application is {app['status']}", code="INVALID_TRANSITION")
    nonce = random_token(12)
    res = await db.offers.find_one_and_update({"_id": offer_id, "status": o["status"]}, {"$set": {
        "status": "sent", "sent_at": utcnow(), "sent_by": p.user_id, "response_nonce": nonce, "updated_at": utcnow()}},
        return_document=True)
    if not res:
        raise Conflict("Offer changed concurrently; reload", code="VERSION_CONFLICT")
    if app["stage"] == "selected":
        await pipeline.set_stage(app, "offer", p.user_id, reason="offer sent", ip=client_ip(request))
    token = offer_token(res)
    cand = await db.candidates.find_one({"_id": o["candidate_id"]}) or {}
    await email_candidate(cand.get("email"), f"Offer of employment — {o['role']}",
                          f"{o['letter_text']}\n\nPlease respond by {o['expires_on']} using your secure link: /portal/offers/{token}")
    await publish("offer.sent", {"offer_id": offer_id, "application_id": o["application_id"], "candidate_id": o["candidate_id"]})
    await audit("offer.send", "offer", offer_id, actor_id=p.user_id, ip=client_ip(request))
    r = _offer_out(res)
    r["response_link"] = f"/portal/offers/{token}"
    r["response_token"] = token
    return r


@router.post("/offers/{offer_id}/withdraw")
async def withdraw_offer(offer_id: str, body: RespondIn, request: Request, p: Principal = Depends(require("offer.manage"))):
    o = await get_or_404(db.offers, offer_id, "Offer")
    pipeline._ensure_app(p, "offer.manage", o)
    if o["status"] not in LIVE:
        raise BusinessRuleError(f"Offer is {o['status']}", code="INVALID_TRANSITION")
    await wf.cancel_for_record(WF_KEY, offer_id, p.user_id, "offer withdrawn")
    await db.offers.update_one({"_id": offer_id}, {"$set": {"status": "withdrawn", "withdrawn_at": utcnow(),
                                                            "withdraw_reason": body.reason}})
    await audit("offer.withdraw", "offer", offer_id, actor_id=p.user_id, after={"reason": body.reason}, ip=client_ip(request))
    return _offer_out(await db.offers.find_one({"_id": offer_id}))


async def respond(offer: dict, accept: bool, *, via: str, actor_user_id: str | None, reason: str | None = None,
                  close_application: bool = False, ip: str | None = None) -> dict:
    if offer["status"] != "sent":
        if offer["status"] == ("accepted" if accept else "declined"):
            return offer  # idempotent repeat click
        raise BusinessRuleError(f"Offer is {offer['status']}", code="INVALID_TRANSITION")
    if offer["expires_on"] < today_local().isoformat():
        await db.offers.update_one({"_id": offer["_id"], "status": "sent"}, {"$set": {"status": "expired", "expired_at": utcnow()}})
        raise BusinessRuleError("This offer has expired", code="OFFER_EXPIRED")
    new_status = "accepted" if accept else "declined"
    res = await db.offers.find_one_and_update({"_id": offer["_id"], "status": "sent"}, {"$set": {
        "status": new_status, "responded_at": utcnow(), "responded_via": via, "response_recorded_by": actor_user_id,
        "decline_reason": None if accept else reason, "updated_at": utcnow()}}, return_document=True)
    if not res:
        return await db.offers.find_one({"_id": offer["_id"]})
    await audit(f"offer.{new_status}", "offer", offer["_id"], actor_id=actor_user_id, after={"via": via, "reason": reason}, ip=ip)
    app = await db.applications.find_one({"_id": offer["application_id"]})
    req = await db.requisitions.find_one({"_id": offer["requisition_id"]}) or {}
    recipients = []
    if req.get("requested_by"):
        recipients.append(req["requested_by"])
    if offer.get("created_by"):
        recipients.append(offer["created_by"])
    if accept:
        if app and app["status"] == "active":
            await pipeline.set_stage(app, "hired", actor_user_id, reason="offer accepted", ip=ip)
        await register_hire(offer.get("requisition_id"))
        await publish("offer.accepted", {"offer_id": offer["_id"], "application_id": offer["application_id"],
                                         "candidate_id": offer["candidate_id"], "joining_date": offer["joining_date"]})
        await publish("candidate.hired", {"candidate_id": offer["candidate_id"], "application_id": offer["application_id"],
                                          "offer_id": offer["_id"], "requisition_id": offer.get("requisition_id"),
                                          "joining_date": offer["joining_date"]})
        from app.modules.recruitment.onboarding import start_onboarding  # local import (cycle)
        ob = await start_onboarding(res, actor_user_id)
        res["onboarding_id"] = ob["_id"]
        await db.offers.update_one({"_id": offer["_id"]}, {"$set": {"onboarding_id": ob["_id"]}})
        await notify("offer.accepted", user_ids=recipients, title=f"Offer accepted: {offer['role']}",
                     body=f"{(app or {}).get('candidate_name')} accepted; onboarding started",
                     data={"offer_id": offer["_id"], "onboarding_id": ob["_id"]}, dedupe_key=f"offer-acc-{offer['_id']}")
    else:
        if close_application and app and app["status"] == "active":
            await pipeline.set_stage(app, "withdrawn", actor_user_id, reason=f"offer declined: {reason or ''}".strip(), ip=ip)
        await notify("offer.declined", user_ids=recipients, title=f"Offer declined: {offer['role']}",
                     body=f"{(app or {}).get('candidate_name')} declined. {reason or ''}",
                     data={"offer_id": offer["_id"]}, dedupe_key=f"offer-dec-{offer['_id']}")
    return res


@router.post("/offers/{offer_id}/accept", summary="Record the candidate's acceptance (on their behalf)")
async def accept_offer(offer_id: str, request: Request, _body: RespondIn | None = None, p: Principal = Depends(require("offer.manage"))):
    o = await get_or_404(db.offers, offer_id, "Offer")
    pipeline._ensure_app(p, "offer.manage", o)
    return _offer_out(await respond(o, True, via="recorded_by_hr", actor_user_id=p.user_id, ip=client_ip(request)))


@router.post("/offers/{offer_id}/decline", summary="Record the candidate's decline (revise-and-resend or close)")
async def decline_offer(offer_id: str, request: Request, body: RespondIn | None = None, p: Principal = Depends(require("offer.manage"))):
    o = await get_or_404(db.offers, offer_id, "Offer")
    pipeline._ensure_app(p, "offer.manage", o)
    b = body or RespondIn()
    return _offer_out(await respond(o, False, via="recorded_by_hr", actor_user_id=p.user_id, reason=b.reason,
                                    close_application=b.close_application, ip=client_ip(request)))


async def offer_from_token(token: str) -> dict:
    data = verify_signed(token)
    o = await db.offers.find_one({"_id": data.get("offer")}) if data.get("offer") else None
    if not o or o.get("response_nonce") != data.get("n"):
        raise Unauthorized("This offer link is no longer valid", code="link_invalid")
    return o
