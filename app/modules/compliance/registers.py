"""Module 12 — audit packs (NABH/JCI evidence), retention & legal hold, ISO compliance (31.14), reports."""
from __future__ import annotations

import csv
import datetime as dt
import io
import zipfile

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, Conflict, NotFound
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import add_months, new_id, out, outs, parse_date, today_local, utcnow
from app.modules.compliance.router import scope_filter, scoped_employee_ids
from app.modules.core_hr.documents import credential_status
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.core_hr.service import employee_brief, full_name
from app.shared import files as file_svc
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(prefix="/compliance", tags=["Compliance — Registers, Audit Packs, Retention & ISO"])

register_indexes("audit_pack_jobs", [IndexModel([("status", ASCENDING), ("created_at", ASCENDING)])])
register_indexes("retention_policies", [IndexModel([("record_type", ASCENDING), ("active", ASCENDING)])])
register_indexes("legal_holds", [IndexModel([("status", ASCENDING), ("record_type", ASCENDING)])])
register_indexes("compliance_items", [IndexModel([("next_review_date", ASCENDING), ("status", ASCENDING)])])
register_indexes("compliance_certificates", [IndexModel([("expiry_date", ASCENDING)])])
register_indexes("compliance_findings", [IndexModel([("status", ASCENDING), ("due_date", ASCENDING)])])

DATE = r"^\d{4}-\d{2}-\d{2}$"


def _csv(rows: list[dict], headers: list[str]) -> bytes:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=headers, extrasaction="ignore")
    w.writeheader()
    for r in rows:
        w.writerow({h: ("" if r.get(h) is None else r.get(h)) for h in headers})
    return buf.getvalue().encode("utf-8-sig")


# ---- audit packs --------------------------------------------------------------------------------------
SECTIONS = ("staff", "credentials", "trainings", "documents", "acknowledgements", "fitness_blocks", "compliance_status")


class AuditPackIn(BaseModel):
    name: str | None = Field(None, max_length=120)
    standard: str = Field("NABH", pattern="^(NABH|JCI|ISO|STATUTORY|CUSTOM)$")
    facility_id: str | None = None
    department_id: str | None = None
    as_of: str | None = Field(None, pattern=DATE, description="Snapshot date (default today)")
    sections: list[str] = Field(default_factory=lambda: list(SECTIONS))


async def build_audit_pack(job: dict) -> dict:
    as_of = job["as_of"]
    filt: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}
    if job.get("facility_id"):
        filt["employment.facility_id"] = job["facility_id"]
    if job.get("department_id"):
        filt["employment.department_id"] = job["department_id"]
    emps = await db.employees.find(filt, {"employee_code": 1, "identity": 1, "employment": 1}).to_list(None)
    ids = [e["_id"] for e in emps]
    code = {e["_id"]: e.get("employee_code") for e in emps}
    name = {e["_id"]: full_name(e) for e in emps}
    depts = {d["_id"]: d["name"] for d in await db.departments.find({}, {"name": 1}).to_list(None)}
    desig = {d["_id"]: d["name"] for d in await db.designations.find({}, {"name": 1}).to_list(None)}
    files: dict[str, bytes] = {}
    counts: dict[str, int] = {}
    secs = [s for s in job["sections"] if s in SECTIONS]

    def base(eid):
        return {"employee_code": code.get(eid), "employee_name": name.get(eid)}

    if "staff" in secs:
        rows = [{**base(e["_id"]), "department": depts.get(e["employment"].get("department_id")),
                 "designation": desig.get(e["employment"].get("designation_id")), "employment_type": e["employment"].get("type"),
                 "doj": e["employment"].get("doj")} for e in emps]
        files["staff_register.csv"] = _csv(rows, ["employee_code", "employee_name", "department", "designation", "employment_type", "doj"])
        counts["staff"] = len(rows)
    creds = await db.employee_credentials.find({"employee_id": {"$in": ids}, "purged": {"$ne": True}}).to_list(None)
    creds = [c for c in creds if (c.get("created_at") is None or c["created_at"].date().isoformat() <= as_of)]
    for key, pick in (("credentials", lambda c: c.get("type") != "training"), ("trainings", lambda c: c.get("type") == "training")):
        if key in secs:
            rows = [{**base(c["employee_id"]), "type": c.get("type"), "name": c.get("name"), "number": c.get("number"),
                     "issuing_body": c.get("issuing_body"), "issue_date": c.get("issue_date"), "expiry_date": c.get("expiry_date"),
                     "verification_status": c.get("verification_status"), "primary_source_confirmed": c.get("primary_source_confirmed"),
                     "valid_on_as_of": bool(c.get("verification_status") == "verified" and (not c.get("expiry_date") or c["expiry_date"] >= as_of)),
                     "status": credential_status(c), "superseded": bool(c.get("superseded"))} for c in creds if pick(c)]
            files[f"{key}.csv"] = _csv(rows, ["employee_code", "employee_name", "type", "name", "number", "issuing_body", "issue_date",
                                              "expiry_date", "verification_status", "primary_source_confirmed", "valid_on_as_of", "status", "superseded"])
            counts[key] = len(rows)
    if "documents" in secs:
        docs = await db.employee_documents.find({"employee_id": {"$in": ids}, "deleted": {"$ne": True}, "superseded": {"$ne": True}}).to_list(None)
        rows = [{**base(d["employee_id"]), "document_type": d.get("document_type"), "version": d.get("version"),
                 "verification_status": d.get("verification_status"), "expiry_date": d.get("expiry_date"), "sha256": d.get("sha256")} for d in docs]
        files["employee_documents.csv"] = _csv(rows, ["employee_code", "employee_name", "document_type", "version", "verification_status",
                                                      "expiry_date", "sha256"])
        counts["documents"] = len(rows)
    if "acknowledgements" in secs:
        acks = await db.acknowledgements.find({"employee_id": {"$in": ids}}).to_list(None)
        titles = {d["_id"]: d["title"] for d in await db.documents.find({}, {"title": 1}).to_list(None)}
        rows = [{**base(a["employee_id"]), "document": titles.get(a["document_id"]), "version_no": a.get("version_no"), "status": a["status"],
                 "acknowledged_at": a.get("acknowledged_at"), "doc_hash": (a.get("evidence") or {}).get("doc_hash")} for a in acks]
        files["acknowledgements.csv"] = _csv(rows, ["employee_code", "employee_name", "document", "version_no", "status", "acknowledged_at", "doc_hash"])
        counts["acknowledgements"] = len(rows)
    if "fitness_blocks" in secs:
        blocks = await db.fitness_blocks.find({"employee_id": {"$in": ids}}).to_list(None)
        rows = [{**base(b["employee_id"]), "requirement": b.get("requirement_name"), "reason": b.get("reason"), "status": b["status"],
                 "raised_at": b.get("raised_at"), "cleared_at": b.get("cleared_at"), "cleared_by_method": b.get("cleared_by_method"),
                 "override_reason": b.get("override_reason")} for b in blocks]
        files["fitness_blocks.csv"] = _csv(rows, ["employee_code", "employee_name", "requirement", "reason", "status", "raised_at",
                                                  "cleared_at", "cleared_by_method", "override_reason"])
        counts["fitness_blocks"] = len(rows)
    if "compliance_status" in secs:
        sts = await db.compliance_status.find({"employee_id": {"$in": ids}}).to_list(None)
        rows = [{**base(s["employee_id"]), "state": s["state"], "non_compliant": "; ".join(s.get("non_compliant", [])),
                 "expiring": "; ".join(f"{x['name']} ({x['expiry_date']})" for x in s.get("expiring", [])),
                 "evaluated_at": s.get("evaluated_at")} for s in sts]
        files["compliance_status.csv"] = _csv(rows, ["employee_code", "employee_name", "state", "non_compliant", "expiring", "evaluated_at"])
        counts["compliance_status"] = len(rows)
    manifest = (f"standard={job['standard']}\nas_of={as_of}\nfacility_id={job.get('facility_id') or 'all'}\n"
                f"department_id={job.get('department_id') or 'all'}\ngenerated_at={utcnow().isoformat()}\n"
                + "".join(f"{k}={v}\n" for k, v in counts.items()))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("MANIFEST.txt", manifest)
        for fname, data in files.items():
            z.writestr(fname, data)
    stored = await file_svc.save_bytes(buf.getvalue(), filename=f"audit-pack-{job['standard']}-{as_of}.zip",
                                       content_type="application/zip", owner_type="audit_pack", owner_id=job["_id"],
                                       uploaded_by=job.get("created_by"))
    return {"file_id": stored["_id"], "sha256": stored["sha256"], "size": stored["size"], "counts": counts, "files": sorted(files)}


