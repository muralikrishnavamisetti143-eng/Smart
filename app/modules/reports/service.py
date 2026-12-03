"""Reporting service: catalogue seeding, report definitions, runs/jobs, exports, report audit, ad-hoc builder."""
from __future__ import annotations

import datetime as dt
import hashlib
import json
from decimal import Decimal
from typing import Any

from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.errors import DuplicateKeyError

from app.core.database import db, register_indexes
from app.core.errors import Conflict, Forbidden, NotFound, ValidationFailed
from app.core.rbac import Grant, Principal
from app.core.utils import new_id, today_local, utcnow
from app.modules.reports import catalog, exports
from app.modules.reports import semantic as sem
from app.shared import files, policy
from app.shared.audit import audit
from app.shared.events import publish
from app.shared.notifications import notify

# ---- policy defaults (placeholders pending HR / Finance confirmation) -------------------------------------
policy.DEFAULTS.setdefault("reports.limits", {"inline_rows": 500, "max_rows": 50000, "preview_rows": 100})
policy.DEFAULTS.setdefault("reports.retention", {"standard_days": 90, "compliance_days": 2555})
policy.DEFAULTS.setdefault("reports.reconciliation", {"money_tolerance": "0.00", "count_tolerance": 0, "periods": 3})
policy.DEFAULTS.setdefault("reports.metrics", {"overtime_component_codes": ["OT", "OVERTIME"],
                                               "statutory_component_codes": ["PF_EE", "PF_ER", "ESI_EE", "ESI_ER", "PT",
                                                                             "TDS", "LWF_EE", "LWF_ER"]})

register_indexes("report_definitions", [IndexModel([("code", ASCENDING)], unique=True),
                                        IndexModel([("category", ASCENDING), ("active", ASCENDING)]),
                                        IndexModel([("owner", ASCENDING)])])
register_indexes("report_runs", [IndexModel([("report_id", ASCENDING), ("started_at", DESCENDING)]),
                                 IndexModel([("status", ASCENDING)]),
                                 IndexModel([("schedule_id", ASCENDING), ("started_at", DESCENDING)])])
register_indexes("generated_outputs", [IndexModel([("retain_until", ASCENDING)]), IndexModel([("run_id", ASCENDING)]),
                                       IndexModel([("recipient_user_id", ASCENDING), ("created_at", DESCENDING)])])
register_indexes("report_audit", [IndexModel([("actor", ASCENDING), ("at", DESCENDING)]),
                                  IndexModel([("report_id", ASCENDING), ("at", DESCENDING)])])

CATEGORIES = ("standard", "compliance", "adhoc")
SCALAR_PARAM = (str, int, float, bool)


# ---- serialisation -----------------------------------------------------------------------------------------
def plain(v: Any) -> Any:
    """JSON-safe: Decimal -> exact string, datetimes -> ISO."""
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, dt.datetime):
        return v.isoformat()
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items() if k != "_id"} | ({"id": v["_id"]} if "_id" in v else {})
    if isinstance(v, (list, tuple, set)):
        return [plain(x) for x in v]
    return v


def system_principal() -> Principal:
    return Principal(user_id="system", email="system@reporting", employee_id=None, facility_id=None, department_id=None,
                     role_codes=["system"], grants={}, is_super=True, is_service=True)


def scope_snapshot(p: Principal, perm: str | None) -> dict:
    g: Grant | None = p.grant(perm) if perm else None
    if not g:
        return {"permission": perm, "scope": None}
    return {"permission": perm, "scope": g.scope, "facility_ids": sorted(g.facility_ids),
            "department_ids": sorted(g.department_ids), "employee_id": p.employee_id}


async def limits() -> dict:
    return await policy.value("reports.limits")


