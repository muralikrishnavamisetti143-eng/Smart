"""Full & final settlement.  `employee.separated` creates a draft; compute builds a one-employee `fnf` payroll run
(pending salary to the last working day, approved leave encashment, approved reimbursements/allowances, full
loan recovery, statutory, maker adjustments such as notice-shortfall recovery).  The run goes through the same
maker-checker approve -> lock; on disbursement the settlement is marked settled and `fnf.settled` is published."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.core.crud import get_or_404
from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError
from app.core.rbac import Principal
from app.core.utils import clean, new_id, today_local, utcnow
from app.modules.core_hr.service import employee_brief
from app.modules.payroll import runs as run_svc
from app.modules.payroll.common import jsonable, o
from app.shared.audit import audit
from app.shared.events import publish, subscribe
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

router = APIRouter(tags=["Payroll — Full & final"])


async def create_draft(employee_id: str, separation_date: str | None, source_event_id: str | None = None) -> dict | None:
    emp = await db.employees.find_one({"_id": employee_id})
    if not emp:
        return None
    sep = emp.get("separation") or {}
    sdate = separation_date or sep.get("separation_date") or today_local().isoformat()
    existing = await db.fnf_settlements.find_one({"employee_id": employee_id, "separation_date": sdate})
    if existing:
        return existing  # idempotent consumer
    doc = {"_id": new_id(), "employee_id": employee_id, "separation_date": sdate,
           "last_working_day": sep.get("last_working_day") or sdate, "separation_type": sep.get("type"),
           "department_id": emp.get("employment", {}).get("department_id"), "facility_id": emp.get("employment", {}).get("facility_id"),
           "status": "draft", "run_id": None, "statement": None, "source_event_id": source_event_id, "created_at": utcnow()}
    try:
        await db.fnf_settlements.insert_one(doc)
    except Exception:  # noqa: BLE001
        return await db.fnf_settlements.find_one({"employee_id": employee_id, "separation_date": sdate})
    await audit("fnf.draft", "fnf_settlement", doc["_id"], actor_id=None, after={"employee_id": employee_id, "separation_date": sdate})
    await notify("fnf.draft_created", user_ids=await users_with_role("payroll_officer", doc["facility_id"]), channels=("in_app", "email"),
                 title="Full & final settlement to process", body=f"Separation on {sdate}", data={"fnf_id": doc["_id"]},
                 dedupe_key=f"fnf-draft-{doc['_id']}")
    return doc


@subscribe("employee.separated")
async def _on_separated(evt: dict) -> None:
    await create_draft(evt["employee_id"], evt.get("effective_date"), evt.get("id"))


async def mark_settled(run: dict, actor_id: str | None) -> None:
    st = await db.fnf_settlements.find_one({"_id": run["fnf_settlement_id"]})
    if not st or st["status"] == "settled":
        return
    run = await db.payroll_runs.find_one({"_id": run["_id"]}) or run   # caller may hold the pre-disbursement document
    res = await db.payroll_run_employees.find_one({"run_id": run["_id"], "employee_id": st["employee_id"]})
    await db.fnf_settlements.update_one({"_id": st["_id"]}, {"$set": {"status": "settled", "settled_at": utcnow(), "settled_by": actor_id,
                                                                     "net": (res or {}).get("net"), "utr_ref": run.get("utr_ref")}})
    await audit("fnf.settle", "fnf_settlement", st["_id"], actor_id=actor_id, after={"run_id": run["_id"]})
    await publish("fnf.settled", {"fnf_id": st["_id"], "employee_id": st["employee_id"], "run_id": run["_id"],
                                  "net": str((res or {}).get("net")), "separation_date": st["separation_date"]})


@router.get("/payroll/fnf")
async def list_fnf(status: str | None = None, p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", any_of=True))):
    perm = "payroll.run.compute" if p.has("payroll.run.compute") else "payroll.run.approve"
    rows = await db.fnf_settlements.find({**clean({"status": status}), **p.filter(perm)}).sort("created_at", -1).to_list(500)
    names = await employee_brief([r["employee_id"] for r in rows])
    return [{**o(r), "employee": names.get(r["employee_id"])} for r in rows]


@router.get("/payroll/fnf/{fnf_id}", summary="Settlement statement")
async def get_fnf(fnf_id: str, p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", any_of=True))):
    st = await get_or_404(db.fnf_settlements, fnf_id, "F&F settlement")
    perm = "payroll.run.compute" if p.has("payroll.run.compute") else "payroll.run.approve"
    p.ensure_access(perm, employee_id=st["employee_id"], department_id=st.get("department_id"), facility_id=st.get("facility_id"))
    res = await db.payroll_run_employees.find_one({"run_id": st["run_id"], "employee_id": st["employee_id"]}) if st.get("run_id") else None
    run = await db.payroll_runs.find_one({"_id": st["run_id"]}, {"status": 1}) if st.get("run_id") else None
    return o({**st, "run_status": (run or {}).get("status"), "statement": res})


@router.post("/payroll/fnf/{fnf_id}/compute", summary="Create/compute the one-employee F&F payroll run (then approve/lock/disburse it)")
async def compute_fnf(fnf_id: str, request: Request, p: Principal = Depends(require("payroll.run.compute"))):
    st = await get_or_404(db.fnf_settlements, fnf_id, "F&F settlement")
    p.ensure_access("payroll.run.compute", employee_id=st["employee_id"], department_id=st.get("department_id"),
                    facility_id=st.get("facility_id"))
    if st["status"] == "settled":
        raise BusinessRuleError("Settlement already completed", code="RUN_LOCKED", status_code=409)
    run = await db.payroll_runs.find_one({"_id": st["run_id"]}) if st.get("run_id") else None
    if run and run["status"] == "cancelled":
        run = None
    if not run:
        run = await run_svc.create_run({"period": st["last_working_day"][:7], "facility_id": st.get("facility_id"), "run_type": "fnf",
                                        "employee_ids": [st["employee_id"]], "fnf_settlement_id": fnf_id,
                                        "notes": f"F&F for separation {st['separation_date']}"}, p, client_ip(request))
        await db.fnf_settlements.update_one({"_id": fnf_id}, {"$set": {"run_id": run["_id"]}})
    run = await run_svc.compute_run(run["_id"], p, client_ip(request))
    await db.fnf_settlements.update_one({"_id": fnf_id}, {"$set": {"status": "computed", "computed_at": utcnow()}})
    return await get_fnf(fnf_id, p)


# ---- employee-keyed statement API used by the web UI (/payroll/fnf/employee/{employee_id}) -------------------
UI_STATUS = {"draft": "not_started", "computed": "computed", "settled": "paid"}


async def _statement(st: dict | None, emp: dict) -> dict:
    """Settlement as the UI shows it: dues (earnings) / recoveries (deductions) from the F&F run's computed result."""
    from app.modules.payroll.common import emp_refs, user_refs
    ref = (await emp_refs([emp["_id"]])).get(emp["_id"]) or {}
    sep = emp.get("separation") or {}
    lwd = (st or {}).get("last_working_day") or sep.get("last_working_day") or sep.get("separation_date") or ""
    base = {"id": (st or {}).get("_id") or f"new-{emp['_id']}", "employee": ref, "last_working_day": lwd, "status": "not_started",
            "lines": [], "total_dues": "0.00", "total_recoveries": "0.00", "net_payable": "0.00", "recovery_capped": False,
            "computed_by": None, "computed_at": None, "approved_by": None, "approved_at": None, "paid_reference": None,
            "paid_at": None, "notes": [], "run_id": None, "run_status": None}
    if not st:
        return base
    run = await db.payroll_runs.find_one({"_id": st["run_id"]}) if st.get("run_id") else None
    res = await db.payroll_run_employees.find_one({"run_id": st["run_id"], "employee_id": st["employee_id"]}) if run else None
    users = await user_refs([(run or {}).get("computed_by"), (run or {}).get("checker_id")])
    status = UI_STATUS.get(st["status"], st["status"])
    if run and run["status"] in ("approved", "locked", "disbursed") and status != "paid":
        status = "approved"
    lines = [{"code": ln["component_code"], "label": ln["name"], "type": "earning" if ln["type"] == "earning" else "recovery",
              "amount": ln["amount"], "basis": {"structure": "Salary to last working day", "leave": "Approved leave encashment",
                                               "loan": "Outstanding loan recovered in full", "statutory": "Statutory deduction",
                                               "reimbursement": "Approved claim", "allowance": "Approved allowance",
                                               "adjustment": "Maker adjustment", "arrears": "Arrears"}.get(ln.get("source"), ln.get("source") or "")}
             for ln in (res or {}).get("lines") or [] if ln["type"] in ("earning", "deduction")]
    notes = [x.get("message") for x in (res or {}).get("exceptions") or [] if x.get("message")]
    return jsonable({**base, "status": status, "lines": lines, "total_dues": (res or {}).get("gross", "0.00"),
                     "total_recoveries": (res or {}).get("deductions_total", "0.00"), "net_payable": (res or {}).get("net", st.get("net") or "0.00"),
                     "computed_by": users.get((run or {}).get("computed_by")), "computed_at": (run or {}).get("computed_at"),
                     "approved_by": users.get((run or {}).get("checker_id")), "approved_at": (run or {}).get("approved_at"),
                     "paid_reference": st.get("utr_ref"), "paid_at": st.get("settled_at"), "notes": notes,
                     "run_id": st.get("run_id"), "run_status": (run or {}).get("status")})


