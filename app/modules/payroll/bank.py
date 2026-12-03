"""Section 31.13 — Employee bank details: encrypted + masked account numbers, change requests,
independent verification (verifier != requester), history retained, only verified details used in bank files."""
from __future__ import annotations

import re
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.rbac import Principal
from app.core.security import decrypt, encrypt, mask
from app.core.utils import new_id, today_local, utcnow
from app.modules.payroll.common import emp_scope_fields, employee_or_404, ensure_emp_access, o
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

router = APIRouter(tags=["Payroll — Bank details"])
IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")


class BankDetailIn(BaseModel):
    account_holder_name: str = Field(..., min_length=2, max_length=120)
    bank_name: str = Field(..., min_length=2, max_length=120)
    account_number: str = Field(..., min_length=6, max_length=20)
    ifsc: str
    account_type: Literal["savings", "current", "salary"] = "savings"
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    proof_file_id: str | None = None
    reason: str | None = None

    @field_validator("account_number")
    @classmethod
    def _acct(cls, v: str) -> str:
        v = re.sub(r"[\s-]", "", v)
        if not v.isdigit() or not 6 <= len(v) <= 20:
            raise ValueError("account_number must be 6-20 digits")
        return v

    @field_validator("ifsc")
    @classmethod
    def _ifsc(cls, v: str) -> str:
        v = v.strip().upper()
        if not IFSC_RE.match(v):
            raise ValueError("Invalid IFSC (expected e.g. HDFC0001234)")
        return v


class VerifyIn(BaseModel):
    approve: bool = True
    reason: str | None = None


def serialize(doc: dict | None) -> dict | None:
    """Never returns the encrypted value or the full number."""
    if not doc:
        return None
    d = {k: v for k, v in doc.items() if k not in ("account_number_enc",)}
    return o(d)


async def verified_detail(employee_id: str) -> dict | None:
    return await db.employee_bank_details.find_one({"employee_id": employee_id, "verification_status": "verified", "active": True},
                                                   sort=[("verified_at", -1)])


def full_account_number(doc: dict) -> str | None:
    """Only for bank-file generation (restricted export)."""
    return decrypt(doc.get("account_number_enc"))


async def _create_request(emp: dict, body: BankDetailIn, p: Principal, ip: str | None) -> dict:
    if await db.employee_bank_details.find_one({"employee_id": emp["_id"], "verification_status": "pending"}):
        raise Conflict("A bank-detail change is already pending verification", code="PENDING_REQUEST_EXISTS")
    doc = {"_id": new_id(), "employee_id": emp["_id"], **emp_scope_fields(emp),
           "account_holder_name": body.account_holder_name, "bank_name": body.bank_name,
           "account_number_enc": encrypt(body.account_number), "account_last4": body.account_number[-4:],
           "account_masked": mask(body.account_number), "ifsc": body.ifsc, "account_type": body.account_type,
           "effective_from": body.effective_from or today_local().isoformat(), "proof_file_id": body.proof_file_id,
           "reason": body.reason, "verification_status": "pending", "active": False,
           "requested_by": p.user_id, "requested_at": utcnow(), "verified_by": None, "verified_at": None}
    await db.employee_bank_details.insert_one(doc)
    await audit("bankdetail.change_request", "employee_bank_detail", doc["_id"], actor_id=p.user_id,
                after={"employee_id": emp["_id"], "account_masked": doc["account_masked"], "ifsc": doc["ifsc"]}, ip=ip)
    from app.shared.workflow import users_with_role
    await notify("bankdetail.verification_pending", user_ids=[u for u in await users_with_role("payroll_officer") if u != p.user_id],
                 title="Bank detail change awaiting verification", body=f"Employee {emp.get('employee_code')}",
                 dedupe_key=f"bank-{doc['_id']}")
    await publish("bankdetail.change_requested", {"employee_id": emp["_id"], "request_id": doc["_id"]})
    return doc


