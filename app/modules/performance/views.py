"""Read models for the web UI: dashboard, people picker, calibration grid, my goals, my 360 requests,
plus enrichment helpers (employee / reviewer names, server-computed action permissions) used by the
appraisal, outcome, probation and training list endpoints.

All endpoints are read-only and scoped exactly like the underlying records (see common.can / p.filter).
"""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends

from app.core.database import db
from app.core.deps import get_principal, require
from app.core.errors import Forbidden
from app.core.rbac import Principal
from app.core.utils import out, outs, today_local
from app.modules.core_hr.service import employee_brief, full_name
from app.modules.performance.common import SIGNED_STAGES, can, dec

router = APIRouter(prefix="/perf", tags=["Performance — UI read models"])

ACTIVE_STATES = ["probation", "confirmed", "on_notice"]
UI_STAGE = {"self_assessment": "self", "manager_review": "manager"}  # other stage codes are identical


# ---- name lookups ----------------------------------------------------------------------------
async def briefs(employee_ids) -> dict[str, dict]:
    """employee_id -> EmployeeRef-like dict {id, employee_code, name, department, designation, department_id}."""
    ids = [i for i in set(employee_ids) if i]
    if not ids:
        return {}
    raw = await employee_brief(ids)
    depts = {d["_id"]: d["name"] for d in await db.departments.find(
        {"_id": {"$in": [b["department_id"] for b in raw.values() if b.get("department_id")]}}, {"name": 1}).to_list(None)}
    desigs = {d["_id"]: d for d in await db.designations.find(
        {"_id": {"$in": [b["designation_id"] for b in raw.values() if b.get("designation_id")]}},
        {"name": 1, "category": 1}).to_list(None)}
    res = {}
    for eid, b in raw.items():
        des = desigs.get(b.get("designation_id")) or {}
        res[eid] = {"id": eid, "employee_code": b.get("employee_code") or "", "name": b["name"],
                    "department": depts.get(b.get("department_id")), "designation": des.get("name"),
                    "department_id": b.get("department_id"), "cadre": des.get("category"), "photo_url": None}
    return res


async def user_names(user_ids) -> dict[str, str]:
    ids = [i for i in set(user_ids) if i]
    if not ids:
        return {}
    users = await db.users.find({"_id": {"$in": ids}}, {"employee_id": 1, "email": 1}).to_list(None)
    emps = {e["_id"]: full_name(e) for e in await db.employees.find(
        {"_id": {"$in": [u["employee_id"] for u in users if u.get("employee_id")]}}, {"identity": 1}).to_list(None)}
    return {u["_id"]: emps.get(u.get("employee_id")) or u.get("email") or "User" for u in users}


async def decorate_appraisals(rows: list[dict]) -> list[dict]:
    """Add employee/manager/reviewer refs, cycle name/status and *_name fields to serialized appraisals."""
    if not rows:
        return rows
    emp_ids, user_ids = set(), set()
    for r in rows:
        emp_ids |= {r.get("employee_id"), r.get("manager_id")}
        emp_ids |= {f.get("reviewer_id") for f in r.get("feedback_requests") or []}
        user_ids |= {h.get("by") for h in r.get("history") or []}
        user_ids |= {(r.get("manager_review") or {}).get("reviewer_user_id"), (r.get("calibration") or {}).get("by"),
                     (r.get("signoff") or {}).get("by")}
    refs = await briefs(emp_ids)
    names = await user_names(user_ids)
    cycles = {c["_id"]: c for c in await db.appraisal_cycles.find(
        {"_id": {"$in": list({r["cycle_id"] for r in rows})}}, {"name": 1, "status": 1}).to_list(None)}
    outcome_by_appr = {}
    async for o in db.performance_outcomes.find({"appraisal_id": {"$in": [r["id"] for r in rows]}}, {"appraisal_id": 1}):
        outcome_by_appr.setdefault(o["appraisal_id"], o["_id"])
    async for o in db.pips.find({"appraisal_id": {"$in": [r["id"] for r in rows]}}, {"appraisal_id": 1}):
        outcome_by_appr.setdefault(o["appraisal_id"], o["_id"])
    for r in rows:
        r["employee"] = refs.get(r.get("employee_id"))
        r["manager"] = refs.get(r.get("manager_id"))
        cyc = cycles.get(r["cycle_id"]) or {}
        r["cycle_name"], r["cycle_status"] = cyc.get("name"), cyc.get("status")
        r["outcome_id"] = outcome_by_appr.get(r["id"])
        for f in r.get("feedback_requests") or []:
            f["reviewer"] = refs.get(f.get("reviewer_id"))
        for h in r.get("history") or []:
            h["by_name"] = names.get(h.get("by")) or "System"
        if r.get("manager_review"):
            r["manager_review"]["by_name"] = (refs.get(r["manager_review"].get("reviewer_id")) or {}).get("name") \
                or names.get(r["manager_review"].get("reviewer_user_id"), "")
        if r.get("calibration"):
            r["calibration"]["by_name"] = names.get(r["calibration"].get("by"), "")
        if r.get("signoff"):
            r["signoff"]["by_name"] = names.get(r["signoff"].get("by"), "")
    return rows


