"""Module 12 compliance engine.

* Requirement rules (`compliance_requirements`) say which credential / document / training types are
  required for which population (designation, department, department type, facility, employment type).
* Per-employee status (`compliance_status`, one doc per employee with an item per requirement) is
  derived — never hand-set — on events and by the scheduled engine.
* Fitness-to-work gate (`fitness_blocks`, contract in docs/BACKEND_CONVENTIONS.md) is raised when a
  blocking requirement is non-compliant after grace and cleared automatically on renewal + verification,
  or by a restricted, reasoned override.  Raise/clear are idempotent (unique partial index + state-guarded
  updates), so concurrent event handlers and scans never double-raise or double-notify.

Credentials and employee documents are captured/verified by Core HR (`employee_credentials`,
`employee_documents`); this module only layers compliance on top of the same collections.
"""
from __future__ import annotations

import datetime as dt
import logging

from pymongo import ASCENDING, DESCENDING, IndexModel, ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.utils import new_id, parse_date, today_local, utcnow
from app.modules.core_hr.schemas import EMPLOYED_STATES
from app.modules.core_hr.service import full_name
from app.shared import policy
from app.shared.audit import audit
from app.shared.events import publish, subscribe
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

log = logging.getLogger("hrms.compliance")

# ---- policy defaults (placeholders pending HR / compliance confirmation) -----------------------
policy.DEFAULTS.setdefault("compliance.expiry_lead_days", {"days": [90, 60, 30, 7]})
policy.DEFAULTS.setdefault("compliance.fitness_override", {"allowed": True, "max_days": 14})
policy.DEFAULTS.setdefault("compliance.escalation", {"escalate_within_days": 7,
                                                     "roles": ["hr_manager", "compliance_officer"]})
policy.DEFAULTS.setdefault("compliance.reminders", {"ack_reminder_days_before_due": 3, "finding_reminder_days": [7, 1]})

COMPLIANCE_ROLES = ("hr_manager", "compliance_officer", "credentialing_officer")
REQUIREMENT_KINDS = ("credential_type", "document_type", "training")
STATES = ("compliant", "non_compliant", "expiring", "in_grace")
_STATE_RANK = {"compliant": 0, "expiring": 1, "in_grace": 2, "non_compliant": 3}

register_indexes("compliance_requirements", [IndexModel([("active", ASCENDING), ("kind", ASCENDING)])])
register_indexes("compliance_status", [
    IndexModel([("employee_id", ASCENDING)], unique=True),
    IndexModel([("state", ASCENDING)]),
    IndexModel([("facility_id", ASCENDING), ("department_id", ASCENDING)]),
])
register_indexes("fitness_blocks", [
    IndexModel([("employee_id", ASCENDING), ("requirement_id", ASCENDING)], unique=True,
               partialFilterExpression={"status": "active", "requirement_id": {"$type": "string"}}),
    IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)]),
    IndexModel([("status", ASCENDING), ("raised_at", DESCENDING)]),
])
register_indexes("compliance_training_overdue", [IndexModel([("employee_id", ASCENDING), ("training_code", ASCENDING),
                                                             ("status", ASCENDING)])])
register_indexes("credential_verifications", [IndexModel([("credential_id", ASCENDING), ("at", DESCENDING)])])


# ---- helpers ----------------------------------------------------------------------------------
async def compliance_officer_users(facility_id: str | None) -> list[str]:
    ids: set[str] = set()
    for code in COMPLIANCE_ROLES:
        ids |= set(await users_with_role(code, facility_id))
    return sorted(ids)


async def recipients(emp: dict) -> tuple[list[str], list[str]]:
    """(employee_ids: employee + manager, user_ids: HR / compliance officers of the facility)."""
    e = emp.get("employment", {})
    emp_ids = [emp["_id"]] + ([e["manager_id"]] if e.get("manager_id") else [])
    return emp_ids, await compliance_officer_users(e.get("facility_id"))


def _d(s: str | None) -> dt.date | None:
    return parse_date(s) if s else None


def requirement_applies(req: dict, emp: dict, dept: dict | None, on: str, desig: dict | None = None) -> bool:
    if not req.get("active", True):
        return False
    cadres = (req.get("applies_to") or {}).get("cadres")
    if cadres and (desig or {}).get("category") not in cadres:
        return False
    if req.get("effective_from") and req["effective_from"] > on:
        return False
    if req.get("effective_to") and req["effective_to"] < on:
        return False
    a = req.get("applies_to") or {}
    e = emp.get("employment", {})
    for key, val in (("designation_ids", e.get("designation_id")), ("department_ids", e.get("department_id")),
                     ("facility_ids", e.get("facility_id")), ("employment_types", e.get("type")),
                     ("grade_ids", e.get("grade_id")), ("department_types", (dept or {}).get("type"))):
        if a.get(key) and val not in a[key]:
            return False
    return True


