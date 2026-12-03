"""Recruitment & Onboarding — shared constants, policy defaults, indexes and small helpers."""
from __future__ import annotations

import asyncio
import logging
import re

from pymongo import ASCENDING, DESCENDING, IndexModel

from app.core.database import db, register_indexes
from app.core.errors import Forbidden
from app.core.rbac import Principal
from app.shared import policy
from app.shared.notifications import send_email

log = logging.getLogger("hrms.recruitment")

# ---- indexes -------------------------------------------------------------------------
register_indexes("headcount_budgets", [IndexModel([("department_id", ASCENDING), ("designation_id", ASCENDING)], unique=True)])
register_indexes("requisitions", [IndexModel([("department_id", ASCENDING), ("status", ASCENDING)]),
                                  IndexModel([("facility_id", ASCENDING), ("status", ASCENDING)])])
register_indexes("job_postings", [IndexModel([("slug", ASCENDING)], unique=True),
                                  IndexModel([("status", ASCENDING), ("visibility", ASCENDING), ("closing_at", ASCENDING)]),
                                  IndexModel([("requisition_id", ASCENDING)])])
register_indexes("candidates", [IndexModel([("email_lower", ASCENDING)]), IndexModel([("phone_norm", ASCENDING)]),
                                IndexModel([("name_lower", ASCENDING)])])
register_indexes("applications", [
    IndexModel([("job_id", ASCENDING), ("stage", ASCENDING)]),
    IndexModel([("candidate_id", ASCENDING)]),
    IndexModel([("status", ASCENDING)]),
    # one active application per candidate x job
    IndexModel([("job_id", ASCENDING), ("candidate_id", ASCENDING)], unique=True,
               partialFilterExpression={"status": "active"}, name="uniq_active_application"),
])
register_indexes("interviews", [IndexModel([("application_id", ASCENDING)]), IndexModel([("interviewer_ids", ASCENDING), ("status", ASCENDING)])])
register_indexes("offers", [IndexModel([("application_id", ASCENDING), ("revision", DESCENDING)]), IndexModel([("status", ASCENDING)])])
register_indexes("onboarding_records", [IndexModel([("application_id", ASCENDING)], unique=True), IndexModel([("status", ASCENDING)])])
register_indexes("onboarding_tasks", [IndexModel([("onboarding_id", ASCENDING), ("status", ASCENDING), ("due_date", ASCENDING)])])
register_indexes("onboarding_documents", [IndexModel([("onboarding_id", ASCENDING), ("document_type", ASCENDING)])])
register_indexes("credential_verifications", [IndexModel([("onboarding_id", ASCENDING), ("verification_status", ASCENDING)])])

# ---- policy defaults (placeholders pending HR confirmation — see report Confirm items) --------
policy.DEFAULTS.setdefault("recruitment.headcount", {"require_budget": True})
policy.DEFAULTS.setdefault("recruitment.privacy_notice", {
    "version": "privacy-v2.1-2026",   # same version the web careers portal shows
    "text": ("We collect the details and resume you submit only to assess your application for employment. "
             "They are visible to our recruitment team and the hiring department, retained for the period set by "
             "our retention policy and then erased or anonymised. You may ask us to withdraw or erase your data. "
             "(Placeholder wording pending HR / legal confirmation.)")})
policy.DEFAULTS.setdefault("recruitment.portal", {"apply_limit": 10, "apply_window_seconds": 3600,
                                                  "read_limit": 120, "read_window_seconds": 60,
                                                  "preboarding_limit": 60, "preboarding_window_seconds": 60})
policy.DEFAULTS.setdefault("recruitment.feedback_gate", {"min_interviews": 1, "require_all_panel": True})
policy.DEFAULTS.setdefault("recruitment.interview", {"blind_feedback": True,
                                                     "criteria": ["clinical_knowledge", "communication", "attitude"]})
policy.DEFAULTS.setdefault("recruitment.offer", {"approval_required": False, "validity_days": 7})
policy.DEFAULTS.setdefault("recruitment.onboarding", {
    "preboarding_link_days": 14,
    "documents": [
        {"type": "ID_PROOF", "label": "Identity proof", "mandatory": True},
        {"type": "QUALIFICATION", "label": "Qualification certificate", "mandatory": True},
        {"type": "EXPERIENCE", "label": "Experience / relieving letter", "mandatory": False},
        {"type": "PHOTO", "label": "Passport photo", "mandatory": False},
    ],
    "clinical_credentials": [
        {"type": "registration", "name": "Council registration / licence", "mandatory": True},
    ],
    "tasks": [
        {"name": "Employee code & ID card", "category": "employee_code", "owner_role": "hr", "due_offset_days": 0},
        {"name": "Asset issue", "category": "asset_issue", "owner_role": "hr", "due_offset_days": 0},
        {"name": "System access", "category": "system_access", "owner_role": "it", "due_offset_days": 0},
        {"name": "Orientation", "category": "orientation", "owner_role": "hr", "due_offset_days": 2},
        {"name": "Department induction", "category": "induction", "owner_role": "department_head", "due_offset_days": 7},
    ],
})

# ---- domain constants -----------------------------------------------------------------
REQ_ACTIVE = ("approved", "open")                       # committed against the budget
REQ_PENDING = ("submitted", "under_review")
STAGES = ("applied", "screened", "interview", "selected", "offer", "hired")
TERMINAL_STAGES = ("hired", "rejected", "withdrawn")
MANUAL_NEXT = {"applied": "screened", "screened": "interview", "interview": "selected"}
CREDENTIAL_TYPES = ("registration", "licence", "qualification", "certification", "training", "background_check")
LICENCE_TYPES = ("registration", "licence")
RESUME_TYPES = {"application/pdf", "application/msword",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
DOC_TYPES = {"application/pdf", "image/jpeg", "image/png"}


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return s[:60] or "job"


def norm_phone(phone: str | None) -> str | None:
    if not phone:
        return None
    digits = re.sub(r"\D", "", phone)
    return digits[-10:] if digits else None


def ensure(p: Principal, perm: str, doc: dict, emp_field: str = "requested_by_employee_id") -> None:
    p.ensure_access(perm, employee_id=doc.get(emp_field), department_id=doc.get("department_id"),
                    facility_id=doc.get("facility_id"))


def ensure_not_self(actor_user_id: str | None, other_user_id: str | None, message: str, code: str) -> None:
    if actor_user_id and other_user_id and actor_user_id == other_user_id:
        raise Forbidden(message, code=code)


async def email_candidate(to: str | None, subject: str, body: str) -> None:
    """Candidates have no login, so candidate-facing messages go straight to email. Never logs PII."""
    if not to:
        return
    try:
        await asyncio.to_thread(send_email, to, subject, body)
    except Exception:  # noqa: BLE001
        log.warning("Candidate email failed (subject=%s)", subject)


async def names(coll: str, ids) -> dict[str, str]:
    ids = [i for i in set(ids) if i]
    if not ids:
        return {}
    return {d["_id"]: d.get("name") for d in await db[coll].find({"_id": {"$in": ids}}, {"name": 1}).to_list(None)}
