"""Scheduled reports, distribution lists, bursting and delivery.

Security model for distribution (RBAC never widened):
  * the schedule owner (`run_as`) must still hold report.schedule + the dataset's source permission at fire time;
  * every recipient's copy is executed under the RECIPIENT's own current scope, with the schedule's fixed params;
  * bursting by department adds that department as a filter and only targets departments inside the owner's scope,
    so each department head receives only their own slice.
"""
from __future__ import annotations

import datetime as dt
import logging

from pymongo import ASCENDING, DESCENDING, IndexModel, ReturnDocument

from app.core.database import db, register_indexes
from app.core.errors import Forbidden, NotFound, ValidationFailed
from app.core.rbac import Principal, load_principal
from app.core.utils import new_id, org_tz, utcnow
from app.modules.reports import catalog, exports
from app.modules.reports import semantic as sem
from app.modules.reports import service as svc
from app.shared import files
from app.shared.events import publish
from app.shared.notifications import notify

log = logging.getLogger("hrms.reports")

register_indexes("scheduled_reports", [IndexModel([("active", ASCENDING), ("next_run", ASCENDING)]),
                                       IndexModel([("owner", ASCENDING)])])
register_indexes("distribution_lists", [IndexModel([("name", ASCENDING)])])
register_indexes("report_deliveries", [IndexModel([("schedule_id", ASCENDING), ("run_id", ASCENDING)]),
                                       IndexModel([("recipient_user_id", ASCENDING), ("created_at", DESCENDING)])])

CADENCES = {"daily": "0 6 * * *", "weekly": "0 6 * * 1", "monthly": "0 6 1 * *", "period-end": "0 7 1 * *"}
ALL_CADENCES = (*CADENCES, "one-off", "cron")
BURST = (None, "department")


# ---- cron ----------------------------------------------------------------------------------------------
def _parse_field(expr: str, lo: int, hi: int) -> set[int]:
    vals: set[int] = set()
    for token in expr.split(","):
        step = 1
        part = token
        if "/" in token:
            part, s = token.split("/", 1)
            step = int(s)
            if step < 1:
                raise ValueError("step")
        if part in ("*", ""):
            a, b = lo, hi
        elif "-" in part:
            a, b = map(int, part.split("-", 1))
        else:
            a = b = int(part)
        if a < lo or b > hi or a > b:
            raise ValueError("range")
        vals |= set(range(a, b + 1, step))
    return vals


def parse_cron(expr: str) -> tuple[set[int], set[int], set[int], set[int], set[int], bool, bool]:
    try:
        parts = expr.split()
        if len(parts) != 5:
            raise ValueError("fields")
        mi, hr, dom, mon, dow = parts
        dows = {d % 7 for d in _parse_field(dow, 0, 7)}
        return (_parse_field(mi, 0, 59), _parse_field(hr, 0, 23), _parse_field(dom, 1, 31), _parse_field(mon, 1, 12),
                dows, dom != "*", dow != "*")
    except (ValueError, TypeError):
        raise ValidationFailed(f"Invalid cron expression '{expr}' (minute hour day month weekday)", code="INVALID_CRON") from None


def next_cron(expr: str, after: dt.datetime) -> dt.datetime:
    """Next fire time (UTC) strictly after `after`, evaluated in the organisation's timezone."""
    mins, hrs, doms, mons, dows, dom_r, dow_r = parse_cron(expr)
    tz = org_tz()
    local = after.astimezone(tz).replace(second=0, microsecond=0)
    day = local.date()
    for _ in range(366 * 5):
        cron_dow = (day.weekday() + 1) % 7  # cron: 0 = Sunday
        dom_ok, dow_ok = day.day in doms, cron_dow in dows
        day_ok = (dom_ok or dow_ok) if (dom_r and dow_r) else (dom_ok and dow_ok)
        if day.month in mons and day_ok:
            for h in sorted(hrs):
                for m in sorted(mins):
                    cand = dt.datetime(day.year, day.month, day.day, h, m, tzinfo=tz)
                    if cand > local:
                        return cand.astimezone(dt.timezone.utc)
        day += dt.timedelta(days=1)
    raise ValidationFailed(f"Cron expression '{expr}' never fires", code="INVALID_CRON")