@router.post("/audit-packs", status_code=201, summary="Create an audit-pack job (snapshot, CSVs zipped)")
async def create_audit_pack(body: AuditPackIn, request: Request, p: Principal = Depends(require("compliance.auditpack"))):
    bad = [s for s in body.sections if s not in SECTIONS]
    if bad:
        raise BusinessRuleError(f"Unknown sections {bad}; allowed {SECTIONS}", code="VALIDATION_ERROR")
    if body.facility_id:
        g = p.require("compliance.auditpack")
        if g.scope == "facility" and body.facility_id not in g.facility_ids:
            raise NotFound("Facility not found", code="NOT_FOUND")
    job = stamp_new({"_id": new_id(), **body.model_dump(), "as_of": body.as_of or today_local().isoformat(), "status": "running",
                     "started_at": utcnow()}, p.user_id)
    await db.audit_pack_jobs.insert_one(job)
    try:  # small enough to compile inline; move to a worker queue for very large facilities
        res = await build_audit_pack(job)
        await db.audit_pack_jobs.update_one({"_id": job["_id"]}, {"$set": {"status": "completed", "completed_at": utcnow(), **res}})
        await publish("auditpack.ready", {"job_id": job["_id"], "file_id": res["file_id"], "requested_by": p.user_id})
    except Exception as exc:
        await db.audit_pack_jobs.update_one({"_id": job["_id"]}, {"$set": {"status": "failed", "error": str(exc)[:500]}})
        raise
    await audit("compliance.auditpack.create", "audit_pack_job", job["_id"], actor_id=p.user_id,
                after={"standard": body.standard, "as_of": job["as_of"], "facility_id": body.facility_id}, ip=client_ip(request))
    return await _pack_out(await db.audit_pack_jobs.find_one({"_id": job["_id"]}))


SECTION_INFO = {"staff": ("staff_register.csv", "Staff register (department, designation, type, DOJ)"),
                "credentials": ("credentials.csv", "Credential register with verification and validity on the as-of date"),
                "trainings": ("trainings.csv", "Mandatory training records"),
                "documents": ("employee_documents.csv", "Current employee documents with verification status and hash"),
                "acknowledgements": ("acknowledgements.csv", "Policy acknowledgements with document hash"),
                "fitness_blocks": ("fitness_blocks.csv", "Fitness-to-work blocks raised / cleared / overridden"),
                "compliance_status": ("compliance_status.csv", "Per-employee compliance state")}


