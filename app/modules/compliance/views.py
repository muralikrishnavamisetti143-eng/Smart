"""Module 12 — reference catalogues, employee document library, per-employee compliance views, verification queue,
credential capture / resubmission / renewal (with evidence upload) and fitness-override revocation."""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import parse_date, today_local, utcnow
from app.modules.compliance import catalog, engine
from app.modules.compliance import present as pr
from app.modules.compliance.router import ensure_employee_access
from app.modules.core_hr.documents import create_credential, credential_status
from app.modules.core_hr.service import get_employee
from app.shared import files as file_svc
from app.shared import fitness
from app.shared.audit import audit

router = APIRouter(prefix="/compliance", tags=["Compliance — Library, Wallet & Verification"])


# ---- reference catalogues --------------------------------------------------------------------------------
@router.get("/document-types", summary="Employee document types (Core HR master) with compliance attributes")
async def document_types(_: Principal = Depends(get_principal)):
    return await catalog.document_types()


@router.get("/credential-types", summary="Credential catalogue (key -> stored type + name)")
async def credential_types(_: Principal = Depends(get_principal)):
    return [{k: t.get(k) for k in ("key", "label", "type", "name", "primary_source_required", "default_authority_id")}
            for t in await catalog.credential_types()]


@router.get("/authorities", summary="Issuing authorities")
async def authorities(_: Principal = Depends(get_principal)):
    return await catalog.authorities()


# ---- scope helpers -----------------------------------------------------------------------------------------
async def _scoped_ids(p: Principal, perms: tuple[str, ...]) -> list[str] | None:
    """Employee ids visible through the widest of `perms` (None = unrestricted). 403 when none is held (non-self)."""
    held = [x for x in perms if p.has(x) and (p.scope_of(x) != "self" or p.is_super)]
    if not held:
        raise Forbidden(f"Missing permission: one of {list(perms)}", code="FORBIDDEN")
    ids: set[str] = set()
    for perm in held:
        if p.scope_of(perm) == "all" or p.is_super:
            return None
        ids |= set(await db.employees.distinct("_id", p.filter(perm, emp="_id", dept="employment.department_id",
                                                               fac="employment.facility_id")))
    return sorted(ids)


def _view_employee(p: Principal, emp: dict, perms: tuple[str, ...]) -> None:
    if p.employee_id and emp["_id"] == p.employee_id:
        return
    e = emp.get("employment", {})
    for perm in perms:
        if p.has(perm) and p.can_access(perm, employee_id=emp["_id"], department_id=e.get("department_id"),
                                        facility_id=e.get("facility_id")):
            return
    raise Forbidden("You do not have access to this record", code="FORBIDDEN")


# ---- employee document library ---------------------------------------------------------------------------
LIB_PERMS = ("document.verify", "compliance.document.manage", "compliance.view")


@router.get("/employee-documents", summary="Employee document library (latest version per type, scoped)")
async def library(q: str | None = None, type: str | None = None, status: str | None = None,
                  expiry: str | None = Query(None, description="30 | 60 | 90 | expired"), department: str | None = None,
                  employee_id: str | None = None, params: PageParams = Depends(page_params),
                  p: Principal = Depends(get_principal)):
    allowed = await _scoped_ids(p, LIB_PERMS)
    today = today_local().isoformat()
    filt: dict = {"deleted": {"$ne": True}, "superseded": {"$ne": True}, "purged": {"$ne": True}}
    ids = set(allowed) if allowed is not None else None
    if employee_id:
        ids = {employee_id} & ids if ids is not None else {employee_id}
    if department:
        dep_ids = set(await db.employees.distinct("_id", {"employment.department_id": department}))
        ids = dep_ids if ids is None else ids & dep_ids
    if ids is not None:
        filt["employee_id"] = {"$in": sorted(ids)}
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        name_ids = await db.employees.distinct("_id", {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx},
                                                               {"employee_code": rx}]})
        filt["$or"] = [{"title": rx}, {"document_label": rx}, {"filename": rx}, {"reference_no": rx},
                       {"employee_id": {"$in": name_ids}}]
    if type:
        filt["document_type"] = type.upper()
    if status == "pending_verification":
        filt["verification_status"] = "pending"
    elif status == "rejected":
        filt["verification_status"] = {"$in": ["rejected", "reupload_required"]}
    elif status == "verified":
        filt["verification_status"] = "verified"
        filt["$and"] = [{"$or": [{"expiry_date": None}, {"expiry_date": {"$gte": today}}]}]
    elif status == "expired":
        filt["verification_status"] = "verified"
        filt["expiry_date"] = {"$lt": today}
    elif status == "active":
        filt["_id"] = "__none__"  # issued/signed policy documents live in /compliance/documents
    if expiry == "expired":
        filt["expiry_date"] = {"$ne": None, "$lt": today}
    elif expiry and expiry.isdigit():
        filt["expiry_date"] = {"$gte": today, "$lte": (today_local() + dt.timedelta(days=int(expiry))).isoformat()}
    total = await db.employee_documents.count_documents(filt)
    rows = await db.employee_documents.find(filt).sort(params.sort_spec("-uploaded_at")).skip(params.skip) \
        .limit(params.page_size).to_list(None)
    return {"items": await pr.present_documents(rows, p), "total": total, "page": params.page, "page_size": params.page_size}


