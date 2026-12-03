"""Custom field definitions admin (31.11). Master values themselves live in /admin/master/{type}."""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import ensure_unique, get_or_404, stamp_new, update_versioned
from app.core.database import db
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out
from app.modules.customfields import service as svc
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(tags=["Custom Fields"])


def _plain(v: Any) -> Any:
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_plain(x) for x in v]
    return v


class CustomFieldIn(BaseModel):
    entity_type: str
    field_key: str = Field(..., pattern=r"^[a-z][a-z0-9_]{1,40}$")
    label: str = Field(..., min_length=1, max_length=120)
    data_type: str
    required: bool = False
    options: list[dict[str, str] | str] = Field(default_factory=list, description="Inline options (code/label)")
    options_ref: str | None = Field(None, description="Master data type supplying options, e.g. 'location'")
    validation_rule: dict[str, Any] = Field(default_factory=dict, description="min/max/min_length/max_length/regex")
    visibility_roles: list[str] = Field(default_factory=list, description="Empty = visible to everyone with record access")
    editable_roles: list[str] = Field(default_factory=list, description="Form hint: roles that may edit (empty = record editors)")
    section: str | None = Field(None, max_length=80, description="Form section heading")
    help_text: str | None = None
    sort_order: int = 0
    active: bool = True


class CustomFieldPatch(BaseModel):
    label: str | None = None
    required: bool | None = None
    options: list[dict[str, str] | str] | None = None
    options_ref: str | None = None
    validation_rule: dict[str, Any] | None = None
    visibility_roles: list[str] | None = None
    editable_roles: list[str] | None = None
    section: str | None = None
    help_text: str | None = None
    sort_order: int | None = None
    active: bool | None = None
    version: int | None = None
    # immutable — sent only to get a clear error instead of a silent ignore
    entity_type: str | None = None
    field_key: str | None = None
    data_type: str | None = None


ENTITY_LABELS = {"employee": "Employee profile", "leave_request": "Leave request", "ticket": "IT / HR assistance request",
                 "travel_request": "Travel request", "reimbursement": "Reimbursement claim", "separation": "Separation / exit",
                 "director_contact": "Director contact", "announcement": "Announcement", "candidate": "Candidate application",
                 "requisition": "Manpower requisition"}


async def _check(defn: dict) -> None:
    if defn.get("entity_type") not in svc.ENTITY_TYPES:
        raise BusinessRuleError(f"entity_type must be one of {sorted(svc.ENTITY_TYPES)}", code="VALIDATION_ERROR")
    if defn.get("data_type") not in svc.DATA_TYPES:
        raise BusinessRuleError(f"data_type must be one of {sorted(svc.DATA_TYPES)}", code="VALIDATION_ERROR")
    if defn["data_type"] in ("select", "multiselect") and not defn.get("options") and not defn.get("options_ref"):
        raise BusinessRuleError("select fields need options or options_ref", code="VALIDATION_ERROR")
    if defn.get("options_ref"):
        from app.modules.admin.org_setup import MASTER_TYPES
        if defn["options_ref"] not in MASTER_TYPES:
            raise BusinessRuleError(f"options_ref must be a master type {sorted(MASTER_TYPES)}", code="VALIDATION_ERROR")
    rx = (defn.get("validation_rule") or {}).get("regex")
    if rx:
        import re
        try:
            re.compile(rx)
        except re.error:
            raise BusinessRuleError("validation_rule.regex is not a valid pattern", code="VALIDATION_ERROR") from None
    for code in (defn.get("visibility_roles") or []) + (defn.get("editable_roles") or []):
        if not await db.roles.find_one({"code": code}, {"_id": 1}):
            raise BusinessRuleError(f"Unknown role code {code}", code="VALIDATION_ERROR")
    rule = defn.get("validation_rule") or {}
    if rule.get("min") is not None and rule.get("max") is not None and str(rule["min"]) and str(rule["max"]):
        try:
            if Decimal(str(rule["min"])) > Decimal(str(rule["max"])):
                raise BusinessRuleError("validation_rule.max must be >= min", code="VALIDATION_ERROR")
        except ArithmeticError:
            pass
    opts = [o["code"] if isinstance(o, dict) else str(o) for o in defn.get("options") or [] if not isinstance(o, dict) or "code" in o]
    if len(set(opts)) != len(opts):
        raise BusinessRuleError("Option codes must be unique", code="VALIDATION_ERROR")


