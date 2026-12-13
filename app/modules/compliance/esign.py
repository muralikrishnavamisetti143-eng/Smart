"""Module 12 — policy documents (hash-bound versions), acknowledgement campaigns and e-signature requests.

Evidence on every acknowledgement / signature: identity, auth method, timestamp, IP, user agent, document
hash and an evidence hash (sha256 over the canonical evidence) — tamper-evident.  A version becomes sealed
(write-once) at its first acknowledgement or signature; signing a superseded version is refused.
"""
from __future__ import annotations

import hashlib
import json

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.crud import get_or_404, stamp_new
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, today_local, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.core_hr.service import employee_brief, full_name
from app.shared import files as file_svc
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(prefix="/compliance", tags=["Compliance — Documents, Acknowledgements & E-sign"])

register_indexes("documents", [IndexModel([("facility_id", ASCENDING), ("status", ASCENDING)])])
register_indexes("document_versions", [IndexModel([("document_id", ASCENDING), ("version_no", ASCENDING)], unique=True)])
register_indexes("ack_campaigns", [IndexModel([("status", ASCENDING), ("due_date", ASCENDING)])])
register_indexes("acknowledgements", [
    IndexModel([("campaign_id", ASCENDING), ("employee_id", ASCENDING), ("document_version_id", ASCENDING)], unique=True),
    IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)]),
])
register_indexes("signature_requests", [IndexModel([("state", ASCENDING), ("deadline", ASCENDING)]),
                                        IndexModel([("signers.user_id", ASCENDING), ("state", ASCENDING)])])
register_indexes("signatures", [IndexModel([("request_id", ASCENDING)])])

DATE = r"^\d{4}-\d{2}-\d{2}$"
CATEGORIES = ("policy", "sop", "contract", "offer_letter", "code_of_conduct", "consent", "other")


def evidence_record(request: Request, p: Principal, version: dict, extra: dict | None = None) -> dict:
    ev = {"user_id": p.user_id, "employee_id": p.employee_id, "email": p.email, "auth_method": "password_session_jwt",
          "timestamp": utcnow().isoformat(), "ip": client_ip(request), "user_agent": request.headers.get("user-agent"),
          "document_id": version["document_id"], "version_id": version["_id"], "version_no": version["version_no"],
          "doc_hash": version["hash"], **(extra or {})}
    ev["evidence_hash"] = hashlib.sha256(json.dumps(ev, sort_keys=True, default=str).encode()).hexdigest()
    return ev


async def _seal(version: dict) -> None:
    if not version.get("signed"):
        await db.document_versions.update_one({"_id": version["_id"], "signed": {"$ne": True}},
                                              {"$set": {"signed": True, "sealed_at": utcnow()}})


def _version_out(v: dict) -> dict:
    r = out(v)
    r.pop("file_id", None)
    return r


# ---- documents & versions --------------------------------------------------------------------------------
@router.post("/documents", status_code=201, summary="Create a policy/contract document with version 1 (hash recorded)")
async def create_document(request: Request, title: str = Form(...), category: str = Form("policy"),
                          signing: str = Form("ack"), facility_id: str | None = Form(None), tags: str | None = Form(None),
                          retention_policy_id: str | None = Form(None), file: UploadFile = File(...),
                          p: Principal = Depends(require("esign.manage"))):
    if category not in CATEGORIES:
        raise BusinessRuleError(f"category must be one of {CATEGORIES}", code="VALIDATION_ERROR")
    if signing not in ("none", "ack", "sign"):
        raise BusinessRuleError("signing must be none, ack or sign", code="VALIDATION_ERROR")
    doc = stamp_new({"_id": new_id(), "title": title, "category": category, "signing": signing, "facility_id": facility_id,
                     "tags": [t.strip() for t in (tags or "").split(",") if t.strip()], "retention_policy_id": retention_policy_id,
                     "status": "active", "current_version_id": None, "current_version_no": 0}, p.user_id)
    await db.documents.insert_one(doc)
    ver = await _add_version(doc, file, p)
    await audit("compliance.document.create", "document", doc["_id"], actor_id=p.user_id,
                after={"title": title, "version": 1, "hash": ver["hash"]}, ip=client_ip(request))
    return {**out(await db.documents.find_one({"_id": doc["_id"]})), "current_version": _version_out(ver)}


async def _add_version(doc: dict, file: UploadFile, p: Principal, note: str | None = None) -> dict:
    stored = await file_svc.save_upload(file, owner_type="compliance_document", owner_id=doc["_id"], uploaded_by=p.user_id)
    return await _add_stored_version(doc, stored, p, note)


async def generated_document(title: str, p: Principal, *, category: str = "policy", signing: str = "ack",
                             version_label: str | None = None, facility_id: str | None = None) -> tuple[dict, dict]:
    """Create a policy/contract document whose version 1 is a generated text rendition of the title (used when a
    request or campaign is raised from a title only; the hash still binds evidence to this exact content)."""
    doc = stamp_new({"_id": new_id(), "title": title, "category": category, "signing": signing, "facility_id": facility_id,
                     "tags": ["generated"], "retention_policy_id": None, "status": "active", "current_version_id": None,
                     "current_version_no": 0, "version_label": version_label}, p.user_id)
    await db.documents.insert_one(doc)
    body = (f"{title}\nVersion: {version_label or 'v1'}\nIssued: {utcnow():%Y-%m-%d %H:%M} UTC\n\n"
            "This document was issued through the HRMS for electronic signature / acknowledgement.\n").encode()
    slug = "".join(ch if ch.isalnum() else "-" for ch in title.lower()).strip("-")[:60] or "document"
    stored = await file_svc.save_bytes(body, filename=f"{slug}.txt", content_type="text/plain", owner_type="compliance_document",
                                       owner_id=doc["_id"], uploaded_by=p.user_id)
    ver = await _add_stored_version(doc, stored, p, None)
    return await db.documents.find_one({"_id": doc["_id"]}), ver


