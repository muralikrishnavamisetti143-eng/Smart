"""HR Letters (Company Settings > HR Letters).

Templates are ordinary document templates (`document_templates`, types increment_letter, promotion_letter,
relieving_letter, warning_letter, experience_certificate, termination_letter, other_letter) edited in the
template editor. This module adds the company stamp + authorised signature placed on every letter, and
"generate a letter for an employee": merge fields are filled from the employee record plus the details the
HR user types (effective date, new CTC, reason...), and the PDF is returned and logged in `hr_letters_issued`.
"""
from __future__ import annotations

import base64
import binascii
import html
import io
import re

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator
from pymongo import DESCENDING, IndexModel

from app.core.crud import get_or_404
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal
from app.core.tenant_context import current_company
from app.core.utils import new_id, outs, today_local, utcnow
from app.modules.core_hr.service import full_name
from app.shared.audit import audit
from app.shared.notifications import render

router = APIRouter(prefix="/hr-letters", tags=["HR Letters"])
MANAGE = "template.manage"

register_indexes("hr_letters_issued", [IndexModel([("employee_id", 1), ("created_at", DESCENDING)])])

LETTER_TYPES = [
    ("increment_letter", "Increment Letter"), ("promotion_letter", "Promotion Letter"), ("relieving_letter", "Relieving Letter"),
    ("warning_letter", "Warning Letter"), ("experience_certificate", "Experience Letter"),
    ("termination_letter", "Termination Letter"), ("other_letter", "Other Letters"),
]
_TYPE_KEYS = {k for k, _ in LETTER_TYPES}
_IMG = re.compile(r"data:image/(png|jpeg);base64,([A-Za-z0-9+/=]+)")


def _check_image(v: str | None) -> str | None:
    if not v:
        return v
    m = _IMG.fullmatch(v)
    if not m:
        raise ValueError("Upload a PNG or JPEG image")
    try:
        raw = base64.b64decode(m[2], validate=True)
    except binascii.Error as exc:
        raise ValueError("The image is not valid") from exc
    if len(raw) > 300 * 1024:
        raise ValueError("The image must be smaller than 300 KB")
    if not raw.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
        raise ValueError("Upload a PNG or JPEG image")
    return v


class Mark(BaseModel):
    kind: str = Field("image", pattern="^(image|text)$")
    image: str | None = Field(None, max_length=420_000)
    text: str | None = Field(None, max_length=120, description="Typed stamp / signature text")
    position: str = Field("bottom_right", pattern="^(bottom_left|bottom_right|bottom_center)$")

    @field_validator("image")
    @classmethod
    def _img(cls, v: str | None) -> str | None:
        return _check_image(v)


class StampIn(BaseModel):
    combined: bool = False
    stamp: Mark = Field(default_factory=Mark)
    signature: Mark = Field(default_factory=Mark)
    signatory_name: str | None = Field(None, max_length=80)
    signatory_title: str | None = Field(None, max_length=80)


async def _stamp() -> dict:
    doc = await db.letter_settings.find_one({"_id": "stamp"}) or {}
    doc.pop("_id", None)
    return {"combined": False, "stamp": {"kind": "image", "position": "bottom_left"},
            "signature": {"kind": "image", "position": "bottom_right"}, **doc}


@router.get("/types", summary="Letter types with how many templates each has")
async def letter_types(_: Principal = Depends(require(MANAGE))):
    rows = await (await db.document_templates.aggregate([{"$match": {"type": {"$in": list(_TYPE_KEYS)}}},
                                                         {"$group": {"_id": "$type", "n": {"$sum": 1},
                                                                     "active": {"$sum": {"$cond": ["$active", 1, 0]}}}}])).to_list(None)
    by = {r["_id"]: r for r in rows}
    return [{"type": k, "label": label, "templates": by.get(k, {}).get("n", 0), "active": by.get(k, {}).get("active", 0)}
            for k, label in LETTER_TYPES]


@router.get("/stamp", summary="Company stamp and authorised signature placed on HR letters")
async def get_stamp(_: Principal = Depends(require(MANAGE))):
    return await _stamp()


