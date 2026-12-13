"""Module 12 reference catalogues: credential types, issuing authorities and document types.

Credential types and authorities are effective-dated policy values (placeholders pending HR / credentialing
confirmation) so they can be changed without a release.  Document types are the Core HR `document_type`
master (admin-managed under /admin/master/document_type); compliance attributes live in `attributes`:
``category, sensitive, signing (none|ack|sign), has_expiry``.
"""
from __future__ import annotations

from app.core.database import db
from app.shared import policy

# ---- credential types -------------------------------------------------------------------------------
# key -> backend credential `type` (registration|licence|certification|training|qualification) + optional exact `name`.
# A requirement on a key with type "training" becomes a `training` requirement (training_code = name).
policy.DEFAULTS.setdefault("compliance.credential_types", {"items": [
    {"key": "registration", "label": "Professional council registration", "type": "registration", "name": None,
     "primary_source_required": True},
    {"key": "licence", "label": "Practice licence", "type": "licence", "name": None, "primary_source_required": True},
    {"key": "bls", "label": "Basic Life Support (BLS)", "type": "training", "name": "BLS",
     "primary_source_required": False, "default_authority_id": "aha"},
    {"key": "acls", "label": "Advanced Cardiac Life Support (ACLS)", "type": "training", "name": "ACLS",
     "primary_source_required": False, "default_authority_id": "aha"},
    {"key": "pals", "label": "Paediatric Advanced Life Support (PALS)", "type": "training", "name": "PALS",
     "primary_source_required": False, "default_authority_id": "aha"},
    {"key": "nrp", "label": "Neonatal Resuscitation (NRP)", "type": "training", "name": "NRP",
     "primary_source_required": False, "default_authority_id": "iap"},
    {"key": "fire_safety", "label": "Fire safety training", "type": "training", "name": "Fire safety",
     "primary_source_required": False, "default_authority_id": "hosp_training"},
    {"key": "infection_control", "label": "Infection control training", "type": "training", "name": "Infection control",
     "primary_source_required": False, "default_authority_id": "hosp_training"},
    {"key": "radiation_safety", "label": "Radiation safety (AERB)", "type": "certification", "name": "Radiation safety",
     "primary_source_required": True, "default_authority_id": "aerb"},
    {"key": "certification", "label": "Other certification", "type": "certification", "name": None,
     "primary_source_required": False},
    {"key": "qualification", "label": "Qualification", "type": "qualification", "name": None,
     "primary_source_required": False},
]})

policy.DEFAULTS.setdefault("compliance.authorities", {"items": [
    {"id": "kmc", "name": "Karnataka Medical Council", "type": "council", "jurisdiction": "Karnataka",
     "verification_method": "Online register lookup"},
    {"id": "ksnc", "name": "Karnataka State Nursing Council", "type": "council", "jurisdiction": "Karnataka",
     "verification_method": "Online register lookup"},
    {"id": "ksahc", "name": "Karnataka State Allied & Healthcare Council", "type": "council", "jurisdiction": "Karnataka",
     "verification_method": "Written confirmation"},
    {"id": "nmc", "name": "National Medical Commission", "type": "regulator", "jurisdiction": "India",
     "verification_method": "Indian Medical Register lookup"},
    {"id": "inc", "name": "Indian Nursing Council", "type": "regulator", "jurisdiction": "India",
     "verification_method": "Nurses registry lookup"},
    {"id": "aerb", "name": "Atomic Energy Regulatory Board", "type": "regulator", "jurisdiction": "India",
     "verification_method": "eLORA lookup"},
    {"id": "aha", "name": "American Heart Association (training centre)", "type": "training_provider",
     "jurisdiction": "International", "verification_method": "eCard verification"},
    {"id": "iap", "name": "Indian Academy of Paediatrics", "type": "training_provider", "jurisdiction": "India",
     "verification_method": "Certificate check"},
    {"id": "hosp_training", "name": "Hospital training department", "type": "internal", "jurisdiction": "Internal",
     "verification_method": "LMS record"},
]})


async def credential_types() -> list[dict]:
    return list((await policy.value("compliance.credential_types")).get("items") or [])


async def authorities() -> list[dict]:
    return list((await policy.value("compliance.authorities")).get("items") or [])


def _same(a: str | None, b: str | None) -> bool:
    return (a or "").strip().lower() == (b or "").strip().lower()


def credential_key(cred: dict, types: list[dict]) -> str:
    """Catalogue key of a stored credential: exact (type, name) match first, then the generic entry for its type."""
    for t in types:
        if t.get("name") and t["type"] == cred.get("type") and (_same(t["name"], cred.get("name")) or _same(t["name"], cred.get("code"))):
            return t["key"]
    for t in types:
        if not t.get("name") and t["type"] == cred.get("type"):
            return t["key"]
    return cred.get("type") or "certification"


def find_type(key: str | None, types: list[dict]) -> dict | None:
    return next((t for t in types if t["key"] == key), None)


def authority_for(issuing_body: str | None, auths: list[dict]) -> dict | None:
    return next((a for a in auths if _same(a["name"], issuing_body) or _same(a["id"], issuing_body)), None)


def requirement_type_key(req: dict, types: list[dict]) -> str:
    if req["kind"] == "document_type":
        return req.get("document_type") or ""
    if req["kind"] == "training":
        hit = next((t for t in types if t["type"] == "training" and _same(t.get("name"), req.get("training_code"))), None)
        return hit["key"] if hit else (req.get("training_code") or "")
    hit = next((t for t in types if t["type"] == req.get("credential_type") and t.get("name")
                and _same(t["name"], req.get("credential_name"))), None) if req.get("credential_name") else None
    if hit:
        return hit["key"]
    hit = next((t for t in types if t["type"] == req.get("credential_type") and not t.get("name")), None)
    return hit["key"] if hit else (req.get("credential_type") or "")


# ---- document types (Core HR master) ------------------------------------------------------------------
DEFAULT_DOCUMENT_TYPES = [  # code, label, attributes
    ("AADHAAR", "Aadhaar card", {"category": "identity", "sensitive": True}),
    ("PAN", "PAN card", {"category": "identity", "sensitive": True}),
    ("DEGREE", "Qualification certificate", {"category": "qualification"}),
    ("APPOINTMENT", "Appointment letter", {"category": "contract", "signing": "sign"}),
    ("MEDICAL_FITNESS", "Pre-employment medical fitness", {"category": "health", "sensitive": True, "has_expiry": True}),
    ("POLICE_VERIFICATION", "Police verification certificate", {"category": "statutory", "has_expiry": True}),
    ("EXPERIENCE", "Experience letter", {"category": "other"}),
]


def document_type_view(m: dict) -> dict:
    a = m.get("attributes") or {}
    return {"id": m["code"], "code": m["code"], "name": m["label"], "category": a.get("category") or "other",
            "sensitive": bool(a.get("sensitive")), "signing": a.get("signing") or "none",
            "has_expiry": bool(a.get("has_expiry"))}


async def document_types(active_only: bool = True) -> list[dict]:
    filt: dict = {"type": "document_type"}
    if active_only:
        filt["active"] = True
    rows = await db.master_values.find(filt).sort([("sort_order", 1), ("label", 1)]).to_list(None)
    return [document_type_view(m) for m in rows]


async def document_type_map() -> dict[str, dict]:
    return {t["code"]: t for t in await document_types(active_only=False)}
