"""Core HR — employee documents (versioned, verified) and clinical credentials.

`employee_credentials` is shared with Module 12 (Document & Compliance), which layers the
expiry engine and the fitness-to-work gate on top of the same collection.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal
from app.core.errors import BusinessRuleError, Forbidden
from app.core.rbac import Principal
from app.core.utils import new_id, out, parse_date, today_local, utcnow
from app.modules.core_hr import service as svc
from app.modules.core_hr.schemas import CredentialIn, CredentialVerifyIn, DocumentVerifyIn
from app.shared import files as file_svc
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(tags=["Core HR — Documents & Credentials"])

register_indexes("employee_documents", [IndexModel([("employee_id", ASCENDING), ("document_type", ASCENDING), ("version", ASCENDING)]),
                                        IndexModel([("expiry_date", ASCENDING)])])
register_indexes("employee_credentials", [IndexModel([("employee_id", ASCENDING), ("type", ASCENDING)]),
                                          IndexModel([("expiry_date", ASCENDING)]),
                                          IndexModel([("status", ASCENDING)])])


def _check(p: Principal, perm: str, emp: dict, *, allow_self: bool = True) -> None:
    if allow_self and emp["_id"] == p.employee_id:
        return
    p.require(perm)
    p.ensure_access(perm, employee_id=emp["_id"], department_id=emp["employment"].get("department_id"),
                    facility_id=emp["employment"].get("facility_id"))


def _doc_out(d: dict) -> dict:
    r = out(d)
    r["download_url"] = file_svc.signed_url(d["file_id"]) if d.get("file_id") else None
    return r


# ---- documents ----------------------------------------------------------------------
@router.get("/employees/{employee_id}/documents")
async def list_documents(employee_id: str, include_history: bool = False, p: Principal = Depends(get_principal)):
    emp = await svc.get_employee(employee_id)
    _check(p, "employee.view", emp)
    filt: dict = {"employee_id": employee_id, "deleted": {"$ne": True}}
    if not include_history:
        filt["superseded"] = {"$ne": True}
    docs = await db.employee_documents.find(filt).sort([("document_type", 1), ("version", -1)]).to_list(None)
    await audit("document.list", "employee", employee_id, actor_id=p.user_id)
    return [_doc_out(d) for d in docs]


@router.post("/employees/{employee_id}/documents", status_code=201, summary="Upload a document (new version per type)")
async def upload_document(employee_id: str, request: Request, document_type: str = Form(...), expiry_date: str | None = Form(None),
                          remarks: str | None = Form(None), file: UploadFile = File(...), title: str | None = Form(None),
                          issue_date: str | None = Form(None), reference_no: str | None = Form(None),
                          tags: str | None = Form(None, description="comma-separated"),
                          p: Principal = Depends(get_principal)):
    emp = await svc.get_employee(employee_id)
    _check(p, "document.upload", emp)
    dtype = await db.master_values.find_one({"type": "document_type", "code": document_type.upper(), "active": True})
    if not dtype:
        raise BusinessRuleError(f"Unknown document type {document_type}; configure it under /admin/master/document_type",
                                code="VALIDATION_ERROR")
    prev = await db.employee_documents.find_one({"employee_id": employee_id, "document_type": dtype["code"]}, sort=[("version", -1)])
    if not expiry_date and prev and prev.get("expiry_date") and not prev.get("deleted"):
        expiry_date = prev["expiry_date"]  # a new version keeps the current expiry unless a new one is given
    if dtype.get("attributes", {}).get("has_expiry") and not expiry_date:
        raise BusinessRuleError(f"{dtype['label']} requires an expiry date", code="VALIDATION_ERROR")
    for d in (expiry_date, issue_date):
        if d:
            parse_date(d)
    if issue_date and expiry_date and expiry_date <= issue_date:
        raise BusinessRuleError("expiry_date must be after issue_date", code="VALIDATION_ERROR")
    stored = await file_svc.save_upload(file, owner_type="employee_document", owner_id=employee_id, uploaded_by=p.user_id)
    doc = {"_id": new_id(), "employee_id": employee_id, "document_type": dtype["code"], "document_label": dtype["label"],
           "file_id": stored["_id"], "filename": stored["filename"], "mime_type": stored["content_type"], "size": stored["size"],
           "sha256": stored["sha256"], "version": (prev or {}).get("version", 0) + 1, "uploaded_by": p.user_id,
           "uploaded_at": utcnow(), "verification_status": "pending", "verified_by": None, "verified_at": None,
           "expiry_date": expiry_date, "remarks": remarks, "superseded": False,
           "title": title or (prev or {}).get("title"), "issue_date": issue_date or None,
           "reference_no": reference_no or (prev or {}).get("reference_no"),
           "tags": [t.strip() for t in (tags or "").split(",") if t.strip()] or (prev or {}).get("tags") or []}
    await db.employee_documents.insert_one(doc)
    await audit("document.upload", "employee_document", doc["_id"], actor_id=p.user_id,
                after={"employee_id": employee_id, "type": dtype["code"], "version": doc["version"]}, ip=client_ip(request))
    return _doc_out(doc)


@router.post("/documents/{document_id}/verify")
async def verify_document(document_id: str, body: DocumentVerifyIn, request: Request, p: Principal = Depends(get_principal)):
    doc = await get_or_404(db.employee_documents, document_id, "Document")
    emp = await svc.get_employee(doc["employee_id"])
    _check(p, "document.verify", emp, allow_self=False)
    if doc["uploaded_by"] == p.user_id:
        raise Forbidden("You cannot verify a document you uploaded", code="SELF_VERIFICATION_FORBIDDEN")
    if body.decision != "verified" and not body.remarks:
        raise BusinessRuleError("A reason is required", code="REASON_REQUIRED")
    await db.employee_documents.update_one({"_id": document_id}, {"$set": {
        "verification_status": body.decision, "verified_by": p.user_id, "verified_at": utcnow(), "remarks": body.remarks}})
    if body.decision == "verified":  # latest verified version becomes the active one
        await db.employee_documents.update_many({"employee_id": doc["employee_id"], "document_type": doc["document_type"],
                                                 "_id": {"$ne": document_id}}, {"$set": {"superseded": True}})
        await publish("document.verified", {"employee_id": doc["employee_id"], "document_id": document_id, "type": doc["document_type"]})
    await audit(f"document.{body.decision}", "employee_document", document_id, actor_id=p.user_id,
                after={"remarks": body.remarks}, ip=client_ip(request))
    return _doc_out(await db.employee_documents.find_one({"_id": document_id}))


@router.delete("/documents/{document_id}", status_code=204, summary="Soft-delete (history retained)")
async def delete_document(document_id: str, request: Request, p: Principal = Depends(get_principal)):
    doc = await get_or_404(db.employee_documents, document_id, "Document")
    emp = await svc.get_employee(doc["employee_id"])
    _check(p, "document.verify", emp, allow_self=False)
    await db.employee_documents.update_one({"_id": document_id}, {"$set": {"deleted": True, "deleted_by": p.user_id, "deleted_at": utcnow()}})
    await audit("document.delete", "employee_document", document_id, actor_id=p.user_id, ip=client_ip(request))


@router.get("/documents/{document_id}/link", summary="Short-lived signed download URL (access-checked, audited)")
async def document_link(document_id: str, request: Request, p: Principal = Depends(get_principal)):
    doc = await get_or_404(db.employee_documents, document_id, "Document")
    _check(p, "employee.view", await svc.get_employee(doc["employee_id"]))
    await audit("document.download", "employee_document", document_id, actor_id=p.user_id, ip=client_ip(request))
    return {"url": file_svc.signed_url(doc["file_id"]), "expires_in": 300}


# ---- credentials -------------------------------------------------------------------------
def credential_status(c: dict, lead_days: int = 90) -> str:
    """Module 12 enum: captured | active | expiring | expired | restricted | rejected."""
    if c.get("verification_status") == "rejected":
        return "rejected"
    exp = c.get("expiry_date")
    today = today_local().isoformat()
    if exp and exp < today:
        return "restricted" if c.get("blocking") else "expired"
    if c.get("verification_status") != "verified":
        return "captured"
    if exp:
        import datetime as dt
        if dt.date.fromisoformat(exp) - today_local() <= dt.timedelta(days=lead_days):
            return "expiring"
    return "active"


@router.get("/employees/{employee_id}/credentials")
async def list_credentials(employee_id: str, include_history: bool = False, p: Principal = Depends(get_principal)):
    emp = await svc.get_employee(employee_id)
    _check(p, "employee.view", emp)
    filt: dict = {"employee_id": employee_id}
    if not include_history:
        filt["superseded"] = {"$ne": True}
    creds = await db.employee_credentials.find(filt).sort("expiry_date", 1).to_list(None)
    return [{**out(c), "status": credential_status(c)} for c in creds]


@router.post("/employees/{employee_id}/credentials", status_code=201, summary="Add a credential or a renewal (pending verification)")
async def add_credential(employee_id: str, body: CredentialIn, request: Request, renews: str | None = None,
                         p: Principal = Depends(get_principal)):
    emp = await svc.get_employee(employee_id)
    _check(p, "credential.manage", emp)
    if body.evidence_document_id:
        await get_or_404(db.employee_documents, body.evidence_document_id, "Evidence document", {"employee_id": employee_id})
    return out(await create_credential(employee_id, body.model_dump(mode="json"), p, renews=renews, ip=client_ip(request)))


async def create_credential(employee_id: str, data: dict, p: Principal, *, renews: str | None = None,
                            ip: str | None = None) -> dict:
    """Insert a credential (or a renewal of `renews`) pending verification. Access must be checked by the caller."""
    if data.get("issue_date") and data.get("expiry_date") and str(data["expiry_date"]) <= str(data["issue_date"]):
        raise BusinessRuleError("expiry_date must be after issue_date", code="VALIDATION_ERROR")
    if renews:
        prev = await get_or_404(db.employee_credentials, renews, "Credential", {"employee_id": employee_id})
        if data.get("mandatory") is None:
            data["mandatory"] = prev.get("mandatory")
        data["blocking"] = data.get("blocking") or prev.get("blocking", False)
    cred = {"_id": new_id(), "employee_id": employee_id, **data, "verification_status": "pending", "verified_by": None,
            "verified_at": None, "renews": renews, "superseded": False, "submitted_by": p.user_id, "created_at": utcnow()}
    cred["status"] = credential_status(cred)
    await db.employee_credentials.insert_one(cred)
    await audit("credential.renewal" if renews else "credential.add", "employee_credential", cred["_id"],
                actor_id=p.user_id, after=cred, ip=ip)
    return cred


@router.post("/credentials/{credential_id}/verify")
async def verify_credential(credential_id: str, body: CredentialVerifyIn, request: Request, p: Principal = Depends(get_principal)):
    cred = await get_or_404(db.employee_credentials, credential_id, "Credential")
    emp = await svc.get_employee(cred["employee_id"])
    if not (p.has("credential.manage") and p.scope_of("credential.manage") != "self") and not p.has("compliance.credential.verify"):
        raise Forbidden("Missing permission to verify credentials", code="FORBIDDEN")
    if cred.get("submitted_by") == p.user_id or emp["_id"] == p.employee_id:
        raise Forbidden("The submitter cannot verify their own credential", code="SELF_VERIFICATION_FORBIDDEN")
    if body.decision == "rejected" and not body.remarks:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    if body.decision == "verified" and cred.get("primary_source_required") and not body.primary_source_confirmed:
        raise BusinessRuleError("Primary-source confirmation from the issuing authority is required",
                                code="PRIMARY_SOURCE_REQUIRED")
    sets = {"verification_status": body.decision, "verified_by": p.user_id, "verified_at": utcnow(), "remarks": body.remarks,
            "primary_source_confirmed": body.primary_source_confirmed}
    await db.employee_credentials.update_one({"_id": credential_id}, {"$set": sets})
    cred.update(sets)
    await db.employee_credentials.update_one({"_id": credential_id}, {"$set": {"status": credential_status(cred)}})
    if body.decision == "verified":
        if cred.get("renews"):
            await db.employee_credentials.update_one({"_id": cred["renews"]}, {"$set": {"superseded": True}})
        await publish("credential.verified", {"employee_id": cred["employee_id"], "credential_id": credential_id,
                                              "type": cred["type"], "expiry_date": cred.get("expiry_date"),
                                              "blocking": cred.get("blocking", False), "renews": cred.get("renews")})
    await audit(f"credential.{body.decision}", "employee_credential", credential_id, actor_id=p.user_id, after=sets, ip=client_ip(request))
    return {**out(await db.employee_credentials.find_one({"_id": credential_id}))}
