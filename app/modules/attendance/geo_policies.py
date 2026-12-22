"""Geo Policies: versioned location rules for punching (office / work from home / hybrid / anywhere / field).

A policy holds immutable published versions plus at most one draft. Employees are assigned automatically from
`employment.work_preference` (office -> office, remote -> anywhere else work_from_home, hybrid -> hybrid), with an
optional explicit override in `employee_geo_policy`. When no policy applies, punching follows the legacy
work-mode pipeline unchanged.

Also here: the mobile location ping (`POST /attendance/location-ping`) that drives the automatic punch-out when an
employee stays outside the permitted area. Pings are stored only while the employee is punched in and are purged
with the same coordinate retention as punches.
"""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import get_or_404, stamp_new
from app.core.database import db, register_indexes
from app.core.deps import client_ip, require
from app.core.errors import BusinessRuleError, Forbidden
from app.core.ratelimit import check as rate_check
from app.core.rbac import Principal
from app.core.utils import new_id, org_tz, parse_date, today_local, utcnow
from app.modules.attendance.geo import inside_fence
from app.shared.audit import audit
from app.shared.notifications import notify

register_indexes("geo_policies", [IndexModel([("mode", ASCENDING), ("status", ASCENDING)])])
register_indexes("employee_geo_policy", [IndexModel([("employee_id", ASCENDING)], unique=True),
                                         IndexModel([("policy_id", ASCENDING)])])
register_indexes("attendance_location_pings", [IndexModel([("employee_id", ASCENDING), ("timestamp", ASCENDING)]),
                                               IndexModel([("timestamp", ASCENDING)])])

router = APIRouter(prefix="/attendance", tags=["Attendance & Geo-fencing"])

MODES = ("office", "work_from_home", "hybrid", "anywhere", "field")
MODE_LABEL = {"office": "Office", "work_from_home": "Work From Home", "hybrid": "Hybrid", "anywhere": "Anywhere",
              "field": "Field"}
# employment.work_preference -> candidate policy modes, in order of preference
PREFERENCE_MODES = {"office": ("office",), "remote": ("anywhere", "work_from_home"), "hybrid": ("hybrid",)}
EMPLOYED = ["probation", "confirmed", "on_notice", "suspended"]
MANAGE = ("geofence.manage", "workmode.assign")


# ---- schemas ------------------------------------------------------------------------------------------
class AutoPunchOut(BaseModel):
    enabled: bool = False
    outside_minutes: int = Field(30, ge=5, le=240)


class HybridDays(BaseModel):
    office_days: list[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4], description="0=Mon .. 6=Sun")


class GeoConfig(BaseModel):
    location_ids: list[str] = Field(default_factory=list, description="Enabled geo-fence ids")
    punch_in_rule: Literal["inside_only", "anywhere"] = "inside_only"
    punch_out_rule: Literal["inside_only", "anywhere"] = "anywhere"
    device: Literal["mobile", "web", "both"] = "both"
    gps_accuracy_m: int = Field(100, ge=5, le=2000)
    auto_punch_out: AutoPunchOut = Field(default_factory=AutoPunchOut)
    hybrid: HybridDays | None = None
    home_radius_m: int = Field(150, ge=20, le=5000)
    allow_outside_with_flag: bool = False


class PolicyIn(BaseModel):
    name: str = Field(..., min_length=3, max_length=120)
    description: str | None = Field(None, max_length=1000)
    mode: Literal["office", "work_from_home", "hybrid", "anywhere", "field"]
    effective_from: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    config: GeoConfig = Field(default_factory=GeoConfig)


class DraftIn(BaseModel):
    name: str | None = Field(None, min_length=3, max_length=120)
    description: str | None = Field(None, max_length=1000)
    mode: str | None = None
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    config: GeoConfig | None = None
    status: Literal["active", "inactive"] | None = None


class PublishIn(BaseModel):
    effective_from: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")


class OverrideIn(BaseModel):
    employee_ids: list[str] = Field(..., min_length=1, max_length=1000)
    policy_id: str | None = Field(None, description="null clears the override (back to the automatic policy)")