# ---- report audit (module log + shared hash-chained audit) ---------------------------------------------------
async def raudit(action: str, p: Principal, defn: dict | None, *, params: dict | None = None, scope: dict | None = None,
                 output_id: str | None = None, ip: str | None = None, extra: dict | None = None) -> None:
    doc = {"_id": new_id(), "actor": p.user_id, "action": action, "report_id": (defn or {}).get("_id"),
           "report_code": (defn or {}).get("code"), "params": plain(params or {}), "scope": scope, "output_id": output_id,
           "at": utcnow(), **(extra or {})}
    await db.report_audit.insert_one(doc)
    await audit(f"report.{action}", "report", (defn or {}).get("_id"), actor_id=p.user_id, ip=ip,
                after={"report_code": doc["report_code"], "params": doc["params"], "output_id": output_id, **plain(extra or {})},
                meta={"scope": scope})


# ---- catalogue seeding --------------------------------------------------------------------------------------
_FIELDS = ("name", "category", "subject", "spec", "runner", "dataset", "params", "derived", "version", "locked",
           "description", "default_period", "reconcile")


async def ensure_catalog() -> int:
    """Idempotent seed of the code-defined catalogue; a higher code version supersedes the stored one."""
    if await db.report_definitions.count_documents({"system": True}) >= len(catalog.STANDARD_REPORTS):
        stale = False
        stored = {d["code"]: d.get("version", 1) for d in await db.report_definitions.find(
            {"system": True}, {"code": 1, "version": 1}).to_list(None)}
        stale = any(stored.get(r["code"], 0) < r["version"] for r in catalog.STANDARD_REPORTS)
        if not stale:
            return 0
    n = 0
    today = today_local().isoformat()
    for r in catalog.STANDARD_REPORTS:
        cur = await db.report_definitions.find_one({"code": r["code"]})
        body = {k: r[k] for k in _FIELDS}
        if cur is None:
            try:
                await db.report_definitions.insert_one({"_id": new_id(), "code": r["code"], **body, "system": True,
                                                        "active": True, "owner": None, "shared_with": {"users": [], "roles": []},
                                                        "effective_from": today, "history": [], "created_at": utcnow(),
                                                        "updated_at": utcnow()})
                n += 1
            except DuplicateKeyError:
                pass
        elif cur.get("version", 1) < r["version"]:
            prev = {k: cur.get(k) for k in ("version", "spec", "runner", "params", "derived", "effective_from")}
            await db.report_definitions.update_one({"_id": cur["_id"], "version": cur.get("version", 1)}, {
                "$set": {**body, "effective_from": today, "updated_at": utcnow()},
                "$push": {"history": {**prev, "superseded_at": utcnow()}}})
            n += 1
    return n


# ---- definitions --------------------------------------------------------------------------------------------
def _can_see_adhoc(defn: dict, p: Principal) -> bool:
    sw = defn.get("shared_with") or {}
    return (defn.get("owner") == p.user_id or p.user_id in (sw.get("users") or [])
            or bool(set(p.role_codes) & set(sw.get("roles") or [])) or p.has("report.manage"))


async def get_definition(key: str, p: Principal, *, require_use: bool = True) -> dict:
    await ensure_catalog()
    defn = await db.report_definitions.find_one({"code": key, "active": {"$ne": False}}) or \
        await db.report_definitions.find_one({"_id": key, "active": {"$ne": False}})
    if not defn or (defn["category"] == "adhoc" and not _can_see_adhoc(defn, p)):
        raise NotFound("Report not found", code="NOT_FOUND")
    if require_use:
        sem.ensure_use(sem.get_dataset(defn["dataset"]), p)
    return defn


def definition_columns(defn: dict, ds: sem.Dataset | None, p: Principal) -> list[dict]:
    """Column metadata known before running (semantic specs). Runner reports describe columns on run."""
    if not ds or not defn.get("spec"):
        return []
    try:
        cols = sem.columns_meta(ds, sem.validate_spec(dict(defn["spec"])), p)
    except Exception:  # noqa: BLE001
        return []
    for d in defn.get("derived") or []:
        cols.append({"key": d["key"], "label": d["label"], "kind": "pct", "role": "measure", "masked": False})
    return cols