def appraisal_permissions(p: Principal, appr: dict, cycle: dict, has_outcome: bool) -> dict:
    """Which workflow actions the caller may take now (mirrors the endpoint checks; the server re-checks)."""
    from app.modules.performance.appraisals import can_manage, is_manager
    ctx = {"employee_id": appr["employee_id"], "department_id": appr.get("department_id"),
           "facility_id": appr.get("facility_id")}
    self_ = appr["employee_id"] == p.employee_id
    reviewer = can_manage(p, appr, "appraisal.review")
    locked = cycle.get("status") == "locked"
    st = appr["stage"]
    fb_on = (cycle.get("feedback") or {}).get("enabled", True)
    can_cal = not self_ and can(p, "calibration.run", allow_self=False, **ctx)
    can_sign = not self_ and p.has("appraisal.signoff") and (is_manager(p, appr) or can(p, "appraisal.signoff", allow_self=False, **ctx))
    perms = {
        "self": self_ and st == "self_assessment" and cycle.get("status") == "open" and p.has("appraisal.selfassess"),
        "review": reviewer and st == "manager_review" and not locked,
        "request_feedback": reviewer and fb_on and st in ("self_assessment", "manager_review", "feedback") and not locked,
        "close_feedback": reviewer and st == "feedback" and not locked,
        "calibrate": can_cal and st == "calibration" and not locked,
        "signoff": can_sign and st == "signoff" and not locked,
        "acknowledge": self_ and st == "acknowledgement" and not locked,
        "outcome": can_sign and st in SIGNED_STAGES and not has_outcome,
    }
    lock_msg = "Cycle is locked (CYCLE_LOCKED)"
    reasons: dict[str, str] = {}
    if not perms["self"]:
        reasons["self"] = lock_msg if locked else ("Only the employee can submit their self-assessment" if not self_
                                                    else "Self-assessment already submitted" if st != "self_assessment"
                                                    else "The cycle is not open")
    if not perms["review"]:
        reasons["review"] = lock_msg if locked else ("You cannot review your own appraisal" if self_
                                                      else "Only the assigned reviewer can review (NOT_ASSIGNED_REVIEWER)" if not reviewer
                                                      else "Waiting for the self-assessment (SELF_ASSESSMENT_REQUIRED)" if st == "self_assessment"
                                                      else "Manager review already submitted")
    if not perms["request_feedback"]:
        reasons["request_feedback"] = lock_msg if locked else ("Only the manager or HR can request 360 feedback" if not reviewer
                                                               else "360 feedback is disabled for this cycle" if not fb_on
                                                               else "360 requests are closed for this stage")
    if not perms["close_feedback"]:
        reasons["close_feedback"] = "Only the manager or HR can close 360 feedback" if not reviewer else "Available at the 360 feedback stage"
    if not perms["calibrate"]:
        reasons["calibrate"] = "You cannot calibrate your own rating" if self_ else (
            "Calibration is done by HR" if not can_cal else "Available at the calibration stage")
    if not perms["signoff"]:
        reasons["signoff"] = "Nobody signs off their own appraisal" if self_ else (
            "Only the manager or HR can sign off" if not can_sign else "Available after calibration")
    if not perms["acknowledge"]:
        reasons["acknowledge"] = "Only the employee acknowledges" if not self_ else "Available after sign-off"
    if not perms["outcome"]:
        reasons["outcome"] = "Outcomes are produced by HR" if not can_sign else (
            "Outcome already recorded" if has_outcome else "Available after sign-off")
    return {**perms, "reasons": reasons}


def _team_filter(p: Principal) -> dict:
    """Appraisals the caller sees as a manager / reviewer (never their own)."""
    ors: list[dict] = [{"manager_id": p.employee_id or "__none__"}]
    for perm in ("appraisal.review", "calibration.run", "cycle.configure"):
        if p.has(perm) and p.scope_of(perm) != "self":
            ors.append(p.filter(perm))
    return {"$or": ors, "employee_id": {"$ne": p.employee_id}}