@router.get("/employees/me/bank-details", summary="My verified bank details (masked) + any pending change")
async def my_bank_details(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile", code="NOT_FOUND")
    pending = await db.employee_bank_details.find_one({"employee_id": p.employee_id, "verification_status": "pending"})
    history = await db.employee_bank_details.find({"employee_id": p.employee_id}).sort("requested_at", -1).to_list(50)
    return {"current": (await present_requests([d]))[0] if (d := await verified_detail(p.employee_id)) else None,
            "pending": serialize(pending), "history": await present_requests(history)}


def request_no(doc: dict) -> str:
    return f"BCR-{doc['_id'][-6:].upper()}"


async def present_requests(rows: list[dict]) -> list[dict]:
    """Masked request rows + employee ref, current verified account, holder-name check and requester/verifier names."""
    from app.modules.payroll.common import emp_refs, user_refs
    refs = await emp_refs([r["employee_id"] for r in rows])
    users = await user_refs([r.get(k) for r in rows for k in ("requested_by", "verified_by")])
    current = {}
    for d in await db.employee_bank_details.find({"employee_id": {"$in": list(refs)}, "verification_status": "verified", "active": True},
                                                 {"employee_id": 1, "account_masked": 1}).to_list(None):
        current[d["employee_id"]] = d["account_masked"]
    out_ = []
    for r in rows:
        emp = refs.get(r["employee_id"]) or {}
        norm = lambda s: " ".join(str(s or "").lower().replace(".", " ").split())  # noqa: E731
        req, ver = users.get(r.get("requested_by")) or {}, users.get(r.get("verified_by")) or {}
        out_.append({**serialize(r), "request_no": request_no(r), "employee": emp or None,
                     "current_masked": current.get(r["employee_id"]) if current.get(r["employee_id"]) != r.get("account_masked") else None,
                     "name_match": norm(r.get("account_holder_name")) == norm(emp.get("name")),
                     "requested_by_name": req.get("name"), "requested_by_id": req.get("id"),
                     "verified_by_name": ver.get("name"), "proof": {"name": "Proof document", "size": 0} if r.get("proof_file_id") else None})
    return out_


@router.post("/employees/me/bank-details/change-request", status_code=201)
async def my_change_request(body: BankDetailIn, request: Request, p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise NotFound("No employee profile", code="NOT_FOUND")
    emp = await employee_or_404(p.employee_id)
    return serialize(await _create_request(emp, body, p, client_ip(request)))


@router.post("/employees/{employee_id}/bank-details", status_code=201, summary="Authorised HR/payroll enters details for an employee (still needs independent verification)")
async def hr_enter_details(employee_id: str, body: BankDetailIn, request: Request,
                           p: Principal = Depends(require("bankdetail.verify", "employee.edit.core", any_of=True))):
    emp = await employee_or_404(employee_id)
    await ensure_emp_access(p, "bankdetail.verify" if p.has("bankdetail.verify") else "employee.edit.core", emp)
    return serialize(await _create_request(emp, body, p, client_ip(request)))


@router.get("/employees/{employee_id}/bank-details", summary="Masked current details + history (restricted)")
async def employee_bank_details(employee_id: str, request: Request,
                                p: Principal = Depends(require("bankdetail.verify", "payroll.disburse", any_of=True))):
    emp = await employee_or_404(employee_id)
    await ensure_emp_access(p, "bankdetail.verify" if p.has("bankdetail.verify") else "payroll.disburse", emp)
    history = await db.employee_bank_details.find({"employee_id": employee_id}).sort("requested_at", -1).to_list(None)
    await audit("bankdetail.view", "employee", employee_id, actor_id=p.user_id, ip=client_ip(request))
    return {"current": serialize(await verified_detail(employee_id)), "history": [serialize(h) for h in history]}


@router.get("/admin/bank-change-requests", summary="Bank-detail requests (status=pending default | verified | rejected | superseded | all)")
async def list_requests(status: str = "pending", employee_id: str | None = None, q: str | None = None,
                        p: Principal = Depends(require("bankdetail.verify"))):
    from app.modules.payroll.common import emp_ids_matching
    filt: dict = {**p.filter("bankdetail.verify")}
    if status != "all":
        filt["verification_status"] = {"$in": status.split(",")}
    if employee_id:
        filt["employee_id"] = employee_id
    ids = await emp_ids_matching(q)
    if ids is not None:
        filt = {"$and": [filt, {"employee_id": {"$in": ids}}]}
    rows = await db.employee_bank_details.find(filt).sort("requested_at", 1 if status == "pending" else -1).to_list(500)
    return await present_requests(rows)


@router.get("/payroll/bank-details", summary="Employee salary accounts (masked) with verification status, paginated")
async def bank_accounts(q: str | None = None, status: Literal["verified", "pending_verification", "missing"] | None = None,
                        page: int = 1, page_size: int = 25,
                        p: Principal = Depends(require("bankdetail.verify", "payroll.disburse", any_of=True))):
    from app.modules.payroll.common import EMPLOYED_STATES, emp_ids_matching, emp_refs
    perm = "bankdetail.verify" if p.has("bankdetail.verify") else "payroll.disburse"
    filt: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)},
                  **p.filter(perm, emp="_id", dept="employment.department_id", fac="employment.facility_id")}
    ids = await emp_ids_matching(q)
    if ids is not None:
        filt = {"$and": [filt, {"_id": {"$in": ids}}]}
    emps = [e["_id"] for e in await db.employees.find(filt, {"_id": 1}).sort("employee_code", 1).to_list(None)]
    details: dict[str, dict] = {}
    for d in await db.employee_bank_details.find({"employee_id": {"$in": emps}, "verification_status": {"$in": ["verified", "pending"]}}).to_list(None):
        if d["verification_status"] == "verified" and d.get("active"):
            details[d["employee_id"]] = d
        else:
            details.setdefault(d["employee_id"], d)
    rows = []
    for eid in emps:
        d = details.get(eid)
        st = "missing" if not d else "verified" if d["verification_status"] == "verified" else "pending_verification"
        if status and st != status:
            continue
        rows.append((eid, d, st))
    page = max(page, 1)
    chunk = rows[(page - 1) * page_size: page * page_size]
    refs = await emp_refs([eid for eid, _, _ in chunk])
    items = [{"employee": refs.get(eid), "bank_name": (d or {}).get("bank_name"), "ifsc": (d or {}).get("ifsc"),
              "account_number_masked": (d or {}).get("account_masked"), "verification_status": st,
              "verified_at": (d or {}).get("verified_at")} for eid, d, st in chunk]
    return o({"items": items, "total": len(rows), "page": page, "page_size": page_size})


