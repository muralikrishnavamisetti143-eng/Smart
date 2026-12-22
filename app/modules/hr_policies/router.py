"""HR Management > Policies Management.

Policy documents (text and/or a PDF) that HR publishes; employees read published policies and acknowledge them.
Acknowledgements belong to a policy *version*: changing the title, description, content or file raises the
version, so everyone has to acknowledge the new text again.
"""
from __future__ import annotations

import base64
import binascii
import datetime as dt
import re

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator
from pymongo import DESCENDING, IndexModel

from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError, NotFound
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.core_hr.service import full_name
from app.shared.audit import audit

router = APIRouter(prefix="/hr-policies", tags=["HR — Policies"])

MANAGE = ("policy.configure", "template.manage")
CATEGORIES = ["HR", "Leave", "Attendance", "Code of Conduct", "IT & Security", "Health & Safety", "Payroll", "Other"]
MAX_PDF = 5 * 1024 * 1024
_DATA_URL = re.compile(r"data:application/pdf;base64,([A-Za-z0-9+/=\s]+)")
_VERSIONED = ("title", "description", "content")

register_indexes("hr_policies", [IndexModel([("published", 1), ("updated_at", DESCENDING)]), IndexModel([("category", 1)])])
register_indexes("hr_policy_acks", [IndexModel([("policy_id", 1), ("version", 1), ("employee_id", 1)], unique=True),
                                    IndexModel([("employee_id", 1)])])


class _Blank(BaseModel):
    @model_validator(mode="before")
    @classmethod
    def _blank(cls, v):
        if isinstance(v, dict):
            return {k: (None if isinstance(x, str) and not x.strip() and k != "content" else x) for k, x in v.items()}
        return v


class PolicyIn(_Blank):
    title: str = Field(..., min_length=2, max_length=200)
    category: str = "Other"
    description: str | None = Field(None, max_length=1000)
    content: str | None = Field(None, max_length=200_000, description="Markdown / plain text")
    effective_from: dt.date | None = None
    requires_ack: bool = True
    published: bool = False
    file_data: str | None = Field(None, max_length=7_200_000, description="PDF as a data URL (data:application/pdf;base64,...) ≤ 5 MB")
    file_name: str | None = Field(None, max_length=200)


class PolicyPatch(_Blank):
    title: str | None = Field(None, min_length=2, max_length=200)
    category: str | None = None
    description: str | None = Field(None, max_length=1000)
    content: str | None = Field(None, max_length=200_000)
    effective_from: dt.date | None = None
    requires_ack: bool | None = None
    published: bool | None = None
    file_data: str | None = Field(None, max_length=7_200_000)
    file_name: str | None = Field(None, max_length=200)
    remove_file: bool = False


def _can_manage(p: Principal) -> bool:
    return p.has_any(*MANAGE)


def _category(v: str | None) -> str:
    if v not in CATEGORIES:
        raise BusinessRuleError("Choose a category from the list", code="VALIDATION_ERROR",
                                details={"category": f"One of: {', '.join(CATEGORIES)}"})
    return v


def _pdf(data_url: str, name: str | None, title: str) -> tuple[dict, bytes]:
    m = _DATA_URL.fullmatch(data_url.strip())
    if not m:
        raise BusinessRuleError("Upload a PDF file", code="VALIDATION_ERROR", details={"file_data": "Only PDF files are accepted"})
    try:
        raw = base64.b64decode(re.sub(r"\s", "", m[1]), validate=True)
    except binascii.Error as exc:
        raise BusinessRuleError("The file is not valid", code="VALIDATION_ERROR", details={"file_data": "Invalid file"}) from exc
    if len(raw) > MAX_PDF:
        raise BusinessRuleError("The PDF must be 5 MB or smaller", code="VALIDATION_ERROR", details={"file_data": "Larger than 5 MB"})
    if not raw.startswith(b"%PDF"):
        raise BusinessRuleError("Upload a PDF file", code="VALIDATION_ERROR", details={"file_data": "Only PDF files are accepted"})
    fname = (name or re.sub(r"[^\w\- ]", "", title).strip() or "policy")
    if not fname.lower().endswith(".pdf"):
        fname += ".pdf"
    return {"name": fname, "mime": "application/pdf", "size": len(raw)}, raw