async def _add_stored_version(doc: dict, stored: dict, p: Principal, note: str | None = None) -> dict:
    no = doc.get("current_version_no", 0) + 1
    ver = {"_id": new_id(), "document_id": doc["_id"], "version_no": no, "file_id": stored["_id"], "filename": stored["filename"],
           "mime_type": stored["content_type"], "size": stored["size"], "hash": stored["sha256"], "uploaded_by": p.user_id,
           "uploaded_at": utcnow(), "signed": False, "note": note,
           # No virus scanner is integrated (deployment item); versions are available immediately.
           "virus_scan": "not_configured"}
    try:
        await db.document_versions.insert_one(ver)
    except DuplicateKeyError:
        raise Conflict("Concurrent version upload; retry", code="VERSION_CONFLICT") from None
    await db.documents.update_one({"_id": doc["_id"]}, {"$set": {"current_version_id": ver["_id"], "current_version_no": no,
                                                                 "updated_at": utcnow(), "updated_by": p.user_id}})
    return ver


@router.post("/documents/{document_id}/versions", status_code=201,
             summary="Add a new version (previous versions stay immutable; open campaigns are re-opened on it)")
async def add_version(document_id: str, request: Request, note: str | None = Form(None), file: UploadFile = File(...),
                      p: Principal = Depends(require("esign.manage"))):
    doc = await get_or_404(db.documents, document_id, "Document")
    ver = await _add_version(doc, file, p, note)
    reopened = 0
    async for camp in db.ack_campaigns.find({"document_id": document_id, "status": "active"}):
        reopened += await _reopen_campaign(camp, ver, p)
    await audit("compliance.document.version", "document", document_id, actor_id=p.user_id,
                after={"version_no": ver["version_no"], "hash": ver["hash"], "reopened_acks": reopened}, ip=client_ip(request))
    return {**_version_out(ver), "reopened_acknowledgements": reopened}


@router.get("/documents")
async def list_documents(category: str | None = None, facility_id: str | None = None, q: str | None = None,
                         params: PageParams = Depends(page_params), _: Principal = Depends(require("esign.manage"))):
    filt: dict = {"status": {"$ne": "archived"}, "purged": {"$ne": True}}
    if category:
        filt["category"] = category
    if facility_id:
        filt["facility_id"] = facility_id
    if q:
        filt["title"] = {"$regex": q, "$options": "i"}
    return await paginate(db.documents, filt, params)


async def _can_read_document(p: Principal, document_id: str) -> bool:
    if p.has_any("esign.manage", "compliance.document.manage"):
        return True
    if p.employee_id and await db.acknowledgements.find_one({"document_id": document_id, "employee_id": p.employee_id}):
        return True
    return bool(await db.signature_requests.find_one({"document_id": document_id, "signers.user_id": p.user_id}))


@router.get("/documents/{document_id}")
async def get_document(document_id: str, p: Principal = Depends(get_principal)):
    doc = await get_or_404(db.documents, document_id, "Document")
    if not await _can_read_document(p, document_id):
        raise NotFound("Document not found", code="NOT_FOUND")
    versions = await db.document_versions.find({"document_id": document_id}).sort("version_no", -1).to_list(None)
    return {**out(doc), "versions": [_version_out(v) for v in versions]}


@router.get("/documents/{document_id}/versions/{version_id}/download", summary="Short-lived signed URL (access re-checked, audited)")
async def download_version(document_id: str, version_id: str, request: Request, p: Principal = Depends(get_principal)):
    ver = await get_or_404(db.document_versions, version_id, "Version", {"document_id": document_id})
    if not await _can_read_document(p, document_id):
        await audit("compliance.document.download_denied", "document_version", version_id, actor_id=p.user_id, ip=client_ip(request))
        raise NotFound("Document not found", code="NOT_FOUND")
    await audit("compliance.document.download", "document_version", version_id, actor_id=p.user_id, ip=client_ip(request))
    return {"url": file_svc.signed_url(ver["file_id"]), "expires_in": 300, "hash": ver["hash"]}


@router.delete("/documents/{document_id}/versions/{version_id}", status_code=204, summary="Withdraw an unsigned version")
async def withdraw_version(document_id: str, version_id: str, request: Request, p: Principal = Depends(require("esign.manage"))):
    ver = await get_or_404(db.document_versions, version_id, "Version", {"document_id": document_id})
    if ver.get("signed"):
        raise Conflict("A signed / acknowledged version is sealed and cannot be altered or deleted", code="VERSION_SEALED")
    await db.document_versions.update_one({"_id": version_id}, {"$set": {"withdrawn": True, "withdrawn_by": p.user_id,
                                                                         "withdrawn_at": utcnow()}})
    await audit("compliance.document.version_withdraw", "document_version", version_id, actor_id=p.user_id, ip=client_ip(request))


# ---- acknowledgement campaigns ------------------------------------------------------------------------------
class Target(BaseModel):
    facility_ids: list[str] = Field(default_factory=list)
    department_ids: list[str] = Field(default_factory=list)
    designation_ids: list[str] = Field(default_factory=list)
    employment_types: list[str] = Field(default_factory=list)
    employee_ids: list[str] = Field(default_factory=list)


class CampaignIn(BaseModel):
    document_id: str | None = Field(None, description="Existing policy document; omit to issue a generated document "
                                                      "from document_title/title")
    title: str | None = None
    document_title: str | None = None
    version: str | None = Field(None, max_length=40, description="Version label shown to staff, e.g. v4.0")
    target: Target = Field(default_factory=Target)
    cadres: list[str] = Field(default_factory=list, description="designation categories (doctor, nurse, ...)")
    department_ids: list[str] = Field(default_factory=list)
    due_date: str = Field(..., pattern=DATE)
    message: str | None = None