def present_definition(defn: dict, p: Principal) -> dict:
    ds = sem.DATASETS.get(defn.get("dataset"))
    return {"columns": definition_columns(defn, ds, p), "can_schedule": p.has("report.schedule"),"id": defn["_id"], "code": defn["code"], "name": defn["name"], "category": defn["category"],
            "subject": defn.get("subject"), "dataset": defn.get("dataset"), "description": defn.get("description"),
            "params": defn.get("params"), "locked": defn.get("locked", False), "version": defn.get("version", 1),
            "effective_from": defn.get("effective_from"), "owner": defn.get("owner"),
            "shared_with": defn.get("shared_with") if defn.get("owner") == p.user_id or p.has("report.manage") else None,
            "spec": defn.get("spec"), "runner": defn.get("runner"),
            "can_run": bool(ds and sem.can_use(ds, p)), "can_export": p.has("report.export"),
            "scope": p.scope_of(sem.source_perm(ds, p)) if ds and sem.source_perm(ds, p) else None}


async def list_definitions(p: Principal, category: str | None = None) -> list[dict]:
    await ensure_catalog()
    q: dict = {"active": {"$ne": False}}
    if category:
        if category not in CATEGORIES:
            raise ValidationFailed(f"category must be one of {CATEGORIES}", code="VALIDATION_ERROR")
        q["category"] = category
    out = []
    for d in await db.report_definitions.find(q).sort([("category", 1), ("code", 1)]).to_list(None):
        if d["category"] == "adhoc" and not _can_see_adhoc(d, p):
            continue
        ds = sem.DATASETS.get(d.get("dataset"))
        if ds and sem.can_use(ds, p):
            out.append(present_definition(d, p))
    return out


# ---- params ---------------------------------------------------------------------------------------------
def validate_params(defn: dict, params: dict | None) -> dict:
    params = dict(params or {})
    allowed = set(defn.get("params") or [])
    unknown = set(params) - allowed
    if unknown:
        raise ValidationFailed(f"Unknown parameters {sorted(unknown)}; allowed {sorted(allowed)}", code="INVALID_PARAMS")
    for k, v in params.items():
        ok = v is None or isinstance(v, SCALAR_PARAM) or (isinstance(v, list) and all(isinstance(x, str) for x in v))
        if not ok or (isinstance(v, str) and v.startswith("$")):
            raise ValidationFailed(f"Invalid value for parameter '{k}'", code="INVALID_PARAMS")
    params = {k: v for k, v in params.items() if v not in (None, "", [])}
    if params.get("period"):
        sem.period_bounds(params["period"])
    if defn.get("default_period") and "period" in allowed and not (params.get("period") or params.get("date_from")
                                                                   or params.get("date_to")):
        params["period"] = today_local().strftime("%Y-%m")
    return params


def resolve_dynamic_params(params: dict) -> dict:
    """Schedule params may use period tokens: 'current' / 'previous' (resolved at fire time)."""
    out = dict(params or {})
    today = today_local()
    if out.get("period") == "current":
        out["period"] = today.strftime("%Y-%m")
    elif out.get("period") == "previous":
        first = today.replace(day=1) - dt.timedelta(days=1)
        out["period"] = first.strftime("%Y-%m")
    return out


# ---- execution ------------------------------------------------------------------------------------------
def _totals(columns: list[dict], rows: list[dict]) -> dict:
    tot: dict[str, Any] = {}
    for c in columns:
        if c.get("role") == "dimension" or c.get("kind") not in ("int", "num", "money") or c.get("masked"):
            continue
        if c.get("role") not in ("measure", "column"):
            continue
        vals = [r.get(c["key"]) for r in rows if isinstance(r.get(c["key"]), (int, float, Decimal)) and not isinstance(r.get(c["key"]), bool)]
        if not vals:
            continue
        if c["kind"] == "money":
            tot[c["key"]] = sum((Decimal(str(v)) for v in vals), Decimal("0"))
        else:
            s = sum(float(v) for v in vals)
            tot[c["key"]] = round(s, 2) if c["kind"] == "num" else int(s)
    return tot


