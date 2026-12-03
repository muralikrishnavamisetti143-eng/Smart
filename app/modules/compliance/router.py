"""Module 12 — requirement rules, compliance status/registers, fitness-to-work gate, credential verification."""
from __future__ import annotations

import datetime as dt
import re
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, model_validator

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import new_id, out, outs, parse_date, today_local, utcnow
from app.modules.compliance import catalog, engine
from app.modules.compliance import present as pr
from app.modules.core_hr.documents import credential_status
from app.modules.core_hr.service import get_employee
from app.shared import fitness, policy
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(prefix="/compliance", tags=["Compliance — Requirements, Status & Fitness Gate"])

CREDENTIAL_TYPES = ("registration", "licence", "certification", "training", "qualification")
DATE = r"^\d{4}-\d{2}-\d{2}$"


# ---- scope helpers (shared with the other compliance routers) ------------------------------------------
def ensure_employee_access(p: Principal, perm: str, emp: dict, *, allow_self: bool = True) -> None:
    if allow_self and emp["_id"] == p.employee_id:
        return
    p.require(perm)
    e = emp.get("employment", {})
    p.ensure_access(perm, employee_id=emp["_id"], department_id=e.get("department_id"), facility_id=e.get("facility_id"))


async def scoped_employee_ids(p: Principal, perm: str) -> list[str] | None:
    """None = unrestricted; otherwise the employee ids the caller may see for `perm`."""
    g = p.require(perm)
    if g.scope == "all":
        return None
    filt = p.filter(perm, emp="_id", dept="employment.department_id", fac="employment.facility_id")
    return await db.employees.distinct("_id", filt)


def scope_filter(p: Principal, perm: str) -> dict:
    return p.filter(perm, emp="employee_id", dept="department_id", fac="facility_id")


# ---- requirement rules -----------------------------------------------------------------------------------
class AppliesTo(BaseModel):
    cadres: list[str] = Field(default_factory=list, description="designation categories: doctor, nurse, technician, admin, support")
    designation_ids: list[str] = Field(default_factory=list)
    department_ids: list[str] = Field(default_factory=list)
    department_types: list[str] = Field(default_factory=list, description="e.g. icu, ward, ot, emergency")
    facility_ids: list[str] = Field(default_factory=list)
    employment_types: list[str] = Field(default_factory=list)
    grade_ids: list[str] = Field(default_factory=list)


class RequirementIn(BaseModel):
    name: str
    kind: str = Field(..., pattern="^(credential_type|document_type|training)$")
    credential_type: str | None = Field(None, description=f"one of {CREDENTIAL_TYPES}")
    credential_name: str | None = Field(None, description="Optional exact credential name, e.g. 'BLS' (case-insensitive)")
    document_type: str | None = Field(None, description="Core HR document_type master code")
    training_code: str | None = Field(None, description="Training/certification code (matched to training credentials by name)")
    applies_to: AppliesTo = Field(default_factory=AppliesTo)
    mandatory: bool = True
    blocking: bool = Field(False, description="Non-compliance (after grace) raises a fitness-to-work block")
    strict: bool = Field(False, description="Strictly blocking: grace never applies, blocks at the instant of expiry")
    primary_source_required: bool = False
    grace_days: int = Field(0, ge=0, le=365)
    block_scope: str = Field("clinical", description="Duties blocked (vocabulary to agree with M5/M3)")
    effective_from: str | None = Field(None, pattern=DATE)
    effective_to: str | None = Field(None, pattern=DATE)
    description: str | None = None
    type_key: str | None = Field(None, description="Catalogue key (GET /compliance/credential-types or a document type "
                                                    "code); fills credential_type/credential_name/training_code/document_type")
    validity_rule: str | None = Field(None, max_length=200)

    @model_validator(mode="after")
    def _kind_fields(self):
        if self.type_key:
            return self  # resolved against the catalogue in the endpoint
        if self.kind == "credential_type" and self.credential_type not in CREDENTIAL_TYPES:
            raise ValueError(f"credential_type must be one of {CREDENTIAL_TYPES}")
        if self.kind == "document_type" and not self.document_type:
            raise ValueError("document_type is required")
        if self.kind == "training" and not self.training_code:
            raise ValueError("training_code is required")
        return self


class RequirementPatch(BaseModel):
    name: str | None = None
    applies_to: AppliesTo | None = None
    mandatory: bool | None = None
    blocking: bool | None = None
    strict: bool | None = None
    primary_source_required: bool | None = None
    grace_days: int | None = Field(None, ge=0, le=365)
    block_scope: str | None = None
    effective_from: str | None = Field(None, pattern=DATE)
    effective_to: str | None = Field(None, pattern=DATE)
    description: str | None = None
    validity_rule: str | None = Field(None, max_length=200)
    expected_version: int | None = None


