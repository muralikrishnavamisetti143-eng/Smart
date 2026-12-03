"""Directors contact book (31.5) — official business contacts with field-level visibility per role.

Field visibility is configured once (`directory_settings`, key `field_visibility`): {field: [role codes]}.
A field missing from the map (or with an empty list) is visible to every holder of `directory.view`;
holders of `directory.manage` always see every field. Entries can additionally be `restricted`
to a list of role codes. Only `directory.manage` can create / edit / deactivate; every change is audited.
"""
from __future__ import annotations

import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, EmailStr, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, NotFound
from app.core.pagination import PageParams, page_params
from app.core.rbac import Principal
from app.core.utils import new_id, out, utcnow
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(prefix="/director-contacts", tags=["Directors Contact Book"])

register_indexes("director_contacts", [IndexModel([("active", ASCENDING), ("name", ASCENDING)])])

ALWAYS_VISIBLE = {"id", "name", "designation", "company", "department", "active", "visibility"}
# Contacts may carry their own `field_visibility` ({field: [role codes]}) which overrides the global map per field.
CONFIGURABLE_FIELDS = {"official_email", "official_phone", "mobile", "office_location", "assistant_name",
                       "assistant_phone", "notes"}
# Placeholder pending confirmation (31.5 Confirm: visibility of mobile numbers).
DEFAULT_VISIBILITY = {"mobile": ["super_admin", "hr_manager"], "notes": ["super_admin", "hr_manager"],
                      "assistant_phone": []}
_PHONE = r"^\+?[0-9 ()-]{6,20}$"


class ContactIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    designation: str = Field(..., min_length=2, max_length=120)
    company: str | None = Field(None, max_length=120)
    department: str | None = Field(None, max_length=120)
    official_email: EmailStr | None = None
    official_phone: str | None = Field(None, pattern=_PHONE)
    mobile: str | None = Field(None, pattern=_PHONE, description="Official mobile; restricted by default")
    office_location: str | None = None
    assistant_name: str | None = None
    assistant_phone: str | None = Field(None, pattern=_PHONE)
    notes: str | None = Field(None, max_length=1000)
    visibility: str = Field("all", pattern="^(all|restricted)$")
    visible_roles: list[str] = Field(default_factory=list, description="For restricted entries")
    field_visibility: dict[str, list[str]] | None = Field(
        None, description="Per-contact override of the global field visibility: {field: [role codes]} ([] = everyone)")
    sort_order: int = 0
    active: bool = True


class ContactPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=120)
    designation: str | None = None
    company: str | None = None
    department: str | None = None
    official_email: EmailStr | None = None
    official_phone: str | None = Field(None, pattern=_PHONE)
    mobile: str | None = Field(None, pattern=_PHONE)
    office_location: str | None = None
    assistant_name: str | None = None
    assistant_phone: str | None = Field(None, pattern=_PHONE)
    notes: str | None = None
    visibility: str | None = Field(None, pattern="^(all|restricted)$")
    visible_roles: list[str] | None = None
    field_visibility: dict[str, list[str]] | None = None
    sort_order: int | None = None
    active: bool | None = None
    version: int | None = None


class VisibilityIn(BaseModel):
    fields: dict[str, list[str]] = Field(..., examples=[{"mobile": ["hr_manager"], "notes": ["hr_manager"]}])


async def field_visibility() -> dict[str, list[str]]:
    doc = await db.directory_settings.find_one({"_id": "field_visibility"})
    return dict(doc["fields"]) if doc else dict(DEFAULT_VISIBILITY)


def _entry_visible(c: dict, p: Principal) -> bool:
    if p.has("directory.manage") or c.get("visibility", "all") == "all":
        return True
    return bool(set(c.get("visible_roles") or []) & set(p.role_codes))


def _shape(c: dict, p: Principal, vis: dict[str, list[str]]) -> dict:
    d = out(c)
    if p.has("directory.manage"):
        return d
    for k in ("created_by", "updated_by", "visible_roles", "version", "sort_order", "field_visibility"):
        d.pop(k, None)
    own = c.get("field_visibility") or {}
    hidden = []
    for f in CONFIGURABLE_FIELDS:
        roles = own[f] if f in own else (vis.get(f) or [])
        if roles and not (set(roles) & set(p.role_codes)):
            d.pop(f, None)
            hidden.append(f)
    d["hidden_fields"] = sorted(hidden)
    return d


async def _check_roles(codes: list[str]) -> None:
    for code in codes:
        if not await db.roles.find_one({"code": code}, {"_id": 1}):
            raise BusinessRuleError(f"Unknown role code {code}", code="VALIDATION_ERROR")