async def active_cycle() -> dict | None:
    return (await db.appraisal_cycles.find_one({"status": "open", "type": "annual"}, sort=[("period.start", -1)])
            or await db.appraisal_cycles.find_one({"status": "open"}, sort=[("period.start", -1)]))


async def cycle_stats(cycle_ids: list[str], extra: dict | None = None) -> dict[str, dict]:
    pipeline = [{"$match": {"cycle_id": {"$in": cycle_ids}, **(extra or {})}},
                {"$group": {"_id": {"c": "$cycle_id", "s": "$stage"}, "n": {"$sum": 1}}}]
    res: dict[str, dict] = {c: {"total": 0, "by_stage": {}} for c in cycle_ids}
    for r in await (await db.appraisals.aggregate(pipeline)).to_list(None):
        st = res[r["_id"]["c"]]
        st["total"] += r["n"]
        st["by_stage"][UI_STAGE.get(r["_id"]["s"], r["_id"]["s"])] = r["n"]
    return res


def _people_filter(p: Principal) -> dict:
    ors: list[dict] = [{"employment.manager_id": p.employee_id or "__none__"}]
    for perm in ("appraisal.review", "goal.set", "training.assign", "calibration.run", "cycle.configure", "probation.decide"):
        if p.has(perm) and p.scope_of(perm) != "self":
            ors.append(p.filter(perm, emp="_id", dept="employment.department_id", fac="employment.facility_id"))
    return {"$or": ors}


# ---- endpoints ---------------------------------------------------------------------------------
@router.get("/people", summary="Employees in the caller's performance scope (picker)")
async def people(q: str | None = None, department_id: str | None = None, p: Principal = Depends(get_principal)):
    filt: dict = {"$and": [_people_filter(p)], "lifecycle_state": {"$in": ACTIVE_STATES},
                  "_id": {"$ne": p.employee_id or "__none__"}}
    if department_id:
        filt["employment.department_id"] = department_id
    if q:
        rx = {"$regex": re.escape(q), "$options": "i"}
        filt["$and"].append({"$or": [{"identity.first_name": rx}, {"identity.last_name": rx}, {"employee_code": rx}]})
    rows = await db.employees.find(filt, {"_id": 1}).limit(500).to_list(None)
    refs = await briefs([r["_id"] for r in rows])
    return sorted(refs.values(), key=lambda r: r["name"])


@router.get("/goals/me", summary="My goals plus my department's goals for a cycle (default: active cycle)")
async def my_goals(cycle_id: str | None = None, p: Principal = Depends(get_principal)):
    if not cycle_id:
        cyc = await active_cycle()
        if not cyc:
            return []
        cycle_id = cyc["_id"]
    emp = await db.employees.find_one({"_id": p.employee_id or "__none__"}, {"employment.department_id": 1})
    dept = (emp or {}).get("employment", {}).get("department_id")
    ors: list[dict] = [{"employee_id": p.employee_id or "__none__"}]
    if dept:
        ors.append({"scope": "department", "department_id": dept})
    rows = await db.goals.find({"cycle_id": cycle_id, "status": {"$nin": ["withdrawn"]}, "$or": ors}).sort("created_at", 1).to_list(500)
    return await decorate_goals(outs(rows))


async def decorate_goals(rows: list[dict]) -> list[dict]:
    refs = await briefs([r.get("employee_id") for r in rows])
    depts = {d["_id"]: d["name"] for d in await db.departments.find(
        {"_id": {"$in": [r.get("department_id") for r in rows if r.get("department_id")]}}, {"name": 1}).to_list(None)}
    parents = {g["_id"]: g["title"] for g in await db.goals.find(
        {"_id": {"$in": [r["aligned_to"] for r in rows if r.get("aligned_to")]}}, {"title": 1}).to_list(None)}
    for r in rows:
        r["employee"] = refs.get(r.get("employee_id"))
        r["department_name"] = depts.get(r.get("department_id"))
        r["aligned_to_title"] = parents.get(r.get("aligned_to"))
    return rows