async def applicable_requirements(emp: dict, on: str | None = None) -> list[dict]:
    on = on or today_local().isoformat()
    dept_id = emp.get("employment", {}).get("department_id")
    dept = await db.departments.find_one({"_id": dept_id}, {"type": 1}) if dept_id else None
    desig_id = emp.get("employment", {}).get("designation_id")
    desig = await db.designations.find_one({"_id": desig_id}, {"category": 1}) if desig_id else None
    reqs = await db.compliance_requirements.find({"active": True}).to_list(None)
    return [r for r in reqs if requirement_applies(r, emp, dept, on, desig)]


def _name_match(req_name: str | None, value: str | None) -> bool:
    return not req_name or (value or "").strip().lower() == req_name.strip().lower()


def _credential_valid(c: dict, req: dict, today: str) -> bool:
    if c.get("verification_status") != "verified":
        return False
    if req.get("primary_source_required") and not c.get("primary_source_confirmed"):
        return False
    exp = c.get("expiry_date")
    return not exp or exp >= today


def _document_valid(d: dict, today: str) -> bool:
    exp = d.get("expiry_date")
    return d.get("verification_status") == "verified" and (not exp or exp >= today)


async def _candidates(req: dict, employee_id: str) -> tuple[list[dict], str]:
    kind = req["kind"]
    if kind == "document_type":
        docs = await db.employee_documents.find({"employee_id": employee_id, "document_type": req["document_type"],
                                                 "deleted": {"$ne": True}, "purged": {"$ne": True},
                                                 "verification_status": {"$nin": ["rejected", "reupload_required"]}}).to_list(None)
        # superseded document versions are history; the newest non-superseded ones matter
        return [d for d in docs if not d.get("superseded")], "employee_document"
    ctype = req.get("credential_type") or ("training" if kind == "training" else None)
    name = req.get("credential_name") or (req.get("training_code") if kind == "training" else None)
    filt: dict = {"employee_id": employee_id, "superseded": {"$ne": True}, "verification_status": {"$ne": "rejected"},
                  "purged": {"$ne": True}}
    if ctype:
        filt["type"] = ctype
    creds = await db.employee_credentials.find(filt).to_list(None)
    return [c for c in creds if _name_match(name, c.get("name")) or _name_match(name, c.get("code"))], "employee_credential"


async def evaluate_item(req: dict, emp: dict, today: dt.date, window_days: int) -> dict:
    t = today.isoformat()
    cands, item_type = await _candidates(req, emp["_id"])
    is_valid = (lambda x: _document_valid(x, t)) if item_type == "employee_document" else (lambda x: _credential_valid(x, req, t))
    item = {"requirement_id": req["_id"], "requirement_version": req.get("version", 1), "name": req["name"], "kind": req["kind"],
            "mandatory": req.get("mandatory", True), "blocking": bool(req.get("blocking")), "item_type": item_type,
            "item_id": None, "expiry_date": None, "due_date": None, "state": "compliant", "reason": None,
            "pending_item_id": None}
    valid = [c for c in cands if is_valid(c)]
    if valid:
        best = max(valid, key=lambda c: c.get("expiry_date") or "9999-12-31")
        exp = best.get("expiry_date")
        item.update(item_id=best["_id"], expiry_date=exp, due_date=exp)
        if exp and (parse_date(exp) - today).days <= window_days:
            item.update(state="expiring", reason=f"{req['name']} expires on {exp}")
        if req["kind"] == "training":
            await db.compliance_training_overdue.update_many(
                {"employee_id": emp["_id"], "training_code": req.get("training_code"), "status": "open"},
                {"$set": {"status": "closed", "closed_at": utcnow(), "closed_by_item": best["_id"]}})
        return item

    pending = [c for c in cands if c.get("verification_status") == "pending" and (not c.get("expiry_date") or c["expiry_date"] >= t)]
    unconfirmed = [c for c in cands if c.get("verification_status") == "verified" and (not c.get("expiry_date") or c["expiry_date"] >= t)]
    expired = [c for c in cands if c.get("expiry_date") and c["expiry_date"] < t]
    doj = emp.get("employment", {}).get("doj") or t
    start = max(req.get("effective_from") or t, doj)
    if expired:
        last = max(expired, key=lambda c: c["expiry_date"])
        lapse = parse_date(last["expiry_date"]) + dt.timedelta(days=1)
        item.update(item_id=last["_id"], expiry_date=last["expiry_date"], reason=f"{req['name']} expired on {last['expiry_date']}")
    else:
        lapse = parse_date(start)
        item["reason"] = f"{req['name']} is missing"
    if pending:
        item["pending_item_id"] = pending[0]["_id"]
        item["reason"] += " (renewal awaiting verification)" if expired else " (awaiting verification)"
    elif unconfirmed and req.get("primary_source_required"):
        item["pending_item_id"] = unconfirmed[0]["_id"]
        item["reason"] += " (primary-source confirmation pending)"
    grace = 0 if req.get("strict") else int(req.get("grace_days") or 0)
    grace_end = lapse + dt.timedelta(days=grace)
    item["due_date"] = grace_end.isoformat()
    overdue_training = req["kind"] == "training" and await db.compliance_training_overdue.find_one(
        {"employee_id": emp["_id"], "training_code": req.get("training_code"), "status": "open"})
    if overdue_training:
        item.update(state="non_compliant", reason=f"{req['name']} training overdue")
    else:
        item["state"] = "in_grace" if today < grace_end else "non_compliant"
    return item