def _fnf_perm(p: Principal) -> str:
    return next(x for x in ("payroll.run.compute", "payroll.run.approve", "payroll.disburse") if p.has(x))


async def _for_employee(employee_id: str, p: Principal) -> tuple[dict, dict | None]:
    emp = await db.employees.find_one({"_id": employee_id})
    if not emp:
        from app.core.errors import NotFound
        raise NotFound("Employee not found", code="NOT_FOUND")
    e = emp.get("employment", {})
    p.ensure_access(_fnf_perm(p), employee_id=employee_id, department_id=e.get("department_id"), facility_id=e.get("facility_id"))
    st = await db.fnf_settlements.find_one({"employee_id": employee_id}, sort=[("created_at", -1)])
    return emp, st


@router.get("/payroll/fnf/employee/{employee_id}", summary="Settlement statement for an employee (not_started when none exists yet)")
async def fnf_for_employee(employee_id: str, p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", "payroll.disburse", any_of=True))):
    emp, st = await _for_employee(employee_id, p)
    return await _statement(st, emp)


@router.get("/payroll/fnf-statements", summary="Separations to settle: drafts/settlements plus staff serving notice without one")
async def fnf_statements(p: Principal = Depends(require("payroll.run.compute", "payroll.run.approve", "payroll.disburse", any_of=True))):
    perm = _fnf_perm(p)
    sts = await db.fnf_settlements.find(p.filter(perm)).sort("created_at", -1).to_list(500)
    seen = {s["employee_id"] for s in sts}
    emps = {e["_id"]: e for e in await db.employees.find({"$or": [{"_id": {"$in": list(seen)}}, {"lifecycle_state": "on_notice"}],
                                                          **p.filter(perm, emp="_id", dept="employment.department_id",
                                                                     fac="employment.facility_id")}).to_list(None)}
    out_ = [await _statement(s, emps[s["employee_id"]]) for s in sts if s["employee_id"] in emps]
    out_ += [await _statement(None, e) for eid, e in emps.items() if eid not in seen]
    return out_


class FnfComputeIn(BaseModel):
    last_working_day: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")


@router.post("/payroll/fnf/employee/{employee_id}/compute", summary="Create the draft if needed and compute the F&F run")
async def fnf_compute_for_employee(employee_id: str, request: Request, body: FnfComputeIn | None = None,
                                   p: Principal = Depends(require("payroll.run.compute"))):
    emp, st = await _for_employee(employee_id, p)
    lwd = (body or FnfComputeIn()).last_working_day
    if not st or (st["status"] == "settled" and lwd and lwd != st.get("last_working_day")):
        if emp.get("lifecycle_state") not in ("on_notice", "separated"):
            raise BusinessRuleError("F&F is computed for staff serving notice or separated", code="INVALID_STATE")
        st = await create_draft(employee_id, lwd or (emp.get("separation") or {}).get("separation_date"))
    if lwd and lwd != st.get("last_working_day") and st["status"] != "settled":
        run = await db.payroll_runs.find_one({"_id": st["run_id"]}) if st.get("run_id") else None
        if run and run["status"] in ("approved", "locked", "disbursed"):
            raise BusinessRuleError("The settlement is approved; the last working day can no longer change", code="RUN_LOCKED", status_code=409)
        if run and run["status"] != "cancelled":
            await run_svc.cancel_run(run["_id"], p, "Last working day changed", client_ip(request))
        await db.fnf_settlements.update_one({"_id": st["_id"]}, {"$set": {"last_working_day": lwd, "run_id": None}})
    await compute_fnf(st["_id"], request, p)
    emp, st = await _for_employee(employee_id, p)
    return await _statement(st, emp)


@router.post("/payroll/fnf/employee/{employee_id}/approve", summary="Checker approves and locks the F&F run (maker cannot)")
async def fnf_approve_for_employee(employee_id: str, request: Request, p: Principal = Depends(require("payroll.run.approve"))):
    emp, st = await _for_employee(employee_id, p)
    if not st or not st.get("run_id"):
        raise BusinessRuleError("Compute the settlement first", code="INVALID_STATE")
    run = await run_svc.get_run(st["run_id"])
    if run["status"] == "computed":
        run = await run_svc.approve_run(run["_id"], p, "F&F settlement approved", client_ip(request))
    if run["status"] == "approved":
        await run_svc.lock_run(run["_id"], p, client_ip(request))
    await audit("fnf.approve", "fnf_settlement", st["_id"], actor_id=p.user_id, after={"run_id": run["_id"]}, ip=client_ip(request))
    emp, st = await _for_employee(employee_id, p)
    return await _statement(st, emp)


class FnfPaidIn(BaseModel):
    payment_reference: str = Field(..., min_length=4, max_length=64)
    payment_date: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")


@router.post("/payroll/fnf/employee/{employee_id}/mark-paid", summary="Generate the bank file and record the UTR (disburses the F&F run)")
async def fnf_paid_for_employee(employee_id: str, body: FnfPaidIn, request: Request, p: Principal = Depends(require("payroll.disburse"))):
    emp, st = await _for_employee(employee_id, p)
    if not st or not st.get("run_id"):
        raise BusinessRuleError("Compute and approve the settlement first", code="INVALID_STATE")
    run = await run_svc.get_run(st["run_id"])
    if run["status"] != "disbursed":
        if not await db.bank_files.find_one({"run_id": run["_id"], "status": "generated"}):
            await run_svc.generate_bank_file(run["_id"], p, client_ip(request))
        await run_svc.disburse_run(run["_id"], {"utr_ref": body.payment_reference, "paid_on": body.payment_date}, p, client_ip(request))
    emp, st = await _for_employee(employee_id, p)
    return await _statement(st, emp)