async def _items(rows: list[dict], p: Principal) -> list[dict]:
    if not rows:
        return []
    ids = [r["_id"] for r in rows]
    agg = await (await db.hr_policy_acks.aggregate([
        {"$match": {"policy_id": {"$in": ids}}},
        {"$group": {"_id": {"p": "$policy_id", "v": "$version"}, "n": {"$sum": 1}}}])).to_list(None)
    counts = {(a["_id"]["p"], a["_id"]["v"]): a["n"] for a in agg}
    mine: set[tuple[str, int]] = set()
    if p.employee_id:
        mine = {(a["policy_id"], a["version"]) for a in await db.hr_policy_acks.find(
            {"policy_id": {"$in": ids}, "employee_id": p.employee_id}, {"policy_id": 1, "version": 1}).to_list(None)}
    employees = await db.employees.count_documents({"lifecycle_state": {"$in": list(EMPLOYED_STATES)}})
    return [{"id": r["_id"], "title": r["title"], "category": r.get("category"), "description": r.get("description"),
             "content": r.get("content") or "", "file": r.get("file"), "effective_from": r.get("effective_from"),
             "version": r.get("version", 1), "requires_ack": r.get("requires_ack", True), "published": r.get("published", False),
             "ack_count": counts.get((r["_id"], r.get("version", 1)), 0), "employee_count": employees,
             "acknowledged": (r["_id"], r.get("version", 1)) in mine, "published_at": r.get("published_at"),
             "created_at": r.get("created_at"), "updated_at": r.get("updated_at")} for r in rows]


async def _visible(policy_id: str, p: Principal) -> dict:
    pol = await get_or_404(db.hr_policies, policy_id, "Policy")
    if not pol.get("published") and not _can_manage(p):
        raise NotFound("Policy not found")
    return pol


@router.get("/categories", summary="Policy categories")
async def categories(_: Principal = Depends(get_principal)):
    return CATEGORIES


@router.get("", summary="Policies (employees see published ones; policy managers see all)")
async def list_policies(q: str | None = None, category: str | None = None, published: bool | None = None,
                        p: Principal = Depends(get_principal)):
    filt: dict = {}
    if not _can_manage(p):
        filt["published"] = True
    elif published is not None:
        filt["published"] = published
    if category:
        filt["category"] = category
    if q and q.strip():
        rx = {"$regex": re.escape(q.strip()[:100]), "$options": "i"}
        filt["$or"] = [{"title": rx}, {"description": rx}, {"category": rx}]
    rows = await db.hr_policies.find(filt, {"_id": 1, "title": 1, "category": 1, "description": 1, "content": 1, "file": 1,
                                            "effective_from": 1, "version": 1, "requires_ack": 1, "published": 1,
                                            "published_at": 1, "created_at": 1, "updated_at": 1}) \
        .sort("updated_at", -1).to_list(500)
    return {"items": await _items(rows, p), "categories": CATEGORIES}


@router.get("/{policy_id}")
async def get_policy(policy_id: str, p: Principal = Depends(get_principal)):
    return (await _items([await _visible(policy_id, p)], p))[0]


@router.post("", status_code=201, summary="Create a policy (optional PDF as a data URL in file_data)")
async def create_policy(body: PolicyIn, request: Request, p: Principal = Depends(require(*MANAGE, any_of=True))):
    _category(body.category)
    now = utcnow()
    pid = new_id()
    doc = {"_id": pid, "title": body.title.strip(), "category": body.category, "description": body.description,
           "content": body.content or "", "effective_from": body.effective_from.isoformat() if body.effective_from else None,
           "requires_ack": body.requires_ack, "published": body.published, "published_at": now if body.published else None,
           "file": None, "version": 1, "created_at": now, "created_by": p.user_id, "updated_at": now, "updated_by": p.user_id}
    if body.file_data:
        meta, raw = _pdf(body.file_data, body.file_name, doc["title"])
        await db.hr_policy_files.replace_one({"_id": pid}, {"_id": pid, **meta, "data": raw, "uploaded_at": now}, upsert=True)
        doc["file"] = meta
    await db.hr_policies.insert_one(doc)
    await audit("hr_policy.create", "hr_policy", pid, actor_id=p.user_id,
                after={k: doc[k] for k in ("title", "category", "published", "requires_ack", "file")}, ip=client_ip(request))
    return (await _items([doc], p))[0]