def _target_filter(t: dict) -> dict:
    f: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}
    for key, path in (("facility_ids", "employment.facility_id"), ("department_ids", "employment.department_id"),
                      ("designation_ids", "employment.designation_id"), ("employment_types", "employment.type"),
                      ("employee_ids", "_id")):
        if t.get(key):
            f[path] = {"$in": t[key]}
    return f


async def _issue_acks(camp: dict, version: dict, employee_ids: list[str]) -> int:
    n = 0
    for eid in employee_ids:
        emp = await db.employees.find_one({"_id": eid}, {"employment": 1})
        e = (emp or {}).get("employment", {})
        try:
            await db.acknowledgements.insert_one({
                "_id": new_id(), "campaign_id": camp["_id"], "document_id": camp["document_id"],
                "document_version_id": version["_id"], "version_no": version["version_no"], "employee_id": eid,
                "facility_id": e.get("facility_id"), "department_id": e.get("department_id"), "status": "pending",
                "due_date": camp["due_date"], "created_at": utcnow(), "acknowledged_at": None})
            n += 1
        except DuplicateKeyError:
            continue
    await notify("acknowledgement.due", employee_ids=employee_ids, channels=("in_app", "email", "push"),
                 title=f"Please acknowledge: {camp['title']}", body=f"Due {camp['due_date']}. {camp.get('message') or ''}".strip(),
                 data={"campaign_id": camp["_id"], "document_id": camp["document_id"]},
                 dedupe_key=f"ack-issue-{camp['_id']}-{version['_id']}")
    await publish("acknowledgement.due", {"campaign_id": camp["_id"], "document_version_id": version["_id"], "count": n})
    return n


async def _reopen_campaign(camp: dict, version: dict, _p: Principal) -> int:
    """A new version re-opens the requirement: old pending acks are superseded, everyone acks the new version."""
    await db.acknowledgements.update_many({"campaign_id": camp["_id"], "status": "pending"},
                                          {"$set": {"status": "superseded", "superseded_at": utcnow()}})
    await db.ack_campaigns.update_one({"_id": camp["_id"]}, {"$set": {"document_version_id": version["_id"],
                                                                      "version_no": version["version_no"], "reopened_at": utcnow()}})
    return await _issue_acks({**camp, "document_version_id": version["_id"]}, version, camp.get("population") or [])


@router.post("/ack-campaigns", status_code=201, summary="Run an acknowledgement drive for a document version")
async def create_campaign(body: CampaignIn, request: Request, p: Principal = Depends(require("esign.manage"))):
    if body.due_date < today_local().isoformat():
        raise BusinessRuleError("due_date is in the past", code="VALIDATION_ERROR")
    target = body.target.model_dump()
    if body.department_ids:
        target["department_ids"] = sorted(set(target["department_ids"]) | set(body.department_ids))
    if body.cadres:
        target["cadres"] = body.cadres
        cadre_desigs = await db.designations.distinct("_id", {"category": {"$in": body.cadres}})
        target["designation_ids"] = sorted(set(target["designation_ids"]) & set(cadre_desigs)) if target["designation_ids"] else cadre_desigs
        if not target["designation_ids"]:
            raise BusinessRuleError("No designations match the selected cadres", code="EMPTY_TARGET")
    population = await db.employees.distinct("_id", _target_filter(target))
    if not population:
        raise BusinessRuleError("Target population is empty", code="EMPTY_TARGET")
    if body.document_id:
        doc = await get_or_404(db.documents, body.document_id, "Document")
    else:
        if not (body.document_title or body.title):
            raise BusinessRuleError("document_id or a title is required", code="VALIDATION_ERROR")
        doc, _ = await generated_document(body.document_title or body.title, p, version_label=body.version)
    if doc["status"] != "active" or not doc.get("current_version_id"):
        raise BusinessRuleError("Document has no active version", code="VALIDATION_ERROR")
    version = await db.document_versions.find_one({"_id": doc["current_version_id"]})
    camp = stamp_new({"_id": new_id(), "document_id": doc["_id"], "title": body.title or doc["title"], "target": target,
                      "population": population, "document_version_id": version["_id"], "version_no": version["version_no"],
                      "version_label": body.version or doc.get("version_label"),
                      "due_date": body.due_date, "message": body.message, "status": "active"}, p.user_id)
    await db.ack_campaigns.insert_one(camp)
    issued = await _issue_acks(camp, version, population)
    await audit("compliance.ack_campaign.create", "ack_campaign", camp["_id"], actor_id=p.user_id,
                after={"document_id": doc["_id"], "version_no": version["version_no"], "population": len(population)},
                ip=client_ip(request))
    r = out(camp)
    r.pop("population", None)
    return {**r, "issued": issued}


class AckIn(BaseModel):
    consent: bool = Field(..., description="I have read and understood this document")
    typed_name: str | None = None
    viewed_document: bool = True


class CampaignAckIn(BaseModel):
    consent: bool = False
    confirm: bool = False
    typed_name: str | None = None


CADRE_LABEL = {"doctor": "Doctors", "nurse": "Nurses", "technician": "Technicians", "admin": "Administrative",
               "support": "Support staff"}


async def _target_label(t: dict) -> str:
    parts = []
    if t.get("cadres"):
        parts.append(", ".join(CADRE_LABEL.get(c, c) for c in t["cadres"]))
    elif t.get("designation_ids"):
        parts.append(", ".join(d["name"] for d in await db.designations.find({"_id": {"$in": t["designation_ids"]}}, {"name": 1}).to_list(None)))
    if t.get("department_ids"):
        parts.append(", ".join(d["name"] for d in await db.departments.find({"_id": {"$in": t["department_ids"]}}, {"name": 1}).to_list(None)))
    if t.get("facility_ids"):
        parts.append(", ".join(d["name"] for d in await db.facilities.find({"_id": {"$in": t["facility_ids"]}}, {"name": 1}).to_list(None)))
    if t.get("employee_ids"):
        parts.append(f"{len(t['employee_ids'])} named employee(s)")
    return " · ".join(parts) or "All staff"