async def resolve_type_key(body: RequirementIn) -> None:
    """Fill the kind-specific fields from a catalogue key (credential catalogue or document type code)."""
    if not body.type_key:
        return
    key = body.type_key
    if body.kind == "document_type":
        body.document_type = body.document_type or key
        return
    t = catalog.find_type(key, await catalog.credential_types())
    if not t:
        raise BusinessRuleError(f"Unknown credential type '{key}'", code="VALIDATION_ERROR")
    if t["type"] == "training":
        body.kind, body.training_code = "training", body.training_code or t.get("name") or t["label"]
    else:
        body.kind, body.credential_type = "credential_type", t["type"]
        body.credential_name = body.credential_name or t.get("name")
    body.primary_source_required = body.primary_source_required or bool(t.get("primary_source_required"))


CADRE_LABEL = {"doctor": "Doctors", "nurse": "Nurses", "technician": "Technicians", "admin": "Administrative",
               "support": "Support staff"}


async def present_requirements(rows: list[dict]) -> list[dict]:
    types = await catalog.credential_types()
    doc_types = await catalog.document_type_map()
    depts = {d["_id"]: d for d in await db.departments.find({}, {"code": 1, "name": 1}).to_list(None)}
    desigs = {d["_id"]: d for d in await db.designations.find({}, {"name": 1}).to_list(None)}
    counts: dict[str, list[int]] = {}
    for r in await (await db.compliance_status.aggregate([
            {"$match": {"state": {"$ne": "inactive"}}}, {"$unwind": "$items"},
            {"$group": {"_id": "$items.requirement_id", "n": {"$sum": 1},
                        "ok": {"$sum": {"$cond": [{"$in": ["$items.state", ["compliant", "expiring"]]}, 1, 0]}}}}])).to_list(None):
        counts[r["_id"]] = [r["n"], r["ok"]]
    res = []
    for req in rows:
        a = req.get("applies_to") or {}
        key = catalog.requirement_type_key(req, types)
        if req["kind"] == "document_type":
            label = (doc_types.get(key) or {}).get("name") or key
        else:
            t = catalog.find_type(key, types)
            label = (t or {}).get("label") or req.get("credential_name") or req.get("training_code") or key
        parts = []
        if a.get("cadres"):
            parts.append(", ".join(CADRE_LABEL.get(c, c) for c in a["cadres"]))
        if a.get("designation_ids"):
            parts.append(", ".join((desigs.get(d) or {}).get("name", d) for d in a["designation_ids"]))
        if a.get("department_ids"):
            parts.append(", ".join((depts.get(d) or {}).get("code", d) for d in a["department_ids"]))
        if a.get("department_types"):
            parts.append("dept type " + ", ".join(a["department_types"]))
        if a.get("employment_types"):
            parts.append(", ".join(x.replace("_", " ") for x in a["employment_types"]))
        n, ok_ = counts.get(req["_id"], [0, 0])
        r = out(req)
        r.update({"ui_kind": {"credential_type": "credential", "document_type": "document"}.get(req["kind"], "training"),
                  "type_key": key, "type_label": label, "applies_to_label": " · ".join(parts) or "All employees",
                  "validity_rule": req.get("validity_rule") or "", "grace_days": int(req.get("grace_days") or 0),
                  "applicable_count": n, "compliant_count": ok_})
        res.append(r)
    return res


@router.get("/requirements", summary="Requirements catalog (with coverage counts and display labels)")
async def list_requirements(kind: str | None = None, active: bool = True, _: Principal = Depends(require("compliance.view"))):
    filt: dict = {"active": active}
    if kind:
        filt["kind"] = kind
    return await present_requirements(await db.compliance_requirements.find(filt).sort("name", 1).to_list(None))


@router.get("/requirements/{requirement_id}")
async def get_requirement(requirement_id: str, _: Principal = Depends(require("compliance.view"))):
    req = await get_or_404(db.compliance_requirements, requirement_id, "Requirement")
    history = await db.compliance_requirement_versions.find({"requirement_id": requirement_id}).sort("version", -1).to_list(None)
    return {**out(req), "history": outs(history)}


@router.post("/requirements", status_code=201, summary="Create a requirement rule (re-evaluates the affected population)")
async def create_requirement(body: RequirementIn, request: Request, p: Principal = Depends(require("compliance.document.manage"))):
    await resolve_type_key(body)
    if body.kind == "document_type":
        code = body.document_type.upper()
        if not await db.master_values.find_one({"type": "document_type", "code": code, "active": True}):
            raise BusinessRuleError(f"Unknown document type {code}", code="VALIDATION_ERROR")
        body.document_type = code
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "effective_from": body.effective_from or today_local().isoformat(),
                     "active": True}, p.user_id)
    await db.compliance_requirements.insert_one(doc)
    await audit("compliance.requirement.create", "compliance_requirement", doc["_id"], actor_id=p.user_id, after=doc,
                ip=client_ip(request))
    result = await engine.evaluate_population(engine.population_filter(doc["applies_to"]), actor_id=p.user_id)
    return {**out(doc), "evaluation": result}