def compute_next(sched: dict, after: dt.datetime | None = None) -> dt.datetime | None:
    after = after or utcnow()
    if sched["cadence"] == "one-off":
        run_at = sched.get("run_at")
        return run_at if run_at and run_at > after else None
    expr = sched.get("cron") if sched["cadence"] == "cron" else CADENCES[sched["cadence"]]
    return next_cron(expr, after)


# ---- distribution lists -----------------------------------------------------------------------------------
async def _validate_members(members: list[dict]) -> list[dict]:
    out = []
    for m in members or []:
        typ = m.get("type")
        if typ == "user":
            if not await db.users.find_one({"_id": m.get("id"), "status": "active"}, {"_id": 1}):
                raise ValidationFailed(f"Unknown user {m.get('id')}", code="VALIDATION_ERROR")
            out.append({"type": "user", "id": m["id"]})
        elif typ == "role":
            if not await db.roles.find_one({"code": m.get("code")}, {"_id": 1}):
                raise ValidationFailed(f"Unknown role {m.get('code')}", code="VALIDATION_ERROR")
            out.append({"type": "role", "code": m["code"]})
        else:
            raise ValidationFailed("Each member must be {type: user, id} or {type: role, code}", code="VALIDATION_ERROR")
    return out


async def users_by_email(emails: list[str]) -> list[str]:
    """Resolve recipient e-mails to active user ids (the UI works with addresses)."""
    emails = [e.strip().lower() for e in emails or [] if e and e.strip()]
    if not emails:
        return []
    found = {u["email"].lower(): u["_id"] for u in await db.users.find(
        {"email": {"$in": emails}, "status": "active"}, {"email": 1}).to_list(None) if u.get("email")}
    missing = [e for e in emails if e not in found]
    if missing:
        raise ValidationFailed(f"No active user with e-mail {', '.join(missing)}", code="VALIDATION_ERROR",
                               details={"field_errors": {"recipients": f"Unknown: {', '.join(missing)}"}})
    return list(dict.fromkeys(found[e] for e in emails))


async def user_emails(ids: list[str]) -> dict[str, str]:
    return {u["_id"]: u.get("email") or u["_id"] for u in await db.users.find({"_id": {"$in": list(ids)}}, {"email": 1}).to_list(None)}


async def present_list(dl: dict) -> dict:
    ids = [m["id"] for m in dl.get("members", []) if m.get("type") == "user"]
    emails = await user_emails(ids)
    out = svc.plain(dl)
    out["member_emails"] = [emails.get(i, i) for i in ids] + [f"role:{m['code']}" for m in dl.get("members", [])
                                                              if m.get("type") == "role"]
    return out


async def create_list(body: dict, p: Principal) -> dict:
    members = list(body.get("members") or []) + [{"type": "user", "id": u} for u in await users_by_email(body.get("member_emails") or [])]
    body = {**body, "members": members}
    doc = {"_id": new_id(), "name": body["name"], "members": await _validate_members(body.get("members") or []),
           "facility_scope": body.get("facility_scope") or [], "active": True, "created_by": p.user_id,
           "created_at": utcnow(), "updated_at": utcnow(), "version": 1}
    await db.distribution_lists.insert_one(doc)
    await svc.raudit("distribution_list.create", p, None, params={"list_id": doc["_id"], "name": doc["name"]})
    return await present_list(doc)


async def update_list(list_id: str, body: dict, p: Principal) -> dict:
    cur = await db.distribution_lists.find_one({"_id": list_id})
    if not cur:
        raise NotFound("Distribution list not found", code="NOT_FOUND")
    sets: dict = {"updated_at": utcnow()}
    if body.get("name") is not None:
        sets["name"] = body["name"]
    if body.get("member_emails") is not None:
        body = {**body, "members": list(body.get("members") or [])
                + [{"type": "user", "id": u} for u in await users_by_email(body["member_emails"])]}
    if body.get("members") is not None:
        sets["members"] = await _validate_members(body["members"])
    if body.get("facility_scope") is not None:
        sets["facility_scope"] = body["facility_scope"]
    if body.get("active") is not None:
        sets["active"] = bool(body["active"])
    await db.distribution_lists.update_one({"_id": list_id}, {"$set": sets, "$inc": {"version": 1}})
    await svc.raudit("distribution_list.update", p, None, params={"list_id": list_id, "changes": list(sets)})
    return await present_list(await db.distribution_lists.find_one({"_id": list_id}))