async def _pack_out(job: dict) -> dict:
    r = out(job)
    r["download_url"] = file_svc.signed_url(job["file_id"]) if job.get("file_id") and job["status"] == "completed" else None
    fac = await db.facilities.find_one({"_id": job.get("facility_id")}, {"name": 1}) if job.get("facility_id") else None
    dep = await db.departments.find_one({"_id": job.get("department_id")}, {"name": 1}) if job.get("department_id") else None
    creator = await db.users.find_one({"_id": job.get("created_by")}, {"employee_id": 1, "email": 1}) if job.get("created_by") else None
    cname = None
    if creator:
        e = await db.employees.find_one({"_id": creator.get("employee_id")}, {"identity": 1}) if creator.get("employee_id") else None
        cname = full_name(e) if e else creator.get("email")
    counts = job.get("counts") or {}
    r.update({"name": job.get("name") or f"{job['standard']} audit pack — {job['as_of']}",
              "facility_name": (fac or {}).get("name") or "All facilities", "department_name": (dep or {}).get("name"),
              "ui_status": {"completed": "ready", "running": "compiling", "failed": "failed"}.get(job["status"], "queued"),
              "progress": 100 if job["status"] in ("completed", "failed") else 50, "created_by_name": cname,
              "manifest": [{"name": SECTION_INFO[s][0], "records": counts.get(s, 0), "description": SECTION_INFO[s][1]}
                           for s in job.get("sections", []) if s in SECTION_INFO and s in counts]})
    return r


@router.get("/audit-packs")
async def list_audit_packs(params: PageParams = Depends(page_params), _: Principal = Depends(require("compliance.auditpack"))):
    page = await paginate(db.audit_pack_jobs, {"purged": {"$ne": True}}, params)
    raw = {j["_id"]: j for j in await db.audit_pack_jobs.find({"_id": {"$in": [i["id"] for i in page["items"]]}}).to_list(None)}
    page["items"] = [await _pack_out(raw[i["id"]]) for i in page["items"]]
    return page


@router.post("/audit-packs/{job_id}/export", summary="Fresh signed download link for the pack ZIP (audited export)")
async def export_audit_pack(job_id: str, request: Request, p: Principal = Depends(require("compliance.auditpack"))):
    job = await get_or_404(db.audit_pack_jobs, job_id, "Audit pack")
    if job["status"] != "completed" or not job.get("file_id"):
        raise Conflict(f"Audit pack is {job['status']}", code="INVALID_STATE")
    await audit("compliance.auditpack.export", "audit_pack_job", job_id, actor_id=p.user_id, ip=client_ip(request),
                after={"sha256": job.get("sha256"), "standard": job.get("standard"), "as_of": job.get("as_of")})
    f = await db.files.find_one({"_id": job["file_id"]}, {"filename": 1})
    return {"url": file_svc.signed_url(job["file_id"]), "expires_in": 300, "file_name": (f or {}).get("filename"),
            "sha256": job.get("sha256")}


@router.get("/audit-packs/{job_id}", summary="Job status + signed download URL (audited)")
async def get_audit_pack(job_id: str, request: Request, p: Principal = Depends(require("compliance.auditpack"))):
    job = await get_or_404(db.audit_pack_jobs, job_id, "Audit pack")
    await audit("compliance.auditpack.download", "audit_pack_job", job_id, actor_id=p.user_id, ip=client_ip(request))
    return await _pack_out(job)


# ---- retention & legal hold ---------------------------------------------------------------------------
RECORD_TYPES = {  # record_type -> (collection, basis date field, employee field)
    "employee_documents": ("employee_documents", "uploaded_at", "employee_id"),
    "employee_credentials": ("employee_credentials", "created_at", "employee_id"),
    "documents": ("documents", "created_at", None),
    "acknowledgements": ("acknowledgements", "created_at", "employee_id"),
    "signature_requests": ("signature_requests", "created_at", None),
    "audit_pack_jobs": ("audit_pack_jobs", "created_at", None),
    "compliance_findings": ("compliance_findings", "created_at", None),
}


class RetentionPolicyIn(BaseModel):
    name: str
    record_type: str
    retain_years: int = Field(..., ge=0, le=100)
    only_superseded: bool = Field(False, description="Only purge superseded/historical versions")
    erasure_exempt: bool = Field(False, description="Statutory/clinical: never purged (documented exemption)")
    notes: str | None = None


class LegalHoldIn(BaseModel):
    reason: str = Field(..., min_length=5)
    record_type: str | None = Field(None, description="Limit to a record type (None = all types)")
    employee_id: str | None = None
    record_id: str | None = None
    case_ref: str | None = None


@router.get("/retention/policies")
async def list_retention(_: Principal = Depends(require("compliance.retention.manage"))):
    return outs(await db.retention_policies.find({"active": True}).to_list(None))