def overall_state(items: list[dict]) -> str:
    rank = 0
    for it in items:
        if it.get("mandatory", True):
            rank = max(rank, _STATE_RANK[it["state"]])
    return next(s for s, r in _STATE_RANK.items() if r == rank)


async def _window_days() -> int:
    leads = (await policy.value("compliance.expiry_lead_days")).get("days") or [90, 60, 30, 7]
    return int(max(leads))


# ---- evaluation ----------------------------------------------------------------------------------
async def evaluate_employee(employee_id: str, *, actor_id: str | None = None) -> dict | None:
    emp = await db.employees.find_one({"_id": employee_id})
    if not emp:
        return None
    if emp.get("lifecycle_state") not in EMPLOYED_STATES:
        # not working any more -> no gate, register shows inactive
        for b in await db.fitness_blocks.find({"employee_id": employee_id, "status": "active", "source": "compliance"}).to_list(None):
            await clear_block(b, method="employee_inactive", actor_id=actor_id, reason=f"Employee is {emp.get('lifecycle_state')}")
        await db.compliance_status.update_one({"employee_id": employee_id}, {"$set": {"state": "inactive", "evaluated_at": utcnow()}})
        return None
    today = today_local()
    window = await _window_days()
    reqs = await applicable_requirements(emp, today.isoformat())
    items = [await evaluate_item(r, emp, today, window) for r in reqs]
    state = overall_state(items)
    e = emp.get("employment", {})
    sets = {"employee_id": employee_id, "facility_id": e.get("facility_id"), "department_id": e.get("department_id"),
            "designation_id": e.get("designation_id"), "state": state, "items": items,
            "missing": [i["name"] for i in items if i["state"] in ("non_compliant", "in_grace") and not i.get("expiry_date")],
            "expiring": [{"name": i["name"], "expiry_date": i["expiry_date"]} for i in items if i["state"] == "expiring"],
            "non_compliant": [i["name"] for i in items if i["state"] == "non_compliant"],
            "blocking_failures": [i["name"] for i in items if i["state"] == "non_compliant" and i["blocking"]],
            "evaluated_at": utcnow(), "evaluated_on": today.isoformat()}
    for attempt in range(2):
        try:
            before = await db.compliance_status.find_one_and_update(
                {"employee_id": employee_id}, {"$set": sets, "$setOnInsert": {"_id": new_id()}},
                upsert=True, return_document=ReturnDocument.BEFORE)
            break
        except DuplicateKeyError:  # concurrent first upsert
            if attempt:
                raise
    prev = (before or {}).get("state")
    if prev != state:
        await publish("compliance.status.changed", {"employee_id": employee_id, "from": prev, "to": state,
                                                    "non_compliant": sets["non_compliant"]})
        await audit("compliance.status.changed", "compliance_status", employee_id, actor_id=actor_id,
                    before={"state": prev}, after={"state": state, "non_compliant": sets["non_compliant"]})
    await sync_gate(emp, reqs, items, actor_id=actor_id)
    return await db.compliance_status.find_one({"employee_id": employee_id})