async def campaign_view(camp: dict, p: Principal, user_names: dict[str, str] | None = None) -> dict:
    prog = await campaign_progress(camp)
    doc = await db.documents.find_one({"_id": camp["document_id"]}, {"title": 1})
    mine = await db.acknowledgements.find_one({"campaign_id": camp["_id"], "employee_id": p.employee_id or "__none__",
                                               "document_version_id": camp["document_version_id"]}) if p.employee_id else None
    r = out({k: v for k, v in camp.items() if k != "population"})
    label = camp.get("version_label") if camp.get("version_no", 1) == 1 or not camp.get("reopened_at") else None
    r.update({"document_title": (doc or {}).get("title") or camp["title"], "version": label or f"v{camp.get('version_no', 1)}",
              "target_label": await _target_label(camp.get("target") or {}),
              "created_by_name": (user_names or {}).get(camp.get("created_by")) or await _user_name(camp.get("created_by")),
              "targeted": prog["total"], "acknowledged": prog["acknowledged"], "pending": prog["pending"],
              "pct": prog["percent"] if prog["total"] else None,
              "my_acknowledged": bool(mine and mine["status"] == "acknowledged"), "i_am_targeted": bool(mine)})
    return r


async def _user_name(user_id: str | None) -> str | None:
    if not user_id:
        return None
    u = await db.users.find_one({"_id": user_id}, {"employee_id": 1, "email": 1, "name": 1})
    if not u:
        return user_id
    if u.get("employee_id"):
        e = await db.employees.find_one({"_id": u["employee_id"]}, {"identity": 1})
        if e:
            return full_name(e)
    return u.get("name") or u.get("email")


@router.get("/ack-campaigns", summary="Campaigns (HR); mine=true lists the campaigns targeting the caller")
async def list_campaigns(status: str | None = None, mine: bool = False, params: PageParams = Depends(page_params),
                         p: Principal = Depends(get_principal)):
    filt: dict = {"status": status} if status else {}
    if mine:
        filt["population"] = p.employee_id or "__none__"
    elif not p.has("esign.manage"):
        raise Forbidden("Missing permission: esign.manage", code="FORBIDDEN")
    page = await paginate(db.ack_campaigns, filt, params)
    rows = await db.ack_campaigns.find({"_id": {"$in": [i["id"] for i in page["items"]]}}).to_list(None)
    by_id = {c["_id"]: c for c in rows}
    page["items"] = [await campaign_view(by_id[i["id"]], p) for i in page["items"] if i["id"] in by_id]
    return page


@router.post("/ack-campaigns/{campaign_id}/acknowledge", summary="Acknowledge my pending item of this campaign")
async def acknowledge_campaign(campaign_id: str, request: Request, body: CampaignAckIn | None = None,
                               p: Principal = Depends(get_principal)):
    body = body or CampaignAckIn()
    if not (body.consent or body.confirm):
        raise BusinessRuleError("Consent is required", code="CONSENT_REQUIRED")
    camp = await get_or_404(db.ack_campaigns, campaign_id, "Campaign")
    ack = await db.acknowledgements.find_one({"campaign_id": campaign_id, "employee_id": p.employee_id or "__none__",
                                              "document_version_id": camp["document_version_id"]})
    if not ack:
        raise NotFound("You are not targeted by this campaign", code="NOT_FOUND")
    return await acknowledge(ack["_id"], AckIn(consent=True, typed_name=body.typed_name), request, p)


@router.post("/ack-campaigns/{campaign_id}/remind", summary="Chase everyone who has not acknowledged yet")
async def remind_campaign(campaign_id: str, request: Request, p: Principal = Depends(require("esign.manage"))):
    camp = await get_or_404(db.ack_campaigns, campaign_id, "Campaign")
    if camp["status"] != "active":
        raise Conflict(f"Campaign is {camp['status']}", code="INVALID_STATE")
    pending = await db.acknowledgements.find({"campaign_id": campaign_id, "document_version_id": camp["document_version_id"],
                                              "status": "pending"}, {"employee_id": 1}).to_list(None)
    ids = [a["employee_id"] for a in pending]
    if ids:
        now = utcnow()
        await notify("acknowledgement.reminder", employee_ids=ids, channels=("in_app", "email", "push"),
                     title=f"Reminder: please acknowledge {camp['title']}", body=f"Due {camp['due_date']}.",
                     data={"campaign_id": campaign_id}, dedupe_key=f"ack-remind-{campaign_id}-{now:%Y%m%d%H%M%S}")
        await db.acknowledgements.update_many({"_id": {"$in": [a["_id"] for a in pending]}},
                                              {"$set": {"reminded_at": now}, "$inc": {"reminders": 1}})
    await audit("compliance.ack_campaign.remind", "ack_campaign", campaign_id, actor_id=p.user_id,
                after={"reminded": len(ids)}, ip=client_ip(request))
    return {"reminded": len(ids)}


async def campaign_progress(camp: dict) -> dict:
    vid = camp["document_version_id"]
    rows = await db.acknowledgements.find({"campaign_id": camp["_id"], "document_version_id": vid}).to_list(None)
    done = [r for r in rows if r["status"] == "acknowledged"]
    pending = [r for r in rows if r["status"] == "pending"]
    today = today_local().isoformat()
    return {"campaign_id": camp["_id"], "title": camp["title"], "status": camp["status"], "version_no": camp["version_no"],
            "due_date": camp["due_date"], "total": len(rows), "acknowledged": len(done), "pending": len(pending),
            "overdue": len(pending) if camp["due_date"] < today else 0,
            "percent": round(100 * len(done) / len(rows), 1) if rows else 0.0}