@router.put("/stamp")
async def put_stamp(body: StampIn, request: Request, p: Principal = Depends(require(MANAGE))):
    data = body.model_dump()
    await db.letter_settings.update_one({"_id": "stamp"}, {"$set": {**data, "updated_by": p.user_id, "updated_at": utcnow()}}, upsert=True)
    await audit("hr_letters.stamp.update", "letter_settings", "stamp", actor_id=p.user_id,
                after={"combined": body.combined, "stamp": body.stamp.kind, "signature": body.signature.kind}, ip=client_ip(request))
    return await _stamp()


# ---- generate ------------------------------------------------------------------------------------------
class GenerateIn(BaseModel):
    template_id: str
    employee_id: str
    fields: dict[str, str] = Field(default_factory=dict, description="letter.* values typed by HR, e.g. effective_date")


def _fmt(d: str | None) -> str:
    if not d:
        return ""
    import datetime as dt
    try:
        return dt.date.fromisoformat(str(d)[:10]).strftime("%d %b %Y")
    except ValueError:
        return str(d)


async def _context(emp: dict, extra: dict[str, str]) -> dict:
    e = emp.get("employment", {})
    des = await db.designations.find_one({"_id": e.get("designation_id")}, {"name": 1}) if e.get("designation_id") else None
    dep = await db.departments.find_one({"_id": e.get("department_id")}, {"name": 1}) if e.get("department_id") else None
    fac = await db.facilities.find_one({"_id": e.get("facility_id")}, {"name": 1}) if e.get("facility_id") else None
    mgr = await db.employees.find_one({"_id": e.get("manager_id")}, {"identity": 1}) if e.get("manager_id") else None
    group = await db.groups.find_one({}, {"name": 1}) or {}
    company = current_company() or {}
    letter = {k.removeprefix("letter."): v for k, v in extra.items() if v not in (None, "")}
    for k in ("effective_date", "last_working_day"):
        if k in letter and re.fullmatch(r"\d{4}-\d{2}-\d{2}", letter[k]):
            letter[k] = _fmt(letter[k])
    return {"employee": {"name": full_name(emp), "first_name": emp.get("identity", {}).get("first_name"),
                         "code": emp.get("employee_code"), "designation": (des or {}).get("name"), "department": (dep or {}).get("name"),
                         "facility": (fac or {}).get("name"), "date_of_joining": _fmt(e.get("doj"))},
            "manager": {"name": full_name(mgr) if mgr else None},
            "org": {"name": company.get("name") or group.get("name"), "hr_email": (company.get("contact") or {}).get("email")},
            "letter": letter, "today": today_local().strftime("%d %b %Y")}


def _paragraphs(text: str) -> list[str]:
    """Template text/HTML -> plain paragraphs (bold/italic/underline kept, everything else escaped)."""
    t = re.sub(r"(?i)<br\s*/?>", "\n", text)
    t = re.sub(r"(?i)</(p|div|h\d|li)>", "\n\n", t)
    t = re.sub(r"(?i)<li[^>]*>", "• ", t)
    t = re.sub(r"(?i)<(/?)(b|strong|i|em|u)\b[^>]*>",
               lambda m: f"\x00{m[1]}{ {'strong': 'b', 'em': 'i'}.get(m[2].lower(), m[2].lower()) }\x01", t)
    t = re.sub(r"<[^>]+>", "", t)
    t = html.escape(html.unescape(t), quote=False)
    t = re.sub(r"\x00(/?[biu])\x01", r"<\1>", t)
    return [p.strip().replace("\n", "<br/>") for p in re.split(r"\n\s*\n", t) if p.strip()]


def _image_reader(data_url: str | None):
    from reportlab.lib.utils import ImageReader
    m = _IMG.fullmatch(data_url or "")
    return ImageReader(io.BytesIO(base64.b64decode(m[2]))) if m else None


