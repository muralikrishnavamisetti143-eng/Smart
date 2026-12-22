"""Core HR — employee master, lifecycle, change requests, bulk import."""
from __future__ import annotations

import csv
import datetime as dt
import io

from fastapi import APIRouter, Depends, File, Header, Query, Request, UploadFile
from pydantic import ValidationError

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.tenancy import ensure_seat
from app.core.utils import new_id, out, outs, today_local, utcnow
from app.modules.core_hr import parsing, service as svc
from app.modules.core_hr.schemas import (EMPLOYED_STATES, NONCORE_EMPLOYMENT_FIELDS, ChangeRequestIn, EmployeeCreate, EmployeePatch,
                                         LifecycleIn)
from app.shared import idempotency, workflow as wf
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(tags=["Core HR — Employees"])

_SCOPE = {"emp": "_id", "dept": "employment.department_id", "fac": "employment.facility_id"}


def _access(p: Principal, perm: str, emp: dict) -> None:
    p.ensure_access(perm, employee_id=emp["_id"], department_id=emp.get("employment", {}).get("department_id"),
                    facility_id=emp.get("employment", {}).get("facility_id"))


# ---- create ----------------------------------------------------------------------
@router.post("/employees", status_code=201, summary="Create employee (pre-boarding) with duplicate guard")
async def create_employee(body: EmployeeCreate, request: Request, p: Principal = Depends(require("employee.create")),
                          idempotency_key: str | None = Header(None)):
    if cached := await idempotency.get_cached(idempotency_key, p.user_id, "employees.create"):
        return cached
    emp = await svc.create_employee(body, p.user_id, ip=client_ip(request))
    res = svc.serialize(emp, p, detail=True)
    await idempotency.store(idempotency_key, p.user_id, "employees.create", res)
    return res


# ---- form helpers (declared before /employees/{employee_id}) ----------------------------
_FORM_PERMS = ("employee.create", "employee.edit.core")   # HR form users (not self-service)


@router.get("/employees/categories", summary="Employee category suggestions (defaults + values already in use)")
async def employee_categories(_: Principal = Depends(require("employee.view", *_FORM_PERMS, any_of=True))):
    return await svc.employee_categories()


@router.post("/employees/parse-resume", summary="Pre-fill the New Employee form from a resume (pdf/doc/docx/txt ≤ 5 MB)")
async def parse_resume(file: UploadFile = File(...), _: Principal = Depends(require(*_FORM_PERMS, any_of=True))):
    raw = await file.read(parsing.MAX_BYTES + 1)
    text = parsing.extract_text(raw, file.filename, file.content_type)
    return parsing.parse_resume(text)


@router.post("/employees/parse-card", summary="Read PAN / Aadhaar details from a text-based PDF or text file (no OCR)")
async def parse_card(kind: str = Query(..., pattern="^(pan|aadhaar)$"), file: UploadFile = File(...),
                     _: Principal = Depends(require(*_FORM_PERMS, any_of=True))):
    raw = await file.read(parsing.MAX_BYTES + 1)
    text = parsing.extract_text(raw, file.filename, file.content_type)
    return parsing.parse_card(text, kind)   # the number goes back to the form only; it is encrypted when saved


# ---- read -----------------------------------------------------------------------
@router.get("/employees", summary="List / search employees (scoped; no sensitive fields)")
async def list_employees(q: str | None = None, facility_id: str | None = None, department_id: str | None = None,
                         designation_id: str | None = None, grade_id: str | None = None, status: str | None = None,
                         type: str | None = None, manager_id: str | None = None,
                         params: PageParams = Depends(page_params), p: Principal = Depends(require("employee.view"))):
    filt: dict = p.filter("employee.view", **_SCOPE)
    for field, val in (("employment.facility_id", facility_id), ("employment.department_id", department_id),
                       ("employment.designation_id", designation_id), ("employment.grade_id", grade_id),
                       ("employment.type", type), ("employment.manager_id", manager_id)):
        if val:
            filt[field] = val
    if status:
        filt["lifecycle_state"] = {"$in": status.split(",")}
    if q:
        rx = {"$regex": q, "$options": "i"}
        filt = {"$and": [filt, {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx},
                                        {"contact.official_email": rx}]}]}
    page = await paginate(db.employees, filt, params, default_sort="identity.first_name",
                          projection={"identity.national_id_enc": 0, "statutory": 0, "custom_fields": 0})
    page["items"] = [svc.serialize({**i, "_id": i.pop("id")}, p, detail=False) for i in page["items"]]
    return page