@router.get("/feedback/requests", summary="360 feedback requests addressed to me")
async def my_feedback_requests(p: Principal = Depends(get_principal)):
    me = p.employee_id or "__none__"
    apprs = await db.appraisals.find({"feedback_requests.reviewer_id": me},
                                     {"feedback_requests": 1, "employee_id": 1, "cycle_id": 1, "stage": 1}).to_list(None)
    cycles = {c["_id"]: c for c in await db.appraisal_cycles.find({"_id": {"$in": list({a["cycle_id"] for a in apprs})}}).to_list(None)}
    refs = await briefs([a["employee_id"] for a in apprs])
    rows = []
    for a in apprs:
        cyc = cycles.get(a["cycle_id"]) or {}
        for r in a.get("feedback_requests", []):
            if r["reviewer_id"] != me:
                continue
            rows.append({"id": f"{a['_id']}:{me}", "appraisal_id": a["_id"], "appraisal_stage": a["stage"],
                         "subject": refs.get(a["employee_id"]), "cycle_name": cyc.get("name"), "cycle_status": cyc.get("status"),
                         "criteria": [c for c in cyc.get("criteria", []) if c.get("kind", "competency") == "competency"],
                         "rating_scale": cyc.get("rating_scale"), "anonymous_default": bool(r.get("anonymous")),
                         "due_date": ((cyc.get("phases") or {}).get("feedback") or {}).get("end"),
                         "status": r["status"], "requested_at": r.get("requested_at"), "submitted_at": r.get("submitted_at")})
    rows.sort(key=lambda x: 0 if x["status"] == "requested" else 1)
    return rows


@router.get("/calibration", summary="Calibration grid for a cycle (default: active cycle) — rows + distribution")
async def calibration_grid(cycle_id: str | None = None, department_id: str | None = None,
                           p: Principal = Depends(get_principal)):
    if not (p.has("calibration.run") or p.has("appraisal.review")):
        raise Forbidden("Missing permission: calibration.run", code="FORBIDDEN")
    cyc = await db.appraisal_cycles.find_one({"_id": cycle_id}) if cycle_id else await active_cycle()
    if not cyc:
        return {"cycle": None, "rows": [], "distribution": [], "by_department": []}
    filt = {**_team_filter(p), "cycle_id": cyc["_id"], "computed_score": {"$ne": None}}
    if department_id:
        filt["department_id"] = department_id
    apprs = await db.appraisals.find(filt, {"employee_id": 1, "department_id": 1, "stage": 1, "computed_score": 1,
                                            "calibration": 1}).to_list(None)
    refs = await briefs([a["employee_id"] for a in apprs])
    grade_ids = {e["_id"]: e.get("employment", {}).get("grade_id") for e in await db.employees.find(
        {"_id": {"$in": [a["employee_id"] for a in apprs]}}, {"employment.grade_id": 1}).to_list(None)}
    grades = {g["_id"]: g["code"] for g in await db.grades.find({"_id": {"$in": [g for g in grade_ids.values() if g]}},
                                                                 {"code": 1}).to_list(None)}
    rows = []
    for a in apprs:
        ref = refs.get(a["employee_id"]) or {}
        cal = a.get("calibration") or {}
        rows.append({"appraisal_id": a["_id"], "employee": refs.get(a["employee_id"]), "department_id": a.get("department_id"),
                     "department_name": ref.get("department") or "", "grade_code": grades.get(grade_ids.get(a["employee_id"])),
                     "stage": a["stage"], "manager_rating": a.get("computed_score"),
                     "calibrated_rating": cal.get("adjusted_rating"), "calibration_note": cal.get("reason")})
    scale = cyc["rating_scale"]
    labels = {lb["value"]: lb["label"] for lb in scale.get("labels", [])}

    def band(r: dict) -> int:
        v = r["calibrated_rating"] if r["calibrated_rating"] is not None else r["manager_rating"]
        return min(max(int(dec(v).to_integral_value(rounding="ROUND_HALF_UP")), scale["min"]), scale["max"])

    values = list(range(scale["min"], scale["max"] + 1))
    distribution = [{"rating": str(v), "label": labels.get(v, str(v)), "count": sum(1 for r in rows if band(r) == v)}
                    for v in values]
    by_department = []
    for d in sorted({r["department_name"] for r in rows}):
        o: dict = {"department": d}
        for v in values:
            o[str(v)] = sum(1 for r in rows if r["department_name"] == d and band(r) == v)
        by_department.append(o)
    return {"cycle": out(cyc), "rows": rows, "distribution": distribution, "by_department": by_department}