@router.get("/admin/custom-fields/entities", summary="Forms that support custom fields, with active field counts")
async def entities(_: Principal = Depends(get_principal)):
    counts: dict[str, int] = {}
    for d in await db.custom_field_definitions.find({"active": True}, {"entity_type": 1}).to_list(None):
        counts[d["entity_type"]] = counts.get(d["entity_type"], 0) + 1
    return [{"value": e, "label": ENTITY_LABELS.get(e, e.replace("_", " ").capitalize()), "count": counts.get(e, 0)}
            for e in sorted(svc.ENTITY_TYPES, key=lambda x: ENTITY_LABELS.get(x, x))]


@router.get("/admin/custom-fields", summary="Custom field definitions (forms render from this)")
async def list_fields(entity_type: str | None = None, include_inactive: bool = False,
                      p: Principal = Depends(get_principal)):
    q: dict = {}
    if entity_type:
        q["entity_type"] = entity_type
    if not include_inactive:
        q["active"] = True
    docs = await db.custom_field_definitions.find(q).sort([("entity_type", 1), ("sort_order", 1)]).to_list(None)
    return [_plain(out(d)) for d in docs if svc._visible(d, p) or p.has("masterdata.manage")]


@router.post("/admin/custom-fields", status_code=201)
async def create_field(body: CustomFieldIn, request: Request, p: Principal = Depends(require("masterdata.manage"))):
    data = body.model_dump()
    await _check(data)
    await ensure_unique(db.custom_field_definitions, {"entity_type": body.entity_type, "field_key": body.field_key},
                        f"Field {body.field_key} already exists for {body.entity_type}", code="DUPLICATE_CODE")
    doc = stamp_new({"_id": new_id(), **data}, p.user_id)
    await db.custom_field_definitions.insert_one(doc)
    await audit("custom_field.create", "custom_field", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("config.updated", {"area": "custom_fields", "entity_type": body.entity_type})
    return _plain(out(doc))


@router.patch("/admin/custom-fields/{field_id}",
              summary="Edit metadata. entity_type / field_key / data_type are immutable — deactivate and create a new field")
async def update_field(field_id: str, body: CustomFieldPatch, request: Request,
                       p: Principal = Depends(require("masterdata.manage"))):
    before = await get_or_404(db.custom_field_definitions, field_id, "Custom field")
    for k, code in (("entity_type", "FIELD_KEY_IMMUTABLE"), ("field_key", "FIELD_KEY_IMMUTABLE"), ("data_type", "FIELD_TYPE_IMMUTABLE")):
        if getattr(body, k) is not None and getattr(body, k) != before.get(k):
            raise BusinessRuleError(f"{k} cannot change after creation — deactivate and create a new field", code=code)
    changes = clean(body.model_dump(exclude={"version", "entity_type", "field_key", "data_type"}))
    await _check({**before, **changes})
    doc = await update_versioned(db.custom_field_definitions, field_id, changes, p.user_id, body.version)
    await audit("custom_field.update", "custom_field", field_id, actor_id=p.user_id, before=before, after=doc,
                ip=client_ip(request))
    await publish("config.updated", {"area": "custom_fields", "entity_type": before["entity_type"]})
    return _plain(out(doc))


class ValidateIn(BaseModel):
    entity_type: str
    values: dict[str, Any] = Field(default_factory=dict)


@router.post("/admin/custom-fields/validate", summary="Validate values against the definitions (form preview)")
async def validate(body: ValidateIn, _: Principal = Depends(get_principal)):
    return {"valid": True, "values": _plain(await svc.validate_custom_fields(body.entity_type, body.values))}