@router.get("/employees/directory", summary="Staff directory — public fields only (any employee)")
async def directory(q: str | None = None, department_id: str | None = None, facility_id: str | None = None,
                    params: PageParams = Depends(page_params), _: Principal = Depends(get_principal)):
    filt: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}
    if department_id:
        filt["employment.department_id"] = department_id
    if facility_id:
        filt["employment.facility_id"] = facility_id
    if q:
        rx = {"$regex": q, "$options": "i"}
        filt["$or"] = [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]
    proj = {"employee_code": 1, "identity.first_name": 1, "identity.last_name": 1, "identity.photo_file_id": 1,
            "employment.department_id": 1, "employment.designation_id": 1, "employment.facility_id": 1,
            "contact.official_email": 1, "contact.official_phone": 1}
    return await paginate(db.employees, filt, params, default_sort="identity.first_name", projection=proj)


async def _detail(emp: dict, p: Principal) -> dict:
    """Profile payload: masked serialisation + viewer permissions, allowed actions, scheduled changes, blockers."""
    res = svc.serialize(emp, p, detail=True)
    res.update(await svc.detail_extras(emp, p))
    if emp["lifecycle_state"] == "pre_boarding":
        res["activation_blockers"] = await svc.activation_blockers(emp)
    return res


@router.get("/employees/me", summary="The caller's own employee profile (self-service)")
async def my_employee(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise NotFound("No employee record is linked to this login", code="NO_EMPLOYEE_RECORD")
    return await _detail(await svc.get_employee(p.employee_id), p)


@router.get("/employees/stats", summary="Headcount cards for the employee directory (scoped)")
async def employee_stats(p: Principal = Depends(require("employee.view"))):
    scope = p.filter("employee.view", **_SCOPE)

    def q(extra: dict) -> dict:
        return {"$and": [scope, extra]} if scope else extra

    rows = await (await db.employees.aggregate([{"$match": scope}, {"$group": {"_id": "$lifecycle_state", "n": {"$sum": 1}}}])).to_list(None)
    by = {r["_id"]: r["n"] for r in rows}
    clinical_ids = [d["_id"] for d in await db.designations.find({"is_clinical": True}, {"_id": 1}).to_list(None)]
    employed = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}
    soon = (today_local() + dt.timedelta(days=45)).isoformat()
    if scope:
        ids = [d["_id"] for d in await db.employees.find(scope, {"_id": 1}).to_list(None)]
        cr_filter = {"status": "pending", "employee_id": {"$in": ids}}
    else:
        cr_filter = {"status": "pending"}
    total = sum(by.get(s, 0) for s in EMPLOYED_STATES)
    return {
        "total": total,
        "active": total - by.get("on_notice", 0),          # employed and not serving notice
        "exit_in_process": by.get("on_notice", 0), "draft": by.get("pre_boarding", 0),
        "clinical": await db.employees.count_documents(q({**employed, "employment.designation_id": {"$in": clinical_ids}})),
        "probation": by.get("probation", 0), "on_notice": by.get("on_notice", 0), "suspended": by.get("suspended", 0),
        "pre_boarding": by.get("pre_boarding", 0), "separated": by.get("separated", 0),
        "probation_due_soon": await db.employees.count_documents(q({"lifecycle_state": "probation", "employment.probation_end": {"$lte": soon}})),
        "pending_change_requests": await db.change_requests.count_documents(cr_filter),
    }


@router.get("/employees/{employee_id}")
async def get_employee(employee_id: str, p: Principal = Depends(require("employee.view"))):
    emp = await svc.get_employee(employee_id)
    _access(p, "employee.view", emp)
    return await _detail(emp, p)


@router.get("/employees/{employee_id}/history")
async def employee_history(employee_id: str, params: PageParams = Depends(page_params), p: Principal = Depends(require("employee.view"))):
    _access(p, "employee.view", await svc.get_employee(employee_id))
    page = await paginate(db.employee_history, {"employee_id": employee_id}, params, default_sort="-timestamp")
    names = await svc.user_names(i.get("actor_id") for i in page["items"])
    for i in page["items"]:
        i["actor_name"] = names.get(i.get("actor_id")) or ("System" if not i.get("actor_id") else "")
    return page