@router.post("/admin/bank-change-requests/{request_id}/verify")
async def verify_request(request_id: str, body: VerifyIn, request: Request, p: Principal = Depends(require("bankdetail.verify"))):
    req = await get_or_404(db.employee_bank_details, request_id, "Bank change request")
    if req["verification_status"] != "pending":
        raise BusinessRuleError(f"Request already {req['verification_status']}", code="ALREADY_DECIDED")
    emp = await employee_or_404(req["employee_id"])
    await ensure_emp_access(p, "bankdetail.verify", emp)
    if p.user_id == req["requested_by"] or (p.employee_id and p.employee_id == req["employee_id"]):
        raise Forbidden("The verifier must be different from the requester / account holder", code="SELF_APPROVAL_FORBIDDEN")
    if not body.approve and not body.reason:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    now = utcnow()
    if body.approve:
        await db.employee_bank_details.update_many({"employee_id": req["employee_id"], "verification_status": "verified", "active": True},
                                                   {"$set": {"active": False, "verification_status": "superseded",
                                                             "superseded_at": now, "superseded_by": request_id}})
    res = await db.employee_bank_details.update_one({"_id": request_id, "verification_status": "pending"}, {"$set": {
        "verification_status": "verified" if body.approve else "rejected", "active": body.approve,
        "verified_by": p.user_id, "verified_at": now, "decision_reason": body.reason}})
    if res.modified_count == 0:
        raise Conflict("Request changed concurrently; reload", code="CONFLICT")
    await audit("bankdetail.verify" if body.approve else "bankdetail.reject", "employee_bank_detail", request_id,
                actor_id=p.user_id, after={"employee_id": req["employee_id"], "account_masked": req["account_masked"],
                                           "status": "verified" if body.approve else "rejected"}, ip=client_ip(request))
    await publish("bankdetail.verified" if body.approve else "bankdetail.rejected",
                  {"employee_id": req["employee_id"], "request_id": request_id})
    await notify("bankdetail.decided", employee_ids=[req["employee_id"]], title="Bank details " + ("verified" if body.approve else "rejected"),
                 body=req["account_masked"], dedupe_key=f"bank-decided-{request_id}")
    return serialize(await db.employee_bank_details.find_one({"_id": request_id}))