@router.post("/retention/policies", status_code=201)
async def create_retention(body: RetentionPolicyIn, request: Request, p: Principal = Depends(require("compliance.retention.manage"))):
    if body.record_type not in RECORD_TYPES:
        raise BusinessRuleError(f"record_type must be one of {sorted(RECORD_TYPES)}", code="VALIDATION_ERROR")
    await db.retention_policies.update_many({"record_type": body.record_type, "active": True},
                                            {"$set": {"active": False, "superseded_at": utcnow()}})
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "active": True}, p.user_id)
    await db.retention_policies.insert_one(doc)
    await audit("compliance.retention.policy", "retention_policy", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.get("/legal-holds")
async def list_holds(status: str = "active", _: Principal = Depends(require("compliance.retention.manage"))):
    return outs(await db.legal_holds.find({"status": status}).sort("created_at", -1).to_list(None))


@router.post("/legal-holds", status_code=201)
async def create_hold(body: LegalHoldIn, request: Request, p: Principal = Depends(require("compliance.retention.manage"))):
    if not (body.employee_id or body.record_id or body.record_type):
        raise BusinessRuleError("A hold needs employee_id, record_id or record_type", code="VALIDATION_ERROR")
    if body.record_type and body.record_type not in RECORD_TYPES:
        raise BusinessRuleError(f"record_type must be one of {sorted(RECORD_TYPES)}", code="VALIDATION_ERROR")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "status": "active"}, p.user_id)
    await db.legal_holds.insert_one(doc)
    await audit("compliance.legal_hold.place", "legal_hold", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.post("/legal-holds/{hold_id}/release")
async def release_hold(hold_id: str, body: LegalHoldIn, request: Request, p: Principal = Depends(require("compliance.retention.manage"))):
    hold = await get_or_404(db.legal_holds, hold_id, "Legal hold")
    if hold["status"] != "active":
        raise Conflict("Hold already released", code="INVALID_STATE")
    await db.legal_holds.update_one({"_id": hold_id}, {"$set": {"status": "released", "released_at": utcnow(),
                                                                "released_by": p.user_id, "release_reason": body.reason}})
    await audit("compliance.legal_hold.release", "legal_hold", hold_id, actor_id=p.user_id, after={"reason": body.reason},
                ip=client_ip(request))
    return out(await db.legal_holds.find_one({"_id": hold_id}))


def _held(rec: dict, rtype: str, emp_field: str | None, holds: list[dict]) -> dict | None:
    for h in holds:
        if h.get("record_type") and h["record_type"] != rtype:
            continue
        if h.get("record_id") and h["record_id"] != rec["_id"]:
            continue
        if h.get("employee_id") and (not emp_field or rec.get(emp_field) != h["employee_id"]):
            continue
        return h
    return None


class RetentionRunIn(BaseModel):
    dry_run: bool = True
    record_types: list[str] | None = None
    limit: int = Field(1000, ge=1, le=10000)


@router.post("/retention/run", summary="Retention report (dry run) or soft purge; holds always win")
async def run_retention(body: RetentionRunIn, request: Request, p: Principal = Depends(require("compliance.retention.manage"))):
    run_id = new_id()
    holds = await db.legal_holds.find({"status": "active"}).to_list(None)
    report = []
    for pol in await db.retention_policies.find({"active": True}).to_list(None):
        rtype = pol["record_type"]
        if body.record_types and rtype not in body.record_types:
            continue
        coll_name, field, emp_field = RECORD_TYPES[rtype]
        entry = {"record_type": rtype, "policy_id": pol["_id"], "retain_years": pol["retain_years"], "eligible": 0,
                 "purged": 0, "skipped_hold": [], "exempt": bool(pol.get("erasure_exempt"))}
        if pol.get("erasure_exempt"):
            entry["note"] = "Statutory/clinical record type is exempt from purge"
            report.append(entry)
            continue
        today = today_local()
        cutoff_d = add_months(today, -12 * int(pol["retain_years"]))
        cutoff = dt.datetime(cutoff_d.year, cutoff_d.month, cutoff_d.day, tzinfo=dt.timezone.utc)
        filt: dict = {field: {"$lt": cutoff}, "purged": {"$ne": True}}
        if pol.get("only_superseded"):
            filt["superseded"] = True
        coll = db[coll_name]
        for rec in await coll.find(filt).limit(body.limit).to_list(None):
            h = _held(rec, rtype, emp_field, holds)
            if h:
                entry["skipped_hold"].append({"record_id": rec["_id"], "hold_id": h["_id"], "reason": h["reason"]})
                continue
            entry["eligible"] += 1
            if not body.dry_run:
                await coll.update_one({"_id": rec["_id"], "purged": {"$ne": True}},
                                      {"$set": {"purged": True, "purged_at": utcnow(), "purge_run_id": run_id, "deleted": True}})
                entry["purged"] += 1
        report.append(entry)
    run = {"_id": run_id, "dry_run": body.dry_run, "report": report, "run_by": p.user_id, "created_at": utcnow()}
    await db.retention_runs.insert_one(run)
    await audit("compliance.retention.run", "retention_run", run_id, actor_id=p.user_id,
                after={"dry_run": body.dry_run, "summary": [{k: r[k] for k in ("record_type", "eligible", "purged")} for r in report],
                       "skipped_for_hold": sum(len(r["skipped_hold"]) for r in report)}, ip=client_ip(request))
    return out(run)


# ---- 31.14 ISO & compliance items, certificates, findings ------------------------------------------------
FREQ_MONTHS = {"monthly": 1, "quarterly": 3, "half_yearly": 6, "annual": 12, "biennial": 24}


async def owner_user(owner_user_id: str | None, owner_employee_id: str | None) -> str:
    """Owner as a user id; an employee id is resolved to that employee's active login."""
    if owner_user_id:
        await get_or_404(db.users, owner_user_id, "Owner")
        return owner_user_id
    if owner_employee_id:
        u = await db.users.find_one({"employee_id": owner_employee_id, "status": "active"}, {"_id": 1})
        if not u:
            raise BusinessRuleError("The owner has no active login", code="VALIDATION_ERROR",
                                    details={"field_errors": {"owner_id": "This employee has no active login"}})
        return u["_id"]
    raise BusinessRuleError("owner_user_id or owner_employee_id is required", code="VALIDATION_ERROR")


async def _owner_refs(user_ids: set) -> dict[str, dict]:
    users = await db.users.find({"_id": {"$in": [u for u in user_ids if u]}}, {"employee_id": 1, "email": 1}).to_list(None)
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": [u.get("employee_id") for u in users if u.get("employee_id")]}},
                                                          {"identity": 1, "employee_code": 1, "employment": 1}).to_list(None)}
    depts = {d["_id"]: d["name"] for d in await db.departments.find({}, {"name": 1}).to_list(None)}
    res = {}
    for u in users:
        e = emps.get(u.get("employee_id"))
        res[u["_id"]] = {"id": e["_id"] if e else u["_id"], "employee_code": (e or {}).get("employee_code") or "",
                         "name": full_name(e) if e else u.get("email"),
                         "department": depts.get(((e or {}).get("employment") or {}).get("department_id")), "user_id": u["_id"]}
    return res