# ---- update ---------------------------------------------------------------------
@router.patch("/employees/{employee_id}", summary="Update fields (core = HR only; employees use change requests)")
async def update_employee(employee_id: str, body: EmployeePatch, request: Request, p: Principal = Depends(get_principal)):
    emp = await svc.get_employee(employee_id)
    data = body.model_dump(exclude_none=True, exclude={"version"})
    if "employment" in data and "employee_code" in data["employment"]:      # accepted in either place
        data.setdefault("employee_code", data["employment"].pop("employee_code"))
        if not data["employment"]:
            data.pop("employment")
    new_code = data.pop("employee_code", None)
    if not data and new_code is None:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    # descriptive employment fields (category, job title, ...) are not core: HR with the personal-edit right may change them
    employment_noncore = "employment" in data and set(data["employment"]) <= NONCORE_EMPLOYMENT_FIELDS
    core = {k for k in data if k in svc.CORE_SECTIONS and not (k == "employment" and employment_noncore)}
    if new_code is not None:
        core.add("employee_code")
    if employment_noncore and p.has("employee.edit.core"):
        core.add("employment")
    if core:
        p.require("employee.edit.core")
        _access(p, "employee.edit.core", emp)
    personal = {"identity", "contact", "custom_fields"} & set(data)
    if employment_noncore and "employment" not in core:
        personal.add("employment")
    if personal:
        p.require("employee.edit.personal")
        if p.scope_of("employee.edit.personal") == "self" or (emp["_id"] == p.employee_id and not p.has("employee.edit.core")):
            raise Forbidden("Employees update their own profile through a change request", code="USE_CHANGE_REQUEST")
        _access(p, "employee.edit.personal", emp)
    sets: dict = {}
    if new_code is not None:
        if emp.get("lifecycle_state") != "pre_boarding" and new_code != emp.get("employee_code"):
            raise BusinessRuleError("The employee code can only be changed before activation", code="EMPLOYEE_CODE_LOCKED")
        sets["employee_code"] = await svc.validate_employee_code(new_code, employee_id)
        sets["employee_code_manual"] = True
    for section, section_values in data.items():
        values = dict(section_values)
        if section == "identity":
            if "national_id" in values:
                p.require("employee.view.sensitive")  # sensitive correction needs elevated permission
            values = svc.clean_identity_patch(values)
            svc._encrypt_inputs(values, None)
            if values.get("national_id_hash") and values["national_id_hash"] != emp.get("identity", {}).get("national_id_hash"):
                await svc.duplicate_check({"national_id_hash": values["national_id_hash"], "first_name": "~", "dob": "~"}, {})
        if section == "statutory":
            clear_pan = "pan" in values and not values["pan"]
            svc._encrypt_inputs({}, values)
            if clear_pan:
                values["pan_enc"] = None
        if section == "employment":
            values = svc.clean_employment_patch(values)
            old = emp.get("employment", {})
            if ("department_id" in values and values["department_id"] != old.get("department_id")
                    and "sub_department_id" not in values and old.get("sub_department_id")):
                values["sub_department_id"] = None   # the old sub-department belongs to the old department
            data["employment"] = values
        for k, v in values.items():
            sets[f"{section}.{k}"] = v
    if "employment" in data:
        merged = {**emp.get("employment", {}), **data["employment"]}
        await svc.validate_employment(merged, employee_id)
    filt = {"_id": employee_id}
    if body.version is not None:
        filt["version"] = body.version
    res = await db.employees.find_one_and_update(filt, {"$set": {**sets, "updated_at": utcnow(), "updated_by": p.user_id},
                                                       "$inc": {"version": 1}}, return_document=True)
    if not res:
        raise Conflict("Employee was modified by someone else; reload", code="VERSION_CONFLICT")
    await svc.write_history(employee_id, "updated", {k: _get(emp, k) for k in sets}, sets, None, p.user_id)
    await audit("employee.update", "employee", employee_id, actor_id=p.user_id, before={k: _get(emp, k) for k in sets},
                after=sets, ip=client_ip(request))
    await publish("employee.updated", {"employee_id": employee_id, "fields": list(sets)})
    return svc.serialize(res, p, detail=True)