async def source_versions(defn: dict) -> dict:
    ds = sem.DATASETS.get(defn.get("dataset"))
    colls = {ds.collection} if ds else set()
    if defn.get("runner") == "statutory":
        colls |= {"payroll_runs", "payroll_run_employees"}
    if defn.get("runner") == "coverage_gaps":
        colls |= {"coverage_rules", "roster_assignments"}
    out = {"definition_version": defn.get("version", 1), "as_of": utcnow().isoformat()}
    for c in sorted(colls):
        last = await db[c].find_one({}, sort=[("_id", -1)], projection={"_id": 1})
        out[c] = {"docs": await db[c].estimated_document_count(), "last_id": (last or {}).get("_id")}
    return out


async def run_definition(defn: dict, params: dict, p: Principal, *, cap: int | None = None) -> dict:
    """Execute a definition for `p` (RLS + masking applied). `params` must already be validated."""
    ds = sem.get_dataset(defn["dataset"])
    perm = sem.ensure_use(ds, p)
    ctx = sem.Ctx(p)
    if cap is None:
        cap = int((await limits()).get("max_rows", 50000))
    if defn.get("runner"):
        res = await catalog.RUNNERS[defn["runner"]](defn, params, p, ctx)
    else:
        spec = dict(defn["spec"])
        pf, pre = await sem.params_to_filters(ds, params, p)
        spec["filters"] = list(spec.get("filters") or []) + pf
        spec = sem.validate_spec(spec)
        res = await sem.execute(spec, p, pre_match=pre, cap=cap)
    rows, columns = res["rows"], res["columns"]
    for d in defn.get("derived") or []:
        columns.append({"key": d["key"], "label": d["label"], "kind": "pct", "role": "measure", "masked": False})
        for r in rows:
            r[d["key"]] = catalog.pct(r.get(d["num"]), r.get(d["den"]))
    if cap and len(rows) > cap:
        rows, res["truncated"] = rows[:cap], True
    return {"columns": columns, "rows": rows, "row_count": len(rows), "truncated": bool(res.get("truncated")),
            "totals": _totals(columns, rows), "summary": res.get("summary"), "scope_permission": perm,
            "data_as_of": utcnow()}


async def _store_result(run_id: str, result: dict, user_id: str | None) -> str:
    data = json.dumps(plain({"columns": result["columns"], "rows": result["rows"], "totals": result["totals"]})).encode()
    f = await files.save_bytes(data, filename=f"report-run-{run_id}.json", content_type="application/json",
                               owner_type="report_run", owner_id=run_id, uploaded_by=user_id)
    return f["_id"]


async def load_result(file_id: str) -> dict:
    return json.loads(await files.read_bytes(file_id))


async def start_run(defn: dict, params: dict, p: Principal, *, schedule_id: str | None = None,
                    requested_by: str | None = None) -> dict:
    ds = sem.DATASETS.get(defn["dataset"])
    perm = sem.source_perm(ds, p) if ds else None
    run = {"_id": new_id(), "report_id": defn["_id"], "report_code": defn["code"], "report_version": defn.get("version", 1),
           "schedule_id": schedule_id, "params": plain(params), "requested_by": requested_by or p.user_id,
           "run_as": p.user_id, "scope": scope_snapshot(p, perm), "status": "running", "started_at": utcnow(),
           "finished_at": None, "row_count": None, "source_versions": await source_versions(defn), "error": None}
    await db.report_runs.insert_one(run)
    return run


async def finish_run(run: dict, *, status: str, row_count: int | None = None, error: str | None = None,
                     result_file_id: str | None = None, extra: dict | None = None) -> None:
    sets = {"status": status, "finished_at": utcnow(), "row_count": row_count, "error": error,
            "result_file_id": result_file_id, **(extra or {})}
    await db.report_runs.update_one({"_id": run["_id"]}, {"$set": sets})
    run.update(sets)


