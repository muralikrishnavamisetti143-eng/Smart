"""Payroll batches (groups of employees paid together) and the step-by-step batch run:
Compensation -> Time & Attendance (LOP days) -> IT declarations -> Review -> Submit for approval."""
from __future__ import annotations

import contextlib
import re
from decimal import Decimal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, Conflict, NotFound
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.modules.payroll import runs as svc
from app.modules.payroll.common import (EMPLOYED_STATES, ZERO, check_period, dec, emp_refs, jsonable, period_bounds,
                                        user_refs)
from app.modules.payroll.runs_router import ANY_RUN_VIEW, period_label, present_runs
from app.shared.audit import audit

router = APIRouter(tags=["Payroll — Batches"])
MANAGE = "payroll.structure.manage"
VIEW = (MANAGE, *ANY_RUN_VIEW)

register_indexes("payroll_batches", [IndexModel([("code", ASCENDING)], unique=True), IndexModel([("name_key", ASCENDING)], unique=True)])
register_indexes("payroll_batch_members", [IndexModel([("employee_id", ASCENDING)], unique=True), IndexModel([("batch_id", ASCENDING)])])


class BatchIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=60)
    description: str | None = Field(None, max_length=200)


class BatchPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=60)
    description: str | None = Field(None, max_length=200)
    active: bool | None = None


class MembersIn(BaseModel):
    employee_ids: list[str] = Field(..., min_length=1, max_length=2000)
    move: bool = Field(False, description="Move employees who are in another batch into this one")


class StartIn(BaseModel):
    period: str = Field(..., examples=["2026-08"])


class LopIn(BaseModel):
    employee_id: str
    lop_days: Decimal = Field(..., ge=0, le=31)
    reason: str | None = Field(None, max_length=200)


def _name_key(name: str) -> str:
    return " ".join(name.lower().split())


async def _code_for(name: str) -> str:
    base = (re.sub(r"[^A-Z0-9]", "", name.upper()) or "BATCH")[:8]
    code, n = base, 1
    while await db.payroll_batches.find_one({"code": code}):
        n += 1
        code = f"{base[:6]}{n}"
    return code


async def _batch_or_404(batch_id: str) -> dict:
    b = await db.payroll_batches.find_one({"_id": batch_id})
    if not b:
        raise NotFound("Payroll batch not found", code="NOT_FOUND")
    return b


async def _present(batches: list[dict]) -> list[dict]:
    ids = [b["_id"] for b in batches]
    counts = {r["_id"]: r["n"] for r in await (await db.payroll_batch_members.aggregate([
        {"$match": {"batch_id": {"$in": ids}}}, {"$group": {"_id": "$batch_id", "n": {"$sum": 1}}}])).to_list(None)}
    last: dict[str, dict] = {}
    async for r in db.payroll_runs.find({"batch_id": {"$in": ids}, "status": {"$ne": "cancelled"}},
                                        {"batch_id": 1, "period": 1, "status": 1, "created_at": 1}).sort("created_at", -1):
        last.setdefault(r["batch_id"], r)
    names = await user_refs([b.get("created_by") for b in batches])
    return jsonable([{
        "id": b["_id"], "name": b["name"], "code": b.get("code"), "description": b.get("description"),
        "active": b.get("active", True), "employee_count": counts.get(b["_id"], 0), "created_at": b.get("created_at"),
        "created_by_name": (names.get(b.get("created_by")) or {}).get("name"), "version": b.get("version", 1),
        "last_run": {"id": last[b["_id"]]["_id"], "period": last[b["_id"]]["period"], "period_label": period_label(last[b["_id"]]["period"]),
                     "status": last[b["_id"]]["status"], "run_at": last[b["_id"]].get("created_at")} if b["_id"] in last else None,
    } for b in batches])