def _get(doc: dict, dotted: str):
    cur = doc
    for part in dotted.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(part)
    return cur


# ---- activation & lifecycle --------------------------------------------------------------
@router.post("/employees/{employee_id}/activate", summary="Activate: code + login + state, after mandatory checks")
async def activate(employee_id: str, request: Request, p: Principal = Depends(require("employee.lifecycle.approve"))):
    emp = await svc.activate(employee_id, p, client_ip(request))
    login = emp.pop("_one_time_login", None)
    out = svc.serialize(emp, p, detail=True)
    if login and p.has("user.manage"):           # shown once, for companies without e-mail delivery
        out["one_time_login"] = login
    return out


@router.post("/employees/{employee_id}/lifecycle",
             summary="Lifecycle transition. Approvers apply directly; initiators raise an approval request.")
async def lifecycle(employee_id: str, body: LifecycleIn, request: Request,
                    p: Principal = Depends(require("employee.lifecycle.initiate", "employee.lifecycle.approve", any_of=True))):
    emp = await svc.get_employee(employee_id)
    svc.check_transition(emp["lifecycle_state"], body.action)
    data = body.model_dump(mode="json", exclude_none=True)
    if p.has("employee.lifecycle.approve"):
        _access(p, "employee.lifecycle.approve", emp)
        if employee_id == p.employee_id:
            raise Forbidden("You cannot approve your own lifecycle change", code="SELF_APPROVAL_FORBIDDEN")
        res = await svc.apply_transition(employee_id, body.action, data, p.user_id, client_ip(request))
        return res if isinstance(res, dict) and res.get("scheduled") else svc.serialize(res, p, detail=True)
    _access(p, "employee.lifecycle.initiate", emp)
    req_id = new_id()
    await db.lifecycle_requests.insert_one({"_id": req_id, "employee_id": employee_id, "action": body.action, "data": data,
                                            "status": "pending", "initiated_by": p.user_id, "created_at": utcnow()})
    inst = await wf.start("employee.lifecycle", record_id=req_id, requester_user_id=p.user_id,
                          requester_employee_id=p.employee_id, context={"action": body.action},
                          summary=f"{body.action} for {svc.full_name(emp)} effective {body.effective_date}",
                          default_steps=[{"order": 1, "name": "HR approval", "approver": {"type": "hr"}}])
    await db.lifecycle_requests.update_one({"_id": req_id}, {"$set": {"workflow_instance_id": inst["_id"]}})
    await audit("employee.lifecycle.initiate", "employee", employee_id, actor_id=p.user_id, after=data, ip=client_ip(request))
    return {"pending_approval": True, "request_id": req_id, "workflow_instance_id": inst["_id"]}


@wf.on_decision("employee.lifecycle")
async def _lifecycle_decided(inst: dict, status: str, actor: str | None) -> None:
    req = await db.lifecycle_requests.find_one({"_id": inst["record_id"]})
    if not req:
        return
    if status == "approved":
        try:
            await svc.apply_transition(req["employee_id"], req["action"], req["data"], actor)
            await db.lifecycle_requests.update_one({"_id": req["_id"]}, {"$set": {"status": "applied", "decided_by": actor}})
        except Exception as exc:  # noqa: BLE001
            await db.lifecycle_requests.update_one({"_id": req["_id"]}, {"$set": {"status": "failed", "error": str(exc)}})
    else:
        await db.lifecycle_requests.update_one({"_id": req["_id"]}, {"$set": {"status": status, "decided_by": actor}})


@router.get("/employees/{employee_id}/scheduled-changes")
async def scheduled_changes(employee_id: str, p: Principal = Depends(require("employee.view"))):
    _access(p, "employee.view", await svc.get_employee(employee_id))
    return outs(await db.scheduled_changes.find({"employee_id": employee_id}).sort("effective_date", 1).to_list(None))


@router.post("/scheduled-changes/{change_id}/cancel")
async def cancel_scheduled(change_id: str, request: Request, p: Principal = Depends(require("employee.lifecycle.approve"))):
    ch = await get_or_404(db.scheduled_changes, change_id, "Scheduled change", {"status": "scheduled"})
    await db.scheduled_changes.update_one({"_id": change_id}, {"$set": {"status": "cancelled", "cancelled_by": p.user_id}})
    await audit("employee.scheduled_change.cancel", "employee", ch["employee_id"], actor_id=p.user_id, before=ch, ip=client_ip(request))
    return {"ok": True}


