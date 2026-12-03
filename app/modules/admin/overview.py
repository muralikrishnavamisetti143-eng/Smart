"""Company Admin — console read models and small config areas.

Summary counts, deactivation impact checks, facility setup (holiday calendar / shift template / hours),
holiday-calendar picker, SSO configuration and the data-retention schedule.
Registered BEFORE org_setup so `/admin/facilities/setup-status` wins over `/admin/facilities/{facility_id}`.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.rbac import Principal
from app.core.security import encrypt
from app.core.utils import out, today_local, utcnow
from app.modules.admin.org_setup import MASTER_TYPES
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(prefix="/admin", tags=["Company Admin — Console"])

ADMIN_KEYS = ("facility.manage", "masterdata.manage", "policy.configure", "workflow.manage", "template.manage",
              "user.manage", "role.manage", "sso.configure", "settings.manage", "directory.manage", "audit.view")
_NOT_SEPARATED = {"lifecycle_state": {"$nin": ["separated"]}}


# ---- summary ----------------------------------------------------------------------------------
async def _calendar_for(fac_id: str, setup: dict | None) -> dict | None:
    if setup and setup.get("calendar_ref"):
        cal = await db.holiday_calendars.find_one({"_id": setup["calendar_ref"], "active": True})
        if cal:
            return cal
    year = today_local().year
    return (await db.holiday_calendars.find_one({"facility_id": fac_id, "active": True, "year": year})
            or await db.holiday_calendars.find_one({"facility_id": None, "active": True, "year": year}))


async def setup_status(fac: dict) -> dict:
    setup = await db.facility_setup.find_one({"_id": fac["_id"]})
    cal = await _calendar_for(fac["_id"], setup)
    fence = await db.geo_fences.find_one({"facility_id": fac["_id"], "active": True})
    has_policy = bool(await db.policies.find_one({"active": True, "$or": [
        {"scope": "group"}, {"scope": "facility", "scope_ref": fac["_id"]}]}, {"_id": 1}))
    has_address = bool(fac.get("address"))
    return {
        "facility_id": fac["_id"],
        "has_address": has_address,
        "has_geofence": bool(fence),
        "has_calendar": bool(cal),
        "has_policy": has_policy,
        "departments": await db.departments.count_documents({"facility_id": fac["_id"], "active": True}),
        "active_staff": await db.employees.count_documents({"employment.facility_id": fac["_id"], **_NOT_SEPARATED}),
        "calendar_ref": cal["_id"] if cal else None,
        "calendar_name": cal.get("name") if cal else None,
        "default_shift_template": (setup or {}).get("default_shift_template"),
        "complete": has_address and bool(cal) and has_policy,
    }


@router.get("/summary", summary="Admin console counts (cards on the admin home)")
async def summary(_p: Principal = Depends(require(*ADMIN_KEYS, any_of=True))):
    today = today_local().isoformat()
    facilities = await db.facilities.find({}).to_list(None)
    incomplete = 0
    for f in facilities:
        if not (await setup_status(f))["complete"]:
            incomplete += 1
    now = utcnow()
    unhealthy = await db.integration_connections.count_documents({"status": {"$in": ["degraded", "failing"]}})
    return {
        "facilities": len(facilities),
        "facilities_incomplete": incomplete,
        "departments": await db.departments.count_documents({"active": True}),
        "master_types": len(MASTER_TYPES),
        "master_values": await db.master_values.count_documents({"deleted": {"$ne": True}}),
        "policies": await db.policies.count_documents({"active": True, "effective_from": {"$lte": today}}),
        "policies_scheduled": await db.policies.count_documents({"active": True, "effective_from": {"$gt": today}}),
        "workflows": len(await db.workflow_definitions.distinct("key")),
        "workflows_draft": await db.workflow_definitions.count_documents({"status": "draft"}),
        "templates": await db.notification_templates.count_documents({}) + await db.document_templates.count_documents({}),
        "templates_draft": await db.notification_templates.count_documents({"active": {"$ne": True}, "status": {"$ne": "inactive"}})
        + await db.document_templates.count_documents({"active": {"$ne": True}, "status": {"$ne": "inactive"}}),
        "users": await db.users.count_documents({}),
        "users_locked": await db.users.count_documents({"$or": [{"status": "inactive"}, {"locked_until": {"$gt": now}}]}),
        "users_mfa": await db.users.count_documents({"mfa_enabled": True}),
        "roles": await db.roles.count_documents({}),
        "custom_roles": await db.roles.count_documents({"system": {"$ne": True}}),
        "custom_fields": await db.custom_field_definitions.count_documents({"active": True}),
        "directors": await db.director_contacts.count_documents({"active": True}),
        "integrations": await db.integration_connections.count_documents({}),
        "integrations_unhealthy": unhealthy,
        "retention_rules": len(await _retention_rules()),
    }


# ---- impact check before deactivation -------------------------------------------------------------
_IMPACT_FIELD = {"facility": "employment.facility_id", "department": "employment.department_id",
                 "designation": "employment.designation_id", "grade": "employment.grade_id"}


@router.get("/impact/{entity}/{entity_id}", summary="Who/what references this org record (shown before deactivation)")
async def impact(entity: str, entity_id: str,
                 _: Principal = Depends(require("facility.manage", "org.manage", "masterdata.manage", any_of=True))):
    field = _IMPACT_FIELD.get(entity)
    if not field:
        raise NotFound("Unknown entity type", code="NOT_FOUND")
    total = await db.employees.count_documents({field: entity_id})
    active = await db.employees.count_documents({field: entity_id, **_NOT_SEPARATED})
    res: dict[str, Any] = {"entity": entity, "id": entity_id, "active_staff": active, "total_staff": total}
    if entity == "facility":
        res["departments"] = await db.departments.count_documents({"facility_id": entity_id, "active": True})
    if entity == "department":
        res["child_departments"] = await db.departments.count_documents({"parent_department_id": entity_id, "active": True})
    # Matches the backend deactivation rules (org.py / org_setup.py): any active staff blocks deactivation.
    res["blocking"] = active > 0
    res["message"] = (f"{active} active staff reference this {entity}. Move or separate them before deactivating."
                      if active else f"No active staff reference this {entity}.")
    return res


# ---- holiday calendars + facility setup ------------------------------------------------------------
@router.get("/holiday-calendars", summary="Holiday calendars for pickers (id, name, year, number of holidays)")
async def holiday_calendars(_: Principal = Depends(get_principal)):
    cals = await db.holiday_calendars.find({"active": True}).sort([("year", -1), ("name", 1)]).to_list(None)
    return [{"id": c["_id"], "name": c.get("name"), "year": c.get("year"), "facility_id": c.get("facility_id"),
             "holidays": len(c.get("holidays") or [])} for c in cals]


@router.get("/facilities/setup-status", summary="Minimum-setup checklist for every facility")
async def facilities_setup_status(_: Principal = Depends(require("facility.manage"))):
    return [await setup_status(f) for f in await db.facilities.find({}).sort("name", 1).to_list(None)]


def _setup_out(fac_id: str, doc: dict | None) -> dict:
    doc = doc or {}
    return {"facility_id": fac_id, "calendar_ref": doc.get("calendar_ref"),
            "default_shift_template": doc.get("default_shift_template"), "working_hours": doc.get("working_hours"),
            "version": doc.get("version", 0)}


class FacilitySetupIn(BaseModel):
    calendar_ref: str | None = None
    default_shift_template: str | None = Field(None, max_length=120)
    working_hours: str | None = Field(None, max_length=120)
    version: int | None = None


def _own_facility(p: Principal, facility_id: str) -> None:
    if p.scope_of("facility.manage") == "facility" and facility_id not in p.grant("facility.manage").facility_ids:
        raise Forbidden("You can only configure your own facility", code="FORBIDDEN")


@router.get("/facilities/{facility_id}/setup")
async def get_facility_setup(facility_id: str, _: Principal = Depends(require("facility.manage"))):
    await get_or_404(db.facilities, facility_id, "Facility")
    return _setup_out(facility_id, await db.facility_setup.find_one({"_id": facility_id}))


@router.put("/facilities/{facility_id}/setup", summary="Holiday calendar, default shift template, operating hours")
async def put_facility_setup(facility_id: str, body: FacilitySetupIn, request: Request,
                             p: Principal = Depends(require("facility.manage"))):
    await get_or_404(db.facilities, facility_id, "Facility")
    _own_facility(p, facility_id)
    if body.calendar_ref:
        cal = await db.holiday_calendars.find_one({"_id": body.calendar_ref, "active": True})
        if not cal:
            raise BusinessRuleError("Unknown holiday calendar", code="VALIDATION_ERROR", details={"calendar_ref": "Not found"})
        if cal.get("facility_id") not in (None, facility_id):
            raise BusinessRuleError("That calendar belongs to another facility", code="VALIDATION_ERROR",
                                    details={"calendar_ref": "Belongs to another facility"})
    before = await db.facility_setup.find_one({"_id": facility_id})
    changes = body.model_dump(exclude={"version"})
    if before is None:
        if body.version not in (None, 0):
            raise Conflict("Record was modified by someone else; reload and retry", code="VERSION_CONFLICT")
        doc = stamp_new({"_id": facility_id, **changes}, p.user_id)
        await db.facility_setup.insert_one(doc)
    else:
        doc = await update_versioned(db.facility_setup, facility_id, changes, p.user_id, body.version)
    await audit("facility.setup.update", "facility", facility_id, actor_id=p.user_id, before=before, after=doc,
                ip=client_ip(request))
    await publish("facility.updated", {"facility_id": facility_id})
    return _setup_out(facility_id, doc)


# ---- SSO configuration ----------------------------------------------------------------------------
_SSO_DEFAULT: dict[str, Any] = {
    "enabled": False, "protocol": "saml", "idp_name": "",
    "saml": {"entity_id": "", "sso_url": "", "slo_url": "", "certificate_set": False, "name_id_format": "emailAddress"},
    "oauth": {"issuer": "", "client_id": "", "authorize_url": "", "token_url": "", "scopes": "openid profile email",
              "client_secret_set": False},
    "attribute_mapping": {"email": "email", "employee_code": "employeeId"},
    "fallback_password_login": True, "last_test": None, "version": 0,
}


def _sso_out(doc: dict | None) -> dict:
    d = {**_SSO_DEFAULT, **{k: v for k, v in (doc or {}).items() if not k.startswith("_") and k not in ("secret_enc", "certificate_enc")}}
    d["saml"] = {**_SSO_DEFAULT["saml"], **d.get("saml", {}), "certificate_set": bool((doc or {}).get("certificate_enc"))}
    d["oauth"] = {**_SSO_DEFAULT["oauth"], **d.get("oauth", {}), "client_secret_set": bool((doc or {}).get("secret_enc"))}
    for k in ("created_by", "updated_by", "created_at"):
        d.pop(k, None)
    return d


def _sso_missing(d: dict) -> str:
    if d["protocol"] == "saml":
        s = d["saml"]
        return "" if s.get("entity_id") and s.get("sso_url") and s.get("certificate_set") else \
            "Entity ID, SSO URL and IdP certificate are required."
    o = d["oauth"]
    return "" if o.get("client_id") and o.get("authorize_url") and o.get("token_url") and o.get("client_secret_set") else \
        "Client ID, authorize URL, token URL and client secret are required."


class SsoIn(BaseModel):
    enabled: bool | None = None
    protocol: str | None = Field(None, pattern="^(saml|oauth)$")
    idp_name: str | None = None
    saml: dict[str, Any] | None = None
    oauth: dict[str, Any] | None = None
    attribute_mapping: dict[str, str] | None = None
    fallback_password_login: bool | None = None
    client_secret: str | None = Field(None, description="Write-only; stored encrypted, never returned")
    saml_certificate: str | None = Field(None, description="Write-only IdP signing certificate (PEM)")
    version: int | None = None


@router.get("/sso")
async def get_sso(_: Principal = Depends(require("sso.configure"))):
    return _sso_out(await db.sso_config.find_one({"_id": "sso"}))


@router.put("/sso", summary="Save SSO settings (secrets write-only)")
async def put_sso(body: SsoIn, request: Request, p: Principal = Depends(require("sso.configure"))):
    raw = await db.sso_config.find_one({"_id": "sso"})
    cur = _sso_out(raw)
    if body.version is not None and body.version != cur["version"]:
        raise Conflict("Record was modified by someone else; reload and retry", code="VERSION_CONFLICT")
    changes: dict[str, Any] = {}
    if body.protocol:
        changes["protocol"] = body.protocol
    if body.idp_name is not None:
        changes["idp_name"] = body.idp_name
    if body.saml is not None:
        changes["saml"] = {**cur["saml"], **{k: v for k, v in body.saml.items() if k != "certificate_set"}}
        changes["saml"].pop("certificate_set", None)
    if body.oauth is not None:
        changes["oauth"] = {**cur["oauth"], **{k: v for k, v in body.oauth.items() if k != "client_secret_set"}}
        changes["oauth"].pop("client_secret_set", None)
    if body.attribute_mapping is not None:
        changes["attribute_mapping"] = {**cur["attribute_mapping"], **body.attribute_mapping}
    if body.client_secret:
        changes["secret_enc"] = encrypt(body.client_secret)
    if body.saml_certificate:
        changes["certificate_enc"] = encrypt(body.saml_certificate)
    merged = _sso_out({**(raw or {}), **changes})
    if body.fallback_password_login is not None:
        if not body.fallback_password_login and not (merged.get("last_test") or {}).get("ok"):
            raise Conflict("Run a successful connection test before turning off password fallback", code="SSO_UNTESTED")
        changes["fallback_password_login"] = body.fallback_password_login
    if body.enabled is not None:
        if body.enabled and (missing := _sso_missing(merged)):
            raise BusinessRuleError(f"Cannot enable SSO: {missing}", code="SSO_INCOMPLETE")
        changes["enabled"] = body.enabled
    changes["version"] = cur["version"] + 1
    changes["updated_at"], changes["updated_by"] = utcnow(), p.user_id
    await db.sso_config.update_one({"_id": "sso"}, {"$set": changes}, upsert=True)
    after = await db.sso_config.find_one({"_id": "sso"})
    await audit("sso.update", "sso", "sso", actor_id=p.user_id, before=_sso_out(raw), after=_sso_out(after), ip=client_ip(request))
    await publish("config.updated", {"area": "sso"})
    return _sso_out(after)


@router.post("/sso/test", summary="Configuration check (completeness); no live IdP round-trip yet")
async def test_sso(request: Request, p: Principal = Depends(require("sso.configure"))):
    d = _sso_out(await db.sso_config.find_one({"_id": "sso"}))
    missing = _sso_missing(d)
    result = {"ok": not missing, "at": utcnow().isoformat(),
              "message": (f"Configuration for {d['idp_name'] or 'the IdP'} is complete. Live IdP round-trip is not "
                          "performed by this server yet — verify a test sign-in before disabling password fallback.")
              if not missing else f"IdP configuration is incomplete — {missing} Password login remains available."}
    await db.sso_config.update_one({"_id": "sso"}, {"$set": {"last_test": result}}, upsert=True)
    await audit("sso.test", "sso", "sso", actor_id=p.user_id, after=result, ip=client_ip(request))
    return result


# ---- data retention schedule ------------------------------------------------------------------------
# Placeholders pending written legal/HR confirmation; compliance-document purge rules live in /compliance/retention.
RETENTION_DEFAULTS = [
    {"_id": "ret_emp", "record_type": "employee_master", "label": "Employee master & service record", "retention_years": 10,
     "trigger": "after_exit", "action": "archive", "legal_basis": "Shops & Establishments Act / internal policy", "min_years": 8},
    {"_id": "ret_pay", "record_type": "payroll", "label": "Payroll registers & payslips", "retention_years": 8,
     "trigger": "after_creation", "action": "archive", "legal_basis": "Income Tax Act / Payment of Wages Act", "min_years": 8},
    {"_id": "ret_att", "record_type": "attendance", "label": "Attendance punches & timesheets", "retention_years": 3,
     "trigger": "after_creation", "action": "archive", "legal_basis": "Labour inspections", "min_years": 3},
    {"_id": "ret_cand", "record_type": "candidate", "label": "Unsuccessful candidate data", "retention_years": 1,
     "trigger": "after_closure", "action": "anonymise", "legal_basis": "DPDP Act 2023 — consent", "min_years": 0},
    {"_id": "ret_audit", "record_type": "audit_log", "label": "Audit log", "retention_years": 8,
     "trigger": "after_creation", "action": "archive", "legal_basis": "NABH / statutory audit", "min_years": 7},
    {"_id": "ret_cases", "record_type": "complaint", "label": "Complaint & grievance cases", "retention_years": 5,
     "trigger": "after_closure", "action": "archive", "legal_basis": "POSH Act", "min_years": 3},
    {"_id": "ret_docs", "record_type": "employee_document", "label": "Employee documents & credentials",
     "retention_years": 10, "trigger": "after_exit", "action": "archive", "legal_basis": "Clinical credentialing (NABH)",
     "min_years": 8},
]


async def _retention_rules() -> list[dict]:
    if not await db.retention_rules.count_documents({}):
        now = utcnow()
        for r in RETENTION_DEFAULTS:
            await db.retention_rules.update_one({"_id": r["_id"]}, {"$setOnInsert": {
                **r, "active": True, "version": 1, "created_at": now, "updated_at": now}}, upsert=True)
    return await db.retention_rules.find({}).sort("label", 1).to_list(None)


class RetentionPatch(BaseModel):
    retention_years: int | None = Field(None, ge=0, le=99)
    trigger: str | None = Field(None, pattern="^(after_exit|after_creation|after_closure)$")
    action: str | None = Field(None, pattern="^(archive|anonymise|delete)$")
    active: bool | None = None
    version: int | None = None


@router.get("/retention", summary="Organisation data-retention schedule")
async def list_retention(_: Principal = Depends(require("settings.manage"))):
    return [out(r) for r in await _retention_rules()]


@router.patch("/retention/{rule_id}")
async def update_retention(rule_id: str, body: RetentionPatch, request: Request, p: Principal = Depends(require("settings.manage"))):
    await _retention_rules()
    before = await get_or_404(db.retention_rules, rule_id, "Retention rule")
    changes = body.model_dump(exclude={"version"}, exclude_none=True)
    if "retention_years" in changes and changes["retention_years"] < before.get("min_years", 0):
        raise BusinessRuleError(f"{before['label']} must be kept at least {before['min_years']} year(s) ({before['legal_basis']}).",
                                code="BELOW_STATUTORY_MINIMUM", details={"retention_years": f"Minimum {before['min_years']}"})
    if before["record_type"] == "audit_log" and changes.get("action") == "delete":
        raise BusinessRuleError("Audit log entries may be archived but never deleted.", code="AUDIT_APPEND_ONLY")
    doc = await update_versioned(db.retention_rules, rule_id, changes, p.user_id, body.version)
    await audit("retention.update", "retention_rule", rule_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return out(doc)