# ---- batches -------------------------------------------------------------------------------------
@router.get("/payroll/batches", summary="Payroll batches with employee counts and the last payroll run")
async def list_batches(q: str | None = None, active: bool | None = None, _: Principal = Depends(require(*VIEW, any_of=True))):
    filt: dict = {}
    if q:
        filt["name"] = {"$regex": re.escape(q.strip()), "$options": "i"}
    if active is not None:
        filt["active"] = {"$ne": False} if active else False
    return await _present(await db.payroll_batches.find(filt).sort("created_at", -1).to_list(None))


@router.post("/payroll/batches", status_code=201)
async def create_batch(body: BatchIn, request: Request, p: Principal = Depends(require(MANAGE))):
    name = " ".join(body.name.split())
    doc = {"_id": new_id(), "name": name, "name_key": _name_key(name), "code": await _code_for(name), "description": body.description,
           "pay_frequency": "monthly", "active": True, "created_at": utcnow(), "created_by": p.user_id, "updated_at": utcnow(), "version": 1}
    try:
        await db.payroll_batches.insert_one(doc)
    except DuplicateKeyError as exc:
        raise Conflict("A batch with this name already exists", code="DUPLICATE_NAME") from exc
    await audit("payroll.batch.create", "payroll_batch", doc["_id"], actor_id=p.user_id, after={"name": name}, ip=client_ip(request))
    return (await _present([doc]))[0]


@router.patch("/payroll/batches/{batch_id}")
async def update_batch(batch_id: str, body: BatchPatch, request: Request, p: Principal = Depends(require(MANAGE))):
    b = await _batch_or_404(batch_id)
    changes = body.model_dump(exclude_none=True)
    if "name" in changes:
        changes["name"] = " ".join(changes["name"].split())
        changes["name_key"] = _name_key(changes["name"])
    if not changes:
        return (await _present([b]))[0]
    try:
        await db.payroll_batches.update_one({"_id": batch_id}, {"$set": {**changes, "updated_at": utcnow(), "updated_by": p.user_id},
                                                                "$inc": {"version": 1}})
    except DuplicateKeyError as exc:
        raise Conflict("A batch with this name already exists", code="DUPLICATE_NAME") from exc
    if "name" in changes:  # open runs show the new name; locked runs keep the name they were paid under
        await db.payroll_runs.update_many({"batch_id": batch_id, "status": {"$in": list(svc.EDITABLE)}}, {"$set": {"batch_name": changes["name"]}})
    await audit("payroll.batch.update", "payroll_batch", batch_id, actor_id=p.user_id,
                before={k: b.get(k) for k in changes if k != "name_key"}, after={k: v for k, v in changes.items() if k != "name_key"},
                ip=client_ip(request))
    return (await _present([await _batch_or_404(batch_id)]))[0]


@router.get("/payroll/batches/{batch_id}/employees", summary="Employees in the batch")
async def batch_employees(batch_id: str, _: Principal = Depends(require(*VIEW, any_of=True))):
    await _batch_or_404(batch_id)
    members = await db.payroll_batch_members.find({"batch_id": batch_id}).to_list(None)
    refs = await emp_refs([m["employee_id"] for m in members])
    salaried = set(await db.employee_salary.distinct("employee_id", {"employee_id": {"$in": [m["employee_id"] for m in members]}}))
    rows = [{"employee": refs.get(m["employee_id"]), "employee_id": m["employee_id"], "added_at": m.get("added_at"),
             "has_salary": m["employee_id"] in salaried} for m in members if refs.get(m["employee_id"])]
    return jsonable(sorted(rows, key=lambda r: r["employee"].get("employee_code") or ""))