@router.get("/employee-documents/{document_id}", summary="Document detail with version history and audit trail")
async def library_detail(document_id: str, request: Request, p: Principal = Depends(get_principal)):
    d = await db.employee_documents.find_one({"_id": document_id, "deleted": {"$ne": True}})
    if not d:
        raise NotFound("Document not found", code="NOT_FOUND")
    emp = await get_employee(d["employee_id"])
    _view_employee(p, emp, ("employee.view", *LIB_PERMS))
    view = (await pr.present_documents([d], p, with_versions=True))[0]
    await audit("document.view", "employee_document", document_id, actor_id=p.user_id, ip=client_ip(request),
                meta={"locked": view["locked"]})
    return view


# ---- per-employee compliance views (Core HR profile tabs, self-service) -----------------------------------------
async def _status(employee_id: str) -> dict | None:
    return await db.compliance_status.find_one({"employee_id": employee_id}) or await engine.evaluate_employee(employee_id)


@router.get("/employees/{employee_id}/documents", summary="Employee documents + required-documents checklist")
async def employee_documents(employee_id: str, p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id)
    _view_employee(p, emp, ("employee.view", *LIB_PERMS))
    rows = await db.employee_documents.find({"employee_id": employee_id, "deleted": {"$ne": True},
                                             "superseded": {"$ne": True}}).sort("uploaded_at", -1).to_list(None)
    items = await pr.present_documents(rows, p)
    cl = pr.checklist(await _status(employee_id), ("document_type",))
    met = sum(1 for i in cl if i["state"] in ("compliant", "expiring"))
    is_self = bool(p.employee_id and p.employee_id == employee_id)
    e = emp.get("employment", {})
    can_upload = (is_self and p.has("document.upload")) or (
        p.has("document.upload") and p.scope_of("document.upload") != "self"
        and p.can_access("document.upload", employee_id=employee_id, department_id=e.get("department_id"),
                         facility_id=e.get("facility_id")))
    return {"items": items, "checklist": cl, "completeness_pct": round(100 * met / len(cl)) if cl else None,
            "can_upload": bool(can_upload)}


@router.get("/employees/{employee_id}/credentials", summary="Credential wallet + role requirements + fitness block")
async def employee_credentials(employee_id: str, p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id)
    _view_employee(p, emp, ("employee.view", "compliance.view", "credential.manage"))
    rows = await db.employee_credentials.find({"employee_id": employee_id, "superseded": {"$ne": True}, "purged": {"$ne": True},
                                               "$or": [{"renews": None}, {"renews": {"$exists": False}},
                                                       {"verification_status": {"$ne": "pending"}}]}
                                              ).sort("expiry_date", 1).to_list(None)
    items = await pr.present_credentials(rows, p, with_history=True)
    st = await _status(employee_id)
    grace = {}
    for it in (st or {}).get("items", []):
        if it.get("item_id"):
            req = await db.compliance_requirements.find_one({"_id": it["requirement_id"]}, {"grace_days": 1})
            grace[it["item_id"]] = int((req or {}).get("grace_days") or 0)
    for i in items:
        i["grace_days"] = grace.get(i["id"], 0)
    block = await db.fitness_blocks.find_one({"employee_id": employee_id, "status": "active"}, sort=[("raised_at", -1)])
    if not block:
        cand = await db.fitness_blocks.find({"employee_id": employee_id, "cleared_by_method": "override"}
                                            ).sort("cleared_at", -1).to_list(5)
        block = next((b for b in cand if pr.override_in_force(b)), None)
    ctx = await pr.Ctx(p).load(employee_ids=[employee_id], user_ids=[(block or {}).get("override_by")])
    is_self = bool(p.employee_id and p.employee_id == employee_id)
    return {"employee": ctx.emp(employee_id), "items": items,
            "requirements": pr.checklist(st, ("credential_type", "training")),
            "fitness_block": pr.block_view(block, ctx) if block else None,
            "can_add": bool(is_self and p.has("credential.manage")) or ctx.can_on("credential.manage", employee_id)}