# ---- self-service change requests -----------------------------------------------------------
_ALLOWED_CR = {f"identity.{f}" for f in svc.PERSONAL_IDENTITY_FIELDS} | {f"contact.{f}" for f in svc.PERSONAL_CONTACT_FIELDS}


@router.post("/employees/{employee_id}/change-requests", status_code=201, summary="Employee requests a profile change; HR approves")
async def create_change_request(employee_id: str, body: ChangeRequestIn, request: Request, p: Principal = Depends(get_principal)):
    emp = await svc.get_employee(employee_id)
    if employee_id != p.employee_id:
        p.require("employee.edit.personal")
        _access(p, "employee.edit.personal", emp)
    bad = [k for k in body.changes if k not in _ALLOWED_CR]
    if bad:
        raise BusinessRuleError(f"These fields cannot be changed by request: {bad}", code="FIELD_NOT_ALLOWED",
                                details={"allowed": sorted(_ALLOWED_CR)})
    cr = {"_id": new_id(), "employee_id": employee_id, "changes": body.changes, "reason": body.reason,
          "before": {k: _get(emp, k) for k in body.changes}, "status": "pending", "requested_by": p.user_id, "created_at": utcnow()}
    await db.change_requests.insert_one(cr)
    inst = await wf.start("employee.change_request", record_id=cr["_id"], requester_user_id=p.user_id,
                          requester_employee_id=p.employee_id, summary=f"Profile change for {svc.full_name(emp)}",
                          default_steps=[{"order": 1, "name": "HR approval", "approver": {"type": "hr"}}])
    await db.change_requests.update_one({"_id": cr["_id"]}, {"$set": {"workflow_instance_id": inst["_id"]}})
    await audit("employee.change_request", "employee", employee_id, actor_id=p.user_id, after=body.changes, ip=client_ip(request))
    return out({**cr, "workflow_instance_id": inst["_id"]})


async def _enrich_crs(items: list[dict]) -> list[dict]:
    """Add employee brief (+ department name) and requester/decider names to change-request rows."""
    briefs = await svc.employee_brief([i["employee_id"] for i in items])
    depts = {d["_id"]: d["name"] for d in await db.departments.find(
        {"_id": {"$in": [b.get("department_id") for b in briefs.values()]}}, {"name": 1}).to_list(None)}
    names = await svc.user_names([i.get("decided_by") for i in items] + [i.get("requested_by") for i in items])
    for i in items:
        b = briefs.get(i["employee_id"])
        i["employee"] = {"id": i["employee_id"], "name": b["name"], "employee_code": b.get("employee_code"),
                         "department_id": b.get("department_id"), "department": depts.get(b.get("department_id"))} if b else None
        i["decided_by_name"] = names.get(i.get("decided_by"))
        i["requested_by_name"] = names.get(i.get("requested_by"))
    return items


@router.get("/employees/{employee_id}/change-requests")
async def list_change_requests(employee_id: str, p: Principal = Depends(get_principal)):
    emp = await svc.get_employee(employee_id)
    if employee_id != p.employee_id:
        _access(p, "employee.view", emp)
    return await _enrich_crs(outs(await db.change_requests.find({"employee_id": employee_id}).sort("created_at", -1).to_list(100)))


@router.get("/change-requests", summary="HR inbox: change requests across employees in the caller's scope")
async def list_all_change_requests(status: str | None = Query(None, description="pending | approved | rejected | all (comma-separated)"),
                                   employee_id: str | None = None, params: PageParams = Depends(page_params),
                                   p: Principal = Depends(require("changerequest.approve", "employee.edit.personal", any_of=True))):
    perm = "changerequest.approve" if p.has("changerequest.approve") else "employee.edit.personal"
    filt: dict = {}
    if status and status != "all":
        filt["status"] = {"$in": status.split(",")}
    scope = p.filter(perm, **_SCOPE)
    if scope:
        ids = [d["_id"] for d in await db.employees.find(scope, {"_id": 1}).to_list(None)]
        filt["employee_id"] = {"$in": [employee_id] if employee_id in ids else []} if employee_id else {"$in": ids}
    elif employee_id:
        filt["employee_id"] = employee_id
    page = await paginate(db.change_requests, filt, params, default_sort="-created_at")
    page["items"] = await _enrich_crs(page["items"])
    return page


