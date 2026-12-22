"""Company Admin — group, facilities, master data, system settings, integration connections."""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import ensure_unique, get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.security import encrypt
from app.core.utils import clean, new_id, out, utcnow
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(prefix="/admin", tags=["Company Admin — Organisation"])

register_indexes("facilities", [IndexModel([("group_id", ASCENDING), ("code", ASCENDING)], unique=True)])
register_indexes("master_values", [IndexModel([("type", ASCENDING), ("code", ASCENDING)], unique=True),
                                   IndexModel([("type", ASCENDING), ("active", ASCENDING)])])
register_indexes("system_settings", [IndexModel([("key", ASCENDING)], unique=True)])

MASTER_TYPES = {"employment_type", "document_type", "bank", "reason", "skill", "qualification", "cost_center",
                "location", "expense_category", "ticket_category", "relationship", "blood_group", "religion",
                "leave_category", "separation_reason", "regularisation_reason", "complaint_category"}

# Display metadata for the master-data console: (label, description, owner module, attribute definitions).
_A = lambda key, label, typ="text": {"key": key, "label": label, "type": typ}  # noqa: E731
MASTER_TYPE_META: dict[str, tuple[str, str, str, list[dict]]] = {
    "employment_type": ("Employment types", "Permanent, contract, locum, visiting consultant…", "Core HR",
                        [_A("probation_applicable", "Probation applies", "boolean")]),
    "document_type": ("Document types", "Employee document categories and expiry tracking.", "Documents",
                      [_A("requires_expiry", "Has expiry", "boolean"), _A("mandatory", "Mandatory at joining", "boolean")]),
    "bank": ("Banks", "Banks accepted for salary credit.", "Payroll",
             [_A("ifsc_prefix", "IFSC prefix"), _A("bank_file_format", "Bank file format")]),
    "reason": ("Reasons (generic)", "General-purpose reason codes.", "Shared", []),
    "skill": ("Skills", "Clinical and non-clinical skills used on rosters and profiles.", "Core HR", []),
    "qualification": ("Qualifications", "Degrees, diplomas and certifications.", "Core HR", []),
    "cost_center": ("Cost centres", "Finance cost centres for payroll and claims.", "Payroll", [_A("gl_code", "GL code")]),
    "location": ("Work locations", "Blocks, floors and off-site locations within facilities.", "Core HR",
                 [_A("facility_code", "Facility code")]),
    "expense_category": ("Expense categories", "Reimbursement / travel expense categories.", "Payroll",
                         [_A("receipt_above", "Receipt required above (₹)", "number")]),
    "ticket_category": ("Helpdesk categories", "IT / HR assistance categories.", "Helpdesk", [_A("team", "Routed to team")]),
    "relationship": ("Relationships", "Family / emergency-contact relationships.", "Core HR", []),
    "blood_group": ("Blood groups", "Blood group codes.", "Core HR", []),
    "religion": ("Religions", "Optional demographic values.", "Core HR", []),
    "leave_category": ("Leave categories", "Groupings used on leave types and reports.", "Leave", [_A("paid", "Paid", "boolean")]),
    "separation_reason": ("Separation reasons", "Reason codes captured at exit.", "Separation", [_A("voluntary", "Voluntary", "boolean")]),
    "regularisation_reason": ("Regularisation reasons", "Reasons offered when correcting attendance.", "Attendance",
                              [_A("requires_attachment", "Attachment required", "boolean")]),
    "complaint_category": ("Complaint categories", "Categories on the complaint board.", "Engagement",
                           [_A("confidential_default", "Confidential by default", "boolean")]),
}


# ---- group ----------------------------------------------------------------------
class GroupIn(BaseModel):
    name: str
    legal_name: str | None = None
    branding: dict[str, Any] = Field(default_factory=dict)
    settings: dict[str, Any] = Field(default_factory=dict)


@router.get("/group")
async def get_group(_: Principal = Depends(get_principal)):
    return out(await db.groups.find_one({}))