@router.get("/dashboard", summary="Performance dashboard counters for the caller's scope")
async def dashboard(p: Principal = Depends(require("performance.view"))):
    cyc = await active_cycle()
    team_f = _team_filter(p)
    stage_counts: dict[str, int] = {}
    if cyc:
        for r in await (await db.appraisals.aggregate([{"$match": {**team_f, "cycle_id": cyc["_id"]}},
                                                       {"$group": {"_id": "$stage", "n": {"$sum": 1}}}])).to_list(None):
            stage_counts[r["_id"]] = r["n"]
    today = today_local()
    # probation
    prob_f: dict = {"$or": [{"manager_id": p.employee_id or "__none__"}], "status": {"$in": ["pending", "recommended"]},
                    "employee_id": {"$ne": p.employee_id}}
    if p.has("probation.decide"):
        prob_f["$or"].append(p.filter("probation.decide"))
    soon = (today + dt.timedelta(days=30)).isoformat()
    prob = await db.probation_reviews.find(prob_f, {"probation_end": 1, "status": 1}).to_list(None)
    due = sum(1 for r in prob if r["status"] == "recommended" or today.isoformat() <= r["probation_end"] <= soon)
    overdue = sum(1 for r in prob if r["probation_end"] < today.isoformat())
    # training
    if p.has("training.assign"):
        tr_f = {**p.filter("training.assign"), "superseded": {"$ne": True}}
    else:
        tr_f = {"employee_id": p.employee_id or "__none__", "superseded": {"$ne": True}}
    recs = await db.training_records.find(tr_f, {"status": 1, "expiry_date": 1, "due_date": 1, "blocking": 1,
                                                 "completed_at": 1}).to_list(None)
    t_overdue = t_expiring = t_block = 0
    horizon = (today + dt.timedelta(days=90)).isoformat()
    for r in recs:
        if r["status"] == "cancelled":
            continue
        lapsed = r["status"] in ("expired", "overdue") or (r.get("expiry_date") and r["expiry_date"] < today.isoformat()) \
            or (not r.get("completed_at") and r.get("due_date") and r["due_date"] < today.isoformat())
        if lapsed:
            t_overdue += 1
            t_block += 1 if r.get("blocking") else 0
        elif r.get("expiry_date") and r["expiry_date"] <= horizon:
            t_expiring += 1
    # my actions
    me = p.employee_id or "__none__"
    actions = []
    mine = await db.appraisals.find_one({"employee_id": me, "cycle_id": cyc["_id"]}) if cyc else None
    if mine and mine["stage"] == "self_assessment":
        actions.append({"label": "My self-assessment due", "link": f"/performance/appraisals/{mine['_id']}", "count": 1})
    if cyc:
        mgr = {"$or": [{"manager_id": me}] + ([p.filter("appraisal.review")] if p.has("appraisal.review") and p.scope_of("appraisal.review") != "self" else []),
               "employee_id": {"$ne": me}, "cycle_id": cyc["_id"]}
        n = await db.appraisals.count_documents({**mgr, "stage": "manager_review"})
        if n:
            actions.append({"label": "Manager reviews pending", "link": "/performance/appraisals?stage=manager", "count": n})
        if p.has("appraisal.signoff"):
            n = await db.appraisals.count_documents({**mgr, "stage": "signoff"})
            if n:
                actions.append({"label": "Sign-offs pending", "link": "/performance/appraisals?stage=signoff", "count": n})
        if p.has("calibration.run"):
            n = await db.appraisals.count_documents({**p.filter("calibration.run"), "employee_id": {"$ne": me},
                                                     "cycle_id": cyc["_id"], "stage": "calibration"})
            if n:
                actions.append({"label": "Calibration pending", "link": "/performance/calibration", "count": n})
    n = await db.appraisals.count_documents({"feedback_requests": {"$elemMatch": {"reviewer_id": me, "status": "requested"}},
                                             "stage": "feedback"})
    if n:
        actions.append({"label": "360 feedback requested from you", "link": "/me/feedback", "count": n})
    pending_outcomes = 0
    if p.has("appraisal.signoff") and p.scope_of("appraisal.signoff") != "self":
        signed = await db.appraisals.find({**p.filter("appraisal.signoff"), "employee_id": {"$ne": me},
                                           "stage": {"$in": list(SIGNED_STAGES)}}, {"_id": 1}).to_list(None)
        ids = [a["_id"] for a in signed]
        done = set(await db.performance_outcomes.distinct("appraisal_id", {"appraisal_id": {"$in": ids}})) | \
            set(await db.pips.distinct("appraisal_id", {"appraisal_id": {"$in": ids}}))
        pending_outcomes = len([i for i in ids if i not in done])
    active = None
    if cyc:
        active = out(cyc)
        active["stats"] = (await cycle_stats([cyc["_id"]], dict(team_f.items())))[cyc["_id"]]
    return {"active_cycle": active,
            "stage_counts": [{"stage": s, "count": n} for s, n in stage_counts.items()],
            "probation": {"due": due, "overdue": overdue},
            "training": {"overdue": t_overdue, "expiring": t_expiring, "blocks_rostering": t_block},
            "my_actions": actions, "pending_outcomes": pending_outcomes}