async def list_lists() -> list[dict]:
    return [await present_list(d) for d in await db.distribution_lists.find({"active": {"$ne": False}}).sort("name", 1).to_list(None)]


async def resolve_list(list_id: str | None) -> list[str]:
    if not list_id:
        return []
    dl = await db.distribution_lists.find_one({"_id": list_id, "active": {"$ne": False}})
    if not dl:
        return []
    ids: set[str] = set()
    for m in dl.get("members", []):
        if m["type"] == "user":
            ids.add(m["id"])
        else:
            role = await db.roles.find_one({"code": m["code"]}, {"_id": 1})
            if role:
                q: dict = {"role_id": role["_id"]}
                for a in await db.user_roles.find(q, {"user_id": 1}).to_list(None):
                    ids.add(a["user_id"])
    if dl.get("facility_scope"):  # restrict to users whose employee belongs to the listed facilities
        emp_ids = await db.employees.distinct("_id", {"employment.facility_id": {"$in": dl["facility_scope"]}})
        ids &= set(await db.users.distinct("_id", {"_id": {"$in": list(ids)}, "employee_id": {"$in": emp_ids}}))
    return sorted(ids)


# ---- schedules ----------------------------------------------------------------------------------------
async def _validate(body: dict, p: Principal, current: dict | None = None) -> dict:
    merged = {**(current or {}), **{k: v for k, v in body.items() if v is not None}}
    defn = await svc.get_definition(merged["report_key"], p)
    cadence = merged.get("cadence")
    if cadence not in ALL_CADENCES:
        raise ValidationFailed(f"cadence must be one of {ALL_CADENCES}", code="VALIDATION_ERROR")
    if cadence == "cron":
        parse_cron(merged.get("cron") or "")
    run_at = merged.get("run_at")
    if isinstance(run_at, str):
        run_at = dt.datetime.fromisoformat(run_at)
    if run_at is not None and run_at.tzinfo is None:
        run_at = run_at.replace(tzinfo=dt.timezone.utc)
    if cadence == "one-off" and not run_at:
        raise ValidationFailed("run_at is required for a one-off schedule", code="VALIDATION_ERROR")
    raw_params = dict(merged.get("params") or {})
    token = raw_params.get("period") if raw_params.get("period") in ("current", "previous") else None
    params = svc.validate_params(defn, svc.resolve_dynamic_params(raw_params))
    if token:
        params["period"] = token
    elif cadence in ("period-end",) and "period" in (defn.get("params") or []):
        params["period"] = "previous"
    formats = [exports.normalise_format(f) for f in (merged.get("formats") or ["pdf"])]
    burst = merged.get("burst_by")
    if burst not in BURST:
        raise ValidationFailed("burst_by must be null or 'department'", code="VALIDATION_ERROR")
    if body.get("recipient_emails") is not None:  # e-mail list replaces the recipients (plus any explicit user ids)
        recipients = list(dict.fromkeys((body.get("recipient_user_ids") or [])
                                        + await users_by_email(body["recipient_emails"])))
    else:
        recipients = list(dict.fromkeys(merged.get("recipient_user_ids") or []))
    if recipients:
        found = set(await db.users.distinct("_id", {"_id": {"$in": recipients}, "status": "active"}))
        if set(recipients) - found:
            raise ValidationFailed(f"Unknown recipients {sorted(set(recipients) - found)}", code="VALIDATION_ERROR")
    dl = merged.get("distribution_list_id")
    if dl and not await db.distribution_lists.find_one({"_id": dl, "active": {"$ne": False}}):
        raise ValidationFailed("Distribution list not found", code="VALIDATION_ERROR")
    if not burst and not recipients and not dl:
        raise ValidationFailed("Give recipients, a distribution list or burst_by", code="VALIDATION_ERROR")
    empty = merged.get("empty_policy") or "skip"
    if empty not in ("skip", "send"):
        raise ValidationFailed("empty_policy must be skip or send", code="VALIDATION_ERROR")
    return {"report_id": defn["_id"], "report_key": defn["code"], "name": merged.get("name") or defn["name"],
            "cadence": cadence, "cron": merged.get("cron") if cadence == "cron" else CADENCES.get(cadence),
            "run_at": run_at, "params": params, "formats": formats, "burst_by": burst, "recipient_user_ids": recipients,
            "distribution_list_id": dl, "empty_policy": empty,
            "active": merged.get("active", True) if merged.get("active") is not None else True}


