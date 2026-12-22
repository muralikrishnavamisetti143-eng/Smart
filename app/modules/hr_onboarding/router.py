"""HR Management > On Boarding.

HR creates an onboarding request for a new joiner (name + email + optional job details). The joiner gets a
secure link (`/join/<token>?company=<code>`, valid 14 days) to a public form: personal details, address,
emergency contact, bank account and statutory numbers. Sensitive numbers (PAN, Aadhaar, bank account) are
encrypted at rest and only ever returned masked. Once the joiner submits, HR approves: that creates the Core HR
employee (pre_boarding) through the same code path as `POST /employees` and files the bank details as a
change request awaiting independent verification (payroll bank-details flow).

Public routes live under `/public/onboarding/{token}`. The signed token carries the company id, so the
right company database is used even when the visitor sends no company header.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
import re
import time
from contextlib import nullcontext

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, EmailStr, Field, ValidationError, model_validator
from pymongo import DESCENDING, IndexModel

from app.core import ratelimit
from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import AppError, BusinessRuleError, Conflict, NotFound
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.security import decrypt, encrypt, mask, peek_signed, random_token, sign_payload
from app.core.tenancy import company_by_id, ensure_usable, refresh_current
from app.core.tenant_context import current_company_id, use_company
from app.core.utils import new_id, utcnow
from app.modules.core_hr.schemas import EmployeeCreate
from app.shared.audit import audit
from app.shared.notifications import notify, send_email

log = logging.getLogger("hrms.hr_onboarding")

router = APIRouter(prefix="/onboarding-requests", tags=["HR — Onboarding requests"])
public_router = APIRouter(prefix="/public/onboarding", tags=["HR — Joiner onboarding form (public)"])

MANAGE = "employee.create"          # same permission as POST /employees
LINK_DAYS = 14
STATUSES = ("pending", "submitted", "approved", "rejected", "cancelled")
OPEN = ("pending", "submitted")
PAN_RE = re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$")
IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
PHONE = r"^\+?[0-9 \-]{7,20}$"

register_indexes("onboarding_requests", [IndexModel([("status", 1), ("created_at", DESCENDING)]), IndexModel([("email", 1)])])


class Gone(AppError):
    status_code = 410
    code = "LINK_GONE"


# ---- schemas ----------------------------------------------------------------------------------------------
class _Blank(BaseModel):
    """Empty strings from form inputs mean "not given"."""

    @model_validator(mode="before")
    @classmethod
    def _blank(cls, v):
        if isinstance(v, dict):
            return {k: (None if isinstance(x, str) and not x.strip() else x) for k, x in v.items()}
        return v


class RequestIn(_Blank):
    first_name: str = Field(..., min_length=1, max_length=100)
    last_name: str | None = Field(None, max_length=100)
    email: EmailStr
    dob: dt.date | None = None
    gender: str | None = Field(None, pattern="^(male|female|other|undisclosed)$")
    job_title: str | None = Field(None, max_length=120)
    designation_id: str | None = None
    facility_id: str | None = None
    department_id: str | None = None
    doj: dt.date | None = None
    message: str | None = Field(None, max_length=2000)


class RejectIn(BaseModel):
    reason: str = Field(..., min_length=3, max_length=1000)


class ApproveIn(_Blank):
    facility_id: str | None = None
    department_id: str | None = None
    designation_id: str | None = None
    grade_id: str | None = None
    type: str | None = None
    doj: dt.date | None = None
    manager_id: str | None = None
    override_duplicate_reason: str | None = Field(None, max_length=500)


class PubIdentity(_Blank):
    first_name: str | None = Field(None, max_length=100)
    middle_name: str | None = Field(None, max_length=100)
    last_name: str | None = Field(None, max_length=100)
    dob: dt.date | None = None
    gender: str | None = Field(None, pattern="^(male|female|other|undisclosed)$")
    marital_status: str | None = Field(None, pattern="^(married|unmarried|divorced|widowed)$")
    father_name: str | None = Field(None, max_length=120)
    mother_name: str | None = Field(None, max_length=120)
    blood_group: str | None = Field(None, max_length=10)


class PubAddress(_Blank):
    line1: str | None = Field(None, max_length=200)
    line2: str | None = Field(None, max_length=200)
    city: str | None = Field(None, max_length=100)
    state: str | None = Field(None, max_length=100)
    postal_code: str | None = Field(None, max_length=12)


class PubContact(_Blank):
    personal_phone: str | None = Field(None, pattern=PHONE)
    personal_email: EmailStr | None = None
    address: PubAddress | None = None


class PubEmergency(_Blank):
    name: str | None = Field(None, max_length=120)
    relationship: str | None = Field(None, max_length=60)
    phone: str | None = Field(None, pattern=PHONE)


class PubBank(_Blank):
    ifsc: str | None = Field(None, max_length=20)
    bank_name: str | None = Field(None, max_length=120)
    branch: str | None = Field(None, max_length=120)
    account_holder_name: str | None = Field(None, max_length=120)
    account_number: str | None = Field(None, max_length=30)


class PubStatutory(_Blank):
    pan: str | None = Field(None, max_length=20)
    aadhaar: str | None = Field(None, max_length=20)
    uan: str | None = Field(None, max_length=20)
    esi_no: str | None = Field(None, max_length=20)


class JoinerFormIn(BaseModel):
    identity: PubIdentity | None = None
    contact: PubContact | None = None
    emergency: PubEmergency | None = None
    bank: PubBank | None = None
    statutory: PubStatutory | None = None
    submit: bool = False


# ---- helpers ------------------------------------------------------------------------------------------------
def _name(r: dict) -> str:
    return " ".join(filter(None, [r.get("first_name"), r.get("last_name")]))


async def _company() -> dict:
    return await refresh_current() or {}


def _link(token: str, code: str | None) -> str:
    return f"/join/{token}" + (f"?c={code}" if code else "")


def _new_link(req_id: str) -> dict:
    nonce = random_token(12)
    token = sign_payload({"obr": req_id, "n": nonce}, LINK_DAYS * 86400)
    return {"link_nonce": nonce, "token_enc": encrypt(token), "link_expires_at": utcnow() + dt.timedelta(days=LINK_DAYS),
            "link_sent_at": utcnow()}


async def _send_invite(req: dict, request: Request) -> bool:
    """Email the joiner their link. Never fails the request."""
    company = await _company()
    link = _link(decrypt(req["token_enc"]), company.get("code"))
    origin = (request.headers.get("origin") or "").rstrip("/")
    url = origin + link if origin.startswith(("http://", "https://")) else link
    body = (f"Dear {_name(req)},\n\nWelcome to {company.get('name') or 'our organisation'}! Please complete your joining details "
            f"(personal, address, emergency contact, bank and statutory details) using this secure link, valid for {LINK_DAYS} days:\n"
            f"{url}\n")
    if req.get("message"):
        body += f"\nMessage from HR:\n{req['message']}\n"
    try:
        await asyncio.to_thread(send_email, req["email"], "Complete your onboarding details", body)
        return True
    except Exception:  # noqa: BLE001
        log.warning("Onboarding invite email failed (request=%s)", req["_id"])
        return False


async def _names(coll: str, ids) -> dict[str, str]:
    ids = [i for i in set(ids) if i]
    if not ids:
        return {}
    return {d["_id"]: d.get("name") for d in await db[coll].find({"_id": {"$in": ids}}, {"name": 1}).to_list(None)}


def _mask_form(form: dict | None) -> dict:
    f = form or {}
    bank = dict(f.get("bank") or {})
    enc = bank.pop("account_number_enc", None)
    bank.pop("account_last4", None)
    bank["account_number"] = mask(decrypt(enc)) if enc else None
    stat = dict(f.get("statutory") or {})
    for k in ("pan", "aadhaar"):
        enc = stat.pop(f"{k}_enc", None)
        stat.pop(f"{k}_last4", None)
        stat[k] = mask(decrypt(enc)) if enc else None
    contact = dict(f.get("contact") or {})
    contact["address"] = dict(contact.get("address") or {})
    return {"identity": dict(f.get("identity") or {}), "contact": contact, "emergency": dict(f.get("emergency") or {}),
            "bank": bank, "statutory": stat}


_REQUIRED = (("identity", "first_name", "First name"), ("identity", "dob", "Date of birth"), ("identity", "gender", "Gender"),
             ("contact", "personal_phone", "Mobile number"), ("emergency", "name", "Emergency contact name"),
             ("emergency", "phone", "Emergency contact phone"), ("bank", "account_holder_name", "Account holder name"),
             ("bank", "bank_name", "Bank name"), ("bank", "ifsc", "IFSC"), ("bank", "account_number_enc", "Account number"))


def _missing(form: dict | None) -> dict[str, str]:
    f = form or {}
    return {f"{sec}.{key.removesuffix('_enc')}": f"{label} is required" for sec, key, label in _REQUIRED
            if not (f.get(sec) or {}).get(key)}


async def _present(reqs: list[dict]) -> list[dict]:
    facs = await _names("facilities", [r.get("facility_id") for r in reqs])
    depts = await _names("departments", [r.get("department_id") for r in reqs])
    des = await _names("designations", [r.get("designation_id") for r in reqs])
    code = (await _company()).get("code")
    res = []
    for r in reqs:
        tok = decrypt(r.get("token_enc")) if r["status"] in OPEN and r.get("token_enc") else None
        res.append({
            "id": r["_id"], "first_name": r.get("first_name"), "last_name": r.get("last_name"), "name": _name(r),
            "email": r.get("email"),
            # what the joiner filled in wins over what HR typed in the invite
            "dob": ((r.get("form") or {}).get("identity") or {}).get("dob") or r.get("dob"),
            "gender": ((r.get("form") or {}).get("identity") or {}).get("gender") or r.get("gender"),
            "job_title": r.get("job_title"),
            "work_location": facs.get(r.get("facility_id")), "facility_id": r.get("facility_id"),
            "department_id": r.get("department_id"), "department_name": depts.get(r.get("department_id")),
            "designation_id": r.get("designation_id"), "designation_name": des.get(r.get("designation_id")),
            "doj": r.get("doj"), "message": r.get("message"), "status": r["status"],
            "link": _link(tok, code) if tok else None, "link_expires_at": r.get("link_expires_at"),
            "email_sent": bool(r.get("email_sent")), "created_at": r.get("created_at"), "updated_at": r.get("updated_at"),
            "submitted_at": r.get("submitted_at"), "approved_at": r.get("approved_at"), "rejected_at": r.get("rejected_at"),
            "cancelled_at": r.get("cancelled_at"), "reject_reason": r.get("reject_reason"), "employee_id": r.get("employee_id"),
            "employee_code": r.get("employee_code"), "bank_status": r.get("bank_status")})
    return res


async def _get(req_id: str, p: Principal) -> dict:
    req = await get_or_404(db.onboarding_requests, req_id, "Onboarding request")
    if p.scope_of(MANAGE) != "all":
        p.ensure_access(MANAGE, employee_id=req.get("created_by_employee_id"), department_id=req.get("department_id"),
                        facility_id=req.get("facility_id"))
    return req


async def _check_refs(data: dict) -> None:
    errors = {}
    for field, coll in (("facility_id", "facilities"), ("department_id", "departments"), ("designation_id", "designations"),
                        ("grade_id", "grades")):
        if data.get(field) and not await db[coll].find_one({"_id": data[field]}, {"_id": 1}):
            errors[field] = "Not found"
    if errors:
        raise BusinessRuleError("Some selected values no longer exist", code="VALIDATION_ERROR", details=errors)


def _is_masked(value: str, last4: str | None) -> bool:
    return bool(last4) and value.upper().startswith("X") and value[-4:] == last4


# ---- HR endpoints ---------------------------------------------------------------------------------------------
@router.post("", status_code=201, summary="Create an onboarding request and email the joiner their form link")
async def create_request(body: RequestIn, request: Request, p: Principal = Depends(require(MANAGE))):
    data = body.model_dump(mode="json")
    data["email"] = data["email"].lower()
    await _check_refs(data)
    if await db.onboarding_requests.find_one({"email": data["email"], "status": {"$in": list(OPEN)}}, {"_id": 1}):
        raise Conflict("An open onboarding request already exists for this email", code="DUPLICATE_REQUEST")
    if await db.users.find_one({"email": data["email"]}, {"_id": 1}):
        raise Conflict("This email already belongs to a user of the system", code="EMAIL_IN_USE")
    now = utcnow()
    req = {"_id": new_id(), **data, "status": "pending",
           "form": {"identity": {"first_name": data["first_name"], "last_name": data["last_name"], "dob": data["dob"],
                                 "gender": data["gender"]},
                    "contact": {"personal_email": data["email"], "address": {}}, "emergency": {}, "bank": {}, "statutory": {}},
           "created_at": now, "created_by": p.user_id, "created_by_employee_id": p.employee_id, "updated_at": now,
           "submitted_at": None, "employee_id": None, "version": 1}
    req.update(_new_link(req["_id"]))
    await db.onboarding_requests.insert_one(req)
    req["email_sent"] = await _send_invite(req, request)
    await db.onboarding_requests.update_one({"_id": req["_id"]}, {"$set": {"email_sent": req["email_sent"]}})
    await audit("onboarding_request.create", "onboarding_request", req["_id"], actor_id=p.user_id,
                after={k: data.get(k) for k in ("email", "facility_id", "department_id", "designation_id", "doj")}, ip=client_ip(request))
    return (await _present([req]))[0]


@router.get("", summary="Onboarding requests with per-status counts")
async def list_requests(q: str | None = None, status: str | None = None, params: PageParams = Depends(page_params),
                        p: Principal = Depends(require(MANAGE))):
    base: dict = p.filter(MANAGE, emp="created_by_employee_id", dept="department_id", fac="facility_id")
    if q and q.strip():
        rx = {"$regex": re.escape(q.strip()[:100]), "$options": "i"}
        base = {"$and": [base, {"$or": [{"first_name": rx}, {"last_name": rx}, {"email": rx}, {"job_title": rx}]}]}
    filt = {"$and": [base, {"status": {"$in": status.split(",")}}]} if status else base
    total = await db.onboarding_requests.count_documents(filt)
    rows = await db.onboarding_requests.find(filt).sort(params.sort_spec("-created_at")).skip(params.skip) \
        .limit(params.page_size).to_list(None)
    agg = await (await db.onboarding_requests.aggregate([{"$match": base}, {"$group": {"_id": "$status", "n": {"$sum": 1}}}])).to_list(None)
    counts = dict.fromkeys(STATUSES, 0) | {a["_id"]: a["n"] for a in agg if a["_id"] in STATUSES}
    return {"items": await _present(rows), "total": total, "page": params.page, "page_size": params.page_size, "counts": counts}


@router.get("/{req_id}", summary="Request with the joiner's form (sensitive numbers masked)")
async def get_request(req_id: str, p: Principal = Depends(require(MANAGE))):
    req = await _get(req_id, p)
    res = (await _present([req]))[0]
    res["form"] = _mask_form(req.get("form"))
    res["missing_fields"] = _missing(req.get("form"))
    return res


@router.post("/{req_id}/resend", summary="Issue a fresh link (the old one stops working) and email it again")
async def resend(req_id: str, request: Request, p: Principal = Depends(require(MANAGE))):
    req = await _get(req_id, p)
    if req["status"] != "pending":
        raise BusinessRuleError(f"Only pending requests can be resent (this one is {req['status']})", code="INVALID_TRANSITION")
    link = _new_link(req_id)
    await db.onboarding_requests.update_one({"_id": req_id}, {"$set": {**link, "updated_at": utcnow()}, "$inc": {"version": 1}})
    req = await db.onboarding_requests.find_one({"_id": req_id})
    sent = await _send_invite(req, request)
    await db.onboarding_requests.update_one({"_id": req_id}, {"$set": {"email_sent": sent}})
    await audit("onboarding_request.resend", "onboarding_request", req_id, actor_id=p.user_id, ip=client_ip(request))
    return (await _present([await db.onboarding_requests.find_one({"_id": req_id})]))[0]


async def _close(req_id: str, p: Principal, request: Request, status: str, extra: dict) -> dict:
    req = await _get(req_id, p)
    if req["status"] not in OPEN:
        raise BusinessRuleError(f"This request is already {req['status']}", code="INVALID_TRANSITION")
    res = await db.onboarding_requests.update_one({"_id": req_id, "status": req["status"]}, {
        "$set": {"status": status, f"{status}_at": utcnow(), f"{status}_by": p.user_id, "updated_at": utcnow(), **extra},
        "$inc": {"version": 1}})
    if not res.modified_count:
        raise Conflict("The request changed meanwhile; reload", code="CONFLICT")
    await audit(f"onboarding_request.{'cancel' if status == 'cancelled' else 'reject'}", "onboarding_request", req_id,
                actor_id=p.user_id, before={"status": req["status"]}, after={"status": status, **extra}, ip=client_ip(request))
    return (await _present([await db.onboarding_requests.find_one({"_id": req_id})]))[0]


@router.post("/{req_id}/cancel", summary="Cancel the request; the joiner's link stops working (410)")
async def cancel(req_id: str, request: Request, p: Principal = Depends(require(MANAGE))):
    return await _close(req_id, p, request, "cancelled", {})


@router.post("/{req_id}/reject", summary="Reject the joiner's submission")
async def reject(req_id: str, body: RejectIn, request: Request, p: Principal = Depends(require(MANAGE))):
    return await _close(req_id, p, request, "rejected", {"reject_reason": body.reason})


def _employee_payload(req: dict, body: ApproveIn) -> dict:
    f = req.get("form") or {}
    i, c, e, s = (f.get(k) or {} for k in ("identity", "contact", "emergency", "statutory"))
    identity = {"first_name": i.get("first_name") or req.get("first_name"), "middle_name": i.get("middle_name"),
                "last_name": i.get("last_name") or req.get("last_name"), "dob": i.get("dob") or req.get("dob"),
                "gender": i.get("gender") or req.get("gender"), "marital_status": i.get("marital_status"),
                "blood_group": i.get("blood_group"), "father_name": i.get("father_name"), "mother_name": i.get("mother_name"),
                "national_id": decrypt(s.get("aadhaar_enc"))}
    addr = {k: v for k, v in (c.get("address") or {}).items() if v}
    contact = {"personal_phone": c.get("personal_phone"), "personal_email": c.get("personal_email") or req.get("email"),
               "present_address": addr or None,
               "emergency": [{"name": e["name"], "relationship": e.get("relationship"), "phone": e["phone"]}]
               if e.get("name") and e.get("phone") else []}
    employment = {"facility_id": body.facility_id or req.get("facility_id"), "department_id": body.department_id or req.get("department_id"),
                  "designation_id": body.designation_id or req.get("designation_id"), "grade_id": body.grade_id, "type": body.type,
                  "doj": body.doj.isoformat() if body.doj else req.get("doj"), "manager_id": body.manager_id,
                  "job_title": req.get("job_title")}
    statutory = {"pan": decrypt(s.get("pan_enc")), "uan": s.get("uan"), "esi_no": s.get("esi_no")}
    drop = lambda d: {k: v for k, v in d.items() if v is not None}  # noqa: E731
    return {"identity": drop(identity), "contact": drop(contact), "employment": drop(employment),
            "statutory": drop(statutory) or None, "override_duplicate_reason": body.override_duplicate_reason}


def _errors(exc: ValidationError, prefix: str = "") -> dict[str, str]:
    return {prefix + ".".join(map(str, e["loc"])): e["msg"] for e in exc.errors()}


@router.post("/{req_id}/approve", summary="Create the Core HR employee (pre_boarding) + bank details from the submitted form")
async def approve(req_id: str, body: ApproveIn, request: Request, p: Principal = Depends(require(MANAGE))):
    from app.modules.core_hr.router import create_employee
    from app.modules.payroll.bank import BankDetailIn, _create_request

    req = await _get(req_id, p)
    if req["status"] == "approved":
        return {"employee_id": req["employee_id"], "employee_code": req.get("employee_code"), "bank_status": req.get("bank_status"),
                "already_approved": True, "request": (await _present([req]))[0]}
    if req["status"] != "submitted":
        raise BusinessRuleError("Only a submitted form can be approved", code="INVALID_TRANSITION")
    payload = _employee_payload(req, body)
    await _check_refs(payload["employment"])
    try:
        emp_body = EmployeeCreate(**payload)
    except ValidationError as exc:
        raise BusinessRuleError("Some details needed to create the employee are missing or invalid", code="VALIDATION_ERROR",
                                details=_errors(exc)) from exc
    bank = (req.get("form") or {}).get("bank") or {}
    bank_in = None
    if bank.get("account_number_enc"):
        try:
            bank_in = BankDetailIn(account_holder_name=bank.get("account_holder_name") or "", bank_name=bank.get("bank_name") or "",
                                   account_number=decrypt(bank["account_number_enc"]) or "", ifsc=bank.get("ifsc") or "",
                                   reason=f"Captured during onboarding ({bank.get('branch') or 'branch not given'})")
        except ValidationError as exc:
            raise BusinessRuleError("The joiner's bank details are invalid", code="VALIDATION_ERROR",
                                    details=_errors(exc, "bank.")) from exc
    locked = await db.onboarding_requests.find_one_and_update({"_id": req_id, "status": "submitted", "approving": {"$ne": True}},
                                                              {"$set": {"approving": True}})
    if not locked:
        raise Conflict("This request is being approved or has changed; reload", code="APPROVAL_IN_PROGRESS")
    try:
        emp = await create_employee(body=emp_body, request=request, p=p, idempotency_key=None)
        emp_id = emp["id"]
        await db.employees.update_one({"_id": emp_id}, {"$set": {"source.onboarding_request_id": req_id}})
        bank_status, bank_id, bank_error = None, None, None
        if bank_in:
            try:
                doc = await _create_request(await db.employees.find_one({"_id": emp_id}), bank_in, p, client_ip(request))
                bank_status, bank_id = "pending_verification", doc["_id"]
            except Exception as exc:  # noqa: BLE001 - the employee exists; bank details can be re-entered by HR
                log.warning("Onboarding bank details not filed (request=%s)", req_id)
                bank_status, bank_error = "failed", getattr(exc, "message", "Could not save bank details")
        now = utcnow()
        await db.onboarding_requests.update_one({"_id": req_id}, {"$set": {
            "status": "approved", "approved_at": now, "approved_by": p.user_id, "employee_id": emp_id,
            "employee_code": emp.get("employee_code"), "bank_status": bank_status, "bank_detail_id": bank_id, "bank_error": bank_error,
            "approved_employment": payload["employment"], "updated_at": now}, "$inc": {"version": 1}})
    finally:
        await db.onboarding_requests.update_one({"_id": req_id}, {"$unset": {"approving": ""}})
    await audit("onboarding_request.approve", "onboarding_request", req_id, actor_id=p.user_id,
                after={"employee_id": emp_id, "bank_status": bank_status}, ip=client_ip(request))
    return {"employee_id": emp_id, "employee_code": emp.get("employee_code"), "bank_status": bank_status, "bank_error": bank_error,
            "already_approved": False, "request": (await _present([await db.onboarding_requests.find_one({"_id": req_id})]))[0]}


# ---- public joiner form -------------------------------------------------------------------------------------------
async def _token_company(token: str) -> tuple[dict, dict | None]:
    """Payload of the link + the company to switch to (the token says which company issued it)."""
    data = peek_signed(token)
    if not data or not data.get("obr"):
        raise NotFound("This onboarding link is not valid", code="LINK_INVALID")
    company = None
    if (tid := data.get("t")) and tid != current_company_id():
        company = await company_by_id(tid)
        if not company:
            raise NotFound("This onboarding link is not valid", code="LINK_INVALID")
        ensure_usable(company)
    return data, company


async def _public_req(data: dict) -> dict:
    req = await db.onboarding_requests.find_one({"_id": data["obr"]})
    if not req:
        raise NotFound("This onboarding link is not valid", code="LINK_INVALID")
    if req["status"] == "cancelled":
        raise Gone("This onboarding link has been cancelled. Please contact HR.", code="LINK_CANCELLED")
    if req.get("link_nonce") != data.get("n"):
        raise Gone("This link was replaced by a newer one. Please use the latest link sent to you.", code="LINK_REPLACED")
    if data.get("exp", 0) < time.time():
        raise Gone("This onboarding link has expired. Please ask HR to send a new one.", code="LINK_EXPIRED")
    return req


async def _public_view(req: dict) -> dict:
    company = await _company()
    basics = (await _present([req]))[0]
    return {"company": {"name": company.get("name"), "logo": (company.get("branding") or {}).get("logo")},
            "status": req["status"],
            "request": {k: basics[k] for k in ("first_name", "last_name", "name", "email", "job_title", "work_location",
                                               "department_name", "designation_name", "doj", "message")},
            "form": _mask_form(req.get("form")), "missing_fields": _missing(req.get("form")),
            "expires_at": req.get("link_expires_at"), "submitted_at": req.get("submitted_at"),
            "reject_reason": req.get("reject_reason") if req["status"] == "rejected" else None}


def _limit(request: Request) -> None:
    ratelimit.check(f"joiner-form:{client_ip(request) or 'unknown'}", 60, 60)


@public_router.get("/{token}", summary="Joiner opens their onboarding form (no sign-in)")
async def public_get(token: str, request: Request):
    _limit(request)
    data, company = await _token_company(token)
    with use_company(company) if company else nullcontext():
        return await _public_view(await _public_req(data))


def _form_sets(req: dict, body: JoinerFormIn) -> dict:
    """Merge: fields left out, null or blank keep the stored value (masked numbers are never retyped)."""
    form = req.get("form") or {}
    sets: dict = {}
    errors: dict[str, str] = {}
    for sec in ("identity", "emergency"):
        part = getattr(body, sec)
        if part is not None:
            for k, v in part.model_dump(mode="json", exclude_unset=True, exclude_none=True).items():
                sets[f"form.{sec}.{k}"] = v
    if body.contact is not None:
        vals = body.contact.model_dump(mode="json", exclude_unset=True, exclude_none=True)
        addr = vals.pop("address", None)
        for k, v in vals.items():
            sets[f"form.contact.{k}"] = v
        for k, v in (addr or {}).items():
            sets[f"form.contact.address.{k}"] = v
    if body.bank is not None:
        vals = body.bank.model_dump(mode="json", exclude_unset=True, exclude_none=True)
        stored = form.get("bank") or {}
        if "ifsc" in vals:
            v = (vals.pop("ifsc") or "").strip().upper() or None
            if v and not IFSC_RE.match(v):
                errors["bank.ifsc"] = "Invalid IFSC (expected e.g. HDFC0001234)"
            sets["form.bank.ifsc"] = v
        if "account_number" in vals:
            v = (vals.pop("account_number") or "").strip()
            if not v:
                sets["form.bank.account_number_enc"] = sets["form.bank.account_last4"] = None
            elif not _is_masked(v, stored.get("account_last4")):
                digits = re.sub(r"[\s-]", "", v)
                if not digits.isdigit() or not 6 <= len(digits) <= 20:
                    errors["bank.account_number"] = "Account number must be 6-20 digits"
                sets["form.bank.account_number_enc"], sets["form.bank.account_last4"] = encrypt(digits), digits[-4:]
        for k, v in vals.items():
            sets[f"form.bank.{k}"] = v
    if body.statutory is not None:
        vals = body.statutory.model_dump(mode="json", exclude_unset=True, exclude_none=True)
        stored = form.get("statutory") or {}
        for key, norm, check, msg in (
                ("pan", lambda x: x.replace(" ", "").upper(), PAN_RE.match, "PAN must look like ABCDE1234F"),
                ("aadhaar", lambda x: re.sub(r"[\s-]", "", x), lambda x: re.fullmatch(r"\d{12}", x), "Aadhaar must be 12 digits")):
            if key not in vals:
                continue
            v = (vals.pop(key) or "").strip()
            if not v:
                sets[f"form.statutory.{key}_enc"] = sets[f"form.statutory.{key}_last4"] = None
            elif not _is_masked(v, stored.get(f"{key}_last4")):
                v = norm(v)
                if not check(v):
                    errors[f"statutory.{key}"] = msg
                sets[f"form.statutory.{key}_enc"], sets[f"form.statutory.{key}_last4"] = encrypt(v), v[-4:]
        for k, v in vals.items():
            sets[f"form.statutory.{k}"] = v
    if errors:
        raise BusinessRuleError("Please correct the highlighted fields", code="VALIDATION_ERROR", details=errors)
    return sets


@public_router.put("/{token}", summary="Joiner saves the form as a draft, or submits it (submit=true)")
async def public_put(token: str, body: JoinerFormIn, request: Request):
    _limit(request)
    data, company = await _token_company(token)
    with use_company(company) if company else nullcontext():
        req = await _public_req(data)
        if req["status"] != "pending":
            raise Conflict(f"This form has already been {req['status']} and can no longer be changed.", code="FORM_LOCKED")
        sets = _form_sets(req, body)
        if sets:
            await db.onboarding_requests.update_one({"_id": req["_id"], "status": "pending"},
                                                    {"$set": {**sets, "updated_at": utcnow()}, "$inc": {"version": 1}})
            await audit("onboarding_request.form", "onboarding_request", req["_id"], actor_id=None,
                        after={"fields": sorted(k.removeprefix("form.") for k in sets)}, ip=client_ip(request))
        req = await db.onboarding_requests.find_one({"_id": req["_id"]})
        if body.submit:
            if missing := _missing(req.get("form")):
                raise BusinessRuleError("Please fill in all required details before submitting", code="VALIDATION_ERROR",
                                        details=missing)
            res = await db.onboarding_requests.update_one({"_id": req["_id"], "status": "pending"}, {
                "$set": {"status": "submitted", "submitted_at": utcnow(), "updated_at": utcnow()}, "$inc": {"version": 1}})
            if not res.modified_count:
                raise Conflict("This form changed meanwhile; reload", code="CONFLICT")
            await audit("onboarding_request.submit", "onboarding_request", req["_id"], actor_id=None, ip=client_ip(request))
            try:
                await notify("onboarding_request.submitted", user_ids=[req["created_by"]] if req.get("created_by") else [],
                             title=f"Onboarding form submitted: {_name(req)}", body="Review and approve to create the employee.",
                             link=f"/hr/onboarding/{req['_id']}", data={"onboarding_request_id": req["_id"]},
                             dedupe_key=f"obr-submitted-{req['_id']}")
            except Exception:  # noqa: BLE001
                log.warning("Onboarding submit notification failed (request=%s)", req["_id"])
            req = await db.onboarding_requests.find_one({"_id": req["_id"]})
        return await _public_view(req)