@router.get("/ack-campaigns/{campaign_id}/status", summary="Campaign progress")
async def campaign_status(campaign_id: str, include_people: bool = True, p: Principal = Depends(require("esign.manage"))):
    camp = await get_or_404(db.ack_campaigns, campaign_id, "Campaign")
    res = {**await campaign_view(camp, p), **await campaign_progress(camp)}
    if include_people:
        rows = await db.acknowledgements.find({"campaign_id": campaign_id, "document_version_id": camp["document_version_id"]}).to_list(None)
        names = await employee_brief([r["employee_id"] for r in rows])
        depts = {d["_id"]: d["name"] for d in await db.departments.find({}, {"name": 1}).to_list(None)}

        def ref(eid: str) -> dict:
            b = names.get(eid) or {}
            return {"id": eid, "employee_code": b.get("employee_code") or "", "name": b.get("name") or eid,
                    "department": depts.get(b.get("department_id"))}
        res["people"] = [{"employee_id": r["employee_id"], "employee": names.get(r["employee_id"]), "status": r["status"],
                          "acknowledged_at": r.get("acknowledged_at")} for r in rows]
        label = res["version"]
        res["outstanding"] = [{**ref(r["employee_id"]), "reminded_at": r.get("reminded_at")} for r in rows if r["status"] == "pending"]
        res["done"] = [{**ref(r["employee_id"]), "acknowledged_at": r.get("acknowledged_at"),
                        "version_acked": label if r.get("version_acked") in (None, camp.get("version_no")) else f"v{r['version_acked']}"}
                       for r in rows if r["status"] == "acknowledged"]
    return res


@router.post("/ack-campaigns/{campaign_id}/close")
async def close_campaign(campaign_id: str, request: Request, p: Principal = Depends(require("esign.manage"))):
    camp = await get_or_404(db.ack_campaigns, campaign_id, "Campaign")
    if camp["status"] != "active":
        raise Conflict(f"Campaign is {camp['status']}", code="INVALID_STATE")
    await db.ack_campaigns.update_one({"_id": campaign_id}, {"$set": {"status": "closed", "closed_at": utcnow(), "closed_by": p.user_id}})
    await audit("compliance.ack_campaign.close", "ack_campaign", campaign_id, actor_id=p.user_id, ip=client_ip(request))
    return await campaign_progress({**camp, "status": "closed"})


@router.get("/acknowledgements/me", summary="My pending (or all) acknowledgements")
async def my_acks(status: str | None = "pending", p: Principal = Depends(get_principal)):
    filt: dict = {"employee_id": p.employee_id or "__none__"}
    if status:
        filt["status"] = status
    rows = await db.acknowledgements.find(filt).sort("due_date", 1).to_list(None)
    docs = {d["_id"]: d for d in await db.documents.find({"_id": {"$in": [r["document_id"] for r in rows]}}).to_list(None)}
    return [{**out(r), "document_title": docs.get(r["document_id"], {}).get("title")} for r in rows]


@router.post("/acknowledgements/{ack_id}/acknowledge", summary="Acknowledge (evidence captured)")
async def acknowledge(ack_id: str, body: AckIn, request: Request, p: Principal = Depends(get_principal)):
    ack = await get_or_404(db.acknowledgements, ack_id, "Acknowledgement")
    if ack["employee_id"] != p.employee_id:
        raise NotFound("Acknowledgement not found", code="NOT_FOUND")
    if ack["status"] != "pending":
        raise Conflict(f"Acknowledgement is {ack['status']}", code="INVALID_STATE")
    if not body.consent:
        raise BusinessRuleError("Consent is required", code="CONSENT_REQUIRED")
    version = await db.document_versions.find_one({"_id": ack["document_version_id"]})
    doc = await db.documents.find_one({"_id": ack["document_id"]})
    if not version or doc.get("current_version_id") != version["_id"]:
        raise Conflict("This version has been superseded; acknowledge the current version", code="VERSION_SUPERSEDED")
    camp = await db.ack_campaigns.find_one({"_id": ack["campaign_id"]})
    if not camp or camp["status"] != "active":
        raise Conflict("Campaign is closed", code="INVALID_STATE")
    ev = evidence_record(request, p, version, {"typed_name": body.typed_name, "action": "acknowledge"})
    res = await db.acknowledgements.update_one({"_id": ack_id, "status": "pending"}, {"$set": {
        "status": "acknowledged", "acknowledged_at": utcnow(), "version_acked": version["version_no"], "evidence": ev}})
    if res.modified_count == 0:
        raise Conflict("Already acknowledged", code="INVALID_STATE")
    await _seal(version)
    await publish("ack.completed", {"acknowledgement_id": ack_id, "campaign_id": camp["_id"], "employee_id": p.employee_id,
                                    "document_id": doc["_id"], "version_no": version["version_no"]})
    await publish("acknowledgement.completed", {"acknowledgement_id": ack_id, "campaign_id": camp["_id"], "employee_id": p.employee_id})
    await audit("compliance.acknowledge", "acknowledgement", ack_id, actor_id=p.user_id,
                after={"doc_hash": ev["doc_hash"], "evidence_hash": ev["evidence_hash"]}, ip=ev["ip"])
    prog = await campaign_progress(camp)
    if prog["pending"] == 0:
        await db.ack_campaigns.update_one({"_id": camp["_id"], "status": "active"}, {"$set": {"status": "completed", "completed_at": utcnow()}})
    return out(await db.acknowledgements.find_one({"_id": ack_id}))


# ---- signature requests ---------------------------------------------------------------------------------
class SignerIn(BaseModel):
    employee_id: str | None = None
    user_id: str | None = None
    order: int = 1
    role: str = Field("signer", description="signer | countersigner | witness")