async def create_schedule(body: dict, p: Principal, ip: str | None) -> dict:
    data = await _validate(body, p)
    doc = {"_id": new_id(), **data, "owner": p.user_id, "run_as": p.user_id, "created_at": utcnow(),
           "updated_at": utcnow(), "version": 1, "deleted": False, "last_run_at": None, "last_status": None}
    doc["next_run"] = compute_next(doc) if doc["active"] else None
    await db.scheduled_reports.insert_one(doc)
    await svc.raudit("schedule", p, {"_id": data["report_id"], "code": data["report_key"]},
                     params={"schedule_id": doc["_id"], "cadence": doc["cadence"], "burst_by": doc["burst_by"]}, ip=ip)
    return await present_schedule(doc)


async def _owned(schedule_id: str, p: Principal) -> dict:
    s = await db.scheduled_reports.find_one({"_id": schedule_id, "deleted": {"$ne": True}})
    if not s or (s["owner"] != p.user_id and not p.has("report.manage")):
        raise NotFound("Schedule not found", code="NOT_FOUND")
    return s


async def update_schedule(schedule_id: str, body: dict, p: Principal, ip: str | None) -> dict:
    cur = await _owned(schedule_id, p)
    data = await _validate(body, p, {**cur, "params": body.get("params", cur.get("params"))})
    data["next_run"] = compute_next({**cur, **data}) if data["active"] else None
    res = await db.scheduled_reports.find_one_and_update({"_id": schedule_id, "version": cur["version"]},
                                                         {"$set": {**data, "updated_at": utcnow()}, "$inc": {"version": 1}},
                                                         return_document=ReturnDocument.AFTER)
    if not res:
        from app.core.errors import Conflict
        raise Conflict("Schedule changed concurrently; reload", code="VERSION_CONFLICT")
    await svc.raudit("schedule", p, {"_id": data["report_id"], "code": data["report_key"]},
                     params={"schedule_id": schedule_id, "update": True}, ip=ip)
    return await present_schedule(res)


async def delete_schedule(schedule_id: str, p: Principal, ip: str | None) -> None:
    cur = await _owned(schedule_id, p)
    await db.scheduled_reports.update_one({"_id": schedule_id}, {"$set": {"deleted": True, "active": False,
                                                                          "next_run": None, "updated_at": utcnow()}})
    await svc.raudit("schedule", p, {"_id": cur["report_id"], "code": cur["report_key"]},
                     params={"schedule_id": schedule_id, "deleted": True}, ip=ip)


async def present_schedule(s: dict) -> dict:
    """Schedule + display labels (report, owner, list, recipient e-mails, last-run delivery summary)."""
    out = svc.plain(s)
    defn = await db.report_definitions.find_one({"_id": s.get("report_id")}, {"name": 1})
    emails = await user_emails([*(s.get("recipient_user_ids") or []), s.get("owner")])
    dl = await db.distribution_lists.find_one({"_id": s.get("distribution_list_id")}, {"name": 1}) if s.get("distribution_list_id") else None
    last = await db.report_runs.find_one({"_id": s.get("last_run_id")}) if s.get("last_run_id") else None
    out.update(report_name=(defn or {}).get("name") or s.get("report_key"),
               owner_name=emails.get(s.get("owner"), s.get("owner")),
               distribution_list_name=(dl or {}).get("name"),
               recipient_emails=[emails.get(u, u) for u in s.get("recipient_user_ids") or []],
               last_run=None if not last else {"status": last.get("status"), "at": svc.plain(last.get("finished_at") or last.get("started_at")),
                                                **{k: (last.get("deliveries") or {}).get(k, 0) for k in ("delivered", "failed", "skipped")}})
    return out


