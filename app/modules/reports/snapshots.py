"""Compliance snapshots (immutable, signed off) and source reconciliation."""
from __future__ import annotations

import json
from decimal import Decimal

from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.errors import BusinessRuleError, Conflict, Forbidden, NotFound
from app.core.rbac import Principal
from app.core.utils import new_id, utcnow
from app.modules.reports import semantic as sem
from app.modules.reports import service as svc
from app.shared import files, policy
from app.shared.events import publish
from app.shared.notifications import notify
from app.shared.workflow import users_with_role

register_indexes("report_snapshots", [IndexModel([("report_id", ASCENDING), ("period", ASCENDING)], unique=True),
                                      IndexModel([("status", ASCENDING), ("created_at", DESCENDING)])])
register_indexes("reconciliation_checks", [IndexModel([("check", ASCENDING), ("at", DESCENDING)]),
                                           IndexModel([("status", ASCENDING), ("at", DESCENDING)])])

SIGNOFF_ROLES = ("compliance_officer", "hr_manager")


async def _users_with_perm(perm: str) -> list[str]:
    codes = await db.roles.distinct("code", {"active": True, "permissions": {"$in": [perm, "*"]}})
    ids: set[str] = set()
    for c in codes:
        ids |= set(await users_with_role(c))
    return sorted(ids)


def _present(s: dict, *, with_data: dict | None = None) -> dict:
    d = svc.plain({k: v for k, v in s.items() if k not in ("spec",)})
    if with_data is not None:
        d.update(columns=with_data["columns"], rows=with_data["rows"])
    return d


# ---- snapshots ----------------------------------------------------------------------------------------------
async def create_snapshot(key: str, period: str, params: dict | None, p: Principal, ip: str | None) -> dict:
    defn = await svc.get_definition(key, p)
    ds = sem.get_dataset(defn["dataset"])
    perm = sem.ensure_use(ds, p)
    if p.scope_of(perm) != "all":
        raise Forbidden("A snapshot is an organisation-wide record; your scope for this data is restricted",
                        code="SNAPSHOT_SCOPE")
    sem.period_bounds(period)
    prm = svc.validate_params(defn, {**(params or {}), **({"period": period} if "period" in (defn.get("params") or []) else {})})
    if await db.report_snapshots.find_one({"report_id": defn["_id"], "period": period}, {"_id": 1}):
        raise Conflict("A snapshot already exists for this report and period (snapshots are immutable)", code="SNAPSHOT_EXISTS")
    run = await svc.start_run(defn, prm, p)
    result = await svc.run_definition(defn, prm, p)
    if result["truncated"]:
        await svc.finish_run(run, status="failed", error="row cap exceeded")
        raise BusinessRuleError("Snapshot exceeds the row cap; cannot store a partial snapshot", code="SNAPSHOT_TOO_LARGE")
    payload = svc.plain({"columns": result["columns"], "rows": result["rows"], "totals": result["totals"]})
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    sid = new_id()
    f = await files.save_bytes(raw, filename=f"snapshot-{defn['code']}-{period}.json", content_type="application/json",
                               owner_type="report_snapshot", owner_id=sid, uploaded_by=p.user_id)
    compliance = defn["category"] == "compliance"
    doc = {"_id": sid, "report_id": defn["_id"], "report_code": defn["code"], "category": defn["category"], "period": period,
           "params": svc.plain(prm), "data_ref": f["_id"], "sha256": f["sha256"], "row_count": result["row_count"],
           "totals": svc.plain(result["totals"]), "template_version": defn.get("version", 1), "spec": defn.get("spec"),
           "runner": defn.get("runner"), "source_versions": run["source_versions"], "run_id": run["_id"],
           "status": "pending_signoff" if compliance else "final", "created_by": p.user_id, "created_at": utcnow(),
           "certified_by": None, "certified_at": None}
    try:
        await db.report_snapshots.insert_one(doc)
    except DuplicateKeyError:
        await svc.finish_run(run, status="failed", error="duplicate snapshot")
        raise Conflict("A snapshot already exists for this report and period (snapshots are immutable)", code="SNAPSHOT_EXISTS") from None
    await svc.finish_run(run, status="succeeded", row_count=result["row_count"], extra={"snapshot_id": sid,
                                                                                         "totals": doc["totals"]})
    await svc.raudit("snapshot", p, defn, params=prm, scope=run["scope"], ip=ip, extra={"snapshot_id": sid})
    if compliance:
        await publish("compliance.signoff_required", {"snapshot_id": sid, "report_code": defn["code"], "period": period})
        await notify("compliance.signoff_required",
                     user_ids=[u for u in await _users_with_perm("compliance.report.signoff") if u != p.user_id],
                     channels=("in_app", "email"), title=f"Sign-off required: {defn['name']} {period}",
                     body="A compliance report snapshot is waiting for named sign-off.", data={"snapshot_id": sid},
                     dedupe_key=f"snap-signoff-{sid}", system=True)
    return _present(doc)