class SignatureRequestIn(BaseModel):
    document_id: str | None = Field(None, description="Existing document; omit to issue a generated document from `title`")
    title: str | None = Field(None, max_length=200)
    version_id: str | None = None
    signers: list[SignerIn] = Field(..., min_length=1)
    routing: str = Field("sequential", pattern="^(sequential|parallel)$")
    mode: str = Field("sign", pattern="^(sign|ack)$")
    deadline: str | None = Field(None, pattern=DATE)
    message: str | None = None
    send: bool = Field(True, description="false = save as draft (send later via /send)")


@router.post("/signature-requests", status_code=201, summary="Issue a document for signature (or save a draft)")
async def create_signature_request(body: SignatureRequestIn, request: Request, p: Principal = Depends(require("esign.manage"))):
    if body.deadline and body.deadline < today_local().isoformat():
        raise BusinessRuleError("deadline is in the past", code="VALIDATION_ERROR")
    if body.document_id:
        doc = await get_or_404(db.documents, body.document_id, "Document")
    elif body.title:
        doc, _ = await generated_document(body.title.strip(), p, category="contract", signing=body.mode)
    else:
        raise BusinessRuleError("document_id or title is required", code="VALIDATION_ERROR")
    vid = body.version_id or doc.get("current_version_id")
    if vid != doc.get("current_version_id"):
        raise Conflict("Only the current version can be issued for signature", code="VERSION_SUPERSEDED")
    version = await get_or_404(db.document_versions, vid, "Version", {"document_id": doc["_id"]})
    signers = []
    for s in body.signers:
        uid, eid = s.user_id, s.employee_id
        if eid and not uid:
            u = await db.users.find_one({"employee_id": eid, "status": "active"}, {"_id": 1})
            if not u:
                emp = await db.employees.find_one({"_id": eid}, {"identity": 1})
                raise BusinessRuleError(f"{full_name(emp) if emp else 'This employee'} has no active login, so they cannot sign. "
                                        "Activate the employee or create a login first.", code="VALIDATION_ERROR")
            uid = u["_id"]
        elif uid and not eid:
            u = await get_or_404(db.users, uid, "User")
            eid = u.get("employee_id")
        if not uid:
            raise BusinessRuleError("Each signer needs employee_id or user_id", code="VALIDATION_ERROR")
        signers.append({"user_id": uid, "employee_id": eid, "order": s.order, "role": s.role, "status": "pending",
                        "viewed_at": None, "signed_at": None})
    if len({s["user_id"] for s in signers}) != len(signers):
        raise BusinessRuleError("Signers (incl. countersignatory) must be distinct people", code="DUPLICATE_SIGNER")
    sr = stamp_new({"_id": new_id(), "document_id": doc["_id"], "version_id": vid, "version_no": version["version_no"],
                    "doc_hash": version["hash"], "signers": signers, "routing": body.routing, "mode": body.mode,
                    "deadline": body.deadline, "message": body.message, "state": "sent" if body.send else "draft",
                    "trail": [{"at": utcnow(), "by": p.user_id, "event": "sent" if body.send else "draft created"}]}, p.user_id)
    await db.signature_requests.insert_one(sr)
    if body.send:
        await _notify_next(sr)
        await publish("signature.requested", {"request_id": sr["_id"], "document_id": doc["_id"], "signers": [s["user_id"] for s in signers]})
    await audit("compliance.signature_request.create", "signature_request", sr["_id"], actor_id=p.user_id,
                after={"document_id": doc["_id"], "version_no": version["version_no"], "signers": len(signers),
                       "state": sr["state"]}, ip=client_ip(request))
    return {**out(sr), **(await present_requests([sr], p))[0]}


async def present_requests(rows: list[dict], p: Principal) -> list[dict]:
    """Display fields for signature requests (title, names, per-viewer action, event trail newest first)."""
    docs = {d["_id"]: d for d in await db.documents.find({"_id": {"$in": list({r["document_id"] for r in rows})}},
                                                          {"title": 1}).to_list(None)}
    emp_ids = {s.get("employee_id") for r in rows for s in r["signers"] if s.get("employee_id")}
    briefs = await employee_brief(list(emp_ids))
    depts = {d["_id"]: d["name"] for d in await db.departments.find({}, {"name": 1}).to_list(None)}
    user_ids = {r.get("created_by") for r in rows} | {t.get("by") for r in rows for t in r.get("trail", [])}
    names = {u: await _user_name(u) for u in user_ids if u}
    res = []
    for r in rows:
        current = {s["user_id"] for s in _current_signers(r)} if r["state"] in ("sent", "viewed") else set()
        signers = []
        for s in r["signers"]:
            b = briefs.get(s.get("employee_id") or "") or {}
            status = s["status"]
            if status == "pending" and s.get("viewed_at"):
                status = "viewed"
            signers.append({**s, "status": status, "acted_at": s.get("signed_at"), "decline_reason": r.get("decline_reason") if status == "declined" else None,
                            "employee": {"id": s.get("employee_id"), "employee_code": b.get("employee_code") or "",
                                         "name": b.get("name") or names.get(s["user_id"]) or s["user_id"],
                                         "department": depts.get(b.get("department_id"))}})
        events = [{"at": t.get("at"), "action": str(t.get("event", "")).capitalize(), "by_name": names.get(t.get("by")) or "System",
                   "note": t.get("reason")} for t in r.get("trail", [])]
        events.sort(key=lambda e: e["at"] or utcnow(), reverse=True)
        res.append({"title": (docs.get(r["document_id"]) or {}).get("title") or "Document", "signers": signers, "events": events,
                    "created_by_name": names.get(r.get("created_by")),
                    "my_action": ("sign" if r["mode"] == "sign" else "acknowledge") if p.user_id in current else None})
    return res