@router.patch("/requirements/{requirement_id}", summary="Update a rule (new version; previous kept for reproducibility)")
async def update_requirement(requirement_id: str, body: RequirementPatch, request: Request,
                             p: Principal = Depends(require("compliance.document.manage"))):
    before = await get_or_404(db.compliance_requirements, requirement_id, "Requirement")
    changes = body.model_dump(exclude_none=True, exclude={"expected_version"})
    await db.compliance_requirement_versions.insert_one({"_id": new_id(), "requirement_id": requirement_id,
                                                         "version": before.get("version", 1),
                                                         "snapshot": {k: v for k, v in before.items() if k != "_id"},
                                                         "superseded_at": utcnow(), "superseded_by": p.user_id})
    doc = await update_versioned(db.compliance_requirements, requirement_id, changes, p.user_id, body.expected_version)
    await audit("compliance.requirement.update", "compliance_requirement", requirement_id, actor_id=p.user_id,
                before=before, after=doc, ip=client_ip(request))
    filt = {"$or": [engine.population_filter(before.get("applies_to")), engine.population_filter(doc.get("applies_to"))]}
    result = await engine.evaluate_population(filt, actor_id=p.user_id)
    return {**out(doc), "evaluation": result}


@router.delete("/requirements/{requirement_id}", summary="Deactivate a rule (clears blocks it raised)")
async def deactivate_requirement(requirement_id: str, request: Request, p: Principal = Depends(require("compliance.document.manage"))):
    before = await get_or_404(db.compliance_requirements, requirement_id, "Requirement")
    doc = await update_versioned(db.compliance_requirements, requirement_id,
                                 {"active": False, "effective_to": today_local().isoformat()}, p.user_id)
    await audit("compliance.requirement.deactivate", "compliance_requirement", requirement_id, actor_id=p.user_id,
                before=before, after=doc, ip=client_ip(request))
    result = await engine.evaluate_population(engine.population_filter(before.get("applies_to")), actor_id=p.user_id)
    return {**out(doc), "evaluation": result}


# ---- compliance status / registers ----------------------------------------------------------------------
def _status_out(st: dict | None, brief: dict | None = None) -> dict | None:
    if not st:
        return None
    r = out(st)
    if brief is not None:
        r["employee"] = brief
    return r


@router.get("/status/me", summary="My compliance status (missing / expiring items)")
async def my_status(p: Principal = Depends(get_principal)):
    if not p.employee_id:
        raise BusinessRuleError("No employee profile linked to this login", code="NO_EMPLOYEE")
    st = await db.compliance_status.find_one({"employee_id": p.employee_id}) or await engine.evaluate_employee(p.employee_id)
    block = await fitness.active_block(p.employee_id)
    return {**(_status_out(st) or {"employee_id": p.employee_id, "state": "compliant", "items": []}),
            "fitness_block": out(block) if block and block.get("_id") else block}


@router.get("/status/employees/{employee_id}", summary="One employee's compliance status (scoped)")
async def employee_status(employee_id: str, refresh: bool = False, p: Principal = Depends(get_principal)):
    emp = await get_employee(employee_id)
    ensure_employee_access(p, "compliance.view", emp)
    st = await engine.evaluate_employee(employee_id, actor_id=p.user_id) if refresh else \
        (await db.compliance_status.find_one({"employee_id": employee_id}) or await engine.evaluate_employee(employee_id))
    blocks = await db.fitness_blocks.find({"employee_id": employee_id, "status": "active"}).to_list(None)
    return {**(_status_out(st) or {"employee_id": employee_id, "state": "inactive", "items": []}), "active_blocks": outs(blocks)}


@router.post("/status/employees/{employee_id}/evaluate", summary="Re-evaluate one employee now")
async def evaluate_one(employee_id: str, p: Principal = Depends(require("compliance.view"))):
    emp = await get_employee(employee_id)
    ensure_employee_access(p, "compliance.view", emp, allow_self=False)
    return _status_out(await engine.evaluate_employee(employee_id, actor_id=p.user_id))


@router.post("/status/evaluate", summary="Re-evaluate the whole population (also run nightly)")
async def evaluate_all(facility_id: str | None = None, p: Principal = Depends(require("compliance.document.manage"))):
    filt = {"employment.facility_id": facility_id} if facility_id else {}
    res = await engine.evaluate_population(filt, actor_id=p.user_id)
    await audit("compliance.evaluate", "compliance_status", None, actor_id=p.user_id, after=res)
    return res


