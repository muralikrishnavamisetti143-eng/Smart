"""Core HR domain logic — the single source of truth for employees.

Other modules import `get_employee`, `employee_brief`, `apply_transition` from here and
reference employees only by `employee_id`.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import re

from pydantic import ValidationError
from pymongo import ASCENDING, DESCENDING, IndexModel, TEXT

from app.core.config import settings
from app.core.database import db, register_indexes, transaction
from app.core.errors import BusinessRuleError, Conflict, NotFound
from app.core.rbac import Principal
from app.core.security import decrypt, encrypt, mask
from app.core.utils import add_months, new_id, parse_date, today_local, utcnow
from app.modules.core_hr.schemas import (DEFAULT_EMPLOYEE_CATEGORIES, EMPLOYED_STATES, EMPLOYEE_CODE_RE, EMPLOYMENT_TYPES,
                                         NONCORE_EMPLOYMENT_FIELDS, EmployeeCreate, EmploymentIn, normalize_marital_status)
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.sequences import next_seq

register_indexes("employees", [
    IndexModel([("employee_code", ASCENDING)], unique=True, partialFilterExpression={"employee_code": {"$type": "string"}}),
    IndexModel([("employment.facility_id", ASCENDING), ("employment.department_id", ASCENDING)]),
    IndexModel([("lifecycle_state", ASCENDING)]),
    IndexModel([("employment.manager_id", ASCENDING)]),
    IndexModel([("identity.national_id_hash", ASCENDING)], unique=True,
               partialFilterExpression={"identity.national_id_hash": {"$type": "string"}, "is_active_identity": True}),
    IndexModel([("identity.first_name", TEXT), ("identity.last_name", TEXT), ("employee_code", TEXT)]),
])
register_indexes("employee_history", [IndexModel([("employee_id", ASCENDING), ("timestamp", DESCENDING)])])
register_indexes("scheduled_changes", [IndexModel([("status", ASCENDING), ("effective_date", ASCENDING)])])

SENSITIVE_PATHS = {"identity.national_id_enc", "statutory.pan_enc"}
CORE_SECTIONS = {"employment", "clinical", "statutory"}
PERSONAL_IDENTITY_FIELDS = {"title", "first_name", "middle_name", "last_name", "blood_group", "marital_status",
                            "nationality", "photo_file_id", "father_name", "mother_name"}
PERSONAL_CONTACT_FIELDS = {"personal_phone", "personal_email", "present_address", "permanent_address", "emergency"}


def national_id_hash(value: str) -> str:
    norm = re.sub(r"[\s-]", "", value).upper()
    return hmac.new(settings.SIGNING_SECRET.encode(), norm.encode(), hashlib.sha256).hexdigest()


def full_name(emp: dict) -> str:
    i = emp.get("identity", {})
    return " ".join(filter(None, [i.get("first_name"), i.get("middle_name"), i.get("last_name")]))


async def get_employee(employee_id: str) -> dict:
    emp = await db.employees.find_one({"_id": employee_id})
    if not emp:
        raise NotFound("Employee not found", code="NOT_FOUND")
    return emp


async def employee_brief(employee_ids: list[str]) -> dict[str, dict]:
    """id -> {name, employee_code, department_id, designation_id} for list screens of other modules."""
    docs = await db.employees.find({"_id": {"$in": list(set(employee_ids))}},
                                   {"employee_code": 1, "identity": 1, "employment": 1}).to_list(None)
    return {d["_id"]: {"name": full_name(d), "employee_code": d.get("employee_code"),
                       "department_id": d.get("employment", {}).get("department_id"),
                       "designation_id": d.get("employment", {}).get("designation_id"),
                       "facility_id": d.get("employment", {}).get("facility_id")} for d in docs}


# ---- serialisation & field-level security -----------------------------------------

def serialize(emp: dict, p: Principal | None, *, detail: bool) -> dict:
    """Mask/omit sensitive fields. Lists never include sensitive values."""
    d = {**emp, "id": emp["_id"]}
    d.pop("_id", None)
    identity = dict(d.get("identity", {}))
    statutory = dict(d.get("statutory", {}))
    nid = decrypt(identity.pop("national_id_enc", None))
    identity.pop("national_id_hash", None)
    pan = decrypt(statutory.pop("pan_enc", None))
    can_see = bool(p and p.has("employee.view.sensitive") and p.can_access(
        "employee.view.sensitive", employee_id=emp["_id"], department_id=emp.get("employment", {}).get("department_id"),
        facility_id=emp.get("employment", {}).get("facility_id")))
    if detail:
        identity["national_id"] = nid if can_see else mask(nid)
        statutory["pan"] = pan if can_see else mask(pan)
    else:
        d.pop("statutory", None)
        d.pop("custom_fields", None)
        identity.pop("dob", None) if not can_see else None
    d["identity"] = identity
    if detail:
        d["statutory"] = statutory
    d["full_name"] = full_name(emp)
    d.pop("is_active_identity", None)
    return d


def _encrypt_inputs(identity: dict, statutory: dict | None) -> None:
    nid = identity.pop("national_id", None)
    if nid:
        identity["national_id_enc"] = encrypt(nid)
        identity["national_id_hash"] = national_id_hash(nid)
        identity["national_id_last4"] = nid[-4:]
    if statutory is not None:
        pan = statutory.pop("pan", None)
        if pan:
            statutory["pan_enc"] = encrypt(pan.upper())


# ---- reference integrity -------------------------------------------------------

async def employment_types() -> tuple[str, ...]:
    """Built-in employment types plus the company's own (Company Settings > Employee > Types,
    stored as master values of type `employment_type`; deactivated ones are refused for new use)."""
    custom = await db.master_values.find({"type": "employment_type", "deleted": {"$ne": True}}, {"code": 1, "active": 1, "label": 1}).to_list(None)
    # older master values that only re-describe a built-in type (e.g. PERM "Permanent") are not new types
    builtin_labels = {t.replace("_", " ") for t in EMPLOYMENT_TYPES}
    custom = [c for c in custom if c["code"].lower() in EMPLOYMENT_TYPES or str(c.get("label") or "").strip().lower() not in builtin_labels]
    off = {c["code"].lower() for c in custom if c.get("active") is False}
    return tuple(t for t in dict.fromkeys([*EMPLOYMENT_TYPES, *(c["code"].lower() for c in custom)]) if t not in off)


async def validate_employment(emp_section: dict, employee_id: str | None = None) -> None:
    allowed = await employment_types()
    if emp_section.get("type") and str(emp_section["type"]).lower() not in allowed:
        raise BusinessRuleError(f"employment.type must be one of {allowed}", code="VALIDATION_ERROR")
    fac = await db.facilities.find_one({"_id": emp_section.get("facility_id"), "active": True})
    if emp_section.get("facility_id") and not fac:
        raise BusinessRuleError("Facility not found or inactive", code="VALIDATION_ERROR")
    if emp_section.get("department_id"):
        dept = await db.departments.find_one({"_id": emp_section["department_id"], "active": True})
        if not dept:
            raise BusinessRuleError("Department not found or inactive", code="VALIDATION_ERROR")
        if emp_section.get("facility_id") and dept["facility_id"] != emp_section["facility_id"]:
            raise BusinessRuleError("Department does not belong to the selected facility", code="VALIDATION_ERROR")
    if emp_section.get("sub_department_id"):
        sub = await db.departments.find_one({"_id": emp_section["sub_department_id"], "active": True}, {"parent_department_id": 1})
        if not sub:
            raise BusinessRuleError("Sub-department not found or inactive", code="VALIDATION_ERROR")
        if not emp_section.get("department_id") or sub.get("parent_department_id") != emp_section["department_id"]:
            raise BusinessRuleError("Sub-department must be a sub-department of the selected department",
                                    code="INVALID_SUB_DEPARTMENT")
    for field, coll in (("designation_id", db.designations), ("grade_id", db.grades)):
        if emp_section.get(field) and not await coll.find_one({"_id": emp_section[field], "active": True}):
            raise BusinessRuleError(f"{field} not found or inactive", code="VALIDATION_ERROR")
    mgr = emp_section.get("manager_id")
    if mgr:
        if mgr == employee_id:
            raise BusinessRuleError("An employee cannot report to themselves", code="REPORTING_CYCLE")
        m = await db.employees.find_one({"_id": mgr}, {"lifecycle_state": 1, "employment.manager_id": 1})
        if not m or m.get("lifecycle_state") not in EMPLOYED_STATES:
            raise BusinessRuleError("Manager must be an active employee", code="VALIDATION_ERROR")
        if employee_id:  # walk up to detect cycles
            cur, seen = m, set()
            while cur and cur.get("employment", {}).get("manager_id"):
                nxt = cur["employment"]["manager_id"]
                if nxt == employee_id or nxt in seen:
                    raise BusinessRuleError("Reporting line would create a cycle", code="REPORTING_CYCLE")
                seen.add(nxt)
                cur = await db.employees.find_one({"_id": nxt}, {"employment.manager_id": 1})


async def duplicate_check(identity: dict, contact: dict) -> list[dict]:
    """Hard block on national-ID match; returns fuzzy (name + DOB + phone) candidates."""
    if identity.get("national_id_hash"):
        hit = await db.employees.find_one({"identity.national_id_hash": identity["national_id_hash"]},
                                          {"employee_code": 1, "lifecycle_state": 1})
        if hit:
            raise Conflict("An employee with this national ID already exists", code="DUPLICATE_IDENTITY",
                           details={"employee_id": hit["_id"], "employee_code": hit.get("employee_code"),
                                    "lifecycle_state": hit.get("lifecycle_state"),
                                    "rehire_possible": hit.get("lifecycle_state") == "separated"})
    q = {"identity.first_name": {"$regex": f"^{re.escape(identity['first_name'])}$", "$options": "i"},
         "identity.dob": identity["dob"]}
    phones = [x for x in (contact.get("personal_phone"), contact.get("official_phone")) if x]
    cands = await db.employees.find(q, {"employee_code": 1, "identity": 1, "contact": 1, "lifecycle_state": 1}).to_list(20)
    return [{"employee_id": c["_id"], "employee_code": c.get("employee_code"), "name": full_name(c),
             "lifecycle_state": c.get("lifecycle_state"),
             "phone_match": any(ph in (c.get("contact", {}).get("personal_phone"), c.get("contact", {}).get("official_phone")) for ph in phones)}
            for c in cands]


async def write_history(employee_id: str, event_type: str, before, after, effective_date, actor_id, reason=None, session=None):
    await db.employee_history.insert_one({"_id": new_id(), "employee_id": employee_id, "event_type": event_type,
                                          "from": before, "to": after, "effective_date": str(effective_date) if effective_date else None,
                                          "reason": reason, "actor_id": actor_id, "timestamp": utcnow()}, session=session)


# ---- manual employee codes, extra fields, creation ----------------------------------

async def code_taken(code: str, exclude_id: str | None = None) -> bool:
    """Employee codes are unique ignoring case (EMP-1 and emp-1 are the same code)."""
    filt: dict = {"employee_code": {"$regex": f"^{re.escape(code)}$", "$options": "i"}}
    if exclude_id:
        filt["_id"] = {"$ne": exclude_id}
    return bool(await db.employees.find_one(filt, {"_id": 1}))


async def validate_employee_code(code: str, exclude_id: str | None = None) -> str:
    code = code.strip()
    if not re.fullmatch(EMPLOYEE_CODE_RE, code):
        raise BusinessRuleError("Employee code must be 2-30 characters: letters, digits, '/', '_' or '-', "
                                "starting with a letter or digit", code="INVALID_EMPLOYEE_CODE")
    if await code_taken(code, exclude_id):
        raise Conflict(f"Employee code {code} is already used by another employee", code="DUPLICATE_EMPLOYEE_CODE")
    return code


def clean_identity_patch(values: dict) -> dict:
    if "marital_status" in values:
        try:
            values["marital_status"] = normalize_marital_status(values["marital_status"])
        except ValueError as exc:
            raise BusinessRuleError(str(exc), code="VALIDATION_ERROR") from exc
    for f in ("father_name", "mother_name"):
        if f in values:
            v = values[f]
            v = (str(v).strip() or None) if v is not None else None
            if v and len(v) > 120:
                raise BusinessRuleError(f"identity.{f} is too long (max 120)", code="VALIDATION_ERROR")
            values[f] = v
    return values


def clean_employment_patch(values: dict) -> dict:
    """Type-check the descriptive employment fields of a PATCH (others are validated by validate_employment)."""
    if "reports_view" in values and values["reports_view"] is None:
        values["reports_view"] = False
    extra = {k: values[k] for k in NONCORE_EMPLOYMENT_FIELDS if k in values}
    if not extra:
        return values
    base = {"facility_id": "x", "department_id": "x", "designation_id": "x", "grade_id": "x", "type": "x", "doj": "2000-01-01"}
    try:
        checked = EmploymentIn.model_validate({**base, **extra}).model_dump(mode="json", include=set(extra))
    except ValidationError as exc:
        raise BusinessRuleError("Invalid employment values", code="VALIDATION_ERROR",
                                details=[{"loc": ["employment", *e["loc"]], "msg": e["msg"]} for e in exc.errors()]) from exc
    return {**values, **checked}


async def employee_categories() -> list[str]:
    used = await db.employees.distinct("employment.category")
    seen = {c.lower() for c in DEFAULT_EMPLOYEE_CATEGORIES}
    extra = sorted({str(c).strip() for c in used if c and str(c).strip() and str(c).strip().lower() not in seen}, key=str.lower)
    return [*DEFAULT_EMPLOYEE_CATEGORIES, *extra]


async def create_employee(body: EmployeeCreate, actor_id: str | None, *, ip: str | None = None,
                          extra: dict | None = None) -> dict:
    """Create a pre-boarding employee (duplicate guard, encryption, manual code check, history, audit, event).
    Returns the stored document. `extra` adds top-level fields (e.g. a source reference)."""
    from pymongo.errors import DuplicateKeyError

    from app.core.tenancy import ensure_seat
    await ensure_seat()
    identity = body.identity.model_dump(mode="json")
    contact = body.contact.model_dump(mode="json")
    employment = body.employment.model_dump(mode="json")
    statutory = body.statutory.model_dump(mode="json") if body.statutory else {}
    manual_code = body.employee_code or employment.get("employee_code")
    employment.pop("employee_code", None)
    await validate_employment(employment)
    code = await validate_employee_code(manual_code) if manual_code else None
    _encrypt_inputs(identity, statutory)
    candidates = await duplicate_check(identity, contact)
    strong = [c for c in candidates if c["phone_match"]] or candidates
    if strong and not body.override_duplicate_reason:
        raise Conflict("Possible duplicate employee found (same name + DOB). Provide override_duplicate_reason to continue.",
                       code="POSSIBLE_DUPLICATE", details={"candidates": strong})
    emp = {"_id": new_id(), "employee_code": code, "identity": identity, "contact": contact, "employment": employment,
           "clinical": body.clinical.model_dump(mode="json") if body.clinical else {}, "statutory": statutory,
           "custom_fields": body.custom_fields, "lifecycle_state": "pre_boarding", "is_active_identity": True,
           "separation": {}, "rehire_of": body.rehire_of, "version": 1, "created_at": utcnow(), "created_by": actor_id,
           "updated_at": utcnow(), "updated_by": actor_id, **(extra or {})}
    if code:
        emp["employee_code_manual"] = True
    try:
        await db.employees.insert_one(emp)
    except DuplicateKeyError as exc:
        if "employee_code" in str(exc):
            raise Conflict(f"Employee code {code} is already used by another employee", code="DUPLICATE_EMPLOYEE_CODE") from exc
        raise Conflict("An employee with this national ID already exists", code="DUPLICATE_IDENTITY") from exc
    await write_history(emp["_id"], "created", None, "pre_boarding", employment["doj"], actor_id)
    await audit("employee.create", "employee", emp["_id"], actor_id=actor_id, after=emp, ip=ip,
                meta={"duplicate_override": body.override_duplicate_reason} if body.override_duplicate_reason else None)
    await publish("employee.created", {"employee_id": emp["_id"]})
    return emp


# ---- activation -------------------------------------------------------------------

async def activation_blockers(emp: dict) -> list[str]:
    missing: list[str] = []
    i, c, e = emp.get("identity", {}), emp.get("contact", {}), emp.get("employment", {})
    for f in ("first_name", "dob", "gender"):
        if not i.get(f):
            missing.append(f"identity.{f}")
    for f in ("facility_id", "department_id", "designation_id", "grade_id", "type", "doj"):
        if not e.get(f):
            missing.append(f"employment.{f}")
    if not (c.get("personal_phone") or c.get("official_phone")):
        missing.append("contact.phone")
    if not c.get("emergency"):
        missing.append("contact.emergency")
    if not (c.get("official_email") or c.get("personal_email")):
        missing.append("contact.email (needed for the self-service login)")
    if not e.get("manager_id") and await db.employees.count_documents({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}) > 0:
        missing.append("employment.manager_id")
    designation = await db.designations.find_one({"_id": e.get("designation_id")}) if e.get("designation_id") else None
    if designation and designation.get("is_clinical"):
        if not emp.get("clinical", {}).get("registration_no"):
            missing.append("clinical.registration_no")
        verified = await db.employee_credentials.count_documents({"employee_id": emp["_id"], "type": {"$in": ["registration", "licence"]},
                                                                  "verification_status": "verified", "superseded": {"$ne": True}})
        if not verified:
            missing.append("credential: verified registration/licence (clinical gate)")
    # document checklist: document types flagged required for this employment type
    required = await db.master_values.find({"type": "document_type", "active": True,
                                            "attributes.required_for": e.get("type")}).to_list(None)
    for dt_ in required:
        ok = await db.employee_documents.find_one({"employee_id": emp["_id"], "document_type": dt_["code"],
                                                   "verification_status": "verified", "superseded": {"$ne": True}})
        if not ok:
            missing.append(f"document: {dt_['label']} (verified)")
    return missing


async def clinical_access(emp: dict) -> str:
    """not_applicable | blocked | active | pending_verification (licence gate for clinical designations)."""
    des_id = emp.get("employment", {}).get("designation_id")
    designation = await db.designations.find_one({"_id": des_id}, {"is_clinical": 1}) if des_id else None
    if not (designation and designation.get("is_clinical")):
        return "not_applicable"
    if await db.fitness_blocks.find_one({"employee_id": emp["_id"], "status": "active"}, {"_id": 1}):
        return "blocked"
    verified = await db.employee_credentials.find_one({"employee_id": emp["_id"], "type": {"$in": ["registration", "licence"]},
                                                       "verification_status": "verified", "superseded": {"$ne": True}}, {"_id": 1})
    return "active" if verified else "pending_verification"


async def detail_extras(emp: dict, p: Principal) -> dict:
    """Viewer-specific fields for the profile screen: permissions, allowed lifecycle actions, scheduled changes."""
    e = emp.get("employment", {})
    kw = {"employee_id": emp["_id"], "department_id": e.get("department_id"), "facility_id": e.get("facility_id")}
    is_self = bool(p.employee_id and p.employee_id == emp["_id"])

    def can(perm: str) -> bool:
        return p.has(perm) and p.can_access(perm, **kw)

    approve = can("employee.lifecycle.approve") and not is_self
    initiate = can("employee.lifecycle.initiate") and not is_self
    state = emp.get("lifecycle_state")
    allowed = [a for a, (frm, _) in TRANSITIONS.items() if state in frm] if (approve or initiate) else []
    personal = (can("employee.edit.personal") and p.scope_of("employee.edit.personal") != "self"
                and (not is_self or p.has("employee.edit.core")))
    mgr_id = e.get("manager_id")
    mgr = await db.employees.find_one({"_id": mgr_id}, {"employee_code": 1, "identity": 1}) if mgr_id else None
    scheduled = await db.scheduled_changes.find({"employee_id": emp["_id"], "status": "scheduled"}).sort("effective_date", 1).to_list(20)
    pending = await db.lifecycle_requests.find({"employee_id": emp["_id"], "status": "pending"}).sort("created_at", 1).to_list(20)
    return {
        "manager": {"id": mgr["_id"], "name": full_name(mgr), "employee_code": mgr.get("employee_code")} if mgr else None,
        "clinical_access": await clinical_access(emp),
        "allowed_actions": allowed,
        "viewer": {"can_edit_core": can("employee.edit.core"), "can_edit_personal": personal,
                   "can_view_sensitive": is_self or can("employee.view.sensitive"), "can_lifecycle": bool(allowed),
                   "lifecycle_initiate_only": initiate and not approve, "is_self": is_self},
        "scheduled_changes": [{"id": s["_id"], "action": s["action"], "effective_date": s["effective_date"],
                               "status": "scheduled", "data": s.get("data", {})} for s in scheduled]
                             + [{"id": r["_id"], "action": r["action"], "effective_date": (r.get("data") or {}).get("effective_date"),
                                 "status": "pending_approval", "data": r.get("data", {})} for r in pending],
    }


async def user_names(user_ids) -> dict[str, str]:
    """user id -> display name (linked employee's name, else the login email)."""
    ids = [u for u in set(user_ids) if u]
    if not ids:
        return {}
    users = await db.users.find({"_id": {"$in": ids}}, {"email": 1, "employee_id": 1, "display_name": 1}).to_list(None)
    briefs = await employee_brief([u["employee_id"] for u in users if u.get("employee_id")])
    return {u["_id"]: (briefs.get(u.get("employee_id")) or {}).get("name") or u.get("display_name") or u.get("email", "") for u in users}


async def _code_from_settings(emp: dict, cfg: dict, fac_code: str, session=None) -> str:
    """Company Settings > Employee > Emp ID Auto Generation: {pattern, padding, next_seq}.
    Tokens: {FACILITY} {SEQ} {YEAR} {DEPT} {TYPE}. One company-wide counter, never below next_seq."""
    pattern = str(cfg.get("pattern") or "{FACILITY}-{SEQ}")
    width = max(1, min(int(cfg.get("padding") or 4), 10))
    start = max(1, int(cfg.get("next_seq") or 1))
    await db.counters.update_one({"_id": "empcode:settings"}, {"$max": {"seq": start - 1}}, upsert=True, session=session)
    dept = await db.departments.find_one({"_id": emp["employment"].get("department_id")}, {"code": 1}) \
        if emp["employment"].get("department_id") else None
    etype = (emp["employment"].get("type") or "EMP")[:3].upper()
    year = str(emp["employment"].get("doj") or today_local().isoformat())[:4]
    while True:
        seq = await next_seq("empcode:settings", session=session)
        code = (pattern.replace("{FACILITY}", fac_code).replace("{YEAR}", year).replace("{DEPT}", (dept or {}).get("code") or "GEN")
                .replace("{TYPE}", etype).replace("{SEQ}", str(seq).zfill(width)))
        if "{SEQ}" not in pattern:
            code = f"{code}{str(seq).zfill(width)}"
        if not await code_taken(code):  # never reuse
            await db.system_settings.update_one({"key": "employee_code"}, {"$set": {"value.next_seq": seq + 1}}, session=session)
            return code


async def generate_employee_code(emp: dict, session=None) -> str:
    fac = await db.facilities.find_one({"_id": emp["employment"]["facility_id"]}, {"code": 1})
    fac_code = (fac or {}).get("code", "EMP")
    setting = await db.system_settings.find_one({"key": "employee_code"})
    if setting and (setting.get("value") or {}).get("pattern") and (setting.get("value") or {}).get("auto", True):
        return await _code_from_settings(emp, setting["value"], fac_code, session)
    cfg = await policy.value("employee.code_pattern", employee=emp)
    seq_name = f"empcode:{fac_code}" if cfg.get("sequence") == "facility" else "empcode:group"
    while True:
        seq = await next_seq(seq_name, session=session)
        code = cfg.get("pattern", "{FACILITY}-{SEQ}").replace("{FACILITY}", fac_code).replace(
            "{SEQ}", str(seq).zfill(int(cfg.get("width", 4))))
        if not await code_taken(code):  # never reuse
            return code


async def activate(employee_id: str, actor: Principal, ip: str | None, *, start_state: str | None = None) -> dict:
    from app.modules.auth.service import create_user  # local import to avoid cycles

    emp = await get_employee(employee_id)
    if emp["lifecycle_state"] != "pre_boarding":
        raise BusinessRuleError(f"Cannot activate from {emp['lifecycle_state']}", code="INVALID_TRANSITION")
    blockers = await activation_blockers(emp)
    if blockers:
        raise BusinessRuleError("Activation blocked: mandatory items missing", code="ACTIVATION_BLOCKED", details={"missing": blockers})
    prob = await policy.value("employee.probation", employee=emp)
    months = emp["employment"].get("probation_months")
    months = prob.get("months", 6) if months is None else months
    state = start_state or ("probation" if months > 0 else "confirmed")
    doj = parse_date(emp["employment"]["doj"])
    login_email = emp["contact"].get("official_email") or emp["contact"].get("personal_email")
    existing_user = await db.users.find_one({"employee_id": employee_id})
    if not existing_user and await db.users.find_one({"email": login_email.lower()}):
        raise BusinessRuleError(f"Login email {login_email} is already used by another account", code="DUPLICATE_EMAIL")

    async with transaction() as s:
        code = emp.get("employee_code") or await generate_employee_code(emp, session=s)
        changes = {"employee_code": code, "lifecycle_state": state, "is_active_identity": True,
                   "employment.probation_end": add_months(doj, months).isoformat() if state == "probation" else None,
                   "employment.confirmation_date": doj.isoformat() if state == "confirmed" else None,
                   "activated_at": utcnow(), "updated_at": utcnow(), "updated_by": actor.user_id}
        await db.employees.update_one({"_id": employee_id}, {"$set": changes, "$inc": {"version": 1}}, session=s)
        user = existing_user
        temp_pw = None
        if not user:
            user = await create_user(email=login_email, password=None, employee_id=employee_id,
                                     phone=emp["contact"].get("official_phone") or emp["contact"].get("personal_phone"),
                                     created_by=actor.user_id, session=s)
            temp_pw = user.get("_temp_password")
            await _grant_default_roles(user["_id"], emp, actor.user_id, session=s)
        await write_history(employee_id, "activated", "pre_boarding", state, doj, actor.user_id, session=s)
        await publish("employee.activated", {"employee_id": employee_id, "employee_code": code, "user_id": user["_id"],
                                             "facility_id": emp["employment"]["facility_id"]}, session=s)
    await audit("employee.activate", "employee", employee_id, actor_id=actor.user_id, after={"employee_code": code, "state": state}, ip=ip)
    if temp_pw:
        await notify("employee.welcome", user_ids=[user["_id"]], channels=("email", "in_app"), system=True,
                     title="Welcome — your HRMS login",
                     body=f"Employee code: {code}\nLogin: {login_email}\nTemporary password: {temp_pw}\nPlease change it at first login.")
    emp = await get_employee(employee_id)
    if temp_pw:
        emp["_one_time_login"] = {"email": login_email.lower(), "temporary_password": temp_pw}
    return emp


async def _grant_default_roles(user_id: str, emp: dict, actor_id: str, session=None) -> None:
    codes = {"employee"}
    des = await db.designations.find_one({"_id": emp["employment"].get("designation_id")}, {"default_role_code": 1})
    if des and des.get("default_role_code"):
        codes.add(des["default_role_code"])
    if default := await db.roles.find_one({"default_for_new_users": True}, {"code": 1}):   # Roles → "Default for new users?"
        codes.add(default["code"])
    roles = await db.roles.find({"code": {"$in": list(codes)}, "active": True}).to_list(None)
    for r in roles:
        await db.user_roles.insert_one({"_id": new_id(), "user_id": user_id, "role_id": r["_id"], "assigned_by": actor_id,
                                        "scope": {}}, session=session)


# ---- lifecycle state machine ------------------------------------------------------

TRANSITIONS: dict[str, tuple[tuple[str, ...], str | None]] = {
    "confirm": (("probation",), "confirmed"),
    "extend_probation": (("probation",), "probation"),
    "transfer": (("probation", "confirmed"), None),
    "promote": (("probation", "confirmed"), None),
    "suspend": (("confirmed",), "suspended"),
    "reinstate": (("suspended",), "confirmed"),
    "resign": (("probation", "confirmed"), "on_notice"),
    "withdraw_resignation": (("on_notice",), None),
    "exit_complete": (("on_notice",), "separated"),
    "terminate": (("probation", "confirmed"), "separated"),
    "rehire": (("separated",), "probation"),
}
EVENT_FOR = {"confirm": "employee.confirmed", "transfer": "employee.transferred", "promote": "employee.promoted",
             "suspend": "employee.suspended", "reinstate": "employee.updated", "resign": "employee.resigned",
             "withdraw_resignation": "employee.updated", "exit_complete": "employee.separated",
             "terminate": "employee.separated", "rehire": "employee.activated", "extend_probation": "employee.updated"}


def check_transition(state: str, action: str) -> str | None:
    if action not in TRANSITIONS:
        raise BusinessRuleError(f"Unknown lifecycle action '{action}'", code="INVALID_TRANSITION")
    allowed, target = TRANSITIONS[action]
    if state not in allowed:
        raise BusinessRuleError(f"Cannot {action} an employee in state {state}", code="INVALID_TRANSITION",
                                details={"current_state": state, "allowed_from": list(allowed)})
    return target


async def apply_transition(employee_id: str, action: str, data: dict, actor_id: str | None, ip: str | None = None) -> dict:
    """Apply a lifecycle transition now (validated). Future-dated transfer/promote are scheduled instead."""
    emp = await get_employee(employee_id)
    target = check_transition(emp["lifecycle_state"], action)
    eff = parse_date(data["effective_date"])
    if action in ("transfer", "promote") and eff > today_local():
        sid = new_id()
        await db.scheduled_changes.insert_one({"_id": sid, "employee_id": employee_id, "action": action, "data": {**data, "effective_date": eff.isoformat()},
                                               "effective_date": eff.isoformat(), "status": "scheduled", "actor_id": actor_id, "created_at": utcnow()})
        await audit(f"employee.{action}.scheduled", "employee", employee_id, actor_id=actor_id, after=data, ip=ip)
        return {"scheduled": True, "scheduled_change_id": sid, "effective_date": eff.isoformat()}

    sets: dict = {}
    before: dict = {"state": emp["lifecycle_state"]}
    employment = emp.get("employment", {})
    if action == "transfer":
        keys = ("facility_id", "department_id", "manager_id") + (("designation_id",) if data.get("designation_id") else ())
        new_emp = {k: data.get(k) or employment.get(k) for k in keys}
        await validate_employment({"designation_id": None, "grade_id": None, **new_emp}, employee_id)
        before.update({k: employment.get(k) for k in new_emp})
        sets.update({f"employment.{k}": v for k, v in new_emp.items()})
        if new_emp["department_id"] != employment.get("department_id") and employment.get("sub_department_id"):
            before["sub_department_id"] = employment["sub_department_id"]
            sets["employment.sub_department_id"] = None   # sub-department belongs to the old department
    elif action == "promote":
        new_emp = {k: data.get(k) or employment.get(k) for k in ("designation_id", "grade_id")}
        await validate_employment(new_emp, employee_id)
        before.update({k: employment.get(k) for k in new_emp})
        sets.update({f"employment.{k}": v for k, v in new_emp.items()})
    elif action == "confirm":
        sets["employment.confirmation_date"] = eff.isoformat()
    elif action == "extend_probation":
        if not data.get("probation_end"):
            raise BusinessRuleError("probation_end is required to extend probation", code="VALIDATION_ERROR")
        before["probation_end"] = employment.get("probation_end")
        sets["employment.probation_end"] = str(data["probation_end"])
    elif action == "resign":
        notice = await policy.value("employee.notice", employee=emp)
        days = employment.get("notice_days") or notice.get("days", 30)
        lwd = data.get("last_working_day") or (eff + dt.timedelta(days=days))
        sets.update({"separation.resignation_date": eff.isoformat(), "separation.last_working_day": str(lwd),
                     "separation.reason": data.get("reason")})
    elif action == "withdraw_resignation":
        target = (emp.get("separation") or {}).get("previous_state") or "confirmed"
        sets["separation"] = {}  # {} not None: later "separation.x" updates need a sub-document
    elif action in ("exit_complete", "terminate"):
        sets.update({"separation.separation_date": eff.isoformat(), "separation.type": action, "is_active_identity": False})
    elif action == "rehire":
        from app.core.tenancy import ensure_seat
        await ensure_seat()
        sets.update({"separation": {}, "is_active_identity": True, "employment.doj": eff.isoformat(),
                     "employment.confirmation_date": None,
                     "employment.probation_end": add_months(eff, 6).isoformat()})
        sets["spells"] = (emp.get("spells") or []) + [{"doj": employment.get("doj"),
                                                       "separated": (emp.get("separation") or {}).get("separation_date")}]
    if action == "resign":
        sets["separation.previous_state"] = emp["lifecycle_state"]
    if target:
        sets["lifecycle_state"] = target
    sets["updated_at"] = utcnow()
    sets["updated_by"] = actor_id

    async with transaction() as s:
        res = await db.employees.update_one({"_id": employee_id, "lifecycle_state": emp["lifecycle_state"]},
                                            {"$set": sets, "$inc": {"version": 1}}, session=s)
        if res.modified_count == 0:
            raise Conflict("Employee changed concurrently; reload", code="VERSION_CONFLICT")
        after = {k: v for k, v in sets.items() if k not in ("updated_at", "updated_by")}
        await write_history(employee_id, action, before, after, eff, actor_id, data.get("reason"), session=s)
        await publish(EVENT_FOR[action], {"employee_id": employee_id, "action": action, "effective_date": eff.isoformat(),
                                          "before": before, "after": after}, session=s)
    await audit(f"employee.{action}", "employee", employee_id, actor_id=actor_id, before=before, after=sets, ip=ip)
    if action in ("transfer", "promote"):
        await notify(f"employee.{action}", employee_ids=[employee_id], title=f"Your {action} is effective",
                     body=f"Effective {eff.isoformat()}", dedupe_key=f"{action}-{employee_id}-{eff}")
    return await get_employee(employee_id)


async def apply_due_scheduled_changes() -> int:
    n = 0
    today = today_local().isoformat()
    async for ch in db.scheduled_changes.find({"status": "scheduled", "effective_date": {"$lte": today}}):
        try:
            await _apply_scheduled(ch)
            await db.scheduled_changes.update_one({"_id": ch["_id"]}, {"$set": {"status": "applied", "applied_at": utcnow()}})
            n += 1
        except Exception as exc:  # noqa: BLE001
            await db.scheduled_changes.update_one({"_id": ch["_id"]}, {"$set": {"status": "failed", "error": str(exc)}})
    return n


async def _apply_scheduled(ch: dict) -> None:
    # Run the same transition with today's date so it is not re-scheduled, keeping the original effective date in history.
    data = dict(ch["data"])
    data["effective_date"] = today_local()
    data["reason"] = (data.get("reason") or "") + f" (scheduled for {ch['effective_date']})"
    await apply_transition(ch["employee_id"], ch["action"], data, ch.get("actor_id"))