@router.post("/signature-requests/{request_id}/send", summary="Send a draft request to its signers")
async def send_signature_request(request_id: str, request: Request, p: Principal = Depends(require("esign.manage"))):
    sr = await get_or_404(db.signature_requests, request_id, "Signature request")
    if sr["state"] != "draft":
        raise Conflict(f"Request is {sr['state']}", code="INVALID_STATE")
    doc = await db.documents.find_one({"_id": sr["document_id"]}, {"current_version_id": 1})
    if (doc or {}).get("current_version_id") != sr["version_id"]:
        raise Conflict("The document version was superseded; create a new request", code="VERSION_SUPERSEDED")
    res = await db.signature_requests.update_one({"_id": request_id, "state": "draft"}, {
        "$set": {"state": "sent", "sent_at": utcnow()}, "$push": {"trail": {"at": utcnow(), "by": p.user_id, "event": "sent"}}})
    if res.modified_count == 0:
        raise Conflict("Request was sent concurrently", code="INVALID_STATE")
    sr = await db.signature_requests.find_one({"_id": request_id})
    await _notify_next(sr)
    await publish("signature.requested", {"request_id": request_id, "document_id": sr["document_id"],
                                          "signers": [s["user_id"] for s in sr["signers"]]})
    await audit("compliance.signature_request.send", "signature_request", request_id, actor_id=p.user_id, ip=client_ip(request))
    return {**out(sr), **(await present_requests([sr], p))[0]}


@router.post("/signature-requests/{request_id}/view", summary="Record that the signer opened the document")
async def view_signature_request(request_id: str, p: Principal = Depends(get_principal)):
    sr = await get_or_404(db.signature_requests, request_id, "Signature request")
    mine = next((s for s in sr["signers"] if s["user_id"] == p.user_id), None)
    if not mine:
        raise NotFound("Signature request not found", code="NOT_FOUND")
    if not mine.get("viewed_at") and sr["state"] in ("sent", "viewed"):
        await db.signature_requests.update_one({"_id": request_id, "signers.user_id": p.user_id},
                                               {"$set": {"signers.$.viewed_at": utcnow(), "state": "viewed"},
                                                "$push": {"trail": {"at": utcnow(), "by": p.user_id, "event": "viewed"}}})
        sr = await db.signature_requests.find_one({"_id": request_id})
    return {**out(sr), **(await present_requests([sr], p))[0]}


def _current_signers(sr: dict) -> list[dict]:
    pending = [s for s in sr["signers"] if s["status"] == "pending"]
    if sr["routing"] == "parallel" or not pending:
        return pending
    low = min(s["order"] for s in pending)
    return [s for s in pending if s["order"] == low]


async def _notify_next(sr: dict) -> None:
    users = [s["user_id"] for s in _current_signers(sr)]
    doc = await db.documents.find_one({"_id": sr["document_id"]}, {"title": 1})
    await notify("signature.requested", user_ids=users, channels=("in_app", "email", "push"),
                 title=f"Signature requested: {(doc or {}).get('title')}",
                 body=f"Please {'sign' if sr['mode'] == 'sign' else 'acknowledge'}" + (f" by {sr['deadline']}" if sr.get("deadline") else ""),
                 data={"request_id": sr["_id"]}, dedupe_key=f"sigreq-{sr['_id']}-" + "-".join(sorted(users)))