@router.get("/status", summary="Compliance register (scoped)")
async def list_status(state: str | None = None, facility_id: str | None = None, department_id: str | None = None,
                      designation_id: str | None = None, params: PageParams = Depends(page_params),
                      p: Principal = Depends(require("compliance.view"))):
    filt: dict = {**scope_filter(p, "compliance.view")}
    for k, v in (("state", state), ("facility_id", facility_id), ("department_id", department_id), ("designation_id", designation_id)):
        if v:
            filt[k] = {"$in": v.split(",")} if k == "state" else v
    page = await paginate(db.compliance_status, filt, params, default_sort="employee_id")
    ctx = await pr.Ctx(p).load(employee_ids=[i["employee_id"] for i in page["items"]])
    for i in page["items"]:
        i["employee"] = ctx.emp(i["employee_id"])
    return page


@router.get("/dashboard", summary="Department / facility compliance dashboard")
async def dashboard(facility_id: str | None = None, department_id: str | None = None,
                    p: Principal = Depends(require("compliance.view"))):
    base: dict = {**scope_filter(p, "compliance.view")}
    if facility_id:
        base["facility_id"] = facility_id
    if department_id:
        base["department_id"] = department_id
    rows = await (await db.compliance_status.aggregate([{"$match": base}, {"$group": {"_id": "$state", "n": {"$sum": 1}}}])).to_list(None)
    by_state = dict.fromkeys(engine.STATES, 0)
    by_state.update({r["_id"]: r["n"] for r in rows if r["_id"]})
    total = sum(v for k, v in by_state.items() if k in engine.STATES)
    by_dept = await (await db.compliance_status.aggregate([
        {"$match": base}, {"$group": {"_id": "$department_id", "total": {"$sum": 1},
                                      "compliant": {"$sum": {"$cond": [{"$in": ["$state", ["compliant", "expiring"]]}, 1, 0]}},
                                      "non_compliant": {"$sum": {"$cond": [{"$eq": ["$state", "non_compliant"]}, 1, 0]}}}}])).to_list(None)
    depts = {d["_id"]: d.get("name") for d in await db.departments.find({"_id": {"$in": [r["_id"] for r in by_dept]}}, {"name": 1}).to_list(None)}
    emp_ids = await db.compliance_status.distinct("employee_id", base)
    today = today_local()
    t_iso = today.isoformat()
    expiring = {}
    for days in (30, 60, 90):
        expiring[f"within_{days}"] = await db.employee_credentials.count_documents({
            "employee_id": {"$in": emp_ids}, "superseded": {"$ne": True},
            "expiry_date": {"$gte": today.isoformat(), "$lte": (today + dt.timedelta(days=days)).isoformat()}})
    last = await db.compliance_status.find_one(base, sort=[("evaluated_at", 1)], projection={"evaluated_at": 1})
    # ---- extended figures for the dashboard UI (additive) ----
    creds = await db.employee_credentials.find({"employee_id": {"$in": emp_ids}, "superseded": {"$ne": True}, "purged": {"$ne": True},
                                                "$or": [{"renews": None}, {"renews": {"$exists": False}},
                                                        {"verification_status": {"$ne": "pending"}}]}).to_list(None)
    cred_counts = dict.fromkeys(("active", "expiring", "expired", "restricted", "captured", "rejected"), 0)
    blocked = set(await db.fitness_blocks.distinct("employee_id", {"employee_id": {"$in": emp_ids}, "status": "active"}))
    for c in creds:
        st_ = credential_status(c)
        cred_counts["expired" if st_ == "restricted" and c["employee_id"] not in blocked else st_] += 1
    windows = {}
    for days in (30, 60, 90):
        windows[f"d{days}"] = sum(1 for c in creds if c.get("expiry_date") and t_iso <= c["expiry_date"]
                                  <= (today + dt.timedelta(days=days)).isoformat() and c.get("verification_status") != "rejected")
    by_dept_full = await (await db.compliance_status.aggregate([
        {"$match": {**base, "state": {"$in": list(engine.STATES)}}},
        {"$group": {"_id": "$department_id", **{s: {"$sum": {"$cond": [{"$eq": ["$state", s]}, 1, 0]}} for s in engine.STATES}}}])).to_list(None)
    camps = await db.ack_campaigns.find({"status": "active"}, {"_id": 1, "document_version_id": 1}).to_list(None)
    acked = targeted = 0
    for camp in camps:
        q_ = {"campaign_id": camp["_id"], "document_version_id": camp["document_version_id"], "employee_id": {"$in": emp_ids}}
        targeted += await db.acknowledgements.count_documents({**q_, "status": {"$in": ["pending", "acknowledged"]}})
        acked += await db.acknowledgements.count_documents({**q_, "status": "acknowledged"})
    horizon90 = (today + dt.timedelta(days=90)).isoformat()
    soon = sorted([c for c in creds if c.get("expiry_date") and c["expiry_date"] <= horizon90
                   and c.get("verification_status") != "rejected"], key=lambda c: c["expiry_date"])[:10]
    pending_renewals = await db.employee_credentials.count_documents({"employee_id": {"$in": emp_ids}, "verification_status": "pending",
                                                                      "superseded": {"$ne": True}})
    total_emp = sum(by_state.get(s, 0) for s in engine.STATES)
    extended = {
        "evaluated_at": (last or {}).get("evaluated_at") or utcnow(),
        # expired but not (yet) blocking == still inside the grace window of the rules
        "credentials": {**cred_counts, "in_grace": cred_counts["expired"], "total": len(creds)},
        "employees": {**{s: by_state.get(s, 0) for s in engine.STATES}, "total": total_emp,
                      "compliant_pct": round(100 * (by_state["compliant"] + by_state["expiring"]) / total_emp) if total_emp else None},
        "expiry_windows": windows, "active_blocks": await db.fitness_blocks.count_documents({"employee_id": {"$in": emp_ids}, "status": "active"}),
        "pending_verifications": pending_renewals,
        "policy_ack": {"campaigns": len(camps), "acknowledged": acked, "targeted": targeted,
                       "pct": round(100 * acked / targeted) if targeted else None},
        "certificates_expiring_90": await db.compliance_certificates.count_documents({"superseded": {"$ne": True}, "revoked": {"$ne": True},
                                                                                     "expiry_date": {"$ne": None, "$lte": horizon90}}),
        "departments": [{"department_id": r["_id"], "department": depts.get(r["_id"]) or (await db.departments.find_one({"_id": r["_id"]}, {"name": 1}) or {}).get("name"),
                         **{s: r[s] for s in engine.STATES}} for r in by_dept_full],
        "expiring_soon": await pr.present_credentials(soon, p),
    }
    return {
        **extended,
        "total": total, "by_state": by_state,
        "compliance_rate": round(100 * (by_state["compliant"] + by_state["expiring"]) / total, 1) if total else None,
        "by_department": [{"department_id": r["_id"], "department": depts.get(r["_id"]), **{k: r[k] for k in ("total", "compliant", "non_compliant")},
                           "rate": round(100 * r["compliant"] / r["total"], 1) if r["total"] else None} for r in by_dept],
        "active_fitness_blocks": await db.fitness_blocks.count_documents({"employee_id": {"$in": emp_ids}, "status": "active"}),
        "expiring_credentials": expiring,
        "awaiting_verification": await db.employee_credentials.count_documents({"employee_id": {"$in": emp_ids}, "verification_status": "pending",
                                                                                "superseded": {"$ne": True}}),
        "outstanding_acknowledgements": await db.acknowledgements.count_documents({"employee_id": {"$in": emp_ids}, "status": "pending"}),
        "open_findings": await db.compliance_findings.count_documents({"status": {"$ne": "closed"}}),
        "oldest_evaluation_at": (last or {}).get("evaluated_at"),
    }