async def list_schedules(p: Principal) -> list[dict]:
    q: dict = {"deleted": {"$ne": True}}
    if not p.has("report.manage"):
        q["owner"] = p.user_id
    return [await present_schedule(s) for s in await db.scheduled_reports.find(q).sort("created_at", -1).to_list(500)]


async def _present_run(r: dict, deliveries: list[dict]) -> dict:
    emails = await user_emails([d["recipient_user_id"] for d in deliveries])
    return {**svc.plain(r), "deliveries": [{**svc.plain(d), "recipient_email": emails.get(d["recipient_user_id"])}
                                           for d in deliveries]}


async def schedule_runs(schedule_id: str, p: Principal) -> list[dict]:
    await _owned(schedule_id, p)
    runs = await db.report_runs.find({"schedule_id": schedule_id}).sort("started_at", -1).to_list(100)
    deliveries: dict[str, list] = {}
    for d in await db.report_deliveries.find({"run_id": {"$in": [r["_id"] for r in runs]},
                                              "status": {"$ne": "retried"}}).to_list(None):
        deliveries.setdefault(d["run_id"], []).append(d)
    return [await _present_run(r, deliveries.get(r["_id"], [])) for r in runs]


# ---- firing -------------------------------------------------------------------------------------------
async def _recipients(sched: dict, owner_p: Principal, defn: dict, params: dict) -> list[tuple[str, dict, str | None]]:
    """[(user_id, extra params, burst department)]"""
    if sched.get("burst_by") == "department":
        ds = sem.get_dataset(defn["dataset"])
        perm = sem.ensure_use(ds, owner_p)
        out = []
        for dept in await catalog.scoped_departments(owner_p, perm, params):
            if not dept.get("head_employee_id"):
                continue
            u = await db.users.find_one({"employee_id": dept["head_employee_id"], "status": "active"}, {"_id": 1})
            if u:
                out.append((u["_id"], {"department_id": dept["_id"]}, dept["_id"]))
        return out
    ids = list(dict.fromkeys((sched.get("recipient_user_ids") or []) + await resolve_list(sched.get("distribution_list_id"))))
    return [(u, {}, None) for u in ids]