async def sync_gate(emp: dict, reqs: list[dict], items: list[dict], *, actor_id: str | None = None) -> None:
    by_id = {r["_id"]: r for r in reqs}
    failing = {i["requirement_id"]: i for i in items if i["blocking"] and i["state"] == "non_compliant"}
    for rid, item in failing.items():
        await raise_block(emp, by_id[rid], item, actor_id=actor_id)
    for b in await db.fitness_blocks.find({"employee_id": emp["_id"], "status": "active", "source": "compliance"}).to_list(None):
        if b.get("requirement_id") in failing:
            continue
        item = next((i for i in items if i["requirement_id"] == b.get("requirement_id")), None)
        if item is None:
            await clear_block(b, method="requirement_withdrawn", actor_id=actor_id, reason="Requirement no longer applies")
        else:
            await clear_block(b, method="renewed_verified", actor_id=actor_id,
                              reason=f"{item['name']} is {item['state']}", credential_id=item.get("item_id"))


async def evaluate_population(filt: dict | None = None, *, actor_id: str | None = None) -> dict:
    q = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}, **(filt or {})}
    ids = await db.employees.distinct("_id", q)
    counts = dict.fromkeys(STATES, 0)
    for eid in ids:
        st = await evaluate_employee(eid, actor_id=actor_id)
        if st:
            counts[st["state"]] += 1
    return {"evaluated": len(ids), **counts}


def population_filter(applies_to: dict | None) -> dict:
    a = applies_to or {}
    f: dict = {}
    for key, path in (("designation_ids", "employment.designation_id"), ("department_ids", "employment.department_id"),
                      ("facility_ids", "employment.facility_id"), ("employment_types", "employment.type"),
                      ("grade_ids", "employment.grade_id")):
        if a.get(key):
            f[path] = {"$in": a[key]}
    return f


# ---- fitness-to-work gate ---------------------------------------------------------------------------
async def raise_block(emp: dict, req: dict, item: dict, *, actor_id: str | None = None) -> dict | None:
    today = today_local().isoformat()
    if await db.fitness_blocks.find_one({"employee_id": emp["_id"], "requirement_id": req["_id"], "status": "cleared",
                                         "cleared_by_method": "override", "override_valid_until": {"$gte": today}}):
        return None  # a valid restricted override is in force
    e = emp.get("employment", {})
    block = {"_id": new_id(), "employee_id": emp["_id"], "status": "active", "reason": item["reason"],
             "credential_id": item.get("item_id") if item.get("item_type") == "employee_credential" else None,
             "document_id": item.get("item_id") if item.get("item_type") == "employee_document" else None,
             "requirement_id": req["_id"], "requirement_name": req["name"],
             "scope": {"duties": req.get("block_scope") or "clinical", "designation_ids": (req.get("applies_to") or {}).get("designation_ids", [])},
             "facility_id": e.get("facility_id"), "department_id": e.get("department_id"), "source": "compliance",
             "raised_at": utcnow(), "raised_on": today, "cleared_at": None, "affected_assignments": 0}
    try:
        await db.fitness_blocks.insert_one(block)
    except DuplicateKeyError:
        return None  # already active -> idempotent
    affected = await flag_assignments(emp["_id"], block["_id"])
    await db.fitness_blocks.update_one({"_id": block["_id"]}, {"$set": {"affected_assignments": affected}})
    payload = {"block_id": block["_id"], "employee_id": emp["_id"], "requirement_id": req["_id"],
               "credential_id": block["credential_id"], "reason": block["reason"], "raised_at": block["raised_at"].isoformat(),
               "affected_assignments": affected}
    await publish("fitness_block.raised", payload)
    await publish("compliance.breach", {"employee_id": emp["_id"], "requirement_id": req["_id"], "reason": block["reason"]})
    emp_ids, officers = await recipients(emp)
    head = await _department_head(e.get("department_id"))
    await notify("fitness_block.raised", employee_ids=emp_ids + ([head] if head else []), user_ids=officers,
                 channels=("in_app", "email", "push"), system=True,
                 title=f"Fitness-to-work block: {full_name(emp)}",
                 body=f"{block['reason']}. Clinical duties are blocked until renewed and verified."
                      + (f" {affected} future shift(s) need reallocation." if affected else ""),
                 data={"block_id": block["_id"], "employee_id": emp["_id"], "requirement_id": req["_id"]},
                 dedupe_key=f"fitblock-{block['_id']}")
    await audit("fitness_block.raise", "fitness_block", block["_id"], actor_id=actor_id, after=block)
    return block


