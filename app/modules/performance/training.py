"""TrainingService — catalogue, assignments, completions (certificate), credential write-through, expiry engine.

Completing a certification writes (or renews) an `employee_credentials` record of type `training`
(pending verification, `blocking` per catalogue) so Compliance (Module 12) can gate on it.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.rbac import Principal
from app.core.utils import add_months, new_id, out, outs, today_local, utcnow
from app.modules.core_hr.documents import credential_status
from app.modules.core_hr.service import get_employee
from app.modules.performance.common import emp_ctx, ensure
from app.shared import files as file_svc, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

router = APIRouter(prefix="/perf", tags=["Performance — Training & Certification"])


class TrainingIn(BaseModel):
    code: str
    name: str
    type: str = "clinical"  # clinical | fire_safety | infection_control | general | ...
    mandatory: bool = False
    mandatory_for_roles: list[str] = []          # role codes / designation categories
    mandatory_for_designation_ids: list[str] = []
    is_certification: bool = True
    validity_months: int | None = Field(None, ge=1)
    blocking: bool = False                        # lapse blocks clinical rostering (via Compliance)
    provider: str | None = None
    description: str | None = None


class TrainingPatch(BaseModel):
    name: str | None = None
    type: str | None = None
    mandatory: bool | None = None
    mandatory_for_roles: list[str] | None = None
    mandatory_for_designation_ids: list[str] | None = None
    is_certification: bool | None = None
    validity_months: int | None = Field(None, ge=1)
    blocking: bool | None = None
    provider: str | None = None
    description: str | None = None
    active: bool | None = None
    version: int | None = None


class AssignIn(BaseModel):
    training_id: str
    employee_ids: list[str] = []
    department_id: str | None = None
    designation_ids: list[str] = []
    due_date: dt.date | None = None


class VerifyIn(BaseModel):
    decision: str = Field(pattern="^(verified|rejected)$")
    remarks: str | None = None


def _can_configure(p: Principal) -> None:
    if p.has("cycle.configure") or p.scope_of("training.assign") in ("all", "facility"):
        return
    raise Forbidden("Missing permission to manage the training catalogue", code="FORBIDDEN")


@router.post("/trainings", status_code=201, summary="Add a training to the catalogue")
async def create_training(body: TrainingIn, request: Request, p: Principal = Depends(get_principal)):
    _can_configure(p)
    if await db.trainings.find_one({"code": body.code.upper()}):
        raise Conflict("Training code already exists", code="DUPLICATE_CODE")
    if body.is_certification and not body.validity_months:
        raise BusinessRuleError("A certification needs validity_months", code="VALIDATION_ERROR")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "code": body.code.upper(), "active": True}, p.user_id)
    await db.trainings.insert_one(doc)
    await audit("perf.training.create", "training", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.get("/trainings")
async def list_trainings(mandatory: bool | None = None, active: bool = True, p: Principal = Depends(get_principal)):
    filt: dict = {"active": active}
    if mandatory is not None:
        filt["mandatory"] = mandatory
    rows = outs(await db.trainings.find(filt).sort("name", 1).to_list(500))
    # per-training record counts in the caller's training scope (own records for self-service users)
    rf: dict = ({**p.filter("training.assign")} if p.has("training.assign") else {"employee_id": p.employee_id or "__none__"})
    rf.update({"superseded": {"$ne": True}, "status": {"$ne": "cancelled"}})
    today = today_local()
    horizon = (today + dt.timedelta(days=90)).isoformat()
    stats = {r["id"]: {"assigned": 0, "valid": 0, "expiring": 0, "overdue": 0} for r in rows}
    async for rec in db.training_records.find(rf, {"training_id": 1, "status": 1, "expiry_date": 1, "due_date": 1,
                                                    "completed_at": 1}):
        s = stats.get(rec["training_id"])
        if s is None:
            continue
        s["assigned"] += 1
        st = record_ui_status(rec, today)
        if st in ("overdue", "expired"):
            s["overdue"] += 1
        elif st == "expiring" and rec.get("expiry_date") and rec["expiry_date"] <= horizon:
            s["expiring"] += 1
        elif st == "valid":
            s["valid"] += 1
    for r in rows:
        r["stats"] = stats[r["id"]]
    return rows


def record_ui_status(rec: dict, today: dt.date) -> str:
    """assigned | overdue | valid | expiring (<= 90 days) | expired — computed from dates (not only the job's flag)."""
    ts = today.isoformat()
    if not rec.get("completed_at"):
        return "overdue" if rec.get("status") == "overdue" or (rec.get("due_date") and rec["due_date"] < ts) else "assigned"
    exp = rec.get("expiry_date")
    if not exp:
        return "valid"
    if exp < ts:
        return "expired"
    return "expiring" if exp <= (today + dt.timedelta(days=90)).isoformat() else "valid"


@router.patch("/trainings/{training_id}")
async def patch_training(training_id: str, body: TrainingPatch, request: Request, p: Principal = Depends(get_principal)):
    _can_configure(p)
    before = await get_or_404(db.trainings, training_id, "Training")
    changes = body.model_dump(exclude_unset=True)
    expected = changes.pop("version", None)
    res = await update_versioned(db.trainings, training_id, changes, p.user_id, expected)
    await audit("perf.training.update", "training", training_id, actor_id=p.user_id,
                before={k: before.get(k) for k in changes}, after=changes, ip=client_ip(request))
    return out(res)


async def _latest(employee_id: str, training_id: str) -> dict | None:
    return await db.training_records.find_one({"employee_id": employee_id, "training_id": training_id,
                                               "superseded": {"$ne": True}}, sort=[("created_at", -1)])


def _new_record(emp: dict, tr: dict, actor: str | None, due_date: str | None) -> dict:
    return stamp_new({"_id": new_id(), **emp_ctx(emp), "training_id": tr["_id"], "training_code": tr["code"],
                      "name": tr["name"], "mandatory": tr.get("mandatory", False), "blocking": tr.get("blocking", False),
                      "status": "assigned", "due_date": due_date, "assigned_by": actor, "completed_at": None,
                      "expiry_date": None, "provider": None, "certificate_file_id": None, "evidence_ref": None,
                      "credential_id": None, "verification_status": None, "superseded": False,
                      "alerts_sent": [], "overdue_published": False}, actor)


@router.post("/training-records/assign", status_code=201, summary="Assign a training to employees / a department / designations")
async def assign(body: AssignIn, request: Request, p: Principal = Depends(require("training.assign"))):
    tr = await get_or_404(db.trainings, body.training_id, "Training", {"active": True})
    ors = []
    if body.employee_ids:
        ors.append({"_id": {"$in": body.employee_ids}})
    if body.department_id:
        ors.append({"employment.department_id": body.department_id})
    if body.designation_ids:
        ors.append({"employment.designation_id": {"$in": body.designation_ids}})
    if not ors:
        raise BusinessRuleError("Choose employees, a department or designations", code="VALIDATION_ERROR")
    emps = await db.employees.find({"$or": ors, "lifecycle_state": {"$in": ["probation", "confirmed", "on_notice"]}}).to_list(None)
    created = []
    for emp in emps:
        ensure(p, "training.assign", emp_ctx(emp), allow_self=False)
        cur = await _latest(emp["_id"], tr["_id"])
        if cur and cur["status"] == "assigned":
            continue
        rec = _new_record(emp, tr, p.user_id, body.due_date.isoformat() if body.due_date else None)
        await db.training_records.insert_one(rec)
        created.append(rec)
        await publish("training.assigned", {"employee_id": emp["_id"], "training_id": tr["_id"], "record_id": rec["_id"],
                                            "due_date": rec["due_date"]})
    if created:
        await notify("training.assigned", employee_ids=[r["employee_id"] for r in created], channels=("in_app", "email", "push"),
                     title=f"Training assigned: {tr['name']}", body=f"Due {body.due_date or 'as scheduled'}",
                     data={"training_id": tr["_id"]}, dedupe_key=f"perf-train-assign-{created[0]['_id']}")
    await audit("perf.training.assign", "training", tr["_id"], actor_id=p.user_id,
                after={"records": [r["_id"] for r in created]}, ip=client_ip(request))
    return outs(created)


async def _write_credential(rec: dict, tr: dict, actor: str | None) -> str:
    """Create (or renew) the `employee_credentials` record of type `training` — pending verification."""
    prev = await db.employee_credentials.find_one({"employee_id": rec["employee_id"], "type": "training",
                                                   "training_id": tr["_id"], "superseded": {"$ne": True}},
                                                  sort=[("created_at", -1)])
    cred = {"_id": new_id(), "employee_id": rec["employee_id"], "type": "training", "name": tr["name"],
            "number": rec.get("certificate_number"), "issuing_authority": rec.get("provider"),
            "issue_date": rec["completed_at"], "expiry_date": rec.get("expiry_date"),
            "verification_status": "pending", "verified_by": None, "verified_at": None,
            "mandatory": tr.get("mandatory", False), "blocking": tr.get("blocking", False),
            "renews": prev["_id"] if prev else None, "superseded": False, "source": "performance",
            "training_id": tr["_id"], "training_record_id": rec["_id"], "evidence_file_id": rec.get("certificate_file_id"),
            "submitted_by": actor, "created_at": utcnow()}
    cred["status"] = credential_status(cred)
    await db.employee_credentials.insert_one(cred)
    await audit("credential.add", "employee_credential", cred["_id"], actor_id=actor,
                after={**cred, "source": "performance"})
    return cred["_id"]


async def complete(rec: dict | None, emp: dict, tr: dict, *, completed_on: dt.date, provider: str | None,
                   certificate_number: str | None, upload: UploadFile | None, actor: Principal) -> dict:
    if completed_on > today_local():
        raise BusinessRuleError("completed_on cannot be in the future", code="VALIDATION_ERROR")
    if tr.get("is_certification") and upload is None:
        raise BusinessRuleError("A certificate file is required for a certification", code="CERTIFICATE_REQUIRED")
    if rec is None:
        rec = _new_record(emp, tr, actor.user_id, None)
        rec["assigned_by"] = None
        await db.training_records.insert_one(rec)
    elif rec["status"] in ("completed", "expiring", "expired") and not rec.get("superseded"):
        if rec.get("completed_at") and completed_on.isoformat() <= rec["completed_at"]:
            raise BusinessRuleError(f"A renewal must be later than the last completion ({rec['completed_at']})", code="VALIDATION_ERROR")
        rec = _new_record(emp, tr, actor.user_id, None)      # renewal: new record, the old one is superseded below
        await db.training_records.insert_one(rec)
    elif rec["status"] not in ("assigned", "overdue"):
        raise BusinessRuleError(f"Training record is already {rec['status']}", code="INVALID_STATE")
    file_id = None
    if upload is not None:
        stored = await file_svc.save_upload(upload, owner_type="training_record", owner_id=rec["_id"], uploaded_by=actor.user_id)
        file_id = stored["_id"]
    expiry = add_months(completed_on, tr["validity_months"]).isoformat() if tr.get("validity_months") else None
    status = "completed"
    if expiry and expiry < today_local().isoformat():
        status = "expired"
    sets = {"status": status, "completed_at": completed_on.isoformat(), "expiry_date": expiry, "provider": provider,
            "certificate_number": certificate_number, "certificate_file_id": file_id, "evidence_ref": file_id,
            "verification_status": "pending", "completed_by": actor.user_id, "updated_at": utcnow()}
    rec.update(sets)
    if tr.get("is_certification") or tr.get("validity_months"):
        sets["credential_id"] = rec["credential_id"] = await _write_credential(rec, tr, actor.user_id)
    await db.training_records.update_one({"_id": rec["_id"]}, {"$set": sets, "$inc": {"version": 1}})
    # renewal: earlier records for the same training are superseded (clears their expiry flags)
    await db.training_records.update_many({"employee_id": emp["_id"], "training_id": tr["_id"], "_id": {"$ne": rec["_id"]},
                                           "superseded": {"$ne": True}, "status": {"$ne": "assigned"}},
                                          {"$set": {"superseded": True, "renewed_by": rec["_id"]}})
    await db.training_records.update_many({"employee_id": emp["_id"], "training_id": tr["_id"], "_id": {"$ne": rec["_id"]},
                                           "status": {"$in": ["assigned", "overdue"]}},
                                          {"$set": {"superseded": True, "status": "cancelled", "renewed_by": rec["_id"]}})
    await publish("training.completed", {"employee_id": emp["_id"], "training_id": tr["_id"], "record_id": rec["_id"],
                                         "credential_id": rec.get("credential_id"), "expiry_date": expiry})
    await audit("perf.training.complete", "training_record", rec["_id"], actor_id=actor.user_id, after=sets)
    return await db.training_records.find_one({"_id": rec["_id"]})


def _rec_out(r: dict) -> dict:
    d = out(r)
    d["certificate_url"] = file_svc.signed_url(r["certificate_file_id"]) if r.get("certificate_file_id") else None
    return d


def _completion_access(p: Principal, emp: dict) -> None:
    if emp["_id"] == p.employee_id:
        return  # employees complete their own training
    ensure(p, "training.assign", emp_ctx(emp), allow_self=False)


@router.post("/training-records/{record_id}/complete", summary="Record completion of an assigned training (certificate upload)")
async def complete_assigned(record_id: str, _request: Request, completed_on: dt.date = Form(...), provider: str | None = Form(None),
                            certificate_number: str | None = Form(None), file: UploadFile | None = File(None),
                            p: Principal = Depends(get_principal)):
    rec = await get_or_404(db.training_records, record_id, "Training record")
    emp = await get_employee(rec["employee_id"])
    _completion_access(p, emp)
    tr = await get_or_404(db.trainings, rec["training_id"], "Training")
    res = await complete(rec, emp, tr, completed_on=completed_on, provider=provider, certificate_number=certificate_number,
                         upload=file, actor=p)
    return _rec_out(res)


@router.post("/training-records", status_code=201, summary="Record a completed training (no prior assignment)")
async def record_completion(_request: Request, employee_id: str = Form(...), training_id: str = Form(...),
                            completed_on: dt.date = Form(...), provider: str | None = Form(None),
                            certificate_number: str | None = Form(None), file: UploadFile | None = File(None),
                            p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id)
    _completion_access(p, emp)
    tr = await get_or_404(db.trainings, training_id, "Training", {"active": True})
    cur = await _latest(employee_id, training_id)
    rec = cur if cur and cur["status"] in ("assigned", "overdue") else None
    res = await complete(rec, emp, tr, completed_on=completed_on, provider=provider, certificate_number=certificate_number,
                         upload=file, actor=p)
    return _rec_out(res)


@router.post("/training-records/{record_id}/verify", summary="Verify a training completion (and its credential)")
async def verify(record_id: str, body: VerifyIn, request: Request, p: Principal = Depends(require("training.assign"))):
    rec = await get_or_404(db.training_records, record_id, "Training record")
    if rec["employee_id"] == p.employee_id or rec.get("completed_by") == p.user_id:
        raise Forbidden("You cannot verify a completion you recorded or your own", code="SELF_VERIFICATION_FORBIDDEN")
    ensure(p, "training.assign", rec, allow_self=False)
    if rec.get("verification_status") != "pending":
        raise BusinessRuleError("Nothing pending verification", code="INVALID_STATE")
    if body.decision == "rejected" and not body.remarks:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    sets = {"verification_status": body.decision, "verified_by": p.user_id, "verified_at": utcnow(), "remarks": body.remarks}
    await db.training_records.update_one({"_id": record_id}, {"$set": sets})
    if rec.get("credential_id"):
        cred = await db.employee_credentials.find_one({"_id": rec["credential_id"]})
        if cred and cred.get("verification_status") == "pending":
            cred.update(sets)
            await db.employee_credentials.update_one({"_id": cred["_id"]}, {"$set": {**sets, "status": credential_status(cred)}})
            if body.decision == "verified":
                if cred.get("renews"):
                    await db.employee_credentials.update_one({"_id": cred["renews"]}, {"$set": {"superseded": True}})
                await publish("credential.verified", {"employee_id": cred["employee_id"], "credential_id": cred["_id"],
                                                      "type": "training", "expiry_date": cred.get("expiry_date"),
                                                      "blocking": cred.get("blocking", False), "renews": cred.get("renews")})
    await audit(f"perf.training.{body.decision}", "training_record", record_id, actor_id=p.user_id, after=sets,
                ip=client_ip(request))
    return _rec_out(await db.training_records.find_one({"_id": record_id}))


@router.get("/training-records")
async def list_records(employee_id: str | None = None, status: str | None = None, training_id: str | None = None,
                       include_superseded: bool = False, p: Principal = Depends(get_principal)):
    if employee_id and employee_id == p.employee_id:
        filt: dict = {"employee_id": employee_id}
    else:
        filt = p.filter("training.assign")
        if employee_id:
            filt["employee_id"] = employee_id
    if status:
        filt["status"] = {"$in": status.split(",")}
    if training_id:
        filt["training_id"] = training_id
    if not include_superseded:
        filt["superseded"] = {"$ne": True}
    return await _decorate([_rec_out(r) for r in await db.training_records.find(filt).sort("created_at", -1).to_list(1000)])


@router.get("/training-records/me")
async def my_records(p: Principal = Depends(get_principal)):
    rows = await db.training_records.find({"employee_id": p.employee_id or "__none__", "superseded": {"$ne": True}}).to_list(None)
    return await _decorate([_rec_out(r) for r in rows])


async def _decorate(rows: list[dict]) -> list[dict]:
    """Employee ref, catalogue type, verifier name and UI status for list screens."""
    from app.modules.performance.views import briefs, user_names
    refs = await briefs([r["employee_id"] for r in rows])
    names = await user_names([r.get("verified_by") for r in rows])
    trs = {t["_id"]: t for t in await db.trainings.find({"_id": {"$in": list({r["training_id"] for r in rows})}},
                                                        {"type": 1, "is_certification": 1}).to_list(None)}
    files = {f["_id"]: f.get("filename") or f.get("name") for f in await db.files.find(
        {"_id": {"$in": [r["certificate_file_id"] for r in rows if r.get("certificate_file_id")]}},
        {"filename": 1, "name": 1}).to_list(None)}
    today = today_local()
    for r in rows:
        r["employee"] = refs.get(r["employee_id"])
        r["training_type"] = (trs.get(r["training_id"]) or {}).get("type")
        r["verified_by_name"] = names.get(r.get("verified_by"))
        r["evidence_name"] = files.get(r.get("certificate_file_id"))
        r["ui_status"] = record_ui_status(r, today)
    return rows


# ---- expiry engine ------------------------------------------------------------------------------
async def _recipients(rec: dict) -> tuple[list[str], list[str]]:
    emp = await db.employees.find_one({"_id": rec["employee_id"]}, {"employment.manager_id": 1})
    mgr = (emp or {}).get("employment", {}).get("manager_id")
    return [rec["employee_id"]] + ([mgr] if mgr else []), await users_with_role("hr_manager", rec.get("facility_id"))


async def expiry_scan() -> dict:
    """90/60/30-day alerts (configurable); lapse -> status expired + `training.overdue` (once per record);
    assigned-but-not-completed past due date -> overdue + `training.overdue`."""
    leads = sorted((await policy.value("performance.general")).get("training_expiry_lead_days", [90, 60, 30]))
    today = today_local()
    ts = today.isoformat()
    stats = {"alerts": 0, "overdue": 0}
    horizon = (today + dt.timedelta(days=max(leads))).isoformat()
    async for rec in db.training_records.find({"superseded": {"$ne": True}, "expiry_date": {"$ne": None, "$lte": horizon},
                                               "status": {"$in": ["completed", "expiring", "expired"]}}):
        emp_ids, hr = await _recipients(rec)
        days_left = (dt.date.fromisoformat(rec["expiry_date"]) - today).days
        if days_left < 0:
            if not rec.get("overdue_published"):
                await db.training_records.update_one({"_id": rec["_id"]}, {"$set": {"status": "expired", "overdue_published": True,
                                                                                    "expired_at": utcnow()}})
                await publish("training.overdue", {"employee_id": rec["employee_id"], "training_id": rec["training_id"],
                                                   "credential_id": rec.get("credential_id"), "record_id": rec["_id"],
                                                   "reason": "expired", "blocking": rec.get("blocking", False)})
                await notify("training.overdue", employee_ids=emp_ids, user_ids=hr, channels=("in_app", "email", "push"),
                             title=f"{rec['name']} has expired", body=f"Expired on {rec['expiry_date']}",
                             data={"record_id": rec["_id"], "employee_id": rec["employee_id"]}, system=True,
                             dedupe_key=f"training-overdue-{rec['_id']}")
                stats["overdue"] += 1
            continue
        for lead in leads:
            if days_left <= lead:
                if lead not in rec.get("alerts_sent", []):
                    sent = await notify("training.expiring", employee_ids=emp_ids, user_ids=hr, channels=("in_app", "email", "push"),
                                        title=f"{rec['name']} expires in {days_left} days", body=f"Expiry date {rec['expiry_date']}",
                                        data={"record_id": rec["_id"], "employee_id": rec["employee_id"], "days_left": days_left,
                                              "lead_days": lead},
                                        dedupe_key=f"training-exp-{rec['_id']}-{lead}")
                    await db.training_records.update_one({"_id": rec["_id"]}, {"$set": {"status": "expiring"},
                                                                               "$addToSet": {"alerts_sent": lead}})
                    stats["alerts"] += sent
                break
    async for rec in db.training_records.find({"superseded": {"$ne": True}, "status": "assigned",
                                               "due_date": {"$ne": None, "$lt": ts}}):
        await db.training_records.update_one({"_id": rec["_id"]}, {"$set": {"status": "overdue", "overdue_published": True}})
        await publish("training.overdue", {"employee_id": rec["employee_id"], "training_id": rec["training_id"],
                                           "credential_id": None, "record_id": rec["_id"], "reason": "not_completed",
                                           "blocking": rec.get("blocking", False)})
        emp_ids, hr = await _recipients(rec)
        await notify("training.overdue", employee_ids=emp_ids, user_ids=hr, channels=("in_app", "email", "push"),
                     title=f"{rec['name']} is overdue", body=f"Was due {rec['due_date']}",
                     data={"record_id": rec["_id"]}, dedupe_key=f"training-overdue-{rec['_id']}")
        stats["overdue"] += 1
    return stats