async def run_interactive(key: str, params: dict | None, p: Principal, ip: str | None) -> tuple[int, dict]:
    defn = await get_definition(key, p)
    params = validate_params(defn, params)
    snap = await _closed_period_snapshot(defn, params, p)
    run = await start_run(defn, params, p)
    try:
        result = snap or await run_definition(defn, params, p)
    except Exception as exc:
        await finish_run(run, status="failed", error=str(exc)[:300])
        raise
    lim = await limits()
    status = "partial" if result["truncated"] else "succeeded"
    inline = result["row_count"] <= int(lim.get("inline_rows", 500))
    file_id = None if inline else await _store_result(run["_id"], result, p.user_id)
    await finish_run(run, status=status, row_count=result["row_count"], result_file_id=file_id,
                     extra={"inline": inline, "totals": plain(result["totals"]), "from_snapshot": bool(snap)})
    await raudit("run", p, defn, params=params, scope=run["scope"], ip=ip, extra={"run_id": run["_id"], "rows": result["row_count"]})
    head = {"run_id": run["_id"], "job_id": run["_id"], "report": defn["code"], "version": defn.get("version", 1),
            "status": status, "row_count": result["row_count"], "truncated": result["truncated"],
            "source_versions": run["source_versions"], "data_as_of": plain(result["data_as_of"]),
            "from_snapshot": bool(snap), "params": plain(params)}
    if result["truncated"]:
        head["message"] = "Result exceeds the row cap; narrow the scope or schedule the report"
    if not inline:
        return 202, {**head, "message": "Result is large; fetch it from /reporting/reports/jobs/{job_id}"}
    return 200, {**head, "columns": result["columns"], "rows": plain(result["rows"]), "totals": plain(result["totals"]),
                 "summary": plain(result.get("summary")),
                 "empty_message": None if result["rows"] else "No data for these parameters"}


async def _closed_period_snapshot(defn: dict, params: dict, p: Principal) -> dict | None:
    """Closed (snapshotted) period with only `period` as parameter + org-wide scope -> serve the immutable snapshot."""
    if set(params) != {"period"}:
        return None
    snap = await db.report_snapshots.find_one({"report_id": defn["_id"], "period": params["period"]})
    if not snap:
        return None
    ds = sem.get_dataset(defn["dataset"])
    perm = sem.source_perm(ds, p)
    if not perm or p.scope_of(perm) != "all":
        return None
    data = await load_result(snap["data_ref"])
    return {"columns": data["columns"], "rows": data["rows"], "row_count": len(data["rows"]), "truncated": False,
            "totals": data.get("totals", {}), "summary": None, "data_as_of": snap["created_at"]}


async def get_job(job_id: str, p: Principal, page: int = 1, page_size: int = 200) -> dict:
    run = await db.report_runs.find_one({"_id": job_id})
    if not run or (run["requested_by"] != p.user_id and not p.has("report.manage")):
        raise NotFound("Job not found", code="NOT_FOUND")
    defn = await db.report_definitions.find_one({"_id": run["report_id"]})
    if defn:  # entitlement re-checked on every read
        sem.ensure_use(sem.get_dataset(defn["dataset"]), p)
    out = {k: plain(run.get(k)) for k in ("report_code", "status", "row_count", "params", "source_versions", "started_at",
                                          "finished_at", "error", "schedule_id")}
    out.update(job_id=run["_id"], run_id=run["_id"])
    if run.get("result_file_id"):
        data = await load_result(run["result_file_id"])
        start = (page - 1) * page_size
        out.update(columns=data["columns"], rows=data["rows"][start:start + page_size], totals=data.get("totals"),
                   page=page, page_size=page_size)
    return out


# ---- exports -------------------------------------------------------------------------------------------
async def retain_until(defn: dict) -> dt.datetime:
    r = await policy.value("reports.retention")
    days = int(r.get("compliance_days" if defn.get("category") == "compliance" else "standard_days", 90))
    return utcnow() + dt.timedelta(days=days)


def watermark(p: Principal, title: str) -> str:
    return f"CONFIDENTIAL - {title} - generated for {p.email or p.user_id} at {utcnow():%Y-%m-%d %H:%M} UTC"