async def fire(sched: dict, *, triggered_by: str | None = None) -> dict:
    defn = await db.report_definitions.find_one({"_id": sched["report_id"], "active": {"$ne": False}})
    owner = await db.users.find_one({"_id": sched["run_as"]})
    owner_p = await load_principal(owner) if owner and owner.get("status") == "active" else None
    run_p = owner_p or svc.system_principal()
    run = await svc.start_run(defn or {"_id": sched["report_id"], "code": sched["report_key"], "dataset": None},
                              svc.resolve_dynamic_params(sched.get("params") or {}), run_p,
                              schedule_id=sched["_id"], requested_by=sched["owner"])
    error = None
    if not defn:
        error = "Report definition no longer exists"
    elif not owner_p:
        error = "Schedule owner is not active"
    elif not (owner_p.has("report.schedule") and owner_p.has("report.view")
              and sem.can_use(sem.get_dataset(defn["dataset"]), owner_p)):
        error = "Schedule owner no longer holds the rights to run this report"
    deliveries: list[dict] = []
    if not error:
        params = svc.resolve_dynamic_params(sched.get("params") or {})
        ds = sem.get_dataset(defn["dataset"])
        for uid, extra, dept in await _recipients(sched, owner_p, defn, params):
            deliveries.append(await _deliver(sched, defn, ds, run, uid, {**params, **extra}, dept))
    failed = [d for d in deliveries if d["status"] == "failed"]
    ok = [d for d in deliveries if d["status"] == "delivered"]
    status = "failed" if error or (failed and not ok) else "partial" if failed else "succeeded"
    await svc.finish_run(run, status=status, row_count=sum(d.get("row_count") or 0 for d in deliveries), error=error,
                         extra={"deliveries": {"delivered": len(ok), "failed": len(failed),
                                               "skipped": len(deliveries) - len(ok) - len(failed)}})
    sets = {"last_run_at": utcnow(), "last_status": status, "last_run_id": run["_id"]}
    if sched["cadence"] == "one-off":
        sets.update(active=False, next_run=None)
    await db.scheduled_reports.update_one({"_id": sched["_id"]}, {"$set": sets})
    if ok:
        await publish("report.ready", {"run_id": run["_id"], "schedule_id": sched["_id"], "report_code": sched["report_key"],
                                       "recipients": [d["recipient_user_id"] for d in ok]})
    if error or failed:
        await publish("report.delivery_failed", {"run_id": run["_id"], "schedule_id": sched["_id"],
                                                 "report_code": sched["report_key"], "error": error,
                                                 "failed": [d["recipient_user_id"] for d in failed]})
        await notify("report.delivery_failed", user_ids=[sched["owner"]], channels=("in_app", "email"),
                     title=f"Scheduled report delivery failed: {sched['name']}",
                     body=error or f"{len(failed)} recipient(s) could not be delivered", data={"run_id": run["_id"]},
                     dedupe_key=f"report-fail-{run['_id']}")
    if defn and owner_p:
        await svc.raudit("distribute", owner_p, defn, params=sched.get("params"), scope=run["scope"],
                         extra={"run_id": run["_id"], "schedule_id": sched["_id"], "delivered": len(ok),
                                "failed": len(failed), "triggered_by": triggered_by or "scheduler"})
    return {**svc.plain(await db.report_runs.find_one({"_id": run["_id"]})),
            "deliveries": [svc.plain(d) for d in deliveries]}


async def _deliver(sched: dict, defn: dict, ds: sem.Dataset, run: dict, uid: str, params: dict, dept: str | None) -> dict:
    rec = {"_id": new_id(), "schedule_id": sched["_id"], "run_id": run["_id"], "recipient_user_id": uid,
           "department_id": dept, "status": "pending", "output_ids": [], "error": None, "row_count": 0,
           "attempts": 1, "created_at": utcnow()}
    try:
        user = await db.users.find_one({"_id": uid})
        if not user or user.get("status") != "active":
            raise _Skip("recipient_inactive")
        rp = await load_principal(user)
        perm = sem.source_perm(ds, rp)
        if not rp.has("report.view") or not perm:
            raise _Skip("no_entitlement")
        if dept and not rp.can_access(perm, department_id=dept):
            raise _Skip("no_entitlement")
        result = await svc.run_definition(defn, params, rp)
        rec["row_count"] = result["row_count"]
        if not result["rows"] and sched.get("empty_policy", "skip") == "skip":
            raise _Skip("empty")
        sub_run = {**run, "params": svc.plain(params), "scope": svc.scope_snapshot(rp, perm)}
        links = []
        for fmt in sched.get("formats") or ["pdf"]:
            out = await svc.save_output(defn, sub_run, result, fmt, rp, recipient_user_id=uid, schedule_id=sched["_id"])
            rec["output_ids"].append(out["_id"])
            links.append({"output_id": out["_id"], "format": out["format"], "url": files.signed_url(out["file_id"])})
        await notify("report.ready", user_ids=[uid], channels=("in_app", "email"), title=f"Report ready: {sched['name']}",
                     body="Your scheduled report is ready. Links expire; open My Reports for a fresh link.",
                     link=links[0]["url"] if links else None, data={"run_id": run["_id"], "outputs": links},
                     dedupe_key=f"report-ready-{run['_id']}-{uid}")
        rec["status"] = "delivered"
    except _Skip as s:
        rec["status"], rec["error"] = "skipped", s.reason
    except Exception as exc:
        log.exception("report delivery failed for %s", uid)
        rec["status"], rec["error"] = "failed", str(exc)[:300]
    rec["finished_at"] = utcnow()
    await db.report_deliveries.insert_one(rec)
    return rec