# ---- verification queue -------------------------------------------------------------------------------------
@router.get("/verification-queue", summary="Credentials and documents awaiting verification (scoped)")
async def verification_queue(p: Principal = Depends(get_principal)):
    can_c = p.has("compliance.credential.verify") or (
        p.has("credential.manage") and (p.scope_of("credential.manage") != "self" or p.is_super))
    can_d = p.has("document.verify") and (p.scope_of("document.verify") != "self" or p.is_super)
    if not (can_c or can_d):
        raise Forbidden("Missing permission to verify credentials or documents", code="FORBIDDEN")
    cred_ids = await _scoped_ids(p, ("compliance.credential.verify", "credential.manage")) if can_c else []
    doc_ids = await _scoped_ids(p, ("document.verify",)) if can_d else []
    cfilt: dict = {"verification_status": "pending", "superseded": {"$ne": True}, "purged": {"$ne": True}}
    if cred_ids is not None:
        cfilt["employee_id"] = {"$in": cred_ids}
    pending = await db.employee_credentials.find(cfilt).sort("created_at", 1).to_list(500)
    originals = {c["renews"] for c in pending if c.get("renews")}
    orig_rows = await db.employee_credentials.find({"_id": {"$in": list(originals)}}).to_list(None) if originals else []
    rows = orig_rows + [c for c in pending if not c.get("renews") or c["renews"] not in {o["_id"] for o in orig_rows}]
    creds = await pr.present_credentials(rows, p)
    dfilt: dict = {"verification_status": "pending", "deleted": {"$ne": True}, "superseded": {"$ne": True}}
    if doc_ids is not None:
        dfilt["employee_id"] = {"$in": doc_ids}
    docs = await pr.present_documents(await db.employee_documents.find(dfilt).sort("uploaded_at", 1).to_list(500), p)
    return {"credentials": creds, "documents": docs}


# ---- credential capture / resubmit / renew (multipart: optional evidence file) ------------------------------
async def _cred_access(p: Principal, emp: dict) -> None:
    if p.employee_id and emp["_id"] == p.employee_id and p.has("credential.manage"):
        return
    e = emp.get("employment", {})
    if not (p.has("credential.manage") and (p.scope_of("credential.manage") != "self" or p.is_super)
            and p.can_access("credential.manage", employee_id=emp["_id"], department_id=e.get("department_id"),
                             facility_id=e.get("facility_id"))):
        raise Forbidden("Missing permission: credential.manage", code="FORBIDDEN")


async def _resolve_type(cred_type: str) -> dict:
    t = catalog.find_type(cred_type, await catalog.credential_types())
    if not t:
        raise BusinessRuleError(f"Unknown credential type '{cred_type}'", code="VALIDATION_ERROR")
    return t


async def _rule_flags(emp: dict, ctype: str, name: str | None) -> tuple[bool, bool, bool]:
    """(mandatory, blocking, primary_source_required) from the requirement rules that apply to the employee."""
    mandatory = blocking = psr = False
    for r in await engine.applicable_requirements(emp):
        if r["kind"] == "document_type":
            continue
        rtype = r.get("credential_type") or ("training" if r["kind"] == "training" else None)
        rname = r.get("credential_name") or (r.get("training_code") if r["kind"] == "training" else None)
        if (not rtype or rtype == ctype) and engine._name_match(rname, name):
            mandatory |= bool(r.get("mandatory", True))
            blocking |= bool(r.get("blocking"))
            psr |= bool(r.get("primary_source_required"))
    return mandatory, blocking, psr