@router.get("/payroll/batch-candidates", summary="Employees that can be added to a batch, with their current batch")
async def batch_candidates(q: str | None = None, _: Principal = Depends(require(MANAGE))):
    filt: dict = {"lifecycle_state": {"$in": list(EMPLOYED_STATES)}}
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        filt["$or"] = [{"employee_code": rx}, {"identity.first_name": rx}, {"identity.last_name": rx}]
    ids = [e["_id"] for e in await db.employees.find(filt, {"_id": 1}).limit(500).to_list(500)]
    refs = await emp_refs(ids)
    where = {m["employee_id"]: m["batch_id"] for m in await db.payroll_batch_members.find({"employee_id": {"$in": ids}}).to_list(None)}
    names = {b["_id"]: b["name"] for b in await db.payroll_batches.find({"_id": {"$in": list(set(where.values()))}}, {"name": 1}).to_list(None)}
    rows = [{"employee": refs[i], "employee_id": i, "batch_id": where.get(i), "batch_name": names.get(where.get(i))} for i in ids if i in refs]
    return jsonable(sorted(rows, key=lambda r: r["employee"].get("employee_code") or ""))


@router.post("/payroll/batches/{batch_id}/employees", summary="Add employees to the batch (an employee is in one batch only)")
async def add_members(batch_id: str, body: MembersIn, request: Request, p: Principal = Depends(require(MANAGE))):
    await _batch_or_404(batch_id)
    ids = list(dict.fromkeys(body.employee_ids))
    found = {e["_id"] for e in await db.employees.find({"_id": {"$in": ids}}, {"_id": 1}).to_list(None)}
    if missing := [i for i in ids if i not in found]:
        raise BusinessRuleError("Some employees were not found", code="VALIDATION_ERROR", details={"employee_ids": missing})
    elsewhere = await db.payroll_batch_members.find({"employee_id": {"$in": ids}, "batch_id": {"$ne": batch_id}}).to_list(None)
    if elsewhere and not body.move:
        refs = await emp_refs([m["employee_id"] for m in elsewhere])
        names = {b["_id"]: b["name"] for b in await db.payroll_batches.find({"_id": {"$in": [m["batch_id"] for m in elsewhere]}}, {"name": 1}).to_list(None)}
        raise BusinessRuleError(f"{len(elsewhere)} employee(s) are already in another batch", code="ALREADY_IN_BATCH",
                                details=[{"employee_id": m["employee_id"], "name": (refs.get(m["employee_id"]) or {}).get("name"),
                                          "batch": names.get(m["batch_id"])} for m in elsewhere])
    added = moved = 0
    for i in ids:
        res = await db.payroll_batch_members.update_one(
            {"employee_id": i}, {"$set": {"batch_id": batch_id, "added_at": utcnow(), "added_by": p.user_id},
                                 "$setOnInsert": {"_id": new_id(), "employee_id": i}}, upsert=True)
        added += 1 if res.upserted_id else 0
        moved += 1 if res.modified_count else 0
    await audit("payroll.batch.members.add", "payroll_batch", batch_id, actor_id=p.user_id,
                after={"employee_ids": ids, "moved": moved}, ip=client_ip(request))
    return {"added": added, "moved": moved}


@router.delete("/payroll/batches/{batch_id}/employees/{employee_id}", summary="Remove an employee from the batch")
async def remove_member(batch_id: str, employee_id: str, request: Request, p: Principal = Depends(require(MANAGE))):
    res = await db.payroll_batch_members.delete_one({"batch_id": batch_id, "employee_id": employee_id})
    if not res.deleted_count:
        raise NotFound("Employee is not in this batch", code="NOT_FOUND")
    await audit("payroll.batch.members.remove", "payroll_batch", batch_id, actor_id=p.user_id, after={"employee_id": employee_id},
                ip=client_ip(request))
    return {"removed": 1}