async def save_output(defn: dict, run: dict, result: dict, fmt: str, p: Principal, *, recipient_user_id: str,
                      schedule_id: str | None = None) -> dict:
    title = defn["name"] + (f" ({run['params'].get('period')})" if (run.get("params") or {}).get("period") else "")
    wm = watermark(p, defn["name"])
    data, ctype, ext = exports.render(result["columns"], result["rows"], fmt, title=title, watermark=wm)
    f = await files.save_bytes(data, filename=f"{defn['code'].replace('.', '-')}-{run['_id']}.{ext}", content_type=ctype,
                               owner_type="report_output", owner_id=run["_id"], uploaded_by=p.user_id)
    doc = {"_id": new_id(), "run_id": run["_id"], "report_id": defn["_id"], "report_code": defn["code"],
           "format": exports.normalise_format(fmt), "file_id": f["_id"], "storage_ref": f["storage_key"], "size": f["size"],
           "sha256": f["sha256"], "row_count": result["row_count"], "scope": run.get("scope"),
           "requested_by": run.get("requested_by"), "recipient_user_id": recipient_user_id, "schedule_id": schedule_id,
           "retain_until": await retain_until(defn), "watermark": wm, "purged": False, "created_at": utcnow()}
    await db.generated_outputs.insert_one(doc)
    return doc


async def export_report(key: str, params: dict | None, fmt: str, p: Principal, ip: str | None) -> dict:
    if not p.has("report.export"):
        raise Forbidden("Export is a separate right (report.export)", code="FORBIDDEN")
    fmt = exports.normalise_format(fmt)
    defn = await get_definition(key, p)
    params = validate_params(defn, params)
    run = await start_run(defn, params, p)
    try:
        result = await run_definition(defn, params, p)
        out = await save_output(defn, run, result, fmt, p, recipient_user_id=p.user_id)
    except Exception as exc:
        await finish_run(run, status="failed", error=str(exc)[:300])
        raise
    await finish_run(run, status="partial" if result["truncated"] else "succeeded", row_count=result["row_count"],
                     extra={"export_output_id": out["_id"], "totals": plain(result["totals"])})
    await raudit("export", p, defn, params=params, scope=run["scope"], output_id=out["_id"], ip=ip,
                 extra={"format": fmt, "rows": result["row_count"], "run_id": run["_id"]})
    return {"output_id": out["_id"], "run_id": run["_id"], "format": fmt, "size": out["size"], "row_count": result["row_count"],
            "url": files.signed_url(out["file_id"]), "retain_until": out["retain_until"].isoformat(),
            "truncated": result["truncated"]}


async def get_output(output_id: str, p: Principal, ip: str | None) -> dict:
    out = await db.generated_outputs.find_one({"_id": output_id})
    if not out or (p.user_id not in (out.get("recipient_user_id"), out.get("requested_by")) and not p.has("report.manage")):
        raise NotFound("Output not found", code="NOT_FOUND")
    if out.get("purged") or out["retain_until"] < utcnow():
        raise NotFound("Output has been purged after its retention window", code="OUTPUT_PURGED")
    defn = await db.report_definitions.find_one({"_id": out["report_id"]})
    if defn:
        sem.ensure_use(sem.get_dataset(defn["dataset"]), p)  # entitlement re-checked at download
    await raudit("download", p, defn, output_id=output_id, ip=ip)
    return {"output_id": out["_id"], "format": out["format"], "size": out["size"], "row_count": out.get("row_count"),
            "created_at": out["created_at"].isoformat(), "retain_until": out["retain_until"].isoformat(),
            "url": files.signed_url(out["file_id"])}


async def my_outputs(p: Principal, limit: int = 50) -> list[dict]:
    rows = await db.generated_outputs.find({"recipient_user_id": p.user_id, "purged": False}).sort("created_at", -1).to_list(limit)
    names = {d["_id"]: d["name"] for d in await db.report_definitions.find(
        {"_id": {"$in": list({o["report_id"] for o in rows})}}, {"name": 1}).to_list(None)}
    return [{"output_id": o["_id"], "report_code": o["report_code"], "report_id": o["report_id"],
             "report_name": names.get(o["report_id"], o["report_code"]), "format": o["format"], "size": o["size"],
             "row_count": o.get("row_count"), "retain_until": plain(o.get("retain_until")),
             "created_at": o["created_at"].isoformat(), "schedule_id": o.get("schedule_id")} for o in rows]