class PingIn(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    accuracy_m: float | None = Field(None, ge=0)
    timestamp: dt.datetime | None = None


# ---- resolution ---------------------------------------------------------------------------------------
def published_version(pol: dict, date: str) -> dict | None:
    """Latest published version with effective_from <= date."""
    vs = [v for v in pol.get("versions") or [] if v.get("status") == "published" and v.get("effective_from", "") <= date]
    return max(vs, key=lambda v: (v["effective_from"], v["version"])) if vs else None


def _config_of(pol: dict, v: dict) -> dict:
    return {**(v.get("config") or {}), "version": v["version"], "mode": pol["mode"]}


def _resolve(pref: str | None, override_pid: str | None, by_id: dict[str, dict], by_mode: dict[str, list[dict]],
             date: str) -> tuple[dict | None, dict | None, str | None]:
    """(policy, version, via) for one employee from preloaded policies (active, not deleted)."""
    if override_pid and override_pid in by_id:
        pol = by_id[override_pid]
        v = published_version(pol, date)
        if v:
            return pol, v, "override"
    for mode in PREFERENCE_MODES.get((pref or "").lower(), ()):
        for pol in by_mode.get(mode, []):
            v = published_version(pol, date)
            if v:
                return pol, v, "auto"
    return None, None, None


async def _live_policies() -> tuple[dict[str, dict], dict[str, list[dict]]]:
    pols = await db.geo_policies.find({"deleted": {"$ne": True}, "status": "active"}).sort("created_at", 1).to_list(None)
    by_mode: dict[str, list[dict]] = {}
    for p in pols:
        by_mode.setdefault(p["mode"], []).append(p)
    return {p["_id"]: p for p in pols}, by_mode


async def policy_for(employee: dict, date: str) -> tuple[dict | None, dict | None]:
    """(policy_doc, published_config) in force for the employee on `date`, or (None, None).
    published_config carries `version` and `mode` besides the configured keys."""
    by_id, by_mode = await _live_policies()
    if not by_id:
        return None, None
    ov = await db.employee_geo_policy.find_one({"employee_id": employee["_id"]})
    pol, v, _ = _resolve((employee.get("employment") or {}).get("work_preference"), (ov or {}).get("policy_id"),
                         by_id, by_mode, date)
    return (pol, _config_of(pol, v)) if pol else (None, None)


async def assignment_map(date: str, employee_ids: list[str] | None = None) -> dict[str, tuple[str, str]]:
    """employee_id -> (policy_id, via) for every employed employee (or the given ids) on `date`."""
    by_id, by_mode = await _live_policies()
    if not by_id:
        return {}
    filt: dict = {"lifecycle_state": {"$in": EMPLOYED}}
    if employee_ids is not None:
        filt["_id"] = {"$in": employee_ids}
    emps = await db.employees.find(filt, {"_id": 1, "employment.work_preference": 1}).to_list(None)
    ovs = {o["employee_id"]: o["policy_id"] for o in await db.employee_geo_policy.find(
        {"employee_id": {"$in": [e["_id"] for e in emps]}}).to_list(None)}
    res: dict[str, tuple[str, str]] = {}
    for e in emps:
        pol, _, via = _resolve((e.get("employment") or {}).get("work_preference"), ovs.get(e["_id"]), by_id, by_mode, date)
        if pol:
            res[e["_id"]] = (pol["_id"], via or "auto")
    return res


async def active_override(employee_id: str, work_date: str) -> dict | None:
    """Approved geo request for the day (Geo Approvals module), if that module is installed."""
    try:
        from app.modules.attendance.geo_requests import active_override as _ao
    except ImportError:
        return None
    try:
        return await _ao(employee_id, work_date)
    except Exception:  # noqa: BLE001 - an approvals failure must never block punching
        return None


async def _home_fences(employee_id: str, date: str) -> list[dict]:
    from app.modules.attendance.service import work_mode_for
    wm = await work_mode_for(employee_id, date)
    q: dict = {"active": True, "type": "home", "effective_from": {"$lte": date}}
    if wm.get("home_fence_id"):
        q = {"active": True, "_id": wm["home_fence_id"]}
    else:
        q["employee_id"] = employee_id
    return await db.geo_fences.find(q).to_list(None)


async def evaluate_location(employee: dict, config: dict, work_date: str, lat: float | None, lng: float | None,
                            override: dict | None = None) -> dict:
    """Which fences apply today and whether (lat, lng) is inside one of them.
    -> {schedule, fences, inside (bool|None), fence_id, distance_m}"""
    mode = config.get("mode")
    schedule: str | None = None
    if override and override.get("kind") == "wfh":
        at_home, schedule = True, "home"
    elif mode == "work_from_home":
        at_home, schedule = True, None
    elif mode == "hybrid":
        office_days = (config.get("hybrid") or {}).get("office_days", [0, 1, 2, 3, 4])
        at_home = parse_date(work_date).weekday() not in office_days
        schedule = "home" if at_home else "office"
    else:
        at_home = False
    fences: list[dict] = []
    if at_home:
        radius = float(config.get("home_radius_m") or 150)
        for f in await _home_fences(employee["_id"], work_date):
            if f.get("shape_type") == "circle" and f.get("center"):
                fences.append({**f, "radius_m": radius})
            else:
                fences.append(f)
    elif config.get("location_ids"):
        fences = await db.geo_fences.find({"_id": {"$in": config["location_ids"]}, "active": True}).to_list(None)
    if override and override.get("kind") == "location_change" and override.get("center") and override.get("radius_m"):
        fences.append({"_id": "geo_request", "name": "Approved location", "shape_type": "circle",
                       "center": override["center"], "radius_m": override["radius_m"]})
    inside, fence_id, distance = None, None, None
    if fences and lat is not None and lng is not None:
        inside = False
        for f in fences:
            ok, dist = inside_fence(f, lat, lng)
            if ok:
                inside, fence_id, distance = True, f["_id"], dist
                break
            if dist is not None and (distance is None or dist < distance):
                distance = dist
    return {"schedule": schedule, "fences": fences, "inside": inside, "fence_id": fence_id, "distance_m": distance}


# ---- views ----------------------------------------------------------------------------------------------
def _version_label(pol: dict) -> str:
    parts = []
    if pol.get("current_version"):
        parts.append(f"v{pol['current_version']} (published)")
    if pol.get("draft_version"):
        parts.append(f"draft v{pol['draft_version']}")
    return " · ".join(parts) or "—"


def _version(pol: dict, n: int | None) -> dict | None:
    return next((v for v in pol.get("versions") or [] if v["version"] == n), None) if n else None


async def _fence_briefs(ids: list[str]) -> dict[str, dict]:
    if not ids:
        return {}
    return {f["_id"]: {"id": f["_id"], "name": f["name"], "radius_m": f.get("radius_m"), "type": f.get("type"),
                       "shape_type": f.get("shape_type"), "center": f.get("center"), "active": f.get("active", True)}
            for f in await db.geo_fences.find({"_id": {"$in": ids}}).to_list(None)}


def _summary(pol: dict, counts: dict[str, int], fences: dict[str, dict]) -> dict:
    cur = _version(pol, pol.get("current_version"))
    shown = cur or _version(pol, pol.get("draft_version")) or {}
    loc_ids = (shown.get("config") or {}).get("location_ids") or []
    return {"id": pol["_id"], "name": pol["name"], "description": pol.get("description"), "mode": pol["mode"],
            "mode_label": MODE_LABEL[pol["mode"]], "status": pol.get("status", "active"),
            "current_version": pol.get("current_version"), "draft_version": pol.get("draft_version"),
            "version_label": _version_label(pol), "effective_from": shown.get("effective_from"),
            "employee_count": counts.get(pol["_id"], 0),
            "locations": [{"id": i, "name": fences[i]["name"], "radius_m": fences[i].get("radius_m")} for i in loc_ids if i in fences],
            "created_at": pol.get("created_at"), "updated_at": pol.get("updated_at")}


def _version_out(v: dict) -> dict:
    return {k: v.get(k) for k in ("version", "status", "effective_from", "config", "published_at", "published_by",
                                  "created_at", "created_by", "updated_at")}


async def _detail(pol: dict) -> dict:
    counts = _count(await assignment_map(today_local().isoformat()))
    all_ids = sorted({i for v in pol.get("versions") or [] for i in (v.get("config") or {}).get("location_ids") or []})
    fences = await _fence_briefs(all_ids)
    cur, draft = _version(pol, pol.get("current_version")), _version(pol, pol.get("draft_version"))
    return {**_summary(pol, counts, fences),
            "current": _version_out(cur) if cur else None, "draft": _version_out(draft) if draft else None,
            "versions": [_version_out(v) for v in sorted(pol.get("versions") or [], key=lambda v: -v["version"])],
            "fences": list(fences.values())}


def _count(amap: dict[str, tuple[str, str]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for pid, _ in amap.values():
        counts[pid] = counts.get(pid, 0) + 1
    return counts


async def _validate_config(mode: str, cfg: GeoConfig, *, publishing: bool) -> dict:
    data = cfg.model_dump()
    data["location_ids"] = list(dict.fromkeys(data["location_ids"]))
    if data["location_ids"]:
        found = await db.geo_fences.count_documents({"_id": {"$in": data["location_ids"]}, "type": {"$in": ["facility", "zone"]}})
        if found != len(data["location_ids"]):
            raise BusinessRuleError("One or more locations were not found", code="VALIDATION_ERROR")
    if mode == "hybrid":
        days = sorted(set((data.get("hybrid") or {}).get("office_days") or []))
        if any(d < 0 or d > 6 for d in days):
            raise BusinessRuleError("Office days must be 0 (Mon) to 6 (Sun)", code="VALIDATION_ERROR")
        data["hybrid"] = {"office_days": days}
    else:
        data["hybrid"] = None
    if mode == "anywhere":
        data["punch_in_rule"] = data["punch_out_rule"] = "anywhere"
    if publishing:
        if mode in ("office", "field") and not data["location_ids"]:
            raise BusinessRuleError("Enable at least one location before publishing", code="VALIDATION_ERROR")
        if mode == "hybrid" and (not data["location_ids"] or not data["hybrid"]["office_days"]):
            raise BusinessRuleError("Hybrid needs office locations and at least one office day", code="VALIDATION_ERROR")
    return data


# ---- endpoints ------------------------------------------------------------------------------------------
@router.get("/geo-policies", summary="Geo policies with current / draft version, employee count and locations")
async def list_geo_policies(mode: str | None = None, _p: Principal = Depends(require(*MANAGE, "attendance.view", any_of=True))):
    filt: dict = {"deleted": {"$ne": True}}
    if mode:
        filt["mode"] = mode
    pols = await db.geo_policies.find(filt).sort("created_at", 1).to_list(None)
    counts = _count(await assignment_map(today_local().isoformat()))
    ids = sorted({i for p in pols for v in p.get("versions") or [] for i in (v.get("config") or {}).get("location_ids") or []})
    fences = await _fence_briefs(ids)
    return [_summary(p, counts, fences) for p in pols]


@router.get("/geo-policies/{policy_id}", summary="One geo policy with all versions (published versions are immutable)")
async def get_geo_policy(policy_id: str, _p: Principal = Depends(require(*MANAGE, "attendance.view", any_of=True))):
    return await _detail(await get_or_404(db.geo_policies, policy_id, "Geo policy", {"deleted": {"$ne": True}}))


@router.post("/geo-policies", status_code=201, summary="Create a geo policy (starts as draft v1)")
async def create_geo_policy(body: PolicyIn, request: Request, p: Principal = Depends(require(*MANAGE, any_of=True))):
    cfg = await _validate_config(body.mode, body.config, publishing=False)
    now = utcnow()
    doc = stamp_new({"_id": new_id(), "name": body.name.strip(), "description": body.description, "mode": body.mode,
                     "status": "active", "deleted": False, "current_version": None, "draft_version": 1,
                     "versions": [{"version": 1, "status": "draft", "effective_from": body.effective_from, "config": cfg,
                                   "published_at": None, "published_by": None, "created_at": now, "created_by": p.user_id,
                                   "updated_at": now}]}, p.user_id)
    await db.geo_policies.insert_one(doc)
    await audit("geo_policy.create", "geo_policy", doc["_id"], actor_id=p.user_id,
                after={"name": doc["name"], "mode": body.mode, "config": cfg}, ip=client_ip(request))
    return await _detail(doc)


@router.put("/geo-policies/{policy_id}/draft", summary="Save the draft (creates draft vN+1 from the published version if none)")
async def save_draft(policy_id: str, body: DraftIn, request: Request, p: Principal = Depends(require(*MANAGE, any_of=True))):
    pol = await get_or_404(db.geo_policies, policy_id, "Geo policy", {"deleted": {"$ne": True}})
    if body.mode and body.mode != pol["mode"]:
        raise BusinessRuleError("The mode of an existing policy cannot be changed", code="MODE_LOCKED")
    sets: dict = {}
    if body.name is not None:
        sets["name"] = body.name.strip()
    if body.description is not None:
        sets["description"] = body.description
    if body.status is not None:
        sets["status"] = body.status
    versions = list(pol.get("versions") or [])
    if body.config is not None or body.effective_from is not None:
        now = utcnow()
        draft = _version(pol, pol.get("draft_version"))
        if not draft:
            base = _version(pol, pol.get("current_version")) or {}
            n = max((v["version"] for v in versions), default=0) + 1
            draft = {"version": n, "status": "draft", "effective_from": base.get("effective_from") or today_local().isoformat(),
                     "config": dict(base.get("config") or {}), "published_at": None, "published_by": None,
                     "created_at": now, "created_by": p.user_id}
            versions.append(draft)
            sets["draft_version"] = n
        if body.config is not None:
            draft["config"] = await _validate_config(pol["mode"], body.config, publishing=False)
        if body.effective_from is not None:
            draft["effective_from"] = body.effective_from
        draft["updated_at"] = now
        sets["versions"] = versions
    if not sets:
        return await _detail(pol)
    sets.update(updated_at=utcnow(), updated_by=p.user_id)
    await db.geo_policies.update_one({"_id": policy_id}, {"$set": sets, "$inc": {"version": 1}})
    await audit("geo_policy.draft", "geo_policy", policy_id, actor_id=p.user_id,
                after={k: v for k, v in sets.items() if k != "versions"} | {"draft_version": sets.get("draft_version", pol.get("draft_version"))},
                ip=client_ip(request))
    return await _detail(await db.geo_policies.find_one({"_id": policy_id}))


@router.post("/geo-policies/{policy_id}/publish", summary="Publish the draft; the published version is immutable")
async def publish_policy(policy_id: str, request: Request, body: PublishIn | None = None,
                         p: Principal = Depends(require(*MANAGE, any_of=True))):
    pol = await get_or_404(db.geo_policies, policy_id, "Geo policy", {"deleted": {"$ne": True}})
    draft = _version(pol, pol.get("draft_version"))
    if not draft:
        raise BusinessRuleError("There is no draft to publish", code="NO_DRAFT")
    cfg = await _validate_config(pol["mode"], GeoConfig(**(draft.get("config") or {})), publishing=True)
    versions = list(pol["versions"])
    for v in versions:
        if v["version"] == draft["version"]:
            v.update(status="published", config=cfg, published_at=utcnow(), published_by=p.user_id,
                     effective_from=(body.effective_from if body and body.effective_from else v["effective_from"]))
    res = await db.geo_policies.update_one({"_id": policy_id, "draft_version": draft["version"]},
                                           {"$set": {"versions": versions, "current_version": draft["version"], "draft_version": None,
                                                     "updated_at": utcnow(), "updated_by": p.user_id}, "$inc": {"version": 1}})
    if not res.modified_count:
        raise BusinessRuleError("The policy changed concurrently; reload", code="CONFLICT", status_code=409)
    await audit("geo_policy.publish", "geo_policy", policy_id, actor_id=p.user_id,
                after={"version": draft["version"], "config": cfg}, ip=client_ip(request))
    return await _detail(await db.geo_policies.find_one({"_id": policy_id}))


@router.delete("/geo-policies/{policy_id}", summary="Delete (soft). Its employees fall back to their automatic policy.")
async def delete_policy(policy_id: str, request: Request, p: Principal = Depends(require(*MANAGE, any_of=True))):
    await get_or_404(db.geo_policies, policy_id, "Geo policy", {"deleted": {"$ne": True}})
    await db.geo_policies.update_one({"_id": policy_id}, {"$set": {"deleted": True, "status": "inactive", "deleted_at": utcnow(),
                                                                   "deleted_by": p.user_id}})
    removed = (await db.employee_geo_policy.delete_many({"policy_id": policy_id})).deleted_count
    await audit("geo_policy.delete", "geo_policy", policy_id, actor_id=p.user_id, after={"overrides_removed": removed},
                ip=client_ip(request))
    return {"ok": True}


@router.get("/geo-policies/{policy_id}/employees", summary="Employees on this policy today (automatic or override)")
async def policy_employees(policy_id: str, _p: Principal = Depends(require(*MANAGE, "attendance.view", any_of=True))):
    await get_or_404(db.geo_policies, policy_id, "Geo policy", {"deleted": {"$ne": True}})
    amap = await assignment_map(today_local().isoformat())
    ids = [e for e, (pid, _) in amap.items() if pid == policy_id]
    from app.modules.attendance.views import briefs
    names = await briefs(ids)
    return [{"employee": names.get(i), "via": amap[i][1]} for i in ids]


@router.put("/geo-policies/overrides", summary="Pin employees to a policy (or clear the pin with policy_id=null)")
async def set_overrides(body: OverrideIn, request: Request, p: Principal = Depends(require(*MANAGE, any_of=True))):
    if body.policy_id:
        await get_or_404(db.geo_policies, body.policy_id, "Geo policy", {"deleted": {"$ne": True}})
    n = 0
    for eid in dict.fromkeys(body.employee_ids):
        if not await db.employees.find_one({"_id": eid}, {"_id": 1}):
            raise BusinessRuleError(f"Employee {eid} not found", code="VALIDATION_ERROR")
        if body.policy_id:
            await db.employee_geo_policy.update_one({"employee_id": eid}, {"$set": {"policy_id": body.policy_id, "updated_at": utcnow(),
                                                                                     "updated_by": p.user_id},
                                                                            "$setOnInsert": {"_id": new_id()}}, upsert=True)
        else:
            await db.employee_geo_policy.delete_one({"employee_id": eid})
        n += 1
    await audit("geo_policy.override", "geo_policy", body.policy_id, actor_id=p.user_id, after=body.model_dump(), ip=client_ip(request))
    return {"updated": n}


# ---- location ping -> automatic punch-out ----------------------------------------------------------------
async def _open_in(emp_id: str) -> dict | None:
    """The in-punch of the employee's open session (last counted punch is an 'in'), if any."""
    since = utcnow() - dt.timedelta(hours=36)
    last = await db.attendance_events.find_one({"employee_id": emp_id, "timestamp": {"$gte": since},
                                                "validation": {"$in": ["accepted", "flagged"]}, "review_status": {"$ne": "rejected"}},
                                               sort=[("timestamp", -1)])
    return last if last and last["direction"] == "in" else None


@router.post("/location-ping", summary="Mobile location while punched in; auto punch-out after staying outside too long")
async def location_ping(body: PingIn, request: Request, p: Principal = Depends(require("attendance.punch.self"))):
    rate_check(f"ping:{p.user_id}", 30, 60)
    if not p.employee_id:
        raise Forbidden("Only employees can send location", code="FORBIDDEN")
    emp = await get_or_404(db.employees, p.employee_id, "Employee")
    now = utcnow()
    ts = body.timestamp or now
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=dt.timezone.utc)
    ts = ts.astimezone(dt.timezone.utc)
    if ts > now + dt.timedelta(minutes=5):
        raise BusinessRuleError("Location time is in the future", code="CLOCK_SKEW")
    open_in = await _open_in(emp["_id"])
    if not open_in or ts < open_in["timestamp"]:
        return {"tracking": False, "punched_in": False}
    work_date = open_in["work_date"]
    pol, cfg = await policy_for(emp, work_date)
    if not pol:
        return {"tracking": False, "punched_in": True}
    loc = await evaluate_location(emp, cfg, work_date, body.lat, body.lng, await active_override(emp["_id"], work_date))
    inside = loc["inside"]
    if inside is not None and body.accuracy_m is not None and body.accuracy_m > float(cfg.get("gps_accuracy_m") or 100):
        inside = None  # too inaccurate to judge; stored for the record only
    await db.attendance_location_pings.insert_one({
        "_id": new_id(), "employee_id": emp["_id"], "work_date": work_date, "timestamp": ts,
        "location": {"type": "Point", "coordinates": [body.lng, body.lat]}, "accuracy_m": body.accuracy_m,
        "inside": inside, "distance_m": loc["distance_m"], "fence_id": loc["fence_id"], "geo_policy_id": pol["_id"],
        "in_event_id": open_in["_id"], "created_at": now})
    outside_since = await _outside_since(emp["_id"], open_in, ts)
    auto = cfg.get("auto_punch_out") or {}
    res = {"tracking": True, "punched_in": True, "inside": inside, "outside_since": outside_since}
    if outside_since and auto.get("enabled") and ts - outside_since >= dt.timedelta(minutes=int(auto.get("outside_minutes") or 30)):
        from app.modules.attendance.service import auto_punch_out
        ev = await auto_punch_out(emp, work_date, outside_since, "outside_area", geo_policy_id=pol["_id"],
                                  geo_policy_version=cfg.get("version"), inside=False, distance_m=loc["distance_m"],
                                  ip=client_ip(request))
        names = ", ".join(f.get("name") or "the permitted area" for f in loc["fences"] if f.get("_id") != "geo_request") or "the permitted area"
        await notify("attendance.auto_punch_out", employee_ids=[emp["_id"]], channels=("in_app", "email"),
                     title="You are outside the permitted area",
                     body=f"You were punched out automatically at {outside_since.astimezone(org_tz()):%H:%M} after leaving "
                          f"{names}. You can punch in again from inside the permitted area.",
                     data={"work_date": work_date, "event_id": ev["_id"]}, dedupe_key=f"auto-out-{ev['_id']}")
        res.update(tracking=False, punched_in=False, auto_punched_out=True, out_at=outside_since)
    return res


async def _outside_since(emp_id: str, open_in: dict, upto: dt.datetime) -> dt.datetime | None:
    """Start of the current continuous outside streak within the open session (None when inside / unknown)."""
    pings = await db.attendance_location_pings.find({"employee_id": emp_id, "in_event_id": open_in["_id"],
                                                     "timestamp": {"$lte": upto}}).sort("timestamp", 1).to_list(None)
    start: dt.datetime | None = None
    for pg in pings:
        if pg.get("inside") is True:
            start = None
        elif pg.get("inside") is False and start is None:
            start = pg["timestamp"]
    if start and start < open_in["timestamp"]:
        start = open_in["timestamp"]
    return start


def outside_minutes_in(pings: list[dict], start: dt.datetime, end: dt.datetime) -> int:
    """Minutes spent outside between start and end judged from location pings (sorted by time)."""
    total = 0.0
    since: dt.datetime | None = None
    for pg in pings:
        t = pg["timestamp"]
        if t < start or t > end:
            continue
        if pg.get("inside") is False and since is None:
            since = t
        elif pg.get("inside") is True and since is not None:
            total += (t - since).total_seconds()
            since = None
    if since is not None:
        total += max(0.0, (end - since).total_seconds())
    return int(total // 60)


def local_day_end(date: str) -> dt.datetime:
    """23:59 local on `date`, as UTC."""
    return dt.datetime.combine(parse_date(date), dt.time(23, 59), org_tz()).astimezone(dt.timezone.utc)