@router.get("/payroll/batches/{batch_id}/periods", summary="Pay periods to choose from, with this batch's run in each")
async def batch_periods(batch_id: str, _: Principal = Depends(require(*VIEW, any_of=True))):
    await _batch_or_404(batch_id)
    today = utcnow().date()
    index = today.year * 12 + today.month  # next month (0-based month + 1) back to ~1.5 years
    periods = [f"{(i - 1) // 12:04d}-{(i - 1) % 12 + 1:02d}" for i in range(index + 1, index - 17, -1)]
    runs = {r["period"]: r for r in await db.payroll_runs.find({"batch_id": batch_id, "period": {"$in": periods}, "status": {"$ne": "cancelled"}},
                                                              {"period": 1, "status": 1}).to_list(None)}
    out_ = []
    for per in periods:
        start, end, _days = period_bounds(per)
        r = runs.get(per)
        out_.append({"period": per, "label": f"{_d(start)} to {_d(end)}", "run_id": r["_id"] if r else None,
                     "status": r["status"] if r else None})
    return out_


def _d(iso: str) -> str:
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"]
    return f"{iso[8:10]} {months[int(iso[5:7]) - 1]} {iso[:4]}"


# ---- step-by-step run ------------------------------------------------------------------------------------
@router.post("/payroll/batches/{batch_id}/runs", summary="Start (or continue) the batch's payroll for a period")
async def start_run(batch_id: str, body: StartIn, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    check_period(body.period)
    await _batch_or_404(batch_id)
    run = await db.payroll_runs.find_one({"batch_id": batch_id, "period": body.period, "status": {"$ne": "cancelled"}})
    if not run:
        if not p.has("payroll.run.compute") or p.scope_of("payroll.run.compute") != "all":
            raise BusinessRuleError("Batch payroll needs company-wide payroll access", code="FORBIDDEN", status_code=403)
        run = await svc.create_run({"period": body.period, "run_type": "regular", "batch_id": batch_id}, p, client_ip(request))
    if run["status"] in ("created", "compute_failed", "returned"):
        try:
            run = await svc.compute_run(run["_id"], p, client_ip(request))
        except BusinessRuleError:
            run = await svc.get_run(run["_id"])  # the Review step shows why (e.g. missing statutory setup)
    return {"id": run["_id"], "status": run["status"]}


def _sum(lines: list[dict], pred) -> Decimal:
    return sum((dec(ln["amount"]) for ln in lines if pred(ln)), ZERO)


@router.get("/payroll/runs/{run_id}/process", summary="Everything the step-by-step run screens show")
async def run_process(run_id: str, p: Principal = Depends(require(*ANY_RUN_VIEW, any_of=True))):
    run = await svc.get_run(run_id)
    svc.run_access(p, next(x for x in ANY_RUN_VIEW if p.has(x)), run)
    rows = {r["employee_id"]: r for r in await db.payroll_run_employees.find({"run_id": run_id}).to_list(None)}
    inputs = {r["employee_id"]: r["inputs"] for r in await db.payroll_run_inputs.find({"run_id": run_id}).to_list(None)}
    exceptions = run.get("exceptions") or []
    skipped_ids = [x["employee_id"] for x in exceptions if x.get("employee_id") and x["employee_id"] not in inputs and x.get("stage") == "inputs"]
    refs = await emp_refs(list(inputs) + skipped_ids + [h["employee_id"] for h in run.get("excluded") or []])
    sal_ids = [i.get("salary_id") for i in inputs.values() if i.get("salary_id")]
    eff = {s["_id"]: s.get("effective_from") for s in await db.employee_salary.find({"_id": {"$in": sal_ids}}, {"effective_from": 1}).to_list(None)}
    decl = {d["employee_id"]: d for d in await db.tax_declarations.find({"employee_id": {"$in": list(inputs)}}).to_list(None)}

    employees, tot = [], {"pf_ee": ZERO, "pf_er": ZERO, "esi_ee": ZERO, "esi_er": ZERO, "pt": ZERO, "surcharge": ZERO, "cess": ZERO}
    pf_n = esi_n = 0
    for eid, inp in inputs.items():
        r = rows.get(eid) or {}
        lines = r.get("lines") or []
        struct = [ln for ln in lines if ln.get("source") == "structure" and ln["type"] == "earning"]
        full_gross = sum((dec(ln.get("full_amount") if ln.get("full_amount") is not None else ln["amount"]) for ln in struct), ZERO)
        basic = _sum(lines, lambda ln: ln["component_code"] == "BASIC")
        full_basic = next((dec(ln.get("full_amount")) for ln in struct if ln["component_code"] == "BASIC" and ln.get("full_amount") is not None), basic)
        bonus = _sum(lines, lambda ln: ln["type"] == "earning" and "BONUS" in ln["component_code"])
        gross = dec(r.get("gross"))
        info = r.get("statutory_info") or {}
        tds = dec(r.get("tds"))
        annual = dec(info.get("tds_annual"))
        if annual > 0 and tds > 0:
            tot["surcharge"] += tds * dec(info.get("tds_surcharge_annual")) / annual
            tot["cess"] += tds * dec(info.get("tds_cess_annual")) / annual
        pf = (_sum(lines, lambda ln: ln["component_code"] == "PF_EE"), _sum(lines, lambda ln: ln["component_code"] == "PF_ER"))
        esi = (_sum(lines, lambda ln: ln["component_code"] == "ESI_EE"), _sum(lines, lambda ln: ln["component_code"] == "ESI_ER"))
        tot["pf_ee"] += pf[0]
        tot["pf_er"] += pf[1]
        tot["esi_ee"] += esi[0]
        tot["esi_er"] += esi[1]
        tot["pt"] += _sum(lines, lambda ln: ln["component_code"] == "PT")
        pf_n += 1 if any(pf) else 0
        esi_n += 1 if any(esi) else 0
        t = inp.get("tds") or {}
        d = decl.get(eid) or {}
        employees.append({
            "employee": refs.get(eid), "employee_id": eid, "salary_effective_from": eff.get(inp.get("salary_id")),
            "structure_code": inp.get("structure_code"), "ctc_annual": dec(inp.get("ctc_annual")), "monthly_gross": full_gross,
            "monthly_basic": full_basic, "period_days": dec(inp.get("divisor")) or dec(inp.get("period_days")),
            "payable_days": dec(inp.get("payable_days")), "lop_days": dec(inp.get("lop_days")),
            "lop_days_attendance": dec((inp.get("lop_override") or {}).get("attendance_lop_days", inp.get("lop_days"))),
            "lop_changed": bool(inp.get("lop_override")), "lop_reason": (inp.get("lop_override") or {}).get("reason"),
            "lop_amount": dec(r.get("lop_amount")), "gross": gross, "basic": basic, "bonus": bonus, "allowances": gross - basic - bonus,
            "deductions": dec(r.get("deductions_total")), "income_tax": tds, "net": dec(r.get("net")),
            "tax": {"fy": t.get("fy"), "regime": info.get("tds_regime") or t.get("regime") or "default",
                    "declared": bool(d), "declaration_status": d.get("status") or ("submitted" if d else None),
                    "exemptions": dec(t.get("exemptions")), "projected_income": dec(info.get("tds_projected_income")),
                    "annual_tax": annual, "tds_paid_so_far": dec(t.get("ytd_tds")), "months_remaining": t.get("months_remaining")},
            "exceptions": [{"code": x.get("code"), "message": x.get("message"), "blocking": bool(x.get("blocking"))}
                           for x in exceptions if x.get("employee_id") == eid],
        })
    employees.sort(key=lambda e: (e["employee"] or {}).get("employee_code") or "")
    why: dict[str, dict] = {}  # one line per person: the last input exception is the reason they were left out
    for x in exceptions:
        if x.get("employee_id") in skipped_ids:
            why[x["employee_id"]] = x
    skipped = [{"employee": refs.get(eid), "employee_id": eid, "code": x.get("code"), "message": x.get("message")} for eid, x in why.items()]
    skipped += [{"employee": refs.get(h["employee_id"]), "employee_id": h["employee_id"], "code": "SALARY_HELD", "message": h.get("reason")}
                for h in run.get("excluded") or []]
    totals = run.get("totals") or {}
    tds_total = dec(totals.get("tds")) or sum((e["income_tax"] for e in employees), ZERO)
    people = await user_refs([run.get("maker_id"), run.get("submitted_by"), run.get("checker_id")])
    presented = (await present_runs([run], p))[0]
    return jsonable({
        "run": presented, "period": run["period"], "period_label": f"{_d(run['period_start'])} to {_d(run['period_end'])}",
        "batch": {"id": run.get("batch_id"), "name": run.get("batch_name")}, "status": run["status"],
        "editable": run["status"] in svc.EDITABLE and p.has("payroll.run.compute"),
        "submitted_at": run.get("submitted_at"), "compute_error": presented.get("compute_error_message"),
        "employees": employees, "skipped": skipped,
        "review": [{"employee": refs.get(x.get("employee_id")) if x.get("employee_id") else None, "code": x.get("code"),
                    "message": x.get("message"), "blocking": bool(x.get("blocking"))} for x in exceptions],
        "blocking": sum(1 for x in exceptions if x.get("blocking")),
        "summary": {
            "payroll": {"type": "Monthly", "batch": run.get("batch_name"), "employee_count": len(employees),
                        "gross": dec(totals.get("gross")), "net": dec(totals.get("net")), "lop": dec(totals.get("lop")),
                        "deductions": dec(totals.get("deductions")), "employer_cost": dec(totals.get("cost"))},
            "tds": {"income_tax": tds_total, "surcharge": tot["surcharge"].quantize(Decimal("0.01")), "cess": tot["cess"].quantize(Decimal("0.01")),
                    "total": tds_total, "total_rounded": tds_total.quantize(Decimal("1")), "employee_count": len(employees)},
            "pf": {"employee": tot["pf_ee"], "employer": tot["pf_er"], "total": tot["pf_ee"] + tot["pf_er"],
                   "total_rounded": (tot["pf_ee"] + tot["pf_er"]).quantize(Decimal("1")), "employee_count": pf_n},
            "esi": {"employee": tot["esi_ee"], "employer": tot["esi_er"], "total": tot["esi_ee"] + tot["esi_er"],
                    "total_rounded": (tot["esi_ee"] + tot["esi_er"]).quantize(Decimal("1")), "employee_count": esi_n,
                    "professional_tax": tot["pt"]},
            "activity": {"started_on": run.get("created_at"), "started_by": (people.get(run.get("maker_id")) or {}).get("name"),
                         "submitted_on": run.get("submitted_at"), "submitted_by": (people.get(run.get("submitted_by")) or {}).get("name"),
                         "approved_by": (people.get(run.get("checker_id")) or {}).get("name")},
        },
    })


@router.post("/payroll/runs/{run_id}/lop", summary="Change an employee's loss-of-pay days for this run, then recalculate")
async def set_lop(run_id: str, body: LopIn, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    run = await svc.get_run(run_id)
    svc.run_access(p, "payroll.run.compute", run)
    svc.ensure_status(run, svc.EDITABLE, "change loss of pay in")
    doc = await db.payroll_run_inputs.find_one({"run_id": run_id, "employee_id": body.employee_id})
    if not doc:
        raise BusinessRuleError("Employee is not part of this run", code="VALIDATION_ERROR")
    inp = doc["inputs"]
    window = dec(inp.get("window_days") or inp.get("period_days"))
    if body.lop_days > window:
        raise BusinessRuleError(f"Loss of pay cannot be more than {window} days", code="VALIDATION_ERROR")
    old_lop, old_pay = dec(inp.get("lop_days")), dec(inp.get("payable_days"))
    divisor = dec(inp.get("divisor")) or window
    new_pay = min(max(ZERO, old_pay + old_lop - body.lop_days), divisor)
    override = inp.get("lop_override") or {"attendance_lop_days": old_lop, "attendance_payable_days": old_pay}
    override.update(reason=body.reason, by=p.user_id, at=utcnow())
    await db.payroll_run_inputs.update_one({"_id": doc["_id"]}, {"$set": {"inputs.lop_days": body.lop_days, "inputs.payable_days": new_pay,
                                                                         "inputs.lop_override": override}})
    await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"status": "created", "submitted_at": None, "submitted_by": None}})
    await audit("payroll.run.lop", "payroll_run", run_id, actor_id=p.user_id,
                before={"employee_id": body.employee_id, "lop_days": str(old_lop)},
                after={"employee_id": body.employee_id, "lop_days": str(body.lop_days), "reason": body.reason}, ip=client_ip(request))
    with contextlib.suppress(BusinessRuleError):  # shown on the Review step
        await svc.compute_run(run_id, p, client_ip(request))
    return await run_process(run_id, p)