async def _check_field_visibility(fv: dict[str, list[str]] | None) -> None:
    if not fv:
        return
    bad = set(fv) - CONFIGURABLE_FIELDS
    if bad:
        raise BusinessRuleError(f"Unknown fields {sorted(bad)}; configurable: {sorted(CONFIGURABLE_FIELDS)}", code="VALIDATION_ERROR")
    for roles in fv.values():
        await _check_roles(roles)


@router.get("/field-visibility")
async def get_visibility(_: Principal = Depends(require("directory.manage"))):
    return {"fields": await field_visibility(), "configurable": sorted(CONFIGURABLE_FIELDS)}


@router.put("/field-visibility")
async def put_visibility(body: VisibilityIn, request: Request, p: Principal = Depends(require("directory.manage"))):
    bad = set(body.fields) - CONFIGURABLE_FIELDS
    if bad:
        raise BusinessRuleError(f"Unknown fields {sorted(bad)}; configurable: {sorted(CONFIGURABLE_FIELDS)}",
                                code="VALIDATION_ERROR")
    for roles in body.fields.values():
        await _check_roles(roles)
    before = await field_visibility()
    await db.directory_settings.update_one({"_id": "field_visibility"}, {"$set": {
        "fields": body.fields, "updated_by": p.user_id, "updated_at": utcnow()}}, upsert=True)
    await audit("directory.visibility", "directory_settings", "field_visibility", actor_id=p.user_id, before=before,
                after=body.fields, ip=client_ip(request))
    return {"fields": body.fields}


@router.get("", summary="Search contacts (fields filtered by role)")
async def list_contacts(q: str | None = None, company: str | None = None, include_inactive: bool = False,
                        params: PageParams = Depends(page_params), p: Principal = Depends(require("directory.view"))):
    filt: dict = {}
    if not (include_inactive and p.has("directory.manage")):
        filt["active"] = True
    if company:
        filt["company"] = company
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        filt["$or"] = [{"name": rx}, {"designation": rx}, {"company": rx}, {"department": rx}]
    docs = await db.director_contacts.find(filt).sort([("sort_order", 1), ("name", 1)]).to_list(2000)
    docs = [d for d in docs if _entry_visible(d, p)]
    vis = await field_visibility()
    page = docs[params.skip: params.skip + params.page_size]
    return {"items": [_shape(d, p, vis) for d in page], "total": len(docs), "page": params.page, "page_size": params.page_size}


@router.get("/{contact_id}")
async def get_contact(contact_id: str, p: Principal = Depends(require("directory.view"))):
    c = await db.director_contacts.find_one({"_id": contact_id})
    if not c or not _entry_visible(c, p) or (not c.get("active") and not p.has("directory.manage")):
        raise NotFound("Contact not found", code="NOT_FOUND")
    return _shape(c, p, await field_visibility())


@router.post("", status_code=201)
async def create_contact(body: ContactIn, request: Request, p: Principal = Depends(require("directory.manage"))):
    await _check_roles(body.visible_roles)
    await _check_field_visibility(body.field_visibility)
    doc = stamp_new({"_id": new_id(), **body.model_dump()}, p.user_id)
    await db.director_contacts.insert_one(doc)
    await audit("directory.create", "director_contact", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("directory.changed", {"contact_id": doc["_id"], "action": "create"})
    return out(doc)


@router.patch("/{contact_id}")
async def update_contact(contact_id: str, body: ContactPatch, request: Request, p: Principal = Depends(require("directory.manage"))):
    before = await get_or_404(db.director_contacts, contact_id, "Contact")
    changes = body.model_dump(exclude_unset=True, exclude={"version"})
    if "visible_roles" in changes:
        await _check_roles(changes["visible_roles"] or [])
    if "field_visibility" in changes:
        await _check_field_visibility(changes["field_visibility"])
    if not changes:
        raise BusinessRuleError("Nothing to update", code="VALIDATION_ERROR")
    doc = await update_versioned(db.director_contacts, contact_id, changes, p.user_id, body.version)
    await audit("directory.update", "director_contact", contact_id, actor_id=p.user_id,
                before={k: before.get(k) for k in changes}, after=changes, ip=client_ip(request))
    await publish("directory.changed", {"contact_id": contact_id, "action": "update"})
    return out(doc)


@router.delete("/{contact_id}", summary="Deactivate (soft delete) a contact")
async def delete_contact(contact_id: str, request: Request, p: Principal = Depends(require("directory.manage"))):
    before = await get_or_404(db.director_contacts, contact_id, "Contact")
    await update_versioned(db.director_contacts, contact_id, {"active": False}, p.user_id)
    await audit("directory.deactivate", "director_contact", contact_id, actor_id=p.user_id, before=before,
                after={"active": False}, ip=client_ip(request))
    await publish("directory.changed", {"contact_id": contact_id, "action": "deactivate"})
    return {"ok": True}