async def purge_outputs() -> int:
    n = 0
    async for o in db.generated_outputs.find({"retain_until": {"$lt": utcnow()}, "purged": False}):
        await db.generated_outputs.update_one({"_id": o["_id"]}, {"$set": {"purged": True, "purged_at": utcnow()}})
        await db.files.update_one({"_id": o["file_id"]}, {"$set": {"purged": True}})
        n += 1
    return n


# ---- ad-hoc builder -------------------------------------------------------------------------------------
async def adhoc_preview(spec: dict, p: Principal, ip: str | None) -> dict:
    lim = await limits()
    cap = int(lim.get("preview_rows", 100))
    spec = sem.validate_spec(spec, max_limit=int(lim.get("max_rows", 50000)))
    sem.ensure_use(sem.get_dataset(spec["dataset"]), p)
    res = await sem.execute(spec, p, cap=min(spec.get("limit") or cap, cap))
    await raudit("run", p, None, params={"adhoc_preview": spec}, ip=ip)
    return {"spec": spec, "columns": res["columns"], "rows": plain(res["rows"]), "truncated": res["truncated"],
            "totals": plain(_totals(res["columns"], res["rows"]))}


async def adhoc_save(body: dict, p: Principal, ip: str | None) -> dict:
    spec = sem.validate_spec(body["spec"], max_limit=int((await limits()).get("max_rows", 50000)))
    ds = sem.get_dataset(spec["dataset"])
    sem.ensure_use(ds, p)
    rid = new_id()
    doc = {"_id": rid, "code": f"adhoc.{rid}", "name": body["name"], "category": "adhoc", "subject": ds.subject_area,
           "description": body.get("description") or "", "dataset": ds.key, "spec": spec, "runner": None,
           "params": list(catalog.STD_PARAMS) if ds.date_field else list(catalog.ORG_PARAMS), "derived": [],
           "version": 1, "locked": False, "default_period": False, "reconcile": None, "system": False, "active": True,
           "owner": p.user_id, "shared_with": {"users": [], "roles": []}, "effective_from": today_local().isoformat(),
           "history": [], "created_at": utcnow(), "updated_at": utcnow()}
    await db.report_definitions.insert_one(doc)
    await raudit("save", p, doc, params={"spec": spec}, ip=ip)
    return present_definition(doc, p)


async def _owned_adhoc(report_id: str, p: Principal) -> dict:
    defn = await db.report_definitions.find_one({"$or": [{"_id": report_id}, {"code": report_id}], "active": {"$ne": False}})
    if not defn or defn["category"] != "adhoc" or not _can_see_adhoc(defn, p):
        raise NotFound("Report not found", code="NOT_FOUND")
    if defn.get("owner") != p.user_id and not p.has("report.manage"):
        raise Forbidden("Only the owner can change this report", code="FORBIDDEN")
    return defn


async def adhoc_update(report_id: str, body: dict, p: Principal, ip: str | None) -> dict:
    defn = await _owned_adhoc(report_id, p)
    sets: dict = {"updated_at": utcnow()}
    if body.get("spec") is not None:
        spec = sem.validate_spec(body["spec"], max_limit=int((await limits()).get("max_rows", 50000)))
        ds = sem.get_dataset(spec["dataset"])
        sem.ensure_use(ds, p)
        sets.update(spec=spec, dataset=ds.key,
                    params=list(catalog.STD_PARAMS) if ds.date_field else list(catalog.ORG_PARAMS))
    for k in ("name", "description"):
        if body.get(k) is not None:
            sets[k] = body[k]
    res = await db.report_definitions.find_one_and_update(
        {"_id": defn["_id"], "version": body.get("version") or defn["version"]},
        {"$set": sets, "$inc": {"version": 1},
         "$push": {"history": {"version": defn["version"], "spec": defn.get("spec"), "superseded_at": utcnow()}}},
        return_document=True)
    if not res:
        raise Conflict("Report was modified by someone else; reload and retry", code="VERSION_CONFLICT")
    await raudit("update", p, res, params={"changes": list(sets)}, ip=ip)
    return present_definition(res, p)