@router.get("/signature-requests", summary="assignee=me for my pending signatures; HR sees all")
async def list_signature_requests(assignee: str | None = None, state: str | None = None,
                                  involved: bool = Query(False, description="every request where I am a signer (incl. history)"),
                                  params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    filt: dict = {}
    if involved:
        filt["signers.user_id"] = p.user_id
        filt["state"] = {"$ne": "draft"}
    elif assignee == "me" or not p.has("esign.manage"):
        filt["signers"] = {"$elemMatch": {"user_id": p.user_id, "status": "pending"}} if assignee == "me" else {"$elemMatch": {"user_id": p.user_id}}
        if assignee != "me":
            filt["state"] = {"$ne": "draft"}
    if state:
        filt["state"] = state
    elif assignee == "me" and not involved:
        filt["state"] = {"$in": ["sent", "viewed"]}
    page = await paginate(db.signature_requests, filt, params)
    raw = {r["_id"]: r for r in await db.signature_requests.find({"_id": {"$in": [i["id"] for i in page["items"]]}}).to_list(None)}
    views = await present_requests([raw[i["id"]] for i in page["items"]], p)
    page["items"] = [{**i, **v} for i, v in zip(page["items"], views, strict=False)]
    return page


@router.get("/signature-requests/{request_id}")
async def get_signature_request(request_id: str, p: Principal = Depends(get_principal)):
    sr = await get_or_404(db.signature_requests, request_id, "Signature request")
    mine = next((s for s in sr["signers"] if s["user_id"] == p.user_id), None)
    if not mine and not p.has("esign.manage"):
        raise NotFound("Signature request not found", code="NOT_FOUND")
    if mine and not mine.get("viewed_at") and sr["state"] in ("sent", "viewed"):
        await db.signature_requests.update_one({"_id": request_id, "signers.user_id": p.user_id},
                                               {"$set": {"signers.$.viewed_at": utcnow(), "state": "viewed"},
                                                "$push": {"trail": {"at": utcnow(), "by": p.user_id, "event": "viewed"}}})
        sr = await db.signature_requests.find_one({"_id": request_id})
    sigs = await db.signatures.find({"request_id": request_id}).to_list(None)
    return {**out(sr), **(await present_requests([sr], p))[0], "signatures": outs(sigs)}


class SignIn(BaseModel):
    consent: bool
    typed_name: str | None = None
    method: str = Field("typed", pattern="^(typed|click|drawn)$")


async def _sign(request_id: str, body: SignIn, request: Request, p: Principal, action: str) -> dict:
    sr = await get_or_404(db.signature_requests, request_id, "Signature request")
    me = next((s for s in sr["signers"] if s["user_id"] == p.user_id), None)
    if not me:
        raise NotFound("Signature request not found", code="NOT_FOUND")
    if sr["state"] not in ("sent", "viewed") or me["status"] != "pending":
        raise Conflict(f"Cannot {action} in state {sr['state']}/{me['status']}", code="INVALID_STATE")
    if action == "sign" and sr["mode"] != "sign":
        raise Conflict("This request needs an acknowledgement, not a signature", code="INVALID_STATE")
    if sr.get("deadline") and sr["deadline"] < today_local().isoformat():
        await db.signature_requests.update_one({"_id": request_id}, {"$set": {"state": "expired"}})
        raise Conflict("The signing deadline has passed", code="REQUEST_EXPIRED")
    if me not in _current_signers(sr):
        raise Conflict("Waiting for an earlier signer (sequential routing)", code="OUT_OF_ORDER")
    if not body.consent:
        raise BusinessRuleError("Consent is required", code="CONSENT_REQUIRED")
    if action == "sign" and not body.typed_name:
        raise BusinessRuleError("typed_name is required to sign", code="VALIDATION_ERROR")
    version = await db.document_versions.find_one({"_id": sr["version_id"]})
    doc = await db.documents.find_one({"_id": sr["document_id"]})
    if doc.get("current_version_id") != sr["version_id"] or version["hash"] != sr["doc_hash"]:
        raise Conflict("The document version was superseded; the request must be reissued", code="VERSION_SUPERSEDED")
    ev = evidence_record(request, p, version, {"typed_name": body.typed_name, "method": body.method, "action": action,
                                               "request_id": request_id, "role": me["role"]})
    sig = {"_id": new_id(), "request_id": request_id, "signer": p.user_id, "employee_id": p.employee_id, "role": me["role"],
           "method": body.method, "action": action, "signed_at": utcnow(), "ip_device": {"ip": ev["ip"], "user_agent": ev["user_agent"]},
           "doc_hash": version["hash"], "evidence": ev, "event_trail": [*sr.get("trail", []), {"at": utcnow(), "by": p.user_id, "event": action}]}
    res = await db.signature_requests.update_one(
        {"_id": request_id, "signers": {"$elemMatch": {"user_id": p.user_id, "status": "pending"}}},
        {"$set": {"signers.$.status": "signed" if action == "sign" else "acknowledged", "signers.$.signed_at": sig["signed_at"]},
         "$push": {"trail": {"at": sig["signed_at"], "by": p.user_id, "event": action}}})
    if res.modified_count == 0:
        raise Conflict("Already signed", code="INVALID_STATE")
    await db.signatures.insert_one(sig)
    await _seal(version)
    sr = await db.signature_requests.find_one({"_id": request_id})
    if all(s["status"] != "pending" for s in sr["signers"]):
        await db.signature_requests.update_one({"_id": request_id}, {"$set": {"state": "completed", "completed_at": utcnow()},
                                                                     "$push": {"trail": {"at": utcnow(), "event": "completed"}}})
        await publish("signature.completed", {"request_id": request_id, "document_id": sr["document_id"]})
    else:
        await _notify_next(sr)
    await audit(f"compliance.signature.{action}", "signature_request", request_id, actor_id=p.user_id,
                after={"doc_hash": ev["doc_hash"], "evidence_hash": ev["evidence_hash"]}, ip=ev["ip"])
    return {**out(await db.signature_requests.find_one({"_id": request_id})), "signature": out(sig)}


@router.post("/signature-requests/{request_id}/sign", summary="Sign (evidence: time, IP, user agent, doc hash)")
async def sign(request_id: str, body: SignIn, request: Request, p: Principal = Depends(get_principal)):
    return await _sign(request_id, body, request, p, "sign")


@router.post("/signature-requests/{request_id}/acknowledge")
async def acknowledge_request(request_id: str, body: SignIn, request: Request, p: Principal = Depends(get_principal)):
    return await _sign(request_id, body, request, p, "acknowledge")


class DeclineIn(BaseModel):
    reason: str = Field(..., min_length=3)


@router.post("/signature-requests/{request_id}/decline")
async def decline(request_id: str, body: DeclineIn, request: Request, p: Principal = Depends(get_principal)):
    sr = await get_or_404(db.signature_requests, request_id, "Signature request")
    me = next((s for s in sr["signers"] if s["user_id"] == p.user_id), None)
    if not me:
        raise NotFound("Signature request not found", code="NOT_FOUND")
    if sr["state"] not in ("sent", "viewed") or me["status"] != "pending":
        raise Conflict(f"Cannot decline in state {sr['state']}", code="INVALID_STATE")
    await db.signature_requests.update_one({"_id": request_id, "signers.user_id": p.user_id}, {
        "$set": {"signers.$.status": "declined", "state": "declined", "decline_reason": body.reason},
        "$push": {"trail": {"at": utcnow(), "by": p.user_id, "event": "declined", "reason": body.reason}}})
    await publish("signature.declined", {"request_id": request_id, "by": p.user_id})
    await audit("compliance.signature.decline", "signature_request", request_id, actor_id=p.user_id,
                after={"reason": body.reason}, ip=client_ip(request))
    if sr.get("created_by"):
        await notify("signature.declined", user_ids=[sr["created_by"]], title="Signature declined", body=body.reason,
                     data={"request_id": request_id}, dedupe_key=f"sigdecl-{request_id}")
    return out(await db.signature_requests.find_one({"_id": request_id}))


@router.post("/signatures/callback", summary="External e-sign provider webhook (not configured)")
async def provider_callback(_: Principal = Depends(require("esign.manage"))):
    raise Forbidden("No external e-sign provider is configured; built-in e-sign is used", code="PROVIDER_NOT_CONFIGURED")