@router.post("/change-requests/{cr_id}/approve",
             summary="HR approves/rejects a change request (body: approve: bool | decision: approved|rejected, reason)")
async def decide_change_request(cr_id: str, body: dict, request: Request, p: Principal = Depends(require("changerequest.approve"))):
    cr = await get_or_404(db.change_requests, cr_id, "Change request", {"status": "pending"})
    approve = body.get("decision") in ("approved", "approve") if "decision" in body else bool(body.get("approve", True))
    if not approve and not (body.get("reason") or "").strip():
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    await wf.decide(cr["workflow_instance_id"], p, "approve" if approve else "reject", body.get("reason"), ip=client_ip(request))
    if body.get("reason"):
        await db.change_requests.update_one({"_id": cr_id}, {"$set": {"decision_reason": body["reason"]}})
    return (await _enrich_crs([out(await db.change_requests.find_one({"_id": cr_id}))]))[0]


@wf.on_decision("employee.change_request")
async def _cr_decided(inst: dict, status: str, actor: str | None) -> None:
    cr = await db.change_requests.find_one({"_id": inst["record_id"]})
    if not cr or cr["status"] != "pending":
        return
    if status == "approved":
        await db.employees.update_one({"_id": cr["employee_id"]}, {"$set": {**cr["changes"], "updated_at": utcnow(), "updated_by": actor},
                                                                    "$inc": {"version": 1}})
        await svc.write_history(cr["employee_id"], "profile_change", cr["before"], cr["changes"], None, actor)
        await audit("employee.update", "employee", cr["employee_id"], actor_id=actor, before=cr["before"], after=cr["changes"],
                    meta={"change_request_id": cr["_id"]})
        await publish("employee.updated", {"employee_id": cr["employee_id"], "fields": list(cr["changes"])})
    await db.change_requests.update_one({"_id": cr["_id"]}, {"$set": {"status": status, "decided_by": actor, "decided_at": utcnow()}})


# ---- bulk import ---------------------------------------------------------------------------
IMPORT_COLUMNS = ["first_name", "last_name", "dob", "gender", "personal_phone", "official_email", "personal_email",
                  "emergency_name", "emergency_phone", "facility_code", "department_code", "designation_code", "grade_code",
                  "employment_type", "doj", "manager_employee_code", "national_id",
                  # optional
                  "employee_code", "father_name", "mother_name", "marital_status", "category", "job_title", "work_preference"]


@router.get("/employees/import/template", summary="CSV header for bulk import")
async def import_template(_: Principal = Depends(require("employee.import"))):
    return {"columns": IMPORT_COLUMNS}