def _days(d: str | None) -> int | None:
    return (parse_date(d) - today_local()).days if d else None


async def present_items(rows: list[dict]) -> list[dict]:
    refs = await _owner_refs({r.get("owner_user_id") for r in rows} | {e.get("uploaded_by") for r in rows for e in r.get("evidence", [])})
    today = today_local().isoformat()
    res = []
    for r in rows:
        o = out(r)
        ui = "overdue" if r.get("status") != "retired" and r.get("next_review_date", "9999") < today else \
            {"active": "compliant", "under_review": "in_progress", "retired": "non_compliant"}.get(r.get("status"), "in_progress")
        if r.get("status") == "active" and not r.get("last_reviewed_at") and not r.get("evidence"):
            ui = "in_progress" if ui != "overdue" else ui
        o.update({"owner": refs.get(r.get("owner_user_id")), "owner_id": (refs.get(r.get("owner_user_id")) or {}).get("id"),
                  "control_ref": r.get("control_ref") or "", "ui_status": ui, "days_to_review": _days(r.get("next_review_date")),
                  "evidence": [{"id": e["id"], "file_name": e.get("filename"), "uploaded_at": e.get("uploaded_at"),
                                "uploaded_by_name": (refs.get(e.get("uploaded_by")) or {}).get("name"), "note": e.get("note"),
                                "version": e.get("version"), "sha256": e.get("sha256")} for e in reversed(r.get("evidence", []))]})
        res.append(o)
    return res


class ItemIn(BaseModel):
    title: str
    standard: str = Field(..., description="e.g. ISO 9001, ISO 27001, NABH, JCI")
    control_ref: str | None = None
    owner_user_id: str | None = None
    owner_employee_id: str | None = None
    review_frequency: str = Field("annual", pattern="^(monthly|quarterly|half_yearly|annual|biennial)$")
    next_review_date: str = Field(..., pattern=DATE)
    facility_id: str | None = None
    description: str | None = None


class ItemPatch(BaseModel):
    title: str | None = None
    control_ref: str | None = None
    owner_user_id: str | None = None
    owner_employee_id: str | None = None
    review_frequency: str | None = Field(None, pattern="^(monthly|quarterly|half_yearly|annual|biennial)$")
    next_review_date: str | None = Field(None, pattern=DATE)
    status: str | None = Field(None, pattern="^(active|under_review|retired)$")
    description: str | None = None


@router.get("/items")
async def list_items(status: str | None = None, standard: str | None = None, params: PageParams = Depends(page_params),
                     _: Principal = Depends(require("compliance.items.manage"))):
    filt: dict = {}
    if status:
        filt["status"] = status
    if standard:
        filt["standard"] = standard
    page = await paginate(db.compliance_items, filt, params, default_sort="next_review_date")
    raw = {i["_id"]: i for i in await db.compliance_items.find({"_id": {"$in": [x["id"] for x in page["items"]]}}).to_list(None)}
    page["items"] = await present_items([raw[x["id"]] for x in page["items"]])
    return page