async def adhoc_delete(report_id: str, p: Principal, ip: str | None) -> None:
    defn = await _owned_adhoc(report_id, p)
    await db.report_definitions.update_one({"_id": defn["_id"]}, {"$set": {"active": False, "deactivated_at": utcnow()}})
    await raudit("delete", p, defn, ip=ip)


async def share(report_id: str, body: dict, p: Principal, ip: str | None) -> dict:
    defn = await _owned_adhoc(report_id, p)
    user_ids = list(dict.fromkeys(body.get("user_ids") or []))
    emp_ids = list(dict.fromkeys(body.get("employee_ids") or []))
    if emp_ids:  # the UI picks people by employee; share with their logins
        users = await db.users.find({"employee_id": {"$in": emp_ids}, "status": "active"}, {"employee_id": 1}).to_list(None)
        missing = sorted(set(emp_ids) - {u["employee_id"] for u in users})
        if missing:
            raise ValidationFailed(f"No active login for employees {missing}", code="VALIDATION_ERROR")
        user_ids = list(dict.fromkeys(user_ids + [u["_id"] for u in users]))
    roles = list(dict.fromkeys(body.get("role_codes") or []))
    if user_ids:
        found = set(await db.users.distinct("_id", {"_id": {"$in": user_ids}, "status": "active"}))
        missing = [u for u in user_ids if u not in found]
        if missing:
            raise ValidationFailed(f"Unknown users {missing}", code="VALIDATION_ERROR")
    if roles:
        found_r = set(await db.roles.distinct("code", {"code": {"$in": roles}}))
        if set(roles) - found_r:
            raise ValidationFailed(f"Unknown roles {sorted(set(roles) - found_r)}", code="VALIDATION_ERROR")
    await db.report_definitions.update_one({"_id": defn["_id"]}, {"$addToSet": {
        "shared_with.users": {"$each": user_ids}, "shared_with.roles": {"$each": roles}}, "$set": {"updated_at": utcnow()}})
    await raudit("share", p, defn, params={"user_ids": user_ids, "role_codes": roles}, ip=ip)
    await publish("report.shared", {"report_id": defn["_id"], "code": defn["code"], "by": p.user_id,
                                    "user_ids": user_ids, "role_codes": roles})
    if user_ids:
        await notify("report.shared", user_ids=user_ids, title=f"Report shared with you: {defn['name']}",
                     body="Open Reports to run it. You will see data within your own access scope.",
                     data={"report_id": defn["_id"]}, dedupe_key=f"report-shared-{defn['_id']}-{utcnow():%Y%m%d%H%M%S}")
    return present_definition(await db.report_definitions.find_one({"_id": defn["_id"]}), p)


async def promote(report_id: str, body: dict, p: Principal, ip: str | None) -> dict:
    defn = await db.report_definitions.find_one({"$or": [{"_id": report_id}, {"code": report_id}], "category": "adhoc",
                                                 "active": {"$ne": False}})
    if not defn:
        raise NotFound("Report not found", code="NOT_FOUND")
    code = body.get("code") or defn["code"]
    if code != defn["code"] and await db.report_definitions.find_one({"code": code}):
        raise Conflict("A report with this code already exists", code="DUPLICATE_CODE")
    await db.report_definitions.update_one({"_id": defn["_id"]}, {"$set": {
        "category": "standard", "code": code, "name": body.get("name") or defn["name"],
        "description": body.get("description") or defn.get("description"), "promoted_by": p.user_id,
        "promoted_at": utcnow(), "updated_at": utcnow()}})
    res = await db.report_definitions.find_one({"_id": defn["_id"]})
    await raudit("promote", p, res, ip=ip)
    return present_definition(res, p)


async def audit_log(_p: Principal, report_id: str | None = None, actor: str | None = None, limit: int = 100) -> list[dict]:
    q: dict = {}
    if report_id:
        q["report_id"] = report_id
    if actor:
        q["actor"] = actor
    return [plain(d) for d in await db.report_audit.find(q).sort("at", -1).to_list(limit)]


def sha256_json(obj: Any) -> str:
    return hashlib.sha256(json.dumps(plain(obj), sort_keys=True, separators=(",", ":")).encode()).hexdigest()