@router.patch("/{policy_id}", summary="Edit a policy; changing its text or file raises the version (re-acknowledgement)")
async def update_policy(policy_id: str, body: PolicyPatch, request: Request, p: Principal = Depends(require(*MANAGE, any_of=True))):
    pol = await get_or_404(db.hr_policies, policy_id, "Policy")
    data = body.model_dump(mode="json", exclude_unset=True)
    file_data, file_name, remove_file = data.pop("file_data", None), data.pop("file_name", None), data.pop("remove_file", False)
    if "title" in data and not data["title"]:
        raise BusinessRuleError("Title is required", code="VALIDATION_ERROR", details={"title": "Required"})
    if "category" in data:
        _category(data["category"])
    for k in ("requires_ack", "published"):
        if k in data and data[k] is None:
            data.pop(k)
    if "content" in data:
        data["content"] = data["content"] or ""
    now = utcnow()
    bump = any(k in data and data[k] != pol.get(k) for k in _VERSIONED)
    if file_data:
        meta, raw = _pdf(file_data, file_name, data.get("title") or pol["title"])
        await db.hr_policy_files.replace_one({"_id": policy_id}, {"_id": policy_id, **meta, "data": raw, "uploaded_at": now}, upsert=True)
        data["file"], bump = meta, True
    elif remove_file and pol.get("file"):
        await db.hr_policy_files.delete_one({"_id": policy_id})
        data["file"], bump = None, True
    elif file_name and pol.get("file"):
        name = file_name if file_name.lower().endswith(".pdf") else file_name + ".pdf"
        data["file"] = {**pol["file"], "name": name}
        await db.hr_policy_files.update_one({"_id": policy_id}, {"$set": {"name": name}})
    if data.get("published") and not pol.get("published"):
        data["published_at"] = now
    update: dict = {"$set": {**data, "updated_at": now, "updated_by": p.user_id}}
    if bump:
        update["$inc"] = {"version": 1}
    await db.hr_policies.update_one({"_id": policy_id}, update)
    await audit("hr_policy.update", "hr_policy", policy_id, actor_id=p.user_id,
                before={k: pol.get(k) for k in data if k not in ("content",)},
                after={k: v for k, v in data.items() if k != "content"} | {"version_bumped": bump}, ip=client_ip(request))
    return (await _items([await db.hr_policies.find_one({"_id": policy_id})], p))[0]


@router.delete("/{policy_id}", status_code=204)
async def delete_policy(policy_id: str, request: Request, p: Principal = Depends(require(*MANAGE, any_of=True))):
    pol = await get_or_404(db.hr_policies, policy_id, "Policy")
    await db.hr_policies.delete_one({"_id": policy_id})
    await db.hr_policy_files.delete_one({"_id": policy_id})
    await db.hr_policy_acks.delete_many({"policy_id": policy_id})
    await audit("hr_policy.delete", "hr_policy", policy_id, actor_id=p.user_id,
                before={"title": pol["title"], "category": pol.get("category"), "version": pol.get("version")}, ip=client_ip(request))
    return Response(status_code=204)


@router.get("/{policy_id}/file", summary="Download the policy PDF")
async def policy_file(policy_id: str, download: bool = False, p: Principal = Depends(get_principal)):
    pol = await _visible(policy_id, p)
    f = await db.hr_policy_files.find_one({"_id": policy_id}) if pol.get("file") else None
    if not f:
        raise NotFound("This policy has no file")
    name = f["name"].replace('"', "")
    return Response(bytes(f["data"]), media_type=f.get("mime") or "application/pdf",
                    headers={"Content-Disposition": f'{"attachment" if download else "inline"}; filename="{name}"'})


@router.post("/{policy_id}/acknowledge", summary="The signed-in employee acknowledges the current version")
async def acknowledge(policy_id: str, request: Request, p: Principal = Depends(get_principal)):
    pol = await _visible(policy_id, p)
    if not pol.get("published"):
        raise BusinessRuleError("Only published policies can be acknowledged", code="NOT_PUBLISHED")
    if not p.employee_id:
        raise BusinessRuleError("Only employees can acknowledge policies", code="NO_EMPLOYEE_PROFILE")
    version = pol.get("version", 1)
    res = await db.hr_policy_acks.update_one(
        {"policy_id": policy_id, "version": version, "employee_id": p.employee_id},
        {"$setOnInsert": {"_id": new_id(), "user_id": p.user_id, "acknowledged_at": utcnow(), "ip": client_ip(request)}}, upsert=True)
    if res.upserted_id:
        await audit("hr_policy.acknowledge", "hr_policy", policy_id, actor_id=p.user_id,
                    after={"employee_id": p.employee_id, "version": version}, ip=client_ip(request))
    return (await _items([pol], p))[0]


@router.get("/{policy_id}/acknowledgements", summary="Who acknowledged the current version")
async def acknowledgements(policy_id: str, _: Principal = Depends(require(*MANAGE, any_of=True))):
    pol = await get_or_404(db.hr_policies, policy_id, "Policy")
    acks = await db.hr_policy_acks.find({"policy_id": policy_id, "version": pol.get("version", 1)}) \
        .sort("acknowledged_at", -1).to_list(None)
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": [a["employee_id"] for a in acks]}},
                                                         {"identity": 1, "employee_code": 1}).to_list(None)}
    return [{"employee_id": a["employee_id"], "name": full_name(emps[a["employee_id"]]) if a["employee_id"] in emps else None,
             "code": (emps.get(a["employee_id"]) or {}).get("employee_code"), "acknowledged_at": a["acknowledged_at"],
             "version": a["version"]} for a in acks]
