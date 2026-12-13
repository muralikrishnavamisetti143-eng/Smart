"""Onboarding: records, pre-boarding secure link, checklist tasks, documents, credential verification,
and the activation gate that creates exactly one Core HR employee + login."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pydantic import BaseModel, Field, ValidationError

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import AppError, BusinessRuleError, Conflict, Forbidden, Unauthorized
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.security import decrypt, encrypt, mask, random_token, sign_payload, verify_signed
from app.core.utils import new_id, out, outs, today_local, utcnow
from app.modules.core_hr import service as core
from app.modules.core_hr.documents import credential_status
from app.modules.core_hr.schemas import EMPLOYED_STATES, ClinicalIn, ContactIn, EmployeeCreate, StatutoryIn
from app.modules.recruitment.common import CREDENTIAL_TYPES, DOC_TYPES, LICENCE_TYPES, email_candidate, ensure
from app.shared import files as file_svc, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

router = APIRouter(tags=["Recruitment — Onboarding & activation"])

_SCOPE = {"emp": "hiring_manager_employee_id", "dept": "department_id", "fac": "facility_id"}


def _ens(p: Principal, perm: str, ob: dict) -> None:
    ensure(p, perm, ob, emp_field="hiring_manager_employee_id")


# ---- schemas ------------------------------------------------------------------------------
class PreIdentity(BaseModel):
    title: str | None = None
    first_name: str | None = Field(None, min_length=1, max_length=100)
    middle_name: str | None = None
    last_name: str | None = None
    dob: dt.date | None = None
    gender: str | None = Field(None, pattern="^(male|female|other|undisclosed)$")
    blood_group: str | None = None
    nationality: str | None = None
    marital_status: str | None = None
    national_id: str | None = Field(None, min_length=4, max_length=40)


class PreboardingForm(BaseModel):
    identity: PreIdentity | None = None
    contact: ContactIn | None = None
    clinical: ClinicalIn | None = None
    statutory: StatutoryIn | None = None


class OnboardingPatch(PreboardingForm):
    doj: dt.date | None = None
    manager_id: str | None = None
    grade_id: str | None = None
    employment_type: str | None = None


class TaskIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    category: str = Field("other", max_length=50)
    owner_user_id: str | None = None
    owner_employee_id: str | None = None
    owner_role: str | None = None
    owner_team: str | None = Field(None, max_length=100, description="Display name of the owning team")
    due_date: dt.date | None = None
    mandatory: bool = True
    blocks_activation: bool = False


class TaskPatch(BaseModel):
    status: str | None = Field(None, pattern="^(open|in_progress|done|cancelled)$")
    owner_user_id: str | None = None
    owner_employee_id: str | None = None
    due_date: dt.date | None = None
    remarks: str | None = Field(None, max_length=1000)


class CredentialIn(BaseModel):
    type: str = Field(..., description=f"one of {CREDENTIAL_TYPES}")
    name: str = Field(..., min_length=2, max_length=200)
    issuing_body: str | None = Field(None, max_length=200)
    number: str | None = Field(None, max_length=100)
    issue_date: dt.date | None = None
    expiry_date: dt.date | None = None
    mandatory: bool | None = None
    primary_source_required: bool | None = None


class CredentialVerifyIn(BaseModel):
    credential_id: str
    decision: str = Field(..., pattern="^(verified|rejected)$")
    remarks: str | None = Field(None, max_length=1000)
    primary_source_confirmed: bool = False


class DocVerifyIn(BaseModel):
    decision: str = Field(..., pattern="^(verified|rejected)$")
    remarks: str | None = Field(None, max_length=1000)


class ActivateIn(BaseModel):
    override_duplicate_reason: str | None = Field(None, description="Required to proceed past a fuzzy (name + DOB) duplicate warning")


# ---- creation -------------------------------------------------------------------------------
async def start_onboarding(offer: dict, actor_user_id: str | None) -> dict:
    """Create the onboarding record for an accepted offer (idempotent per application)."""
    existing = await db.onboarding_records.find_one({"application_id": offer["application_id"]})
    if existing:
        return existing
    if offer["status"] != "accepted":
        raise BusinessRuleError("Onboarding can start only after the offer is accepted", code="OFFER_NOT_ACCEPTED")
    app = await db.applications.find_one({"_id": offer["application_id"]}) or {}
    cand = await db.candidates.find_one({"_id": offer["candidate_id"]}) or {}
    req = await db.requisitions.find_one({"_id": offer.get("requisition_id")}) or {}
    des = await db.designations.find_one({"_id": offer.get("designation_id") or req.get("designation_id")}) or {}
    dept = await db.departments.find_one({"_id": app.get("department_id")}) or {}
    clinical = bool(des.get("is_clinical"))
    cfg = await policy.value("recruitment.onboarding")
    name_parts = (cand.get("name") or "").split()
    now = utcnow()
    ob = {"_id": new_id(), "offer_id": offer["_id"], "application_id": offer["application_id"],
          "candidate_id": offer["candidate_id"], "candidate_ref": offer["candidate_id"], "candidate_name": cand.get("name"),
          "candidate_email": cand.get("email"), "requisition_id": offer.get("requisition_id"), "job_id": offer.get("job_id"),
          "facility_id": app.get("facility_id"), "department_id": app.get("department_id"),
          "designation_id": des.get("_id"), "grade_id": offer.get("grade_id") or req.get("grade_id"),
          "employment_type": offer.get("employment_type") or req.get("employment_type") or "permanent",
          "doj": offer.get("joining_date"),
          "manager_id": req.get("reporting_manager_id") or dept.get("head_employee_id"),
          "hiring_manager_employee_id": app.get("hiring_manager_employee_id"), "clinical": clinical,
          "prior_employee_id": cand.get("prior_employee_id"), "internal_employee_id": cand.get("internal_employee_id"),
          "details": {"identity": {"first_name": name_parts[0] if name_parts else None,
                                   "last_name": " ".join(name_parts[1:]) or None},
                      "contact": {"personal_email": cand.get("email"), "personal_phone": cand.get("phone")},
                      "clinical": {}, "statutory": {}},
          "required_documents": cfg.get("documents", []),
          "required_credentials": cfg.get("clinical_credentials", []) if clinical else [],
          "status": "preboarding", "activation_gate": None, "employee_id": None, "employee_code": None,
          "preboarding_nonce": None, "version": 1, "created_at": now, "created_by": actor_user_id, "updated_at": now}
    try:
        await db.onboarding_records.insert_one(ob)
    except Exception:
        found = await db.onboarding_records.find_one({"application_id": offer["application_id"]})
        if found:
            return found
        raise
    doj = dt.date.fromisoformat(ob["doj"]) if ob.get("doj") else today_local()
    head_user = None
    if dept.get("head_employee_id"):
        u = await db.users.find_one({"employee_id": dept["head_employee_id"]}, {"_id": 1})
        head_user = (u or {}).get("_id")
    for t in cfg.get("tasks", []):
        await db.onboarding_tasks.insert_one({
            "_id": new_id(), "onboarding_id": ob["_id"], "name": t["name"], "category": t.get("category", "other"),
            "owner_role": t.get("owner_role"), "owner_user_id": head_user if t.get("owner_role") == "department_head" else None,
            "owner_employee_id": dept.get("head_employee_id") if t.get("owner_role") == "department_head" else None,
            "due_date": (doj + dt.timedelta(days=int(t.get("due_offset_days", 0)))).isoformat(),
            "mandatory": t.get("mandatory", True), "blocks_activation": t.get("blocks_activation", False),
            "status": "open", "created_at": now, "created_by": actor_user_id})
    await audit("onboarding.create", "onboarding", ob["_id"], actor_id=actor_user_id,
                after={"offer_id": offer["_id"], "clinical": clinical})
    return ob


class OnboardingIn(BaseModel):
    offer_id: str


@router.post("/onboarding", status_code=201, summary="Create the onboarding record for an accepted offer (idempotent)")
async def create_onboarding(body: OnboardingIn, p: Principal = Depends(require("onboarding.manage"))):
    offer = await get_or_404(db.offers, body.offer_id, "Offer")
    _ens(p, "onboarding.manage", offer)
    return out(await start_onboarding(offer, p.user_id))


def _ob_out(ob: dict) -> dict:
    r = out(ob)
    r.pop("preboarding_nonce", None)
    r.pop("preboarding_token_enc", None)
    det = r.get("details") or {}
    ident = dict(det.get("identity") or {})
    if ident.pop("national_id_enc", None):
        ident["national_id"] = mask("x" * 8 + (ident.get("national_id_last4") or ""))
    ident.pop("national_id_last4", None)
    stat = dict(det.get("statutory") or {})
    if stat.pop("pan_enc", None):
        stat["pan"] = "XXXXXX****"
    r["details"] = {**det, "identity": ident, "statutory": stat}
    return r


@router.get("/onboarding")
async def list_onboarding(status: str | None = None, params: PageParams = Depends(page_params),
                          p: Principal = Depends(require("onboarding.manage"))):
    filt: dict = p.filter("onboarding.manage", **_SCOPE)
    if status:
        filt["status"] = {"$in": status.split(",")}
    page = await paginate(db.onboarding_records, filt, params, default_sort="doj")
    from app.modules.recruitment.views import enrich_onboarding  # local import (cycle)
    raws = {o["id"]: {**o, "_id": o["id"]} for o in page["items"]}
    page["items"] = [_ob_out({**o, "_id": o["id"]}) for o in page["items"]]
    await enrich_onboarding(page["items"], raws, p)
    for o in page["items"]:
        o.pop("details", None)
    return page


async def _get_ob(ob_id: str, p: Principal, perm: str = "onboarding.manage") -> dict:
    ob = await get_or_404(db.onboarding_records, ob_id, "Onboarding record")
    _ens(p, perm, ob)
    return ob


@router.get("/onboarding/{ob_id}")
async def get_onboarding(ob_id: str, p: Principal = Depends(require("onboarding.manage"))):
    ob = await _get_ob(ob_id, p)
    res = _ob_out(ob)
    res["tasks"] = outs(await db.onboarding_tasks.find({"onboarding_id": ob_id}).sort("due_date", 1).to_list(None))
    res["documents"] = [_doc_out(d) for d in await db.onboarding_documents.find({"onboarding_id": ob_id, "superseded": {"$ne": True}}).to_list(None)]
    res["credentials"] = [_cred_out(c, p) for c in await db.credential_verifications.find({"onboarding_id": ob_id}).to_list(None)]
    res["activation_gate"] = await compute_gate(ob) if ob["status"] != "activated" else {"ready": True, "missing": [], "credentials_missing": []}
    from app.modules.recruitment.views import enrich_onboarding  # local import (cycle)
    await enrich_onboarding([res], {ob_id: ob}, p)
    return res


async def save_form(ob: dict, form: PreboardingForm, actor_id: str | None, via: str) -> dict:
    if ob["status"] == "activated":
        raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
    sets: dict = {}
    for section in ("identity", "contact", "clinical", "statutory"):
        part = getattr(form, section)
        if part is None:
            continue
        vals = part.model_dump(mode="json", exclude_unset=True)
        if section == "identity" and vals.get("national_id"):
            nid = vals.pop("national_id")
            vals["national_id_enc"] = encrypt(nid)
            vals["national_id_last4"] = nid[-4:]
        if section == "statutory" and vals.get("pan"):
            vals["pan_enc"] = encrypt(vals.pop("pan").upper())
        for k, v in vals.items():
            sets[f"details.{section}.{k}"] = v
    if not sets:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    await db.onboarding_records.update_one({"_id": ob["_id"]}, {"$set": {**sets, "updated_at": utcnow()}, "$inc": {"version": 1}})
    await audit("onboarding.form", "onboarding", ob["_id"], actor_id=actor_id, after={"fields": sorted(sets), "via": via})
    return await db.onboarding_records.find_one({"_id": ob["_id"]})


@router.patch("/onboarding/{ob_id}", summary="HR edits joiner details / joining date / manager")
async def patch_onboarding(ob_id: str, body: OnboardingPatch, p: Principal = Depends(require("onboarding.manage"))):
    ob = await _get_ob(ob_id, p)
    top = body.model_dump(mode="json", exclude_unset=True, include={"doj", "manager_id", "grade_id", "employment_type"})
    if top:
        if ob["status"] == "activated":
            raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
        if top.get("manager_id") and not await db.employees.find_one({"_id": top["manager_id"], "lifecycle_state": {"$in": list(EMPLOYED_STATES)}}):
            raise BusinessRuleError("Manager must be an active employee", code="VALIDATION_ERROR")
        await db.onboarding_records.update_one({"_id": ob_id}, {"$set": {**top, "updated_at": utcnow()}, "$inc": {"version": 1}})
        await audit("onboarding.update", "onboarding", ob_id, actor_id=p.user_id, before={k: ob.get(k) for k in top}, after=top)
    form = PreboardingForm(**body.model_dump(exclude_unset=True, include={"identity", "contact", "clinical", "statutory"}))
    if any(getattr(form, s) is not None for s in ("identity", "contact", "clinical", "statutory")):
        await save_form(await db.onboarding_records.find_one({"_id": ob_id}), form, p.user_id, "hr")
    return _ob_out(await db.onboarding_records.find_one({"_id": ob_id}))


# ---- pre-boarding secure link ---------------------------------------------------------------
@router.post("/onboarding/{ob_id}/preboarding-link", summary="Issue (or re-issue, revoking the old) the joiner's secure link")
async def preboarding_link(ob_id: str, request: Request, p: Principal = Depends(require("onboarding.manage"))):
    ob = await _get_ob(ob_id, p)
    if ob["status"] == "activated":
        raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
    days = int((await policy.value("recruitment.onboarding")).get("preboarding_link_days", 14))
    nonce = random_token(12)
    token = sign_payload({"ob": ob_id, "n": nonce}, days * 86400)
    expires_at = utcnow() + dt.timedelta(days=days)
    await db.onboarding_records.update_one({"_id": ob_id}, {"$set": {"preboarding_nonce": nonce, "preboarding_link_expires_at": expires_at,
                                                                     "preboarding_link_issued_by": p.user_id,
                                                                     "preboarding_link_sent_at": utcnow(),
                                                                     # kept (encrypted) so onboarding managers can re-share it
                                                                     "preboarding_token_enc": encrypt(token)}})
    await email_candidate(ob.get("candidate_email"), "Complete your pre-joining formalities",
                          f"Dear {ob.get('candidate_name')},\nPlease upload your documents and complete your details before "
                          f"joining using this secure link (valid {days} days): /portal/preboarding/{token}")
    await audit("onboarding.preboarding_link", "onboarding", ob_id, actor_id=p.user_id, ip=client_ip(request))
    return {"token": token, "url": f"/portal/preboarding/{token}", "expires_at": expires_at}


async def ob_from_token(token: str) -> dict:
    data = verify_signed(token)
    ob = await db.onboarding_records.find_one({"_id": data.get("ob")}) if data.get("ob") else None
    if not ob or not ob.get("preboarding_nonce") or ob["preboarding_nonce"] != data.get("n"):
        raise Unauthorized("This pre-boarding link is no longer valid", code="link_invalid")
    if ob["status"] == "activated":
        raise Unauthorized("Onboarding is already complete", code="link_invalid")
    return ob


# ---- tasks ------------------------------------------------------------------------------------
@router.post("/onboarding/{ob_id}/tasks", status_code=201)
async def add_task(ob_id: str, body: TaskIn, p: Principal = Depends(require("onboarding.manage"))):
    ob = await _get_ob(ob_id, p)
    task = {"_id": new_id(), "onboarding_id": ob_id, **body.model_dump(mode="json"),
            "due_date": body.due_date.isoformat() if body.due_date else ob.get("doj"),
            "status": "open", "created_at": utcnow(), "created_by": p.user_id}
    await db.onboarding_tasks.insert_one(task)
    await audit("onboarding.task.add", "onboarding_task", task["_id"], actor_id=p.user_id, after=task)
    if task.get("owner_user_id") or task.get("owner_employee_id"):
        await notify("onboarding.task.assigned", user_ids=[task["owner_user_id"]] if task.get("owner_user_id") else [],
                     employee_ids=[task["owner_employee_id"]] if task.get("owner_employee_id") else [],
                     channels=("in_app", "email"), title=f"Onboarding task: {task['name']}",
                     body=f"For {ob.get('candidate_name')} — due {task['due_date']}", dedupe_key=f"obtask-{task['_id']}")
    return out(task)


@router.get("/onboarding/{ob_id}/tasks")
async def list_tasks(ob_id: str, p: Principal = Depends(require("onboarding.manage"))):
    await _get_ob(ob_id, p)
    return outs(await db.onboarding_tasks.find({"onboarding_id": ob_id}).sort("due_date", 1).to_list(None))


@router.patch("/onboarding-tasks/{task_id}", summary="Task owner marks done; onboarding.manage edits anything")
async def patch_task(task_id: str, body: TaskPatch, p: Principal = Depends(get_principal)):
    task = await get_or_404(db.onboarding_tasks, task_id, "Task")
    ob = await get_or_404(db.onboarding_records, task["onboarding_id"], "Onboarding record")
    data = body.model_dump(mode="json", exclude_none=True)
    is_owner = (task.get("owner_user_id") and task["owner_user_id"] == p.user_id) or \
               (task.get("owner_employee_id") and task["owner_employee_id"] == p.employee_id)
    if p.has("onboarding.manage") and p.can_access("onboarding.manage", employee_id=ob.get("hiring_manager_employee_id"),
                                                   department_id=ob.get("department_id"), facility_id=ob.get("facility_id")):
        pass
    elif is_owner:
        if set(data) - {"status", "remarks"} or data.get("status") == "cancelled":
            raise Forbidden("Task owners can only complete their task", code="FORBIDDEN")
    else:
        raise Forbidden("Only the task owner or onboarding managers can update this task", code="FORBIDDEN")
    sets = {**data, "updated_at": utcnow(), "updated_by": p.user_id}
    if data.get("status") == "done":
        sets.update(done_at=utcnow(), done_by=p.user_id)
    await db.onboarding_tasks.update_one({"_id": task_id}, {"$set": sets})
    await audit("onboarding.task.update", "onboarding_task", task_id, actor_id=p.user_id,
                before={k: task.get(k) for k in data}, after=data)
    return out(await db.onboarding_tasks.find_one({"_id": task_id}))


# ---- documents ------------------------------------------------------------------------------
def _doc_out(d: dict) -> dict:
    r = out(d)
    r["download_url"] = file_svc.signed_url(d["file_id"]) if d.get("file_id") else None
    return r


async def add_document(ob: dict, document_type: str, upload: UploadFile, *, via: str, actor_id: str | None) -> dict:
    if ob["status"] == "activated":
        raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
    dtype = document_type.strip().upper()
    known = {d["type"]: d for d in ob.get("required_documents", [])}
    if dtype not in known and dtype != "OTHER":
        raise BusinessRuleError(f"Unknown document type {dtype}", code="VALIDATION_ERROR",
                                details={"allowed": [*sorted(known), "OTHER"]})
    stored = await file_svc.save_upload(upload, owner_type="onboarding_document", owner_id=ob["_id"], uploaded_by=actor_id,
                                        allowed_types=DOC_TYPES)
    prev = await db.onboarding_documents.find_one({"onboarding_id": ob["_id"], "document_type": dtype}, sort=[("version", -1)])
    doc = {"_id": new_id(), "onboarding_id": ob["_id"], "document_type": dtype,
           "label": known.get(dtype, {}).get("label", "Other"), "mandatory": bool(known.get(dtype, {}).get("mandatory")),
           "file_id": stored["_id"], "file_ref": stored["_id"], "filename": stored["filename"],
           "mime_type": stored["content_type"], "size": stored["size"], "sha256": stored["sha256"],
           "version": (prev or {}).get("version", 0) + 1, "status": "uploaded", "uploaded_via": via, "uploaded_by": actor_id,
           "uploaded_at": utcnow(), "verified_by": None, "verified_at": None, "remarks": None, "superseded": False}
    if dtype != "OTHER":
        await db.onboarding_documents.update_many({"onboarding_id": ob["_id"], "document_type": dtype}, {"$set": {"superseded": True}})
    await db.onboarding_documents.insert_one(doc)
    await audit("onboarding.document.upload", "onboarding_document", doc["_id"], actor_id=actor_id,
                after={"onboarding_id": ob["_id"], "type": dtype, "via": via, "version": doc["version"]})
    return doc


@router.post("/onboarding/{ob_id}/documents", status_code=201, summary="HR uploads a joiner document")
async def upload_document(ob_id: str, document_type: str = Form(...), file: UploadFile = File(...),
                          p: Principal = Depends(require("onboarding.manage"))):
    ob = await _get_ob(ob_id, p)
    return _doc_out(await add_document(ob, document_type, file, via="hr", actor_id=p.user_id))


@router.get("/onboarding/{ob_id}/documents")
async def list_documents(ob_id: str, include_history: bool = False, p: Principal = Depends(require("onboarding.manage"))):
    await _get_ob(ob_id, p)
    filt: dict = {"onboarding_id": ob_id}
    if not include_history:
        filt["superseded"] = {"$ne": True}
    return [_doc_out(d) for d in await db.onboarding_documents.find(filt).to_list(None)]


@router.post("/onboarding-documents/{doc_id}/verify", summary="Verify / reject a joiner document (not by the uploader)")
async def verify_document(doc_id: str, body: DocVerifyIn, request: Request, p: Principal = Depends(require("onboarding.manage"))):
    doc = await get_or_404(db.onboarding_documents, doc_id, "Document")
    ob = await _get_ob(doc["onboarding_id"], p)
    if doc.get("uploaded_by") == p.user_id:
        raise Forbidden("You cannot verify a document you uploaded", code="SELF_VERIFICATION_FORBIDDEN")
    if body.decision == "rejected" and not body.remarks:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    if ob["status"] == "activated":
        raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
    await db.onboarding_documents.update_one({"_id": doc_id}, {"$set": {"status": body.decision, "verified_by": p.user_id,
                                                                        "verified_at": utcnow(), "remarks": body.remarks}})
    await audit(f"onboarding.document.{body.decision}", "onboarding_document", doc_id, actor_id=p.user_id,
                after={"remarks": body.remarks}, ip=client_ip(request))
    if body.decision == "rejected":
        await email_candidate(ob.get("candidate_email"), "Document re-upload needed",
                              f"Your {doc['label']} could not be accepted: {body.remarks}. Please upload it again via your pre-boarding link.")
    return _doc_out(await db.onboarding_documents.find_one({"_id": doc_id}))


# ---- credentials ----------------------------------------------------------------------------
def _cred_out(c: dict, _p: Principal | None = None) -> dict:
    r = out(c)
    r["evidence_url"] = file_svc.signed_url(c["evidence_file_id"]) if c.get("evidence_file_id") else None
    return r


async def add_credential(ob: dict, body: CredentialIn, evidence: UploadFile | None, *, via: str, actor_id: str | None) -> dict:
    if ob["status"] == "activated":
        raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
    if body.type not in CREDENTIAL_TYPES:
        raise BusinessRuleError(f"type must be one of {CREDENTIAL_TYPES}", code="VALIDATION_ERROR")
    if body.issue_date and body.expiry_date and body.expiry_date <= body.issue_date:
        raise BusinessRuleError("expiry_date must be after issue_date", code="VALIDATION_ERROR")
    if body.type in LICENCE_TYPES and not body.number:
        raise BusinessRuleError("Registration / licence number is required", code="VALIDATION_ERROR")
    required = {c["type"]: c for c in ob.get("required_credentials", [])}
    evidence_id = None
    if evidence is not None and evidence.filename:
        stored = await file_svc.save_upload(evidence, owner_type="credential_evidence", owner_id=ob["_id"], uploaded_by=actor_id,
                                            allowed_types=DOC_TYPES)
        evidence_id = stored["_id"]
    cred = {"_id": new_id(), "onboarding_id": ob["_id"], **body.model_dump(mode="json"),
            "mandatory": body.mandatory if body.mandatory is not None else body.type in required,
            "clinical": body.type in LICENCE_TYPES and ob.get("clinical", False),
            "primary_source_required": body.primary_source_required if body.primary_source_required is not None
            else body.type in LICENCE_TYPES,
            "primary_source_confirmed": False, "evidence_file_id": evidence_id, "evidence_ref": evidence_id,
            "verification_status": "pending", "status": "pending", "submitted_by": actor_id, "submitted_via": via,
            "verified_by": None, "verified_at": None, "remarks": None, "created_at": utcnow()}
    await db.credential_verifications.insert_one(cred)
    await audit("onboarding.credential.add", "credential_verification", cred["_id"], actor_id=actor_id,
                after={"onboarding_id": ob["_id"], "type": body.type, "via": via})
    return cred


@router.post("/onboarding/{ob_id}/credentials", status_code=201, summary="Record a credential to verify (licence, degree, BLS, background check)")
async def create_credential(ob_id: str, body: CredentialIn,
                            p: Principal = Depends(require("onboarding.manage", "credential.verify", any_of=True))):
    ob = await _get_ob(ob_id, p, "onboarding.manage" if p.has("onboarding.manage") else "credential.verify")
    return _cred_out(await add_credential(ob, body, None, via="hr", actor_id=p.user_id))


@router.get("/onboarding/{ob_id}/credentials")
async def list_credentials(ob_id: str, p: Principal = Depends(require("onboarding.manage", "credential.verify", any_of=True))):
    await _get_ob(ob_id, p, "onboarding.manage" if p.has("onboarding.manage") else "credential.verify")
    return [_cred_out(c) for c in await db.credential_verifications.find({"onboarding_id": ob_id}).to_list(None)]


@router.post("/onboarding/{ob_id}/credentials/verify", summary="Verify / reject a credential (verifier must differ from submitter)")
async def verify_credential(ob_id: str, body: CredentialVerifyIn, request: Request, p: Principal = Depends(require("credential.verify"))):
    ob = await _get_ob(ob_id, p, "credential.verify")
    cred = await get_or_404(db.credential_verifications, body.credential_id, "Credential", {"onboarding_id": ob_id})
    if cred.get("submitted_by") and cred["submitted_by"] == p.user_id:
        raise Forbidden("The submitter cannot verify their own credential", code="SELF_VERIFICATION_FORBIDDEN")
    if ob["status"] == "activated":
        raise BusinessRuleError("Onboarding is already complete", code="INVALID_TRANSITION")
    if body.decision == "rejected" and not body.remarks:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    if body.decision == "verified":
        if cred.get("primary_source_required") and not body.primary_source_confirmed:
            raise BusinessRuleError("Primary-source confirmation from the issuing authority is required",
                                    code="PRIMARY_SOURCE_REQUIRED")
        if cred.get("expiry_date") and cred["expiry_date"] < today_local().isoformat():
            raise BusinessRuleError("The credential has expired and cannot be verified", code="CREDENTIAL_EXPIRED")
    sets = {"verification_status": body.decision, "status": body.decision, "verified_by": p.user_id, "verified_at": utcnow(),
            "remarks": body.remarks, "primary_source_confirmed": body.primary_source_confirmed}
    await db.credential_verifications.update_one({"_id": cred["_id"]}, {"$set": sets})
    await audit(f"onboarding.credential.{body.decision}", "credential_verification", cred["_id"], actor_id=p.user_id,
                after={k: v for k, v in sets.items() if k != "verified_at"}, ip=client_ip(request))
    await publish("onboarding.credential.verified" if body.decision == "verified" else "onboarding.credential.rejected",
                  {"onboarding_id": ob_id, "credential_id": cred["_id"], "type": cred["type"],
                   "expiry_date": cred.get("expiry_date")})
    return _cred_out(await db.credential_verifications.find_one({"_id": cred["_id"]}))


# ---- activation gate --------------------------------------------------------------------------
async def compute_gate(ob: dict) -> dict:
    missing: list[str] = []
    cred_missing: list[str] = []
    det = ob.get("details") or {}
    i, c = det.get("identity") or {}, det.get("contact") or {}
    for f in ("first_name", "dob", "gender"):
        if not i.get(f):
            missing.append(f"form: identity.{f}")
    if not (c.get("personal_phone") or c.get("official_phone")):
        missing.append("form: contact.phone")
    if not (c.get("personal_email") or c.get("official_email")):
        missing.append("form: contact.email (needed for the login)")
    if not c.get("emergency"):
        missing.append("form: contact.emergency")
    for f in ("facility_id", "department_id", "designation_id", "grade_id", "doj", "employment_type"):
        if not ob.get(f):
            missing.append(f"employment: {f}")
    if not ob.get("manager_id") and await db.employees.count_documents({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}) > 0:
        missing.append("employment: manager_id")
    docs = await db.onboarding_documents.find({"onboarding_id": ob["_id"], "superseded": {"$ne": True},
                                               "status": {"$in": ["uploaded", "verified"]}}, {"document_type": 1}).to_list(None)
    have = {d["document_type"] for d in docs}
    for d in ob.get("required_documents", []):
        if d.get("mandatory") and d["type"] not in have:
            missing.append(f"document: {d.get('label') or d['type']}")
    if (ob.get("background_check") or {}).get("status") == "flagged":
        missing.append("background check: flagged — resolve before activation")
    for t in await db.onboarding_tasks.find({"onboarding_id": ob["_id"], "blocks_activation": True,
                                             "status": {"$nin": ["done", "cancelled"]}}).to_list(None):
        missing.append(f"task: {t['name']}")
    creds = await db.credential_verifications.find({"onboarding_id": ob["_id"]}).to_list(None)
    today = today_local().isoformat()
    valid = [x for x in creds if x["verification_status"] == "verified" and not (x.get("expiry_date") and x["expiry_date"] < today)]
    valid_types = {x["type"] for x in valid}
    for rc in ob.get("required_credentials", []):
        if rc.get("mandatory", True) and rc["type"] not in valid_types and not (rc["type"] in LICENCE_TYPES and valid_types & set(LICENCE_TYPES)):
            cred_missing.append(f"credential: {rc.get('name') or rc['type']} (verified)")
    if ob.get("clinical") and not valid_types & set(LICENCE_TYPES):
        msg = "credential: registration / licence (verified) — clinical gate"
        if not any("registration" in m or "licence" in m for m in cred_missing):
            cred_missing.append(msg)
    for x in creds:  # other mandatory credentials captured on the record must be verified too
        if x.get("mandatory") and x not in valid and x["type"] not in valid_types:
            cred_missing.append(f"credential: {x['name']} ({x['verification_status']})")
    cred_missing = list(dict.fromkeys(cred_missing))
    return {"ready": not missing and not cred_missing, "missing": missing, "credentials_missing": cred_missing}


@router.get("/onboarding/{ob_id}/gate", summary="Activation gate state (what is still missing)")
async def gate(ob_id: str, p: Principal = Depends(require("onboarding.manage"))):
    ob = await _get_ob(ob_id, p)
    if ob["status"] == "activated":
        return {"ready": True, "missing": [], "credentials_missing": [], "activated": True, "employee_id": ob.get("employee_id")}
    return await compute_gate(ob)


def _employee_body(ob: dict) -> EmployeeCreate:
    det = ob.get("details") or {}
    identity = {k: v for k, v in (det.get("identity") or {}).items() if k not in ("national_id_enc", "national_id_last4")}
    nid = decrypt((det.get("identity") or {}).get("national_id_enc"))
    if nid:
        identity["national_id"] = nid
    statutory = {k: v for k, v in (det.get("statutory") or {}).items() if k != "pan_enc"}
    pan = decrypt((det.get("statutory") or {}).get("pan_enc"))
    if pan:
        statutory["pan"] = pan
    return EmployeeCreate(identity=identity, contact=det.get("contact") or {},
                          employment={"facility_id": ob["facility_id"], "department_id": ob["department_id"],
                                      "designation_id": ob["designation_id"], "grade_id": ob["grade_id"],
                                      "type": ob["employment_type"], "doj": ob["doj"], "manager_id": ob.get("manager_id")},
                          clinical=det.get("clinical") or {}, statutory=statutory or None)


async def _copy_records(ob: dict, employee_id: str, actor_id: str) -> tuple[list[str], list[dict]]:
    """Copy current documents and verified credentials into Core HR (idempotent per source record)."""
    doc_ids: list[str] = []
    new_creds: list[dict] = []
    for d in await db.onboarding_documents.find({"onboarding_id": ob["_id"], "superseded": {"$ne": True},
                                                 "status": {"$in": ["uploaded", "verified"]}}).to_list(None):
        if await db.employee_documents.find_one({"employee_id": employee_id, "source.onboarding_document_id": d["_id"]}, {"_id": 1}):
            continue
        prev = await db.employee_documents.find_one({"employee_id": employee_id, "document_type": d["document_type"]}, sort=[("version", -1)])
        doc = {"_id": new_id(), "employee_id": employee_id, "document_type": d["document_type"], "document_label": d["label"],
               "file_id": d["file_id"], "filename": d["filename"], "mime_type": d["mime_type"], "size": d["size"],
               "sha256": d["sha256"], "version": (prev or {}).get("version", 0) + 1, "uploaded_by": d.get("uploaded_by"),
               "uploaded_at": d["uploaded_at"], "verification_status": "verified" if d["status"] == "verified" else "pending",
               "verified_by": d.get("verified_by"), "verified_at": d.get("verified_at"), "expiry_date": None,
               "remarks": d.get("remarks"), "superseded": False, "source": {"onboarding_document_id": d["_id"],
                                                                           "onboarding_id": ob["_id"]}}
        await db.employee_documents.insert_one(doc)
        doc_ids.append(doc["_id"])
    for c in await db.credential_verifications.find({"onboarding_id": ob["_id"], "verification_status": "verified"}).to_list(None):
        if await db.employee_credentials.find_one({"employee_id": employee_id, "source.credential_verification_id": c["_id"]}, {"_id": 1}):
            continue
        cred = {"_id": new_id(), "employee_id": employee_id, "type": c["type"], "name": c["name"],
                "issuing_body": c.get("issuing_body"), "number": c.get("number"), "issue_date": c.get("issue_date"),
                "expiry_date": c.get("expiry_date"), "evidence_document_id": None, "evidence_file_id": c.get("evidence_file_id"),
                "mandatory": bool(c.get("mandatory")), "blocking": c["type"] in LICENCE_TYPES and bool(ob.get("clinical")),
                "remarks": c.get("remarks"), "verification_status": "verified", "verified_by": c.get("verified_by"),
                "verified_at": c.get("verified_at"), "primary_source_confirmed": c.get("primary_source_confirmed", False),
                "renews": None, "superseded": False, "submitted_by": c.get("submitted_by") or actor_id,
                "created_at": utcnow(), "source": {"credential_verification_id": c["_id"], "onboarding_id": ob["_id"]}}
        cred["status"] = credential_status(cred)
        await db.employee_credentials.insert_one(cred)
        new_creds.append(cred)
    return doc_ids, new_creds


async def _rollback(employee_id: str | None, doc_ids: list[str], creds: list[dict], *, delete_employee: bool) -> None:
    """Compensate a failed activation (standalone MongoDB has no multi-document transactions)."""
    if doc_ids:
        await db.employee_documents.delete_many({"_id": {"$in": doc_ids}})
    if creds:
        await db.employee_credentials.delete_many({"_id": {"$in": [c["_id"] for c in creds]}})
    if delete_employee and employee_id:
        res = await db.employees.delete_one({"_id": employee_id, "lifecycle_state": "pre_boarding"})
        if res.deleted_count:
            await db.employee_history.delete_many({"employee_id": employee_id})


def _raise_gate(g: dict) -> None:
    if g["ready"]:
        return
    if g["missing"]:
        raise BusinessRuleError("Activation blocked: mandatory items missing", code="ACTIVATION_BLOCKED",
                                details={"missing": g["missing"] + g["credentials_missing"]})
    raise BusinessRuleError("Activation blocked: clinical credentials are not verified", code="CREDENTIAL_NOT_VERIFIED",
                            details={"missing": g["credentials_missing"]})


async def _finalize(ob: dict, emp: dict, p: Principal, ip: str | None, *, rehire: bool, creds: list[dict]) -> dict:
    now = utcnow()
    await db.onboarding_records.update_one({"_id": ob["_id"]}, {"$set": {
        "status": "activated", "employee_id": emp["_id"], "employee_code": emp.get("employee_code"), "activated_at": now,
        "activated_by": p.user_id, "rehire": rehire, "activation_gate": {"ready": True, "missing": [], "credentials_missing": []},
        "preboarding_nonce": None, "updated_at": now}, "$inc": {"version": 1}})
    await db.candidates.update_one({"_id": ob["candidate_id"]}, {"$set": {"employee_id": emp["_id"]}})
    await db.applications.update_one({"_id": ob["application_id"]}, {"$set": {"employee_id": emp["_id"], "activated_at": now}})
    for c in creds:  # Compliance / Core HR contract: credential.verified with employee_id
        await publish("credential.verified", {"employee_id": emp["_id"], "credential_id": c["_id"], "type": c["type"],
                                              "expiry_date": c.get("expiry_date"), "blocking": c.get("blocking", False),
                                              "renews": None})
    await publish("onboarding.completed", {"onboarding_id": ob["_id"], "employee_id": emp["_id"],
                                           "candidate_id": ob["candidate_id"], "requisition_id": ob.get("requisition_id"),
                                           "rehire": rehire})
    await audit("recruitment.activate", "onboarding", ob["_id"], actor_id=p.user_id,
                after={"employee_id": emp["_id"], "employee_code": emp.get("employee_code"), "rehire": rehire}, ip=ip)
    hr = await users_with_role("hr_manager", ob.get("facility_id"))
    await notify("onboarding.activated", user_ids=hr, title=f"Activated: {ob.get('candidate_name')}",
                 body=f"Employee code {emp.get('employee_code')}", data={"employee_id": emp["_id"]},
                 dedupe_key=f"ob-activated-{ob['_id']}")
    return {"onboarding_id": ob["_id"], "employee_id": emp["_id"], "employee_code": emp.get("employee_code"),
            "lifecycle_state": emp.get("lifecycle_state"), "rehire": rehire, "already_activated": False}


async def activate(ob_id: str, p: Principal, ip: str | None, override_duplicate_reason: str | None = None) -> dict:
    ob = await get_or_404(db.onboarding_records, ob_id, "Onboarding record")
    if ob["status"] == "activated":
        return {"onboarding_id": ob_id, "employee_id": ob["employee_id"], "employee_code": ob.get("employee_code"),
                "rehire": ob.get("rehire", False), "already_activated": True}
    locked = await db.onboarding_records.find_one_and_update(
        {"_id": ob_id, "status": {"$ne": "activated"}, "activation_lock": {"$ne": True}},
        {"$set": {"activation_lock": True, "activation_lock_at": utcnow()}}, return_document=True)
    if not locked:
        ob = await db.onboarding_records.find_one({"_id": ob_id})
        if ob and ob["status"] == "activated":
            return {"onboarding_id": ob_id, "employee_id": ob["employee_id"], "employee_code": ob.get("employee_code"),
                    "rehire": ob.get("rehire", False), "already_activated": True}
        raise Conflict("Activation already in progress", code="ACTIVATION_IN_PROGRESS")
    ob = locked
    try:
        g = await compute_gate(ob)
        await db.onboarding_records.update_one({"_id": ob_id}, {"$set": {"activation_gate": g}})
        _raise_gate(g)
        # Already created by an earlier attempt (e.g. crash after Core HR activation): finish idempotently.
        prior = await db.employees.find_one({"source.onboarding_id": ob_id})
        if prior and prior["lifecycle_state"] != "pre_boarding":
            return await _finalize(ob, prior, p, ip, rehire=bool(prior.get("rehire_of") or prior.get("spells")), creds=[])
        try:
            body = _employee_body(ob)
        except ValidationError as exc:
            raise BusinessRuleError("Activation blocked: joiner details are invalid", code="ACTIVATION_BLOCKED",
                                    details={"missing": [f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()]}) from exc
        identity = body.identity.model_dump(mode="json")
        contact = body.contact.model_dump(mode="json")
        employment = body.employment.model_dump(mode="json")
        statutory = body.statutory.model_dump(mode="json") if body.statutory else {}
        clinical = body.clinical.model_dump(mode="json") if body.clinical else {}
        if ob.get("clinical") and not clinical.get("registration_no"):
            lic = await db.credential_verifications.find_one({"onboarding_id": ob_id, "type": {"$in": list(LICENCE_TYPES)},
                                                              "verification_status": "verified"})
            if lic:
                clinical["registration_no"] = lic.get("number")
                clinical.setdefault("council", lic.get("issuing_body"))
        await core.validate_employment(employment)
        core._encrypt_inputs(identity, statutory)
        rehire_target = None
        if prior:  # pre_boarding employee left by an interrupted attempt: reuse it
            emp_id = prior["_id"]
        else:
            try:
                fuzzy = await core.duplicate_check(identity, contact)
            except AppError as exc:
                d = exc.details or {}
                if getattr(exc, "code", None) == "DUPLICATE_IDENTITY" and d.get("rehire_possible"):
                    rehire_target, fuzzy = d["employee_id"], []
                elif getattr(exc, "code", None) == "DUPLICATE_IDENTITY":
                    raise Conflict("This person is already an active employee; internal moves are handled as a Core HR "
                                   "transfer/promotion, not a new identity", code="DUPLICATE_IDENTITY", details=d) from exc
                else:
                    raise
            if not rehire_target and ob.get("prior_employee_id") and any(f["employee_id"] == ob["prior_employee_id"] and
                                                                          f.get("lifecycle_state") == "separated" for f in fuzzy):
                rehire_target = ob["prior_employee_id"]
            strong = [c for c in fuzzy if c["phone_match"]] or fuzzy
            if not rehire_target and strong and not override_duplicate_reason:
                raise Conflict("Possible duplicate employee found (same name + DOB). Provide override_duplicate_reason to continue.",
                               code="POSSIBLE_DUPLICATE", details={"candidates": strong})
            emp_id = None
        login_email = (contact.get("official_email") or contact.get("personal_email") or "").lower()
        owner = rehire_target or emp_id
        has_login = bool(owner and await db.users.find_one({"employee_id": owner}, {"_id": 1}))
        if not has_login and await db.users.find_one({"email": login_email}, {"_id": 1}):
            raise BusinessRuleError(f"Login email {login_email} is already used by another account", code="DUPLICATE_EMAIL")
        if rehire_target:
            return await _rehire(ob, rehire_target, employment, clinical, p, ip)
        return await _create_and_activate(ob, emp_id, identity, contact, employment, clinical, statutory, body, p, ip,
                                          override_duplicate_reason)
    finally:
        await db.onboarding_records.update_one({"_id": ob_id}, {"$unset": {"activation_lock": "", "activation_lock_at": ""}})


async def _create_and_activate(ob, emp_id, identity, contact, employment, clinical, statutory, body, p, ip, override) -> dict:
    created = emp_id is None
    if created:
        from app.core.tenancy import ensure_seat
        await ensure_seat()
        emp_id = new_id()
        emp = {"_id": emp_id, "employee_code": None, "identity": identity, "contact": contact, "employment": employment,
               "clinical": clinical, "statutory": statutory, "custom_fields": body.custom_fields,
               "lifecycle_state": "pre_boarding", "is_active_identity": True, "separation": {}, "rehire_of": None,
               "source": {"onboarding_id": ob["_id"], "candidate_id": ob["candidate_id"], "offer_id": ob.get("offer_id")},
               "version": 1, "created_at": utcnow(), "created_by": p.user_id, "updated_at": utcnow(), "updated_by": p.user_id}
        await db.employees.insert_one(emp)
    else:
        await db.employees.update_one({"_id": emp_id}, {"$set": {"clinical": clinical, "employment": employment,
                                                                 "contact": contact, "updated_at": utcnow()}})
        emp = await db.employees.find_one({"_id": emp_id})
    doc_ids: list[str] = []
    creds: list[dict] = []
    try:
        doc_ids, creds = await _copy_records(ob, emp_id, p.user_id)
        blockers = await core.activation_blockers(emp)
        if blockers:
            raise BusinessRuleError("Activation blocked by Core HR checks", code="ACTIVATION_BLOCKED", details={"missing": blockers})
        if created:
            await core.write_history(emp_id, "created", None, "pre_boarding", employment["doj"], p.user_id,
                                     reason=f"onboarding {ob['_id']}")
        activated = await core.activate(emp_id, p, ip)
    except Exception:
        await _rollback(emp_id, doc_ids, creds, delete_employee=created)
        raise
    await audit("employee.create", "employee", emp_id, actor_id=p.user_id, after={"source": "recruitment", "onboarding_id": ob["_id"]},
                ip=ip, meta={"duplicate_override": override} if override else None)
    await publish("employee.created", {"employee_id": emp_id})
    return await _finalize(ob, activated, p, ip, rehire=False, creds=creds)


async def _rehire(ob: dict, emp_id: str, employment: dict, clinical: dict, p: Principal, ip: str | None) -> dict:
    """Separated former employee: link to the same identity as a new spell (no duplicate)."""
    prior = await core.get_employee(emp_id)
    await core.validate_employment(employment, emp_id)
    before = {"employment": prior.get("employment"), "clinical": prior.get("clinical")}
    new_emp = {**prior.get("employment", {}), **{k: v for k, v in employment.items() if k != "doj"}}
    await db.employees.update_one({"_id": emp_id, "lifecycle_state": "separated"}, {"$set": {
        "employment": new_emp, "clinical": {**(prior.get("clinical") or {}), **clinical},
        "source": {"onboarding_id": ob["_id"], "candidate_id": ob["candidate_id"], "offer_id": ob.get("offer_id")},
        "updated_at": utcnow(), "updated_by": p.user_id}})
    doc_ids, creds = await _copy_records(ob, emp_id, p.user_id)
    try:
        emp = await core.apply_transition(emp_id, "rehire", {"effective_date": employment["doj"],
                                                             "reason": f"Rehire via onboarding {ob['_id']}"}, p.user_id, ip)
    except Exception:
        await _rollback(emp_id, doc_ids, creds, delete_employee=False)
        await db.employees.update_one({"_id": emp_id}, {"$set": {"employment": before["employment"],
                                                                 "clinical": before["clinical"]}})
        raise
    await db.users.update_many({"employee_id": emp_id, "status": {"$ne": "active"}}, {"$set": {"status": "active"}})
    return await _finalize(ob, emp, p, ip, rehire=True, creds=creds)


@router.post("/onboarding/{ob_id}/activate", summary="Activate: create the ONE Core HR employee + login (idempotent)")
async def activate_endpoint(ob_id: str, request: Request, body: ActivateIn | None = None,
                            p: Principal = Depends(require("employee.activate"))):
    ob = await _get_ob(ob_id, p, "employee.activate")
    try:
        res = await activate(ob["_id"], p, client_ip(request), (body or ActivateIn()).override_duplicate_reason)
    except AppError as exc:
        if exc.code in ("ACTIVATION_BLOCKED", "CREDENTIAL_NOT_VERIFIED"):
            await notify("onboarding.activation_blocked", user_ids=[p.user_id], title=f"Activation blocked: {ob.get('candidate_name')}",
                         body="; ".join((exc.details or {}).get("missing", []))[:500], data={"onboarding_id": ob_id})
        raise
    return res