def _check_dates(issue_date: str | None, expiry_date: str | None) -> None:
    for d in (issue_date, expiry_date):
        if d:
            try:
                parse_date(d)
            except (TypeError, ValueError):
                raise BusinessRuleError(f"Invalid date {d}", code="VALIDATION_ERROR") from None
    if issue_date and issue_date > today_local().isoformat():
        raise BusinessRuleError("Issue date cannot be in the future", code="VALIDATION_ERROR",
                                details={"field_errors": {"issue_date": "Issue date cannot be in the future"}})
    if issue_date and expiry_date and expiry_date <= issue_date:
        raise BusinessRuleError("expiry_date must be after issue_date", code="VALIDATION_ERROR",
                                details={"field_errors": {"expiry_date": "Expiry must be after the issue date"}})


async def _evidence(file: UploadFile | None, cred_owner: str, p: Principal) -> dict:
    if file is None or not getattr(file, "filename", None):
        return {}
    stored = await file_svc.save_upload(file, owner_type="employee_credential", owner_id=cred_owner, uploaded_by=p.user_id)
    return {"evidence_file_id": stored["_id"], "evidence_file_name": stored["filename"]}


async def _authority_name(authority_id: str | None) -> str | None:
    if not authority_id:
        return None
    a = next((x for x in await catalog.authorities() if x["id"] == authority_id), None)
    return a["name"] if a else authority_id


async def _one_view(cred_id: str, p: Principal) -> dict:
    c = await db.employee_credentials.find_one({"_id": cred_id})
    if c.get("renews") and c.get("verification_status") == "pending":
        orig = await db.employee_credentials.find_one({"_id": c["renews"]})
        if orig:
            c = orig
    return (await pr.present_credentials([c], p, with_history=True))[0]


@router.post("/credentials", status_code=201, summary="Capture a credential (catalogue type, optional evidence file)")
async def capture_credential(request: Request, employee_id: str = Form(...), cred_type: str = Form(...),
                             number: str = Form(..., min_length=3), issue_date: str | None = Form(None),
                             expiry_date: str | None = Form(None), authority_id: str | None = Form(None),
                             file: UploadFile | None = File(None), p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id)
    await _cred_access(p, emp)
    t = await _resolve_type(cred_type)
    _check_dates(issue_date, expiry_date)
    name = t.get("name") or t["label"]
    mandatory, blocking, psr = await _rule_flags(emp, t["type"], name)
    data = {"type": t["type"], "name": name, "issuing_body": await _authority_name(authority_id), "number": number.strip(),
            "issue_date": issue_date or None, "expiry_date": expiry_date or None, "mandatory": mandatory,
            "blocking": blocking, "primary_source_required": psr or bool(t.get("primary_source_required")), "remarks": None}
    data.update(await _evidence(file, employee_id, p))
    cred = await create_credential(employee_id, data, p, ip=client_ip(request))
    return await _one_view(cred["_id"], p)


@router.put("/credentials/{credential_id}", summary="Edit / resubmit a pending or rejected credential (back to pending)")
async def resubmit_credential(credential_id: str, request: Request, number: str | None = Form(None),
                              issue_date: str | None = Form(None), expiry_date: str | None = Form(None),
                              authority_id: str | None = Form(None), file: UploadFile | None = File(None),
                              p: Principal = Depends(get_principal)):
    cred = await get_or_404(db.employee_credentials, credential_id, "Credential")
    emp = await get_employee(cred["employee_id"])
    await _cred_access(p, emp)
    if cred.get("verification_status") == "verified":
        raise Conflict("A verified credential cannot be edited; submit a renewal instead", code="INVALID_STATE")
    if cred.get("superseded"):
        raise Conflict("Credential is superseded", code="INVALID_STATE")
    issue = issue_date or cred.get("issue_date")
    expiry = expiry_date or cred.get("expiry_date")
    _check_dates(issue, expiry)
    sets: dict = {"issue_date": issue, "expiry_date": expiry, "verification_status": "pending", "verified_by": None,
                  "verified_at": None, "remarks": None, "submitted_by": p.user_id, "resubmitted_at": utcnow()}
    if number:
        sets["number"] = number.strip()
    if authority_id:
        sets["issuing_body"] = await _authority_name(authority_id)
    sets.update(await _evidence(file, cred["employee_id"], p))
    sets["status"] = credential_status({**cred, **sets})
    await db.employee_credentials.update_one({"_id": credential_id}, {"$set": sets})
    await audit("credential.resubmit", "employee_credential", credential_id, actor_id=p.user_id,
                before={k: cred.get(k) for k in sets}, after=sets, ip=client_ip(request))
    await engine.evaluate_employee(cred["employee_id"], actor_id=p.user_id)
    return await _one_view(credential_id, p)