# ---- credentials (compliance view over Core HR's employee_credentials) ------------------------------------------
@router.get("/credentials", summary="Credential register / verification queue / expiry window (scoped)")
async def list_credentials(employee_id: str | None = None, type: str | None = None, status: str | None = None,
                           verification_status: str | None = None, expiring_within: int | None = Query(None, ge=0, le=730),
                           include_superseded: bool = False, q: str | None = None,
                           department_id: str | None = Query(None, alias="department_id"), department: str | None = None,
                           cred_type: str | None = Query(None, description="catalogue key (GET /compliance/credential-types)"),
                           include_pending_renewals: bool = False, params: PageParams = Depends(page_params),
                           p: Principal = Depends(require("compliance.view"))):
    filt: dict = {}
    and_: list[dict] = []
    allowed = await scoped_employee_ids(p, "compliance.view")
    ids = set(allowed) if allowed is not None else None
    if employee_id:
        if allowed is not None and employee_id not in allowed:
            raise Forbidden("You do not have access to this record", code="FORBIDDEN")
        ids = {employee_id}
    dept = department_id or department
    if dept:
        d_ids = set(await db.employees.distinct("_id", {"employment.department_id": dept}))
        ids = d_ids if ids is None else ids & d_ids
    if ids is not None:
        filt["employee_id"] = {"$in": sorted(ids)}
    if not include_superseded:
        filt["superseded"] = {"$ne": True}
    if not include_pending_renewals:  # a pending renewal is shown on the credential it renews
        and_.append({"$or": [{"renews": None}, {"renews": {"$exists": False}}, {"verification_status": {"$ne": "pending"}}]})
    if type:
        t = catalog.find_type(type, await catalog.credential_types())
        cred_type = cred_type or (type if t else None)
        if not t:
            filt["type"] = type
    if cred_type:
        t = catalog.find_type(cred_type, await catalog.credential_types())
        if t:
            filt["type"] = t["type"]
            if t.get("name"):
                filt["name"] = {"$regex": f"^{re.escape(t['name'])}$", "$options": "i"}
    if verification_status:
        filt["verification_status"] = verification_status
    today = today_local()
    t_iso = today.isoformat()
    lead = (today + dt.timedelta(days=90)).isoformat()
    if status:  # derived status (same rules as credential_status), not the stored snapshot
        no_or_future = {"$or": [{"expiry_date": None}, {"expiry_date": {"$exists": False}}, {"expiry_date": {"$gte": t_iso}}]}
        # "restricted" = lapsed blocking credential of an employee who is actually gated (active fitness block)
        blocked = await db.fitness_blocks.distinct("employee_id", {"status": "active"})
        cond = {
            "rejected": {"verification_status": "rejected"},
            "captured": {"verification_status": {"$nin": ["verified", "rejected"]}, **no_or_future},
            "restricted": {"verification_status": {"$ne": "rejected"}, "expiry_date": {"$lt": t_iso}, "blocking": True,
                           "employee_id": {"$in": blocked}},
            "expired": {"verification_status": {"$ne": "rejected"}, "expiry_date": {"$lt": t_iso},
                        "$or": [{"blocking": {"$ne": True}}, {"employee_id": {"$nin": blocked}}]},
            "expiring": {"verification_status": "verified", "expiry_date": {"$gte": t_iso, "$lte": lead}},
            "active": {"verification_status": "verified",
                       "$or": [{"expiry_date": None}, {"expiry_date": {"$exists": False}}, {"expiry_date": {"$gt": lead}}]},
        }.get(status)
        if cond is None:
            raise BusinessRuleError(f"Unknown status {status}", code="VALIDATION_ERROR")
        and_.append(cond)
    if expiring_within is not None:
        filt["expiry_date"] = {"$gte": t_iso, "$lte": (today + dt.timedelta(days=expiring_within)).isoformat()}
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        name_ids = await db.employees.distinct("_id", {"$or": [{"identity.first_name": rx}, {"identity.last_name": rx},
                                                               {"employee_code": rx}]})
        and_.append({"$or": [{"number": rx}, {"name": rx}, {"employee_id": {"$in": name_ids}}]})
    if and_:
        filt["$and"] = and_
    total = await db.employee_credentials.count_documents(filt)
    rows = await db.employee_credentials.find(filt).sort(params.sort_spec("expiry_date")).skip(params.skip) \
        .limit(params.page_size).to_list(None)
    return {"items": await pr.present_credentials(rows, p), "total": total, "page": params.page, "page_size": params.page_size}