async def clear_block(block: dict, *, method: str, actor_id: str | None, reason: str | None = None,
                      credential_id: str | None = None, extra: dict | None = None) -> bool:
    sets = {"status": "cleared", "cleared_at": utcnow(), "cleared_by": actor_id, "cleared_by_method": method,
            "clear_reason": reason, **(extra or {})}
    if credential_id:
        sets["cleared_by_credential_id"] = credential_id
    res = await db.fitness_blocks.update_one({"_id": block["_id"], "status": "active"}, {"$set": sets})
    if res.modified_count == 0:
        return False
    await unflag_assignments(block["employee_id"], block["_id"])
    await publish("fitness_block.cleared", {"block_id": block["_id"], "employee_id": block["employee_id"],
                                            "requirement_id": block.get("requirement_id"), "method": method,
                                            "cleared_at": sets["cleared_at"].isoformat()})
    emp = await db.employees.find_one({"_id": block["employee_id"]}) or {"_id": block["employee_id"]}
    emp_ids, officers = await recipients(emp)
    await notify("fitness_block.cleared", employee_ids=emp_ids, user_ids=officers, channels=("in_app", "email", "push"),
                 system=True, title=f"Fitness-to-work block cleared: {full_name(emp) if emp.get('identity') else ''}".strip(),
                 body=f"{block.get('requirement_name') or 'Block'} cleared ({method.replace('_', ' ')}).",
                 data={"block_id": block["_id"], "employee_id": block["employee_id"]}, dedupe_key=f"fitclear-{block['_id']}")
    await audit(f"fitness_block.{'override' if method == 'override' else 'clear'}", "fitness_block", block["_id"],
                actor_id=actor_id, before={"status": "active"}, after=sets)
    return True


async def _department_head(department_id: str | None) -> str | None:
    if not department_id:
        return None
    d = await db.departments.find_one({"_id": department_id}, {"head_employee_id": 1})
    return (d or {}).get("head_employee_id")


def _future_assignment_filter(employee_id: str) -> dict:
    return {"employee_id": employee_id, "status": "assigned", "type": {"$ne": "off"}, "date": {"$gte": today_local().isoformat()}}


async def affected_assignments(employee_id: str) -> list[dict]:
    return await db.roster_assignments.find(_future_assignment_filter(employee_id)).sort("date", 1).to_list(None)


async def flag_assignments(employee_id: str, block_id: str) -> int:
    """Existing future shifts are flagged for reallocation (never cancelled — Shifts owns that decision)."""
    res = await db.roster_assignments.update_many(
        _future_assignment_filter(employee_id),
        {"$set": {"reallocation_required": True, "fitness_block_id": block_id, "reallocation_flagged_at": utcnow()}})
    return res.modified_count


async def unflag_assignments(employee_id: str, block_id: str) -> None:
    other = await db.fitness_blocks.find_one({"employee_id": employee_id, "status": "active", "_id": {"$ne": block_id}})
    if other:
        await db.roster_assignments.update_many({"fitness_block_id": block_id}, {"$set": {"fitness_block_id": other["_id"]}})
        return
    await db.roster_assignments.update_many({"fitness_block_id": block_id},
                                            {"$set": {"reallocation_required": False},
                                             "$unset": {"fitness_block_id": "", "reallocation_flagged_at": ""}})


# ---- event consumers (idempotent: evaluation is a pure re-derivation) -------------------------------------
@subscribe("credential.verified", "credential.expired", "document.verified", "training.completed",
           "employee.activated", "employee.transferred", "employee.promoted", "employee.updated",
           "employee.confirmed", "employee.suspended", "employee.resigned", "employee.separated")
async def _on_employee_event(evt: dict) -> None:
    if evt.get("employee_id"):
        await evaluate_employee(evt["employee_id"])


@subscribe("training.overdue")
async def _on_training_overdue(evt: dict) -> None:
    code = evt.get("training_code") or evt.get("code") or evt.get("course_code")
    if not evt.get("employee_id") or not code:
        return
    await db.compliance_training_overdue.update_one(
        {"employee_id": evt["employee_id"], "training_code": code, "status": "open"},
        {"$setOnInsert": {"_id": new_id(), "due_date": evt.get("due_date"), "source_event_id": evt.get("id"),
                          "created_at": utcnow()}}, upsert=True)
    await evaluate_employee(evt["employee_id"])