class _Skip(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


async def run_now(schedule_id: str, p: Principal) -> dict:
    s = await _owned(schedule_id, p)
    if not s.get("active") and s["cadence"] != "one-off":
        raise Forbidden("Schedule is inactive", code="SCHEDULE_INACTIVE")
    return await fire(s, triggered_by=p.user_id)


async def retry_run(schedule_id: str, run_id: str, p: Principal) -> dict:
    """Re-deliver only the FAILED recipients of a run (each still under the recipient's own current scope)."""
    from app.core.errors import BusinessRuleError
    s = await _owned(schedule_id, p)
    run = await db.report_runs.find_one({"_id": run_id, "schedule_id": schedule_id})
    if not run:
        raise NotFound("Run not found", code="NOT_FOUND")
    failed = await db.report_deliveries.find({"run_id": run_id, "status": "failed"}).to_list(None)
    if not failed:
        raise BusinessRuleError("This run has no failed deliveries to retry", code="NOTHING_TO_RETRY")
    defn = await db.report_definitions.find_one({"_id": s["report_id"], "active": {"$ne": False}})
    owner = await db.users.find_one({"_id": s["run_as"]})
    owner_p = await load_principal(owner) if owner and owner.get("status") == "active" else None
    if not defn or not owner_p or not (owner_p.has("report.schedule") and owner_p.has("report.view")
                                       and sem.can_use(sem.get_dataset(defn["dataset"]), owner_p)):
        raise BusinessRuleError("The schedule owner no longer holds the rights to run this report", code="SCHEDULE_OWNER_INVALID")
    ds = sem.get_dataset(defn["dataset"])
    params = svc.resolve_dynamic_params(run.get("params") or s.get("params") or {})
    for d in failed:
        extra = {"department_id": d["department_id"]} if d.get("department_id") else {}
        new = await _deliver(s, defn, ds, run, d["recipient_user_id"], {**params, **extra}, d.get("department_id"))
        await db.report_deliveries.update_one({"_id": new["_id"]}, {"$set": {"attempts": (d.get("attempts") or 1) + 1,
                                                                            "retry_of": d["_id"]}})
        await db.report_deliveries.update_one({"_id": d["_id"]}, {"$set": {"status": "retried", "retried_delivery_id": new["_id"],
                                                                          "retried_at": utcnow(), "retried_by": p.user_id}})
    current = await db.report_deliveries.find({"run_id": run_id, "status": {"$ne": "retried"}}).to_list(None)
    ok = sum(1 for d in current if d["status"] == "delivered")
    bad = sum(1 for d in current if d["status"] == "failed")
    status = "failed" if bad and not ok else "partial" if bad else "succeeded"
    await db.report_runs.update_one({"_id": run_id}, {"$set": {
        "status": status, "deliveries": {"delivered": ok, "failed": bad, "skipped": len(current) - ok - bad}}})
    if s.get("last_run_id") == run_id:
        await db.scheduled_reports.update_one({"_id": schedule_id}, {"$set": {"last_status": status}})
    await svc.raudit("distribute", p, defn, params=s.get("params"), scope=run.get("scope"),
                     extra={"run_id": run_id, "schedule_id": schedule_id, "retry": True, "delivered": ok, "failed": bad})
    return await _present_run(await db.report_runs.find_one({"_id": run_id}), current)


async def run_due() -> int:
    """Scheduler job: claim each due schedule (advancing next_run atomically) and fire it."""
    n = 0
    now = utcnow()
    for s in await db.scheduled_reports.find({"active": True, "deleted": {"$ne": True}, "next_run": {"$lte": now}}).to_list(200):
        nxt = compute_next(s, now)
        claimed = await db.scheduled_reports.find_one_and_update(
            {"_id": s["_id"], "next_run": s["next_run"]}, {"$set": {"next_run": nxt}})
        if not claimed:
            continue  # another worker took it
        try:
            await fire(s)
        except Exception:
            log.exception("scheduled report %s failed", s["_id"])
        n += 1
    return n