@router.put("/group")
async def upsert_group(body: GroupIn, request: Request, p: Principal = Depends(require("settings.manage"))):
    before = await db.groups.find_one({})
    gid = before["_id"] if before else new_id()
    doc = stamp_new({**body.model_dump(), "_id": gid}, p.user_id)
    if before:
        doc["created_at"], doc["created_by"], doc["version"] = before["created_at"], before.get("created_by"), before.get("version", 1) + 1
    await db.groups.replace_one({"_id": gid}, doc, upsert=True)
    await audit("group.upsert", "group", gid, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    await publish("config.updated", {"area": "group"})
    return out(doc)


# ---- facilities ------------------------------------------------------------------
class Address(BaseModel):
    line1: str
    line2: str | None = None
    city: str
    state: str | None = None
    postal_code: str | None = None
    country: str = "IN"


class FacilityIn(BaseModel):
    name: str
    code: str = Field(..., pattern=r"^[A-Za-z0-9_-]{2,12}$")
    type: str = Field("hospital", description="hospital | clinic | unit | lab | other")
    address: Address
    phone: str | None = None
    email: str | None = None
    timezone: str | None = None
    parent_facility_id: str | None = None


class FacilityPatch(BaseModel):
    name: str | None = None
    type: str | None = None
    address: Address | None = None
    phone: str | None = None
    email: str | None = None
    timezone: str | None = None
    active: bool | None = None
    version: int | None = None


async def _group_id() -> str:
    g = await db.groups.find_one({}, {"_id": 1})
    if not g:
        raise BusinessRuleError("Create the group (PUT /admin/group) first", code="GROUP_MISSING")
    return g["_id"]


async def facility_setup_status(fac: dict) -> dict:
    has_calendar = bool(await db.holiday_calendars.find_one({"facility_id": fac["_id"], "active": True}, {"_id": 1}))
    has_fence = bool(await db.geo_fences.find_one({"facility_id": fac["_id"], "active": True}, {"_id": 1}))
    checks = {"address": bool(fac.get("address")), "holiday_calendar": has_calendar, "geo_fence": has_fence}
    return {"checks": checks, "complete": checks["address"] and checks["holiday_calendar"]}


@router.get("/facilities")
async def list_facilities(active: bool | None = None, q: str | None = None, params: PageParams = Depends(page_params),
                          _: Principal = Depends(get_principal)):
    filt: dict = {}
    if active is not None:
        filt["active"] = active
    if q:
        filt["$or"] = [{"name": {"$regex": q, "$options": "i"}}, {"code": {"$regex": q, "$options": "i"}}]
    page = await paginate(db.facilities, filt, params, default_sort="name")
    # Read-only geo-fence summary (fences are managed in Attendance → /attendance/geofences).
    fences = {f["facility_id"]: f for f in await db.geo_fences.find(
        {"facility_id": {"$in": [i["id"] for i in page["items"]]}, "active": True, "type": "facility"}).to_list(None)}
    for i in page["items"]:
        f = fences.get(i["id"])
        i["geofence"] = None if not f else (
            {"type": "circle", "center": f.get("center"), "radius_m": f.get("radius_m")} if f.get("shape_type") == "circle"
            else {"type": "polygon", "polygon": [[pt[1], pt[0]] for pt in (f.get("geometry", {}).get("coordinates") or [[]])[0]]})
    return page


@router.get("/facilities/{facility_id}")
async def get_facility(facility_id: str, _: Principal = Depends(get_principal)):
    fac = await get_or_404(db.facilities, facility_id, "Facility")
    return {**out(fac), "setup_status": await facility_setup_status(fac)}


@router.post("/facilities", status_code=201)
async def create_facility(body: FacilityIn, request: Request, p: Principal = Depends(require("facility.manage"))):
    gid = await _group_id()
    code = body.code.upper()
    await ensure_unique(db.facilities, {"group_id": gid, "code": code}, f"Facility code {code} already exists")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "code": code, "group_id": gid, "active": True}, p.user_id)
    await db.facilities.insert_one(doc)
    await audit("facility.create", "facility", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("facility.created", {"facility_id": doc["_id"]})
    return out(doc)


@router.patch("/facilities/{facility_id}")
async def update_facility(facility_id: str, body: FacilityPatch, request: Request,
                          p: Principal = Depends(require("facility.manage"))):
    before = await get_or_404(db.facilities, facility_id, "Facility")
    if p.scope_of("facility.manage") == "facility" and facility_id not in p.grant("facility.manage").facility_ids:
        raise BusinessRuleError("You can only edit your own facility", code="FORBIDDEN", status_code=403)
    changes = clean(body.model_dump(exclude={"version"}))
    if changes.get("active") is False:
        active_staff = await db.employees.count_documents({"employment.facility_id": facility_id,
                                                           "lifecycle_state": {"$nin": ["separated"]}})
        if active_staff:
            raise BusinessRuleError(f"Facility has {active_staff} active employees; move them first",
                                    code="REFERENCED_CANNOT_DEACTIVATE")
    doc = await update_versioned(db.facilities, facility_id, changes, p.user_id, body.version)
    await audit("facility.update", "facility", facility_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    await publish("facility.updated", {"facility_id": facility_id})
    return out(doc)


# ---- master data ----------------------------------------------------------------
class MasterIn(BaseModel):
    code: str = Field(..., min_length=1, max_length=40)
    label: str
    description: str | None = None
    attributes: dict[str, Any] = Field(default_factory=dict)
    facility_id: str | None = None
    sort_order: int = 0
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    effective_to: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    active: bool = True


class MasterPatch(BaseModel):
    code: str | None = Field(None, min_length=1, max_length=40)
    label: str | None = None
    description: str | None = None
    attributes: dict[str, Any] | None = None
    sort_order: int | None = None
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    effective_to: str | None = Field(None, pattern=r"^(\d{4}-\d{2}-\d{2})?$", description="Empty string clears it")
    active: bool | None = None
    version: int | None = None


def _check_type(t: str) -> None:
    if t not in MASTER_TYPES:
        raise BusinessRuleError(f"Unknown master type '{t}'. Allowed: {sorted(MASTER_TYPES)}", code="UNKNOWN_MASTER_TYPE",
                                status_code=404)


_LIVE = {"deleted": {"$ne": True}}


@router.get("/master-types")
async def master_types(_: Principal = Depends(get_principal)):
    return sorted(MASTER_TYPES)


@router.get("/masters", summary="Master types with display metadata and value counts (console)")
async def master_types_detail(_: Principal = Depends(get_principal)):
    counts: dict[str, list[int]] = {}
    for v in await db.master_values.find(_LIVE, {"type": 1, "active": 1}).to_list(None):
        c = counts.setdefault(v["type"], [0, 0])
        c[0] += 1
        c[1] += 1 if v.get("active") else 0
    res = []
    for t in sorted(MASTER_TYPES, key=lambda x: MASTER_TYPE_META.get(x, (x,))[0]):
        label, desc, owner, attrs = MASTER_TYPE_META.get(t, (t.replace("_", " ").title(), "", "Shared", []))
        n, a = counts.get(t, [0, 0])
        res.append({"type": t, "label": label, "description": desc, "owner_module": owner, "attributes": attrs,
                    "count": n, "active_count": a})
    return res


@router.get("/master/{type_}")
async def list_master(type_: str, active: bool | None = Query(None), facility_id: str | None = None, q: str | None = None,
                      params: PageParams = Depends(page_params), _: Principal = Depends(get_principal)):
    _check_type(type_)
    filt: dict = {"type": type_, **_LIVE}
    if active is not None:
        filt["active"] = active
    if facility_id:
        filt["facility_id"] = {"$in": [facility_id, None]}
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        filt["$or"] = [{"code": rx}, {"label": rx}, {"description": rx}]
    return await paginate(db.master_values, filt, params, default_sort="sort_order,label")


@router.post("/master/{type_}", status_code=201)
async def create_master(type_: str, body: MasterIn, request: Request, p: Principal = Depends(require("masterdata.manage"))):
    _check_type(type_)
    code = body.code.strip().upper()
    if body.effective_to and body.effective_from and body.effective_to < body.effective_from:
        raise BusinessRuleError("Effective-to must be on or after effective-from", code="VALIDATION_ERROR",
                                details={"effective_to": "Invalid range"})
    deleted = await db.master_values.find_one({"type": type_, "code": code, "deleted": True})
    if deleted:  # a removed value's code is re-used: revive the record instead of violating the unique index
        doc = await update_versioned(db.master_values, deleted["_id"], {**body.model_dump(), "code": code, "deleted": False},
                                     p.user_id)
    else:
        await ensure_unique(db.master_values, {"type": type_, "code": code}, f"{type_} code {code} already exists")
        doc = stamp_new({"_id": new_id(), "type": type_, **body.model_dump(), "code": code}, p.user_id)
        await db.master_values.insert_one(doc)
    await audit("master.create", f"master:{type_}", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("config.updated", {"area": "master", "type": type_})
    return out(doc)


@router.patch("/master/{type_}/{value_id}")
async def update_master(type_: str, value_id: str, body: MasterPatch, request: Request,
                        p: Principal = Depends(require("masterdata.manage"))):
    _check_type(type_)
    before = await get_or_404(db.master_values, value_id, "Master value", {"type": type_, **_LIVE})
    changes = clean(body.model_dump(exclude={"version"}))
    if "effective_to" in changes and changes["effective_to"] == "":
        changes["effective_to"] = None
    if "code" in changes:
        changes["code"] = changes["code"].strip().upper()
        if changes["code"] == before["code"]:
            changes.pop("code")
        else:
            await ensure_unique(db.master_values, {"type": type_, "code": changes["code"]}, f"{type_} code {changes['code']} already exists",
                                exclude_id=value_id)
    eff_from = changes.get("effective_from", before.get("effective_from"))
    eff_to = changes["effective_to"] if "effective_to" in changes else before.get("effective_to")
    if eff_from and eff_to and eff_to < eff_from:
        raise BusinessRuleError("Effective-to must be on or after effective-from", code="VALIDATION_ERROR",
                                details={"effective_to": "Invalid range"})
    doc = await update_versioned(db.master_values, value_id, changes, p.user_id, body.version)
    await audit("master.update", f"master:{type_}", value_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    await publish("config.updated", {"area": "master", "type": type_})
    return out(doc)


@router.delete("/master/{type_}/{value_id}", summary="Remove a master value (soft delete; history and references stay)")
async def delete_master(type_: str, value_id: str, request: Request, p: Principal = Depends(require("masterdata.manage"))):
    _check_type(type_)
    before = await get_or_404(db.master_values, value_id, "Master value", {"type": type_, **_LIVE})
    await update_versioned(db.master_values, value_id, {"deleted": True, "active": False, "deleted_at": utcnow()}, p.user_id)
    await audit("master.delete", f"master:{type_}", value_id, actor_id=p.user_id, before=before, ip=client_ip(request))
    await publish("config.updated", {"area": "master", "type": type_})
    return {"ok": True}


# ---- system settings ---------------------------------------------------------------
SETTING_KEYS = {"branding", "localisation", "currency", "timezone", "fiscal_year", "date_format",
                "security.password", "security.session", "security.mfa", "notifications", "retention",
                "employee_code", "security", "payslip_template"}


@router.get("/settings")
async def get_settings(_: Principal = Depends(get_principal)):
    return {d["key"]: d["value"] for d in await db.system_settings.find({}).to_list(None)}


@router.put("/settings")
async def put_settings(body: dict[str, Any], request: Request, p: Principal = Depends(require("settings.manage"))):
    unknown = set(body) - SETTING_KEYS
    if unknown:
        raise BusinessRuleError(f"Unknown setting keys: {sorted(unknown)}", code="UNKNOWN_SETTING")
    for key, value in body.items():
        before = await db.system_settings.find_one({"key": key})
        await db.system_settings.update_one({"key": key}, {"$set": {"value": value, "updated_by": p.user_id},
                                                            "$setOnInsert": {"_id": new_id()}}, upsert=True)
        await audit("settings.update", "system_setting", key, actor_id=p.user_id, before=before and before.get("value"),
                    after=value, ip=client_ip(request))
    await publish("config.updated", {"area": "settings", "keys": list(body)})
    return await get_settings(p)


# ---- integration connections (non-secret config only; secrets via secret_ref) --------
class IntegrationIn(BaseModel):
    type: str = Field(..., pattern="^(sms|email|whatsapp|push|bank|accounting|sso|device_connector|his|payment|esign)$")
    name: str
    provider: str | None = None
    config: dict[str, Any] = Field(default_factory=dict)
    secret_ref: str | None = Field(None, description="Reference into the secrets manager — never the secret itself")
    active: bool = True


_SECRET_KEY = ("password", "secret", "token", "apikey", "api_key")


def _integration_out(d: dict) -> dict:
    o = out(d)
    o.pop("secret_enc", None)  # write-only
    o["secret_set"] = bool(d.get("secret_ref") or d.get("secret_enc"))
    return o


def _check_config(config: dict) -> None:
    for k in config:
        if any(s in k.lower() for s in _SECRET_KEY):
            raise BusinessRuleError("Secrets must be stored in the vault and referenced by secret_ref", code="SECRET_IN_CONFIG")


@router.get("/integrations")
async def list_integrations(_p: Principal = Depends(require("sso.configure"))):
    return [_integration_out(d) for d in await db.integration_connections.find({}).sort("name", 1).to_list(None)]


@router.post("/integrations", status_code=201)
async def create_integration(body: IntegrationIn, request: Request, p: Principal = Depends(require("sso.configure"))):
    _check_config(body.config)
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "status": "unknown"}, p.user_id)
    await db.integration_connections.insert_one(doc)
    await audit("integration.create", "integration", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return _integration_out(doc)


@router.patch("/integrations/{integration_id}",
              summary="Update config / enable. `secret` is write-only: stored encrypted, never returned")
async def update_integration(integration_id: str, body: dict[str, Any], request: Request,
                             p: Principal = Depends(require("sso.configure"))):
    before = await get_or_404(db.integration_connections, integration_id, "Integration")
    allowed = {k: v for k, v in body.items() if k in {"name", "provider", "config", "secret_ref", "active", "status"}}
    if isinstance(allowed.get("config"), dict):
        _check_config(allowed["config"])
    if body.get("secret"):
        allowed["secret_enc"] = encrypt(str(body["secret"]))
    if "active" in allowed and not allowed["active"]:
        allowed["status"] = "disabled"
    elif allowed.get("active") and before.get("status") in (None, "disabled", "unknown"):
        allowed.update(status="degraded", last_error="Enabled — run a connection test to confirm health.")
    version = body.get("version")
    doc = await update_versioned(db.integration_connections, integration_id, allowed, p.user_id,
                                 int(version) if version is not None else None)
    await audit("integration.update", "integration", integration_id, actor_id=p.user_id,
                before={k: v for k, v in before.items() if k != "secret_enc"},
                after={k: v for k, v in doc.items() if k != "secret_enc"}, ip=client_ip(request))
    if body.get("status") == "degraded":
        await publish("integration.degraded", {"integration_id": integration_id, "type": doc["type"]})
    return _integration_out(doc)


@router.post("/integrations/{integration_id}/test",
             summary="Configuration check (enabled, credentials present, no blank config values); no live call yet")
async def test_integration(integration_id: str, request: Request, p: Principal = Depends(require("sso.configure"))):
    doc = await get_or_404(db.integration_connections, integration_id, "Integration")
    if not doc.get("active"):
        ok, message = False, "Connection is disabled."
    elif not (doc.get("secret_ref") or doc.get("secret_enc")):
        ok, message = False, "No credentials set. Add the API key / secret first."
    elif empty := [k for k, v in (doc.get("config") or {}).items() if not str(v).strip()]:
        ok, message = False, f"Missing configuration: {', '.join(empty)}."
    else:
        ok, message = True, ("Configuration complete. A live connection test is not performed by this server yet — "
                             "delivery health is updated by the sending jobs.")
    changes: dict[str, Any] = {"last_checked_at": utcnow()}
    if ok:
        changes.update(status="healthy", last_error=None)
    elif doc.get("active"):
        changes.update(status="failing", last_error=message)
    await db.integration_connections.update_one({"_id": integration_id}, {"$set": changes})
    after = await db.integration_connections.find_one({"_id": integration_id})
    await audit("integration.test", "integration", integration_id, actor_id=p.user_id,
                before={"status": doc.get("status")}, after={"status": after.get("status"), "message": message},
                ip=client_ip(request))
    return {"ok": ok, "message": message, "integration": _integration_out(after)}