@router.post("/items", status_code=201)
async def create_item(body: ItemIn, request: Request, p: Principal = Depends(require("compliance.items.manage"))):
    owner = await owner_user(body.owner_user_id, body.owner_employee_id)
    doc = stamp_new({"_id": new_id(), **body.model_dump(exclude={"owner_employee_id"}), "owner_user_id": owner,
                     "status": "active", "evidence": [], "reviews": []}, p.user_id)
    await db.compliance_items.insert_one(doc)
    await audit("compliance.item.create", "compliance_item", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return (await present_items([doc]))[0]


@router.get("/items/{item_id}")
async def get_item(item_id: str, _: Principal = Depends(require("compliance.items.manage"))):
    item = await get_or_404(db.compliance_items, item_id, "Compliance item")
    certs = await db.compliance_certificates.find({"item_id": item_id}).to_list(None)
    findings = await db.compliance_findings.find({"item_id": item_id}).to_list(None)
    return {**out(item), "certificates": [_cert_out(c) for c in certs], "findings": outs(findings)}


@router.patch("/items/{item_id}")
async def update_item(item_id: str, body: ItemPatch, request: Request, p: Principal = Depends(require("compliance.items.manage"))):
    before = await get_or_404(db.compliance_items, item_id, "Compliance item")
    changes = body.model_dump(exclude_none=True, exclude={"owner_employee_id"})
    if body.owner_employee_id and not body.owner_user_id:
        changes["owner_user_id"] = await owner_user(None, body.owner_employee_id)
    doc = await update_versioned(db.compliance_items, item_id, changes, p.user_id)
    await audit("compliance.item.update", "compliance_item", item_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return (await present_items([doc]))[0]


@router.post("/items/{item_id}/evidence", status_code=201, summary="Upload evidence (versions retained; restricted)")
async def add_item_evidence(item_id: str, request: Request, note: str | None = Form(None), file: UploadFile = File(...),
                            p: Principal = Depends(require("compliance.items.manage"))):
    item = await get_or_404(db.compliance_items, item_id, "Compliance item")
    stored = await file_svc.save_upload(file, owner_type="compliance_item", owner_id=item_id, uploaded_by=p.user_id)
    ev = {"id": new_id(), "version": len(item.get("evidence", [])) + 1, "file_id": stored["_id"], "filename": stored["filename"],
          "sha256": stored["sha256"], "note": note, "uploaded_by": p.user_id, "uploaded_at": utcnow()}
    await db.compliance_items.update_one({"_id": item_id}, {"$push": {"evidence": ev}, "$set": {"updated_at": utcnow()}})
    await audit("compliance.item.evidence", "compliance_item", item_id, actor_id=p.user_id,
                after={"version": ev["version"], "sha256": ev["sha256"]}, ip=client_ip(request))
    return {k: v for k, v in ev.items() if k != "file_id"}


class ReviewIn(BaseModel):
    outcome: str = Field(..., pattern="^(effective|partially_effective|ineffective)$")
    notes: str | None = None


@router.post("/items/{item_id}/review", summary="Record a periodic review; rolls next_review_date by the frequency")
async def review_item(item_id: str, body: ReviewIn, request: Request, p: Principal = Depends(require("compliance.items.manage"))):
    item = await get_or_404(db.compliance_items, item_id, "Compliance item")
    nxt = add_months(today_local(), FREQ_MONTHS[item["review_frequency"]]).isoformat()
    rev = {"at": utcnow(), "by": p.user_id, "outcome": body.outcome, "notes": body.notes, "previous_due": item["next_review_date"]}
    await db.compliance_items.update_one({"_id": item_id}, {"$push": {"reviews": rev}, "$set": {
        "next_review_date": nxt, "last_reviewed_at": rev["at"], "status": "active", "updated_at": utcnow()}})
    await audit("compliance.item.review", "compliance_item", item_id, actor_id=p.user_id, after=rev, ip=client_ip(request))
    return (await present_items([await db.compliance_items.find_one({"_id": item_id})]))[0]


def cert_status(c: dict, window: int = 60) -> str:
    today = today_local()
    if c.get("revoked"):
        return "revoked"
    if not c.get("expiry_date"):
        return "valid"
    exp = parse_date(c["expiry_date"])
    if exp < today:
        return "expired"
    return "expiring" if (exp - today).days <= window else "valid"


def _cert_out(c: dict) -> dict:
    r = out(c)
    r["status"] = cert_status(c)
    r["title"] = c.get("title") or f"{c.get('standard') or 'Certificate'} — {c.get('issuer')}"
    r["days_to_expiry"] = _days(c.get("expiry_date"))
    r["file_ref"] = c.get("file_name")
    r["download_url"] = file_svc.signed_url(c["file_id"]) if c.get("file_id") else None
    r.pop("file_id", None)
    return r


@router.post("/certificates", status_code=201,
             summary="Register an organisational certificate (uploading a file alone does not prove certification)")
async def create_certificate(request: Request, issuer: str = Form(...), certificate_no: str = Form(...),
                             issue_date: str = Form(...), expiry_date: str | None = Form(None), scope: str | None = Form(None),
                             standard: str | None = Form(None), item_id: str | None = Form(None),
                             owner_user_id: str | None = Form(None), file: UploadFile | None = File(None),
                             title: str | None = Form(None),
                             p: Principal = Depends(require("compliance.items.manage"))):
    for d in (issue_date, expiry_date):
        if d:
            parse_date(d)
    if expiry_date and expiry_date <= issue_date:
        raise BusinessRuleError("expiry_date must be after issue_date", code="VALIDATION_ERROR")
    if item_id:
        await get_or_404(db.compliance_items, item_id, "Compliance item")
    if await db.compliance_certificates.find_one({"issuer": issuer, "certificate_no": certificate_no, "superseded": {"$ne": True}}):
        raise Conflict("Certificate already registered", code="DUPLICATE_CODE")
    doc = {"_id": new_id(), "issuer": issuer, "certificate_no": certificate_no, "issue_date": issue_date, "expiry_date": expiry_date,
           "scope": scope, "standard": standard, "item_id": item_id, "owner_user_id": owner_user_id or p.user_id,
           "file_id": None, "verified_by_officer": False, "title": title or f"{standard or 'Certificate'} — {issuer}"}
    if file is not None and getattr(file, "filename", None):
        stored = await file_svc.save_upload(file, owner_type="compliance_certificate", owner_id=doc["_id"], uploaded_by=p.user_id)
        doc.update(file_id=stored["_id"], file_sha256=stored["sha256"], file_name=stored["filename"])
    stamp_new(doc, p.user_id)
    await db.compliance_certificates.insert_one(doc)
    await audit("compliance.certificate.create", "compliance_certificate", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return _cert_out(doc)


@router.get("/certificates")
async def list_certificates(_: Principal = Depends(require("compliance.items.manage"))):
    return [_cert_out(c) for c in await db.compliance_certificates.find({"superseded": {"$ne": True}}).sort("expiry_date", 1).to_list(None)]


@router.get("/expiring", summary="Certificates expiring + items due for review within N days")
async def expiring(days: int = Query(60, ge=1, le=730), _: Principal = Depends(require("compliance.items.manage"))):
    horizon = (today_local() + dt.timedelta(days=days)).isoformat()
    certs = await db.compliance_certificates.find({"superseded": {"$ne": True}, "expiry_date": {"$ne": None, "$lte": horizon}}).to_list(None)
    items = await db.compliance_items.find({"status": {"$ne": "retired"}, "next_review_date": {"$lte": horizon}}).to_list(None)
    return {"certificates": [_cert_out(c) for c in certs],
            "reviews_due": [{**out(i), "overdue": i["next_review_date"] < today_local().isoformat()} for i in items]}


class FindingIn(BaseModel):
    item_id: str | None = None
    source: str = Field(..., min_length=2, max_length=80,
                        description="internal_audit | external_audit | nabh | jci | iso | regulator | vulnerability | "
                                    "self_assessment, or a free-text source (e.g. 'NABH mock survey')")
    severity: str = Field(..., pattern="^(low|medium|high|critical)$")
    title: str | None = Field(None, description="defaults to the start of the description")
    description: str = Field(..., min_length=3)
    owner_user_id: str | None = None
    owner_employee_id: str | None = None
    due_date: str = Field(..., pattern=DATE)
    remediation: str | None = None


class FindingPatch(BaseModel):
    severity: str | None = Field(None, pattern="^(low|medium|high|critical)$")
    description: str | None = None
    owner_user_id: str | None = None
    owner_employee_id: str | None = None
    due_date: str | None = Field(None, pattern=DATE)
    remediation: str | None = None
    status: str | None = Field(None, pattern="^(open|in_progress)$")


class FindingCloseIn(BaseModel):
    closure_note: str = Field(..., min_length=5)
    remediation: str | None = None


@router.post("/findings", status_code=201)
async def create_finding(body: FindingIn, request: Request, p: Principal = Depends(require("compliance.items.manage"))):
    if body.item_id:
        await get_or_404(db.compliance_items, body.item_id, "Compliance item")
    owner = await owner_user(body.owner_user_id, body.owner_employee_id)
    title = body.title or (body.description[:117] + "…" if len(body.description) > 120 else body.description)
    doc = stamp_new({"_id": new_id(), **body.model_dump(exclude={"owner_employee_id"}), "title": title, "owner_user_id": owner,
                     "status": "open", "evidence": [], "closure": None}, p.user_id)
    await db.compliance_findings.insert_one(doc)
    from app.shared.notifications import notify
    await notify("compliance.finding.assigned", user_ids=[owner], channels=("in_app", "email"),
                 title=f"Finding assigned ({body.severity}): {title}", body=f"Due {body.due_date}",
                 data={"finding_id": doc["_id"]}, dedupe_key=f"finding-assigned-{doc['_id']}")
    await audit("compliance.finding.create", "compliance_finding", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return (await present_findings([doc]))[0]


async def present_findings(rows: list[dict]) -> list[dict]:
    refs = await _owner_refs({r.get("owner_user_id") for r in rows} | {(r.get("closure") or {}).get("closed_by") for r in rows})
    items = {i["_id"]: i for i in await db.compliance_items.find({"_id": {"$in": [r.get("item_id") for r in rows if r.get("item_id")]}},
                                                                  {"title": 1, "standard": 1, "control_ref": 1}).to_list(None)}
    today = today_local().isoformat()
    res = []
    for r in rows:
        o = out(r)
        it = items.get(r.get("item_id"))
        closure = r.get("closure") or {}
        ev = r.get("evidence") or []
        o.update({"owner": refs.get(r.get("owner_user_id")), "owner_id": (refs.get(r.get("owner_user_id")) or {}).get("id"),
                  "item_label": f"{it.get('standard')} {it.get('control_ref') or ''} — {it['title']}".replace("  ", " ") if it else None,
                  "closure_status": r["status"], "closed_at": closure.get("closed_at"),
                  "closed_by_name": (refs.get(closure.get("closed_by")) or {}).get("name"),
                  "evidence_ref": ev[-1].get("filename") if ev else None,
                  "evidence": [{k: v for k, v in e.items() if k != "file_id"} for e in ev],
                  "overdue": r["status"] != "closed" and r["due_date"] < today})
        res.append(o)
    return res


@router.get("/findings")
async def list_findings(status: str | None = None, severity: str | None = None, params: PageParams = Depends(page_params),
                        _: Principal = Depends(require("compliance.items.manage"))):
    filt: dict = {}
    if status:
        filt["status"] = {"$in": status.split(",")}
    if severity:
        filt["severity"] = severity
    page = await paginate(db.compliance_findings, filt, params, default_sort="due_date")
    raw = {f["_id"]: f for f in await db.compliance_findings.find({"_id": {"$in": [x["id"] for x in page["items"]]}}).to_list(None)}
    page["items"] = await present_findings([raw[x["id"]] for x in page["items"]])
    return page


@router.patch("/findings/{finding_id}")
async def update_finding(finding_id: str, body: FindingPatch, request: Request, p: Principal = Depends(require("compliance.items.manage"))):
    before = await get_or_404(db.compliance_findings, finding_id, "Finding")
    if before["status"] == "closed":
        raise Conflict("Finding is closed", code="INVALID_STATE")
    changes = body.model_dump(exclude_none=True, exclude={"owner_employee_id"})
    if body.owner_employee_id and not body.owner_user_id:
        changes["owner_user_id"] = await owner_user(None, body.owner_employee_id)
    doc = await update_versioned(db.compliance_findings, finding_id, changes, p.user_id)
    await audit("compliance.finding.update", "compliance_finding", finding_id, actor_id=p.user_id, before=before, after=doc,
                ip=client_ip(request))
    return (await present_findings([doc]))[0]


@router.post("/findings/{finding_id}/evidence", status_code=201)
async def add_finding_evidence(finding_id: str, request: Request, note: str | None = Form(None), file: UploadFile = File(...),
                               p: Principal = Depends(require("compliance.items.manage"))):
    f = await get_or_404(db.compliance_findings, finding_id, "Finding")
    if f["status"] == "closed":
        raise Conflict("Finding is closed", code="INVALID_STATE")
    stored = await file_svc.save_upload(file, owner_type="compliance_finding", owner_id=finding_id, uploaded_by=p.user_id)
    ev = {"id": new_id(), "file_id": stored["_id"], "filename": stored["filename"], "sha256": stored["sha256"], "note": note,
          "uploaded_by": p.user_id, "uploaded_at": utcnow()}
    await db.compliance_findings.update_one({"_id": finding_id}, {"$push": {"evidence": ev},
                                                                  "$set": {"status": "in_progress", "updated_at": utcnow()}})
    await audit("compliance.finding.evidence", "compliance_finding", finding_id, actor_id=p.user_id, after={"sha256": ev["sha256"]},
                ip=client_ip(request))
    return {k: v for k, v in ev.items() if k != "file_id"}


@router.post("/findings/{finding_id}/close", summary="Close with remediation + evidence (both required)")
async def close_finding(finding_id: str, body: FindingCloseIn, request: Request, p: Principal = Depends(require("compliance.items.manage"))):
    f = await get_or_404(db.compliance_findings, finding_id, "Finding")
    if f["status"] == "closed":
        raise Conflict("Finding already closed", code="INVALID_STATE")
    remediation = body.remediation or f.get("remediation")
    if not remediation:
        raise BusinessRuleError("Remediation must be recorded before closing", code="REMEDIATION_REQUIRED")
    if not f.get("evidence"):
        raise BusinessRuleError("Closure evidence must be uploaded before closing", code="EVIDENCE_REQUIRED")
    closure = {"closed_at": utcnow(), "closed_by": p.user_id, "note": body.closure_note,
               "on_time": today_local().isoformat() <= f["due_date"]}
    await db.compliance_findings.update_one({"_id": finding_id, "status": {"$ne": "closed"}},
                                            {"$set": {"status": "closed", "remediation": remediation, "closure": closure,
                                                      "updated_at": utcnow()}})
    await publish("compliance.finding.closed", {"finding_id": finding_id, "severity": f["severity"]})
    await audit("compliance.finding.close", "compliance_finding", finding_id, actor_id=p.user_id, after=closure, ip=client_ip(request))
    return (await present_findings([await db.compliance_findings.find_one({"_id": finding_id})]))[0]


# ---- reports ------------------------------------------------------------------------------------------
@router.get("/reports/{key}", summary="credential-expiry | compliance-by-department | fitness-blocks | acknowledgements | findings")
async def report(key: str, days: int = Query(90, ge=1, le=730), status: str | None = None,
                 p: Principal = Depends(require("compliance.view"))):
    allowed = await scoped_employee_ids(p, "compliance.view")
    emp_q = {"employee_id": {"$in": allowed}} if allowed is not None else {}
    today = today_local()
    if key == "credential-expiry":
        horizon = (today + dt.timedelta(days=days)).isoformat()
        rows = await db.employee_credentials.find({**emp_q, "superseded": {"$ne": True}, "expiry_date": {"$ne": None, "$lte": horizon}}
                                                  ).sort("expiry_date", 1).to_list(None)
        names = await employee_brief([r["employee_id"] for r in rows])
        out_rows = []
        for r in rows:
            left = (parse_date(r["expiry_date"]) - today).days
            bucket = "expired" if left < 0 else next(f"within_{b}" for b in (30, 60, 90, 365, 730) if left <= b)
            out_rows.append({"credential_id": r["_id"], "employee_id": r["employee_id"], "employee": names.get(r["employee_id"]),
                             "type": r.get("type"), "name": r.get("name"), "expiry_date": r["expiry_date"], "days_left": left,
                             "bucket": bucket, "status": credential_status(r)})
        summary = {b: sum(1 for r in out_rows if r["bucket"] == b) for b in ("expired", "within_30", "within_60", "within_90")}
        return {"summary": summary, "rows": out_rows}
    if key == "compliance-by-department":
        rows = await (await db.compliance_status.aggregate([
            {"$match": scope_filter(p, "compliance.view")},
            {"$group": {"_id": "$department_id", "total": {"$sum": 1},
                        **{s: {"$sum": {"$cond": [{"$eq": ["$state", s]}, 1, 0]}} for s in ("compliant", "expiring", "in_grace", "non_compliant")}}}])).to_list(None)
        depts = {d["_id"]: d.get("name") for d in await db.departments.find({}, {"name": 1}).to_list(None)}
        return [{"department_id": r["_id"], "department": depts.get(r["_id"]), **{k: v for k, v in r.items() if k != "_id"},
                 "rate": round(100 * (r["compliant"] + r["expiring"]) / r["total"], 1) if r["total"] else None} for r in rows]
    if key == "fitness-blocks":
        filt = {**emp_q, **({"status": status} if status else {})}
        rows = await db.fitness_blocks.find(filt).sort("raised_at", -1).to_list(None)
        names = await employee_brief([r["employee_id"] for r in rows])
        return [{**out(r), "employee": names.get(r["employee_id"])} for r in rows]
    if key == "acknowledgements":
        res = []
        from app.modules.compliance.esign import campaign_progress
        for camp in await db.ack_campaigns.find({} if not status else {"status": status}, {"population": 0}).to_list(None):
            res.append(await campaign_progress(camp))
        return res
    if key == "findings":
        rows = await db.compliance_findings.find({"status": {"$in": status.split(",")}} if status else {}).to_list(None)
        summary: dict = {}
        for r in rows:
            s = summary.setdefault(r["severity"], {"open": 0, "in_progress": 0, "closed": 0, "overdue": 0})
            s[r["status"]] += 1
            if r["status"] != "closed" and r["due_date"] < today.isoformat():
                s["overdue"] += 1
        return {"summary": summary, "rows": outs(rows)}
    raise NotFound("Unknown report", code="NOT_FOUND")