class VerifyIn(BaseModel):
    decision: str = Field(..., pattern="^(verified|rejected)$")
    method: str = Field("document_review", pattern="^(document_review|primary_source|registry_api|manual_attestation)$")
    remarks: str | None = None
    primary_source_confirmed: bool = False
    source_ref: str | None = Field(None, description="Registry reference / attestation id from the issuing authority")
    authority_values: dict[str, Any] | None = Field(None, description="Values per the issuing authority: number, issue_date, expiry_date, name")


async def _primary_source_required(cred: dict, emp: dict) -> bool:
    if cred.get("primary_source_required"):
        return True
    for r in await engine.applicable_requirements(emp):
        if not r.get("primary_source_required") or r["kind"] == "document_type":
            continue
        ctype = r.get("credential_type") or ("training" if r["kind"] == "training" else None)
        name = r.get("credential_name") or (r.get("training_code") if r["kind"] == "training" else None)
        if (not ctype or cred.get("type") == ctype) and engine._name_match(name, cred.get("name")):
            return True
    return False


@router.post("/credentials/{credential_id}/verify",
             summary="Verify / reject a credential (incl. primary-source); submitter can never verify")
async def verify_credential(credential_id: str, body: VerifyIn, request: Request,
                            p: Principal = Depends(get_principal)):
    # credentialing officers (compliance.credential.verify) or HR holding credential.manage beyond self scope
    perm = "compliance.credential.verify" if p.has("compliance.credential.verify") else "credential.manage"
    if not p.has(perm) or (p.scope_of(perm) == "self" and not p.is_super):
        raise Forbidden("Missing permission: compliance.credential.verify", code="FORBIDDEN")
    cred = await get_or_404(db.employee_credentials, credential_id, "Credential")
    emp = await get_employee(cred["employee_id"])
    ensure_employee_access(p, perm, emp, allow_self=False)
    if cred.get("submitted_by") == p.user_id or emp["_id"] == p.employee_id:
        raise Forbidden("The submitter cannot verify their own credential", code="SELF_VERIFICATION_FORBIDDEN")
    ps_required = await _primary_source_required(cred, emp)
    ps_confirmed = body.primary_source_confirmed or body.method in ("primary_source", "registry_api")
    current = cred.get("verification_status")
    # 409 on the wrong state; a verified credential may only be re-opened to add primary-source confirmation
    if current == "rejected" or (current == "verified" and not (ps_required and not cred.get("primary_source_confirmed")
                                                                and body.decision == "verified" and ps_confirmed)):
        raise Conflict(f"Credential is already {current}", code="INVALID_STATE")
    if body.decision == "rejected" and not body.remarks:
        raise BusinessRuleError("A reason is required to reject", code="REASON_REQUIRED")
    if body.decision == "verified" and ps_required and not ps_confirmed:
        raise BusinessRuleError("Primary-source confirmation from the issuing authority is required",
                                code="PRIMARY_SOURCE_REQUIRED")
    discrepancies: dict[str, dict] = {}
    sets: dict[str, Any] = {}
    for k, v in (body.authority_values or {}).items():
        if k not in {"number", "issue_date", "expiry_date", "name", "issuing_body"} or v in (None, ""):
            continue
        if str(cred.get(k) or "") != str(v):
            discrepancies[k] = {"submitted": cred.get(k), "authority": v}
            sets[k] = v  # the authority value wins; the discrepancy is flagged for the officer
    sets.update({"verification_status": body.decision, "verified_by": p.user_id, "verified_at": utcnow(), "remarks": body.remarks,
                 "primary_source_required": ps_required, "primary_source_confirmed": bool(ps_confirmed and body.decision == "verified"),
                 "verification_method": body.method, "discrepancy_flag": bool(discrepancies),
                 "discrepancies": discrepancies or None})
    cred.update(sets)
    sets["status"] = credential_status(cred)
    await db.employee_credentials.update_one({"_id": credential_id}, {"$set": sets})
    ver = {"_id": new_id(), "credential_id": credential_id, "employee_id": emp["_id"], "method": body.method,
           "result": body.decision, "verifier": p.user_id, "at": utcnow(), "notes": body.remarks, "source_ref": body.source_ref,
           "primary_source_confirmed": sets["primary_source_confirmed"], "discrepancies": discrepancies or None,
           "ip": client_ip(request)}
    await db.credential_verifications.insert_one(ver)
    if body.decision == "verified":
        if cred.get("renews"):
            await db.employee_credentials.update_one({"_id": cred["renews"]}, {"$set": {"superseded": True}})
        await publish("credential.verified", {"employee_id": emp["_id"], "credential_id": credential_id, "type": cred.get("type"),
                                              "expiry_date": cred.get("expiry_date"), "blocking": cred.get("blocking", False),
                                              "renews": cred.get("renews")})
    await publish("verification.completed", {"employee_id": emp["_id"], "credential_id": credential_id, "result": body.decision,
                                             "method": body.method})
    await audit(f"credential.{body.decision}", "employee_credential", credential_id, actor_id=p.user_id, after=sets,
                ip=client_ip(request), meta={"method": body.method, "source_ref": body.source_ref})
    status = await engine.evaluate_employee(emp["_id"], actor_id=p.user_id)  # synchronous so the gate reflects it now
    fresh = await db.employee_credentials.find_one({"_id": credential_id})
    shown = await db.employee_credentials.find_one({"_id": cred["renews"]}) if cred.get("renews") and body.decision == "rejected" else None
    view = (await pr.present_credentials([fresh], p, with_history=True))[0]
    return {"credential": {**out(fresh), **{k: v for k, v in view.items() if k not in out(fresh)}},
            "credential_view": (await pr.present_credentials([shown], p, with_history=True))[0] if shown else view,
            "verification": out(ver), "compliance_state": (status or {}).get("state")}


