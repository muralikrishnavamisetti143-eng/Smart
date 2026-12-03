"""Custom fields (Section 31.11) — controlled metadata, never schema changes.

Definitions live in `custom_field_definitions`; values are stored by the owning module in the
record's `custom_fields` sub-document after passing `validate_custom_fields()`.

Other modules call:
    from app.modules.customfields.service import validate_custom_fields, visible_custom_fields
    clean = await validate_custom_fields("ticket", body.custom_fields)              # raises on error
    shown = await visible_custom_fields("ticket", doc.get("custom_fields"), principal)
"""
from __future__ import annotations

import datetime as dt
import re
from decimal import Decimal, InvalidOperation
from typing import Any

from pymongo import ASCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal

register_indexes("custom_field_definitions", [
    IndexModel([("entity_type", ASCENDING), ("field_key", ASCENDING)], unique=True),
    IndexModel([("entity_type", ASCENDING), ("active", ASCENDING), ("sort_order", ASCENDING)]),
])

ENTITY_TYPES = {"employee", "leave_request", "ticket", "travel_request", "reimbursement", "separation",
                "director_contact", "announcement", "candidate", "requisition"}
DATA_TYPES = {"text", "textarea", "number", "decimal", "date", "boolean", "select", "multiselect", "email", "phone"}
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE = re.compile(r"^\+?[0-9 ()-]{6,20}$")


async def definitions(entity_type: str, *, active_only: bool = True) -> list[dict]:
    q: dict = {"entity_type": entity_type}
    if active_only:
        q["active"] = True
    return await db.custom_field_definitions.find(q).sort([("sort_order", 1), ("field_key", 1)]).to_list(None)


async def allowed_options(defn: dict) -> list[str] | None:
    """Option codes: inline `options` or active master values of type `options_ref`."""
    if defn.get("options_ref"):
        vals = await db.master_values.find({"type": defn["options_ref"], "active": True}, {"code": 1}).to_list(None)
        return [v["code"] for v in vals]
    if defn.get("options"):
        return [o["code"] if isinstance(o, dict) else str(o) for o in defn["options"]]
    return None


async def _coerce(defn: dict, value: Any) -> Any:
    t = defn["data_type"]
    rule = defn.get("validation_rule") or {}
    if t in ("text", "textarea", "email", "phone"):
        if not isinstance(value, str):
            raise ValueError("must be a string")
        v = value.strip()
        if t == "email" and not _EMAIL.match(v):
            raise ValueError("must be a valid email")
        if t == "phone" and not _PHONE.match(v):
            raise ValueError("must be a valid phone number")
        if rule.get("min_length") is not None and len(v) < int(rule["min_length"]):
            raise ValueError(f"must be at least {rule['min_length']} characters")
        if rule.get("max_length") is not None and len(v) > int(rule["max_length"]):
            raise ValueError(f"must be at most {rule['max_length']} characters")
        if rule.get("regex") and not re.fullmatch(rule["regex"], v):
            raise ValueError("has an invalid format")
        return v
    if t in ("number", "decimal"):
        if isinstance(value, bool):
            raise ValueError("must be a number")
        try:
            num = Decimal(str(value))
        except (InvalidOperation, ValueError):
            raise ValueError("must be a number") from None
        if t == "number" and num != num.to_integral_value():
            raise ValueError("must be a whole number")
        if rule.get("min") is not None and num < Decimal(str(rule["min"])):
            raise ValueError(f"must be >= {rule['min']}")
        if rule.get("max") is not None and num > Decimal(str(rule["max"])):
            raise ValueError(f"must be <= {rule['max']}")
        return int(num) if t == "number" else num
    if t == "date":
        try:
            d = dt.date.fromisoformat(str(value))
        except ValueError:
            raise ValueError("must be a date YYYY-MM-DD") from None
        if rule.get("min") and d.isoformat() < str(rule["min"]):
            raise ValueError(f"must be on/after {rule['min']}")
        if rule.get("max") and d.isoformat() > str(rule["max"]):
            raise ValueError(f"must be on/before {rule['max']}")
        return d.isoformat()
    if t == "boolean":
        if not isinstance(value, bool):
            raise ValueError("must be true or false")
        return value
    if t in ("select", "multiselect"):
        opts = await allowed_options(defn) or []
        vals = value if t == "multiselect" else [value]
        if t == "multiselect" and not isinstance(value, list):
            raise ValueError("must be a list")
        bad = [v for v in vals if str(v) not in opts]
        if bad:
            raise ValueError(f"invalid option(s) {bad}; allowed {opts}")
        return [str(v) for v in vals] if t == "multiselect" else str(value)
    raise ValueError("unsupported data type")


async def validate_custom_fields(entity_type: str, values: dict | None, *, partial: bool = False,
                                 existing: dict | None = None) -> dict:
    """Validate & coerce custom field values for an entity. Returns the cleaned dict.

    partial=True (PATCH): required fields are only enforced when missing from `existing` too.
    Raises BusinessRuleError(code="CUSTOM_FIELD_INVALID", details=[{field, error}]).
    """
    values = dict(values or {})
    defs = {d["field_key"]: d for d in await definitions(entity_type, active_only=False)}
    errors: list[dict] = []
    cleaned: dict = {}
    for key, val in values.items():
        d = defs.get(key)
        if not d:
            errors.append({"field": key, "error": "unknown custom field"})
            continue
        if not d.get("active", True):
            errors.append({"field": key, "error": "custom field is inactive"})
            continue
        if val is None or val in ("", []):
            continue
        try:
            cleaned[key] = await _coerce(d, val)
        except ValueError as exc:
            errors.append({"field": key, "error": str(exc)})
    base = {**(existing or {}), **cleaned} if partial else cleaned
    for key, d in defs.items():
        if d.get("active", True) and d.get("required") and key not in base:
            errors.append({"field": key, "error": "is required"})
    if errors:
        raise BusinessRuleError("Custom field validation failed", code="CUSTOM_FIELD_INVALID", details=errors)
    return cleaned


def _visible(defn: dict, p: Principal | None) -> bool:
    roles = defn.get("visibility_roles") or []
    if not roles:
        return True
    return bool(p and (p.is_super or set(roles) & set(p.role_codes)))


async def visible_custom_fields(entity_type: str, values: dict | None, p: Principal | None) -> dict:
    """Strip values of fields whose `visibility_roles` exclude the caller."""
    if not values:
        return {}
    defs = {d["field_key"]: d for d in await definitions(entity_type, active_only=False)}
    return {k: v for k, v in values.items() if k in defs and _visible(defs[k], p)}
