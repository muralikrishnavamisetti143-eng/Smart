"""Fitness-to-work gate (authority: Module 12). Shifts and Attendance call `check_fit()`.

An employee is blocked from clinical duty when an active `fitness_blocks` record exists,
or (defensively, before the compliance job has run) a blocking credential has lapsed.
"""
from __future__ import annotations

from app.core.database import db
from app.core.utils import today_local


async def active_block(employee_id: str) -> dict | None:
    block = await db.fitness_blocks.find_one({"employee_id": employee_id, "status": "active"})
    if block:
        return block
    # Once Module 12 has evaluated the employee it is authoritative (grace periods + overrides apply);
    # the credential fallback below only covers employees not yet evaluated.
    if await db.compliance_status.find_one({"employee_id": employee_id}, {"_id": 1}):
        return None
    lapsed = await db.employee_credentials.find_one({
        "employee_id": employee_id, "blocking": True, "superseded": {"$ne": True},
        "$or": [{"expiry_date": {"$lt": today_local().isoformat()}}, {"status": {"$in": ["restricted", "expired"]}}]})
    if lapsed:
        return {"employee_id": employee_id, "reason": f"Lapsed credential: {lapsed.get('name')}", "credential_id": lapsed["_id"],
                "derived": True}
    return None


async def is_clinical_department(department_id: str | None) -> bool:
    if not department_id:
        return False
    d = await db.departments.find_one({"_id": department_id}, {"type": 1})
    return bool(d and d.get("type") in {"ward", "icu", "ot", "emergency", "opd", "radiology", "lab", "nursing", "medical"})