@router.get("/credentials/{credential_id}/verifications")
async def credential_verifications(credential_id: str, p: Principal = Depends(require("compliance.view"))):
    cred = await get_or_404(db.employee_credentials, credential_id, "Credential")
    ensure_employee_access(p, "compliance.view", await get_employee(cred["employee_id"]))
    return outs(await db.credential_verifications.find({"credential_id": credential_id}).sort("at", -1).to_list(None))


# ---- fitness-to-work gate ---------------------------------------------------------------------------------
@router.get("/fitness-blocks", summary="Fitness blocks (managers see their scope)")
async def list_blocks(employee_id: str | None = None, status: str | None = "active",
                      state: str | None = Query(None, pattern="^(active|cleared|all)$",
                                                description="active = blocked or override in force; overrides `status`"),
                      params: PageParams = Depends(page_params), p: Principal = Depends(get_principal)):
    if p.has("compliance.view") and p.scope_of("compliance.view") != "self":
        filt: dict = {**scope_filter(p, "compliance.view")}
    else:
        filt = {"employee_id": p.employee_id or "__none__"}
    if employee_id:
        filt = {"$and": [filt, {"employee_id": employee_id}]} if filt else {"employee_id": employee_id}
    if state == "active":
        filt = {"$and": [filt, {"$or": [{"status": "active"},
                                        {"status": "cleared", "cleared_by_method": "override",
                                         "override_revoked_at": {"$exists": False},
                                         "override_valid_until": {"$gte": today_local().isoformat()}}]}]}
    elif state == "cleared":
        filt = {"$and": [filt, {"status": "cleared"}]}
    elif state is None and status:
        filt = {"$and": [filt, {"status": status}]}
    total = await db.fitness_blocks.count_documents(filt)
    rows = await db.fitness_blocks.find(filt).sort(params.sort_spec("-raised_at")).skip(params.skip).limit(params.page_size).to_list(None)
    return {"items": await pr.present_blocks(rows, p), "total": total, "page": params.page, "page_size": params.page_size}