async def _get(snapshot_id: str, p: Principal) -> tuple[dict, dict]:
    s = await db.report_snapshots.find_one({"_id": snapshot_id})
    if not s:
        raise NotFound("Snapshot not found", code="NOT_FOUND")
    defn = await db.report_definitions.find_one({"_id": s["report_id"]})
    perm = sem.source_perm(sem.get_dataset(defn["dataset"]), p) if defn else None
    if not perm or p.scope_of(perm) != "all":
        raise NotFound("Snapshot not found", code="NOT_FOUND")  # org-wide data: do not leak to narrower scopes
    return s, defn


async def integrity_ok(s: dict) -> bool:
    import hashlib
    raw = await files.read_bytes(s["data_ref"])
    return hashlib.sha256(raw).hexdigest() == s["sha256"]


async def get_snapshot(snapshot_id: str, p: Principal) -> dict:
    s, _ = await _get(snapshot_id, p)
    data = await svc.load_result(s["data_ref"])
    return {**_present(s, with_data=data), "integrity_ok": await integrity_ok(s)}


async def list_snapshots(p: Principal, report_key: str | None = None, period: str | None = None) -> list[dict]:
    q: dict = {}
    if report_key:
        d = await db.report_definitions.find_one({"$or": [{"code": report_key}, {"_id": report_key}]}, {"_id": 1})
        q["report_id"] = (d or {}).get("_id", "__none__")
    if period:
        q["period"] = period
    out = []
    defs = {}
    for s in await db.report_snapshots.find(q).sort("created_at", -1).to_list(500):
        defn = defs.get(s["report_id"]) or await db.report_definitions.find_one({"_id": s["report_id"]})
        defs[s["report_id"]] = defn
        perm = sem.source_perm(sem.get_dataset(defn["dataset"]), p) if defn else None
        if perm and p.scope_of(perm) == "all":
            out.append(_present(s))
    return out


async def signoff(snapshot_id: str, comment: str | None, p: Principal, ip: str | None) -> dict:
    s, defn = await _get(snapshot_id, p)
    if s["created_by"] == p.user_id:
        raise BusinessRuleError("The creator of a snapshot cannot sign it off", code="SELF_APPROVAL_FORBIDDEN",
                                status_code=403)
    if s.get("certified_at"):
        raise Conflict("Snapshot is already certified", code="ALREADY_CERTIFIED")
    if not await integrity_ok(s):
        raise BusinessRuleError("Snapshot data failed its integrity check; it cannot be certified", code="SNAPSHOT_TAMPERED")
    now = utcnow()
    res = await db.report_snapshots.update_one({"_id": snapshot_id, "certified_at": None}, {"$set": {
        "certified_by": p.user_id, "certified_at": now, "status": "certified", "signoff_comment": comment}})
    if not res.modified_count:
        raise Conflict("Snapshot is already certified", code="ALREADY_CERTIFIED")
    await svc.raudit("certify", p, defn, params={"period": s["period"]}, ip=ip, extra={"snapshot_id": snapshot_id})
    await publish("compliance.certified", {"snapshot_id": snapshot_id, "report_code": s["report_code"], "period": s["period"],
                                           "certified_by": p.user_id, "template_version": s["template_version"]})
    await notify("compliance.certified", user_ids=[s["created_by"]], title=f"Certified: {defn['name']} {s['period']}",
                 body=comment or "", data={"snapshot_id": snapshot_id}, dedupe_key=f"snap-cert-{snapshot_id}", system=True)
    return _present(await db.report_snapshots.find_one({"_id": snapshot_id}))


async def _user_name(user_id: str | None) -> str | None:
    if not user_id:
        return None
    u = await db.users.find_one({"_id": user_id}, {"email": 1, "employee_id": 1})
    if not u:
        return None
    e = await db.employees.find_one({"_id": u.get("employee_id")}, {"identity": 1}) if u.get("employee_id") else None
    name = " ".join(x for x in ((e or {}).get("identity", {}).get("first_name"), (e or {}).get("identity", {}).get("last_name")) if x)
    return name or u.get("email")