def _pdf(title: str, paragraphs: list[str], stamp: dict, company: dict) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

    brand = (company.get("branding") or {})
    logo = _image_reader(brand.get("logo"))
    name = company.get("name") or ""

    def page(c, _doc):
        w, h = A4
        if logo:
            c.drawImage(logo, 18 * mm, h - 28 * mm, width=18 * mm, height=18 * mm, preserveAspectRatio=True, mask="auto")
        c.setFont("Helvetica-Bold", 13)
        c.drawString((40 if logo else 18) * mm, h - 19 * mm, name)
        c.setStrokeColorRGB(0.8, 0.82, 0.86)
        c.line(18 * mm, h - 32 * mm, w - 18 * mm, h - 32 * mm)
        # stamp and signature
        marks = [stamp["stamp"]] if stamp.get("combined") else [stamp["stamp"], stamp["signature"]]
        for mark in marks:
            x = {"bottom_left": 22 * mm, "bottom_center": w / 2 - 20 * mm}.get(mark.get("position"), w - 62 * mm)
            img = _image_reader(mark.get("image")) if mark.get("kind") == "image" else None
            if img:
                c.drawImage(img, x, 30 * mm, width=40 * mm, height=22 * mm, preserveAspectRatio=True, mask="auto")
            elif mark.get("text"):
                c.setFont("Helvetica-BoldOblique", 11)
                c.drawString(x, 38 * mm, mark["text"][:40])
        if stamp.get("signatory_name"):
            c.setFont("Helvetica-Bold", 9)
            c.drawString(w - 62 * mm, 25 * mm, stamp["signatory_name"])
            c.setFont("Helvetica", 9)
            c.drawString(w - 62 * mm, 20 * mm, stamp.get("signatory_title") or "")

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=40 * mm, bottomMargin=60 * mm,
                            title=title)
    body = ParagraphStyle("body", fontName="Helvetica", fontSize=10.5, leading=15)
    story = []
    for p in paragraphs:
        story += [Paragraph(p, body), Spacer(1, 4 * mm)]
    doc.build(story or [Paragraph("", body)], onFirstPage=page, onLaterPages=page)
    return buf.getvalue()


@router.post("/generate", summary="Fill a letter template for an employee and download it as PDF")
async def generate(body: GenerateIn, request: Request, p: Principal = Depends(require(MANAGE))):
    tpl = await get_or_404(db.document_templates, body.template_id, "Template")
    if tpl.get("type") not in _TYPE_KEYS:
        raise BusinessRuleError("This template is not an HR letter", code="VALIDATION_ERROR")
    emp = await get_or_404(db.employees, body.employee_id, "Employee")
    ctx = await _context(emp, body.fields)
    text, missing = render(tpl.get("body") or "", ctx)
    if missing:
        raise BusinessRuleError("Fill in: " + ", ".join(sorted(set(missing))), code="UNRESOLVED_MERGE_FIELDS",
                                details={"missing_fields": sorted(set(missing))})
    label = dict(LETTER_TYPES).get(tpl["type"], "Letter")
    pdf = _pdf(label, _paragraphs(text), await _stamp(), current_company() or {})
    rec = {"_id": new_id(), "employee_id": emp["_id"], "template_id": tpl["_id"], "type": tpl["type"], "template_name": tpl.get("name"),
           "fields": body.fields, "created_by": p.user_id, "created_at": utcnow()}
    await db.hr_letters_issued.insert_one(rec)
    await audit("hr_letters.generate", "employee", emp["_id"], actor_id=p.user_id, after={"type": tpl["type"], "template": tpl.get("name")},
                ip=client_ip(request))
    fname = f"{label.replace(' ', '-')}-{emp.get('employee_code') or emp['_id']}.pdf"
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@router.get("/issued", summary="Letters generated recently")
async def issued(employee_id: str | None = None, _: Principal = Depends(require(MANAGE))):
    rows = await db.hr_letters_issued.find({"employee_id": employee_id} if employee_id else {}).sort("created_at", -1).to_list(100)
    emps = {e["_id"]: e for e in await db.employees.find({"_id": {"$in": list({r["employee_id"] for r in rows})}},
                                                         {"identity": 1, "employee_code": 1}).to_list(None)}
    res = outs(rows)
    for r in res:
        e = emps.get(r["employee_id"]) or {}
        r["employee_name"], r["employee_code"] = full_name(e) if e else None, e.get("employee_code")
        r["label"] = dict(LETTER_TYPES).get(r["type"], r["type"])
    return res