@router.get("/fitness-blocks/check/{employee_id}", summary="Fast gate check used by M5 / M3 (same logic as shared.fitness)")
async def check_gate(employee_id: str, p: Principal = Depends(get_principal)):
    if employee_id != p.employee_id and not p.has_any("roster.view", "compliance.view", "attendance.view"):
        raise Forbidden("Missing permission", code="FORBIDDEN")
    block = await fitness.active_block(employee_id)
    return {"employee_id": employee_id, "blocked": bool(block),
            "block": ({**out(block)} if block and block.get("_id") else block)}


@router.get("/fitness-blocks/{block_id}", summary="Block detail with future roster assignments flagged for reallocation")
async def get_block(block_id: str, p: Principal = Depends(get_principal)):
    block = await get_or_404(db.fitness_blocks, block_id, "Fitness block")
    ensure_employee_access(p, "compliance.view", await get_employee(block["employee_id"]))
    rows = await db.roster_assignments.find({"$or": [{"fitness_block_id": block_id},
                                                     engine._future_assignment_filter(block["employee_id"])]}).sort("date", 1).to_list(None) \
        if block["status"] == "active" else []
    return {**out(block), "affected_assignments": [{"id": r["_id"], "date": r["date"], "shift_code": r.get("shift_code"),
                                                    "department_id": r.get("department_id"), "roster_id": r.get("roster_id"),
                                                    "reallocation_required": r.get("reallocation_required", False)} for r in rows]}


class OverrideIn(BaseModel):
    reason: str = Field(..., min_length=10)
    valid_until: str = Field(..., pattern=DATE, description="Override expires end of this day; the gate re-applies after")


@router.post("/fitness-blocks/{block_id}/override", summary="Restricted, reasoned, audited override of a fitness block")
async def override_block(block_id: str, body: OverrideIn, request: Request,
                         p: Principal = Depends(require("compliance.fitness.override"))):
    block = await get_or_404(db.fitness_blocks, block_id, "Fitness block")
    emp = await get_employee(block["employee_id"])
    ensure_employee_access(p, "compliance.fitness.override", emp, allow_self=False)
    if emp["_id"] == p.employee_id:
        raise Forbidden("You cannot override your own fitness block", code="SELF_OVERRIDE_FORBIDDEN")
    if block["status"] != "active":
        raise Conflict(f"Block is {block['status']}", code="INVALID_STATE")
    rule = await policy.value("compliance.fitness_override", employee=emp)
    if not rule.get("allowed", True):
        raise Forbidden("Policy does not allow fitness-block overrides", code="OVERRIDE_NOT_ALLOWED")
    req = await db.compliance_requirements.find_one({"_id": block.get("requirement_id")}) if block.get("requirement_id") else None
    if req and req.get("strict"):
        raise Forbidden("Strictly-blocking requirements cannot be overridden", code="OVERRIDE_NOT_ALLOWED")
    today = today_local()
    until = parse_date(body.valid_until)
    if until < today or (until - today).days > int(rule.get("max_days", 14)):
        raise BusinessRuleError(f"valid_until must be within {rule.get('max_days', 14)} days from today", code="OVERRIDE_TOO_LONG")
    ok = await engine.clear_block(block, method="override", actor_id=p.user_id, reason=body.reason,
                                  extra={"override_by": p.user_id, "override_reason": body.reason,
                                         "override_valid_until": body.valid_until, "override_at": utcnow(),
                                         "override_ip": client_ip(request)})
    if not ok:
        raise Conflict("Block changed concurrently; reload", code="INVALID_STATE")
    still = await fitness.active_block(emp["_id"])
    return {**out(await db.fitness_blocks.find_one({"_id": block_id})),
            "gate_still_blocked": bool(still), "gate_reason": (still or {}).get("reason")}