@router.post("/employees/import", summary="Bulk import CSV/XLSX: dry_run=true validates only; false commits valid rows")
async def import_employees(request: Request, file: UploadFile = File(...), dry_run: bool = Query(True),
                           p: Principal = Depends(require("employee.import"))):
    raw = await file.read()
    rows = _parse_rows(raw, file.filename or "")
    facs = {f["code"]: f["_id"] for f in await db.facilities.find({}, {"code": 1}).to_list(None)}
    depts = {(d["facility_id"], d["code"]): d["_id"] for d in await db.departments.find({}, {"code": 1, "facility_id": 1}).to_list(None)}
    dess = {d["code"]: d["_id"] for d in await db.designations.find({}, {"code": 1}).to_list(None)}
    grades = {g["code"]: g["_id"] for g in await db.grades.find({}, {"code": 1}).to_list(None)}
    report = {"total": len(rows), "valid": 0, "imported": 0, "rejected": [], "rows": []}
    seen_nids: set[str] = set()
    seen_codes: set[str] = set()
    for idx, r in enumerate(rows, start=2):
        n_rejected = len(report["rejected"])
        try:
            fac_id = facs.get((r.get("facility_code") or "").upper())
            if not fac_id:
                raise ValueError("unknown facility_code")
            for col, known in (("department_code", (fac_id, (r.get("department_code") or "").upper()) in depts),
                               ("designation_code", (r.get("designation_code") or "").upper() in dess),
                               ("grade_code", (r.get("grade_code") or "").upper() in grades)):
                if not known:
                    raise ValueError(f"unknown {col} '{r.get(col) or ''}'")
            mgr = None
            if r.get("manager_employee_code"):
                m = await db.employees.find_one({"employee_code": r["manager_employee_code"]}, {"_id": 1})
                if not m:
                    raise ValueError("unknown manager_employee_code")
                mgr = m["_id"]
            body = EmployeeCreate(
                identity={"first_name": r.get("first_name"), "last_name": r.get("last_name"), "dob": r.get("dob"),
                          "gender": (r.get("gender") or "").lower(), "national_id": r.get("national_id") or None,
                          "father_name": r.get("father_name"), "mother_name": r.get("mother_name"),
                          "marital_status": r.get("marital_status")},
                contact={"personal_phone": r.get("personal_phone"), "official_email": r.get("official_email") or None,
                         "personal_email": r.get("personal_email") or None,
                         "emergency": [{"name": r["emergency_name"], "phone": r["emergency_phone"]}] if r.get("emergency_name") else []},
                employment={"facility_id": fac_id, "department_id": depts.get((fac_id, (r.get("department_code") or "").upper())),
                            "designation_id": dess.get((r.get("designation_code") or "").upper()),
                            "grade_id": grades.get((r.get("grade_code") or "").upper()),
                            "type": r.get("employment_type"), "doj": r.get("doj"), "manager_id": mgr,
                            "category": r.get("category"), "job_title": r.get("job_title"),
                            "work_preference": (r.get("work_preference") or "").lower() or None},
                employee_code=r.get("employee_code") or None)
            employment = body.employment.model_dump(mode="json")
            employment.pop("employee_code", None)
            await svc.validate_employment(employment)
            code = None
            if body.employee_code:
                code = await svc.validate_employee_code(body.employee_code)
                if code.lower() in seen_codes:
                    raise ValueError("duplicate employee_code within file")
                seen_codes.add(code.lower())
            identity = body.identity.model_dump(mode="json")
            svc._encrypt_inputs(identity, None)
            if identity.get("national_id_hash"):
                if identity["national_id_hash"] in seen_nids:
                    raise ValueError("duplicate national_id within file")
                seen_nids.add(identity["national_id_hash"])
            await svc.duplicate_check(identity, body.contact.model_dump(mode="json"))
            report["valid"] += 1
            if not dry_run:
                await ensure_seat()
                emp = {"_id": new_id(), "employee_code": code, "identity": identity, "contact": body.contact.model_dump(mode="json"),
                       "employment": employment, "clinical": {}, "statutory": {}, "custom_fields": {}, "separation": {},
                       "lifecycle_state": "pre_boarding", "is_active_identity": True, "version": 1, "created_at": utcnow(),
                       "created_by": p.user_id, "updated_at": utcnow(), "updated_by": p.user_id, "import_batch": file.filename}
                await db.employees.insert_one(emp)
                report["imported"] += 1
        except ValidationError as exc:
            report["rejected"].append({"row": idx, "errors": [f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()]})
        except Exception as exc:  # noqa: BLE001
            msg = getattr(exc, "message", None) or str(exc)
            report["rejected"].append({"row": idx, "errors": [msg]})
        rej = report["rejected"][-1] if len(report["rejected"]) > n_rejected else None
        report["rows"].append({"row": idx, "name": " ".join(filter(None, [r.get("first_name"), r.get("last_name")])) or "—",
                               "status": "error" if rej else "valid", "messages": rej["errors"] if rej else []})
    await audit("employee.import" + (".dry_run" if dry_run else ""), "employee", None, actor_id=p.user_id,
                meta={"file": file.filename, "total": report["total"], "valid": report["valid"], "imported": report["imported"]},
                ip=client_ip(request))
    return report


def _parse_rows(raw: bytes, filename: str) -> list[dict]:
    if filename.lower().endswith(".xlsx"):
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        ws = wb.active
        it = ws.iter_rows(values_only=True)
        header = [str(h).strip() if h else "" for h in next(it)]
        return [{header[i]: (str(v).strip() if v is not None else "") for i, v in enumerate(row) if i < len(header)} for row in it
                if any(v is not None for v in row)]
    text = raw.decode("utf-8-sig")
    return [{k.strip(): (v or "").strip() for k, v in row.items() if k} for row in csv.DictReader(io.StringIO(text))]