async def sign_off_report(key: str, period: str | None, comment: str | None, p: Principal, ip: str | None) -> dict:
    """One-step sign-off from the report viewer.

    No snapshot for the period yet -> freeze one (the caller becomes its creator; a compliance snapshot then waits for a
    DIFFERENT signatory). A pending snapshot created by someone else -> the caller certifies it (separation of duties
    is enforced by `signoff`)."""
    from app.core.utils import today_local
    defn = await svc.get_definition(key, p)
    period = period or today_local().strftime("%Y-%m")
    sem.period_bounds(period)
    snap = await db.report_snapshots.find_one({"report_id": defn["_id"], "period": period})
    if not snap:
        if not p.has_any("report.manage", "compliance.report.signoff"):
            raise Forbidden("Missing permission: compliance.report.signoff", code="FORBIDDEN")
        created = await create_snapshot(key, period, {}, p, ip)
        msg = ("Snapshot frozen. Another authorised signatory must certify it (you cannot sign off a snapshot you created)."
               if created["status"] == "pending_signoff" else "Snapshot frozen")
        return {**created, "certified_by_name": None, "message": msg}
    if snap.get("certified_at"):
        raise Conflict(f"{defn['name']} {period} is already certified", code="ALREADY_CERTIFIED")
    if not p.has("compliance.report.signoff"):
        raise Forbidden("Missing permission: compliance.report.signoff", code="FORBIDDEN")
    res = await signoff(snap["_id"], comment, p, ip)
    return {**res, "certified_by_name": await _user_name(res.get("certified_by")), "message": "Snapshot certified"}


# ---- reconciliation ------------------------------------------------------------------------------------------
def _dec(v) -> Decimal:
    return Decimal(str(v)) if v not in (None, "") else Decimal("0")


async def _record(check: str, period: str | None, report_value, source_value, tolerance, *, snapshot_id=None,
                  detail: str | None = None) -> dict:
    delta = _dec(report_value) - _dec(source_value)
    status = "drift" if abs(delta) > _dec(tolerance) else "ok"
    doc = {"_id": new_id(), "check": check, "period": period, "report_value": str(report_value),
           "source_value": str(source_value), "delta": str(delta), "tolerance": str(tolerance), "status": status,
           "snapshot_id": snapshot_id, "detail": detail, "at": utcnow()}
    await db.reconciliation_checks.insert_one(doc)
    if status == "drift":
        payload = {k: doc[k] for k in ("check", "period", "report_value", "source_value", "delta", "snapshot_id")}
        await publish("reconciliation.drift", {"check_id": doc["_id"], **payload})
        await notify("reconciliation.drift", user_ids=await _users_with_perm("report.manage"), channels=("in_app", "email"),
                     title=f"Reporting reconciliation drift: {check} {period or ''}".strip(),
                     body=f"Report {doc['report_value']} vs source {doc['source_value']} (delta {doc['delta']})",
                     data=payload, dedupe_key=f"recon-{doc['_id']}", system=True)
    return doc


async def run_reconciliation() -> dict:
    """Compare key report totals with the owning module's own figures; flag drift (measure is not published wrong)."""
    cfg = await policy.value("reports.reconciliation")
    money_tol, count_tol = cfg.get("money_tolerance", "0.00"), cfg.get("count_tolerance", 0)
    sysp = svc.system_principal()
    await svc.ensure_catalog()
    results = []
    # 1) headcount: report engine vs Core HR's employee master
    hc_def = await db.report_definitions.find_one({"code": "workforce.headcount"})
    rep = await svc.run_definition(hc_def, {}, sysp)
    src = await db.employees.count_documents({"lifecycle_state": {"$in": sem.ACTIVE_STATES}})
    results.append(await _record("headcount", None, rep["totals"].get("headcount", 0), src, count_tol))
    # 2) payroll net per recent locked period: salary register vs payroll run totals
    sr_def = await db.report_definitions.find_one({"code": "payroll.salary_register"})
    periods = sorted(await db.payroll_runs.distinct("period", {"status": {"$in": ["locked", "disbursed"]}}),
                     reverse=True)[: int(cfg.get("periods", 3))]
    for period in periods:
        rep = await svc.run_definition(sr_def, {"period": period}, sysp)
        runs = await db.payroll_runs.find({"period": period, "status": {"$in": ["locked", "disbursed"]}},
                                          {"totals": 1}).to_list(None)
        src_net = sum((_dec((r.get("totals") or {}).get("net")) for r in runs), Decimal("0"))
        results.append(await _record("payroll_net", period, rep["totals"].get("net", Decimal("0")), src_net, money_tol))
    # 3) snapshots: frozen figures vs the live source for the same params
    for s in await db.report_snapshots.find({}).sort("created_at", -1).to_list(200):
        defn = await db.report_definitions.find_one({"_id": s["report_id"]})
        if not defn or not defn.get("reconcile"):
            continue
        live = await svc.run_definition(defn, s.get("params") or {}, sysp)
        for key, val in (s.get("totals") or {}).items():
            results.append(await _record(f"snapshot:{s['report_code']}:{key}", s["period"], val,
                                         live["totals"].get(key, 0), money_tol, snapshot_id=s["_id"],
                                         detail="snapshot vs live source"))
    return {"checks": len(results), "drift": sum(1 for r in results if r["status"] == "drift"),
            "results": [svc.plain(r) for r in results]}


async def list_checks(status: str | None = None, limit: int = 100) -> list[dict]:
    q = {"status": status} if status else {}
    return [svc.plain(d) for d in await db.reconciliation_checks.find(q).sort("at", -1).to_list(limit)]