@router.post("/payroll/runs/{run_id}/recalculate", summary="Recalculate the step-by-step run (after fixing salary or setup)")
async def recalculate(run_id: str, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    run = await svc.get_run(run_id)
    svc.run_access(p, "payroll.run.compute", run)
    await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"submitted_at": None, "submitted_by": None}})
    await svc.compute_run(run_id, p, client_ip(request))
    return await run_process(run_id, p)


@router.post("/payroll/runs/{run_id}/submit", summary="Submit the run to Finance for approval")
async def submit(run_id: str, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    run = await svc.get_run(run_id)
    svc.run_access(p, "payroll.run.compute", run)
    if run.get("submitted_at") and run["status"] == "computed":
        return await run_process(run_id, p)
    if run["status"] != "computed":
        raise BusinessRuleError("Recalculate the run before submitting it", code="INVALID_STATE")
    if run.get("blocking_exceptions"):
        raise BusinessRuleError(f"{run['blocking_exceptions']} problem(s) on the Review step must be fixed first", code="BLOCKING_EXCEPTIONS")
    if not (run.get("totals") or {}).get("headcount"):
        raise BusinessRuleError("Nobody in this run can be paid yet", code="EMPTY_RUN")
    await db.payroll_runs.update_one({"_id": run_id}, {"$set": {"submitted_at": utcnow(), "submitted_by": p.user_id}})
    await audit("payroll.run.submit", "payroll_run", run_id, actor_id=p.user_id, after={"period": run["period"]}, ip=client_ip(request))
    await svc.notify_checkers(run, p)
    return await run_process(run_id, p)


@router.get("/payroll/summary", summary="Payroll summary: every batch run with its totals")
async def payroll_summary(q: str | None = None, page: int = 1, page_size: int = 20,
                          p: Principal = Depends(require(*ANY_RUN_VIEW, any_of=True))):
    filt: dict = {"run_type": "regular", "batch_id": {"$type": "string"}}
    if q:
        filt["$or"] = [{"batch_name": {"$regex": re.escape(q.strip()), "$options": "i"}}, {"period": {"$regex": re.escape(q.strip())}}]
    total = await db.payroll_runs.count_documents(filt)
    page = max(page, 1)
    docs = await db.payroll_runs.find(filt, {"input_exceptions": 0}).sort("created_at", -1).skip((page - 1) * page_size).limit(page_size).to_list(page_size)
    items = await present_runs(docs, p)
    for d, r in zip(items, docs, strict=True):
        d["batch_name"] = r.get("batch_name")
        d["submitted_at"] = r.get("submitted_at")
        d["stage"] = ("draft" if r["status"] in ("created", "compute_failed", "returned") else
                      "in_review" if r["status"] == "computed" and not r.get("submitted_at") else
                      "submitted" if r["status"] == "computed" else r["status"])
    return {"items": items, "total": total, "page": page, "page_size": page_size}