@router.post("/credentials/{credential_id}/renew", status_code=201,
             summary="Submit a renewal; the current validity stays in force until the renewal is verified")
async def renew_credential(credential_id: str, request: Request, issue_date: str = Form(...), expiry_date: str = Form(...),
                           number: str | None = Form(None), file: UploadFile | None = File(None),
                           p: Principal = Depends(get_principal)):
    cred = await get_or_404(db.employee_credentials, credential_id, "Credential")
    emp = await get_employee(cred["employee_id"])
    await _cred_access(p, emp)
    if cred.get("verification_status") == "rejected" or cred.get("superseded"):
        raise Conflict("Only a current credential can be renewed", code="INVALID_STATE")
    if await db.employee_credentials.find_one({"renews": credential_id, "verification_status": "pending",
                                               "superseded": {"$ne": True}}):
        raise Conflict("A renewal is already awaiting verification", code="RENEWAL_PENDING")
    _check_dates(issue_date, expiry_date)
    if cred.get("expiry_date") and expiry_date <= cred["expiry_date"]:
        raise BusinessRuleError("The renewal must extend the current expiry", code="VALIDATION_ERROR",
                                details={"field_errors": {"expiry_date": "Must be later than the current expiry"}})
    data = {k: cred.get(k) for k in ("type", "name", "issuing_body", "mandatory", "blocking", "primary_source_required")}
    data.update({"number": (number or cred.get("number") or "").strip(), "issue_date": issue_date, "expiry_date": expiry_date,
                 "remarks": None})
    data.update(await _evidence(file, cred["employee_id"], p))
    await create_credential(cred["employee_id"], data, p, renews=credential_id, ip=client_ip(request))
    await engine.evaluate_employee(cred["employee_id"], actor_id=p.user_id)
    return await _one_view(credential_id, p)


# ---- fitness: revoke an override ------------------------------------------------------------------------------
class RevokeIn(BaseModel):
    reason: str | None = Field(None, max_length=500)


@router.post("/fitness-blocks/{block_id}/revoke-override", summary="Revoke a time-boxed override; the gate re-applies now")
async def revoke_override(block_id: str, request: Request, body: RevokeIn | None = None, p: Principal = Depends(get_principal)):
    block = await get_or_404(db.fitness_blocks, block_id, "Fitness block")
    emp = await get_employee(block["employee_id"])
    ensure_employee_access(p, "compliance.fitness.override", emp, allow_self=False)
    if not pr.override_in_force(block):
        raise Conflict("No override is in force on this block", code="INVALID_STATE")
    yesterday = (today_local() - dt.timedelta(days=1)).isoformat()
    res = await db.fitness_blocks.update_one(
        {"_id": block_id, "override_revoked_at": {"$exists": False}},
        {"$set": {"override_revoked_at": utcnow(), "override_revoked_by": p.user_id,
                  "override_revoke_reason": (body.reason if body else None),
                  "override_valid_until_original": block.get("override_valid_until"), "override_valid_until": yesterday}})
    if res.modified_count == 0:
        raise Conflict("Override already revoked", code="INVALID_STATE")
    await audit("fitness_block.override_revoke", "fitness_block", block_id, actor_id=p.user_id,
                before={"override_valid_until": block.get("override_valid_until")}, after={"override_valid_until": yesterday},
                ip=client_ip(request))
    await engine.evaluate_employee(emp["_id"], actor_id=p.user_id)  # re-raises the block if still non-compliant
    active = await fitness.active_block(emp["_id"])
    target = active if active and active.get("_id") else await db.fitness_blocks.find_one({"_id": block_id})
    return (await pr.present_blocks([target], p))[0]
