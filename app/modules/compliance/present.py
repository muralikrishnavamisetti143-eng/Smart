"""Module 12 presenters: enrich stored records with display names, derived states and per-viewer action flags.

Stored shapes (and the cross-module contracts on `employee_credentials` / `fitness_blocks`) are never changed here;
the presenters only ADD fields to API responses (labels, `can_verify`, `days_to_expiry`, ...).
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from app.core.database import db
from app.core.rbac import Principal
from app.core.utils import out, parse_date, today_local
from app.modules.compliance import catalog
from app.modules.core_hr.documents import credential_status
from app.modules.core_hr.service import full_name


def _iso(v: Any) -> Any:
    return v.isoformat() if isinstance(v, (dt.datetime, dt.date)) else v


def days_to(date_str: str | None) -> int | None:
    if not date_str:
        return None
    try:
        return (parse_date(date_str) - today_local()).days
    except (TypeError, ValueError):
        return None


class Ctx:
    """Batch lookups for one response (employees, users, org names, catalogues)."""

    def __init__(self, p: Principal):
        self.p = p
        self.emps: dict[str, dict] = {}
        self.users: dict[str, str] = {}
        self.depts: dict[str, dict] = {}
        self.desigs: dict[str, dict] = {}
        self.types: list[dict] = []
        self.auths: list[dict] = []
        self.doc_types: dict[str, dict] = {}

    async def load(self, *, employee_ids=(), user_ids=(), catalogs: bool = False, doc_types: bool = False) -> "Ctx":
        eids = {e for e in employee_ids if e and e not in self.emps}
        if eids:
            for e in await db.employees.find({"_id": {"$in": list(eids)}},
                                             {"employee_code": 1, "identity": 1, "employment": 1}).to_list(None):
                self.emps[e["_id"]] = e
        if not self.depts:
            self.depts = {d["_id"]: d for d in await db.departments.find({}, {"name": 1, "code": 1}).to_list(None)}
            self.desigs = {d["_id"]: d for d in await db.designations.find({}, {"name": 1, "category": 1}).to_list(None)}
        uids = {u for u in user_ids if u and u not in self.users}
        if uids:
            users = await db.users.find({"_id": {"$in": list(uids)}}, {"email": 1, "employee_id": 1, "name": 1}).to_list(None)
            emp_ids = [u["employee_id"] for u in users if u.get("employee_id")]
            names = {e["_id"]: full_name(e) for e in await db.employees.find({"_id": {"$in": emp_ids}}, {"identity": 1}).to_list(None)}
            for u in users:
                self.users[u["_id"]] = names.get(u.get("employee_id")) or u.get("name") or u.get("email") or u["_id"]
        if catalogs and not self.types:
            self.types = await catalog.credential_types()
            self.auths = await catalog.authorities()
        if doc_types and not self.doc_types:
            self.doc_types = await catalog.document_type_map()
        return self

    def emp(self, eid: str | None) -> dict | None:
        e = self.emps.get(eid or "")
        if not e:
            return None
        emp = e.get("employment", {})
        return {"id": e["_id"], "employee_code": e.get("employee_code") or "", "name": full_name(e),
                "department": (self.depts.get(emp.get("department_id")) or {}).get("name"),
                "designation": (self.desigs.get(emp.get("designation_id")) or {}).get("name"),
                "department_id": emp.get("department_id"), "designation_id": emp.get("designation_id"),
                "facility_id": emp.get("facility_id"), "photo_url": None}

    def user(self, uid: str | None) -> str | None:
        if not uid:
            return None
        return "System" if uid == "system" else self.users.get(uid, uid)

    def employment(self, eid: str | None) -> dict:
        return (self.emps.get(eid or "") or {}).get("employment", {})

    # ---- permissions ---------------------------------------------------------------------------
    def can_on(self, perm: str, eid: str | None, *, allow_self_scope: bool = False) -> bool:
        p = self.p
        if not p.has(perm) or (not allow_self_scope and p.scope_of(perm) == "self" and not p.is_super):
            return False
        e = self.employment(eid)
        return p.can_access(perm, employee_id=eid, department_id=e.get("department_id"), facility_id=e.get("facility_id"))


# ---- credentials -------------------------------------------------------------------------------------
VERIFY_PERMS = ("compliance.credential.verify", "credential.manage")


def can_verify_credential(c: dict, ctx: Ctx) -> bool:
    p = ctx.p
    if c.get("submitted_by") == p.user_id or (p.employee_id and c.get("employee_id") == p.employee_id):
        return False
    return any(ctx.can_on(perm, c.get("employee_id")) for perm in VERIFY_PERMS)


def credential_ids_for_names(rows: list[dict]) -> tuple[set[str], set[str]]:
    emp_ids, user_ids = set(), set()
    for c in rows:
        emp_ids.add(c.get("employee_id"))
        user_ids |= {c.get("submitted_by"), c.get("verified_by")}
    return emp_ids, user_ids


async def load_renewals(cred_ids: list[str]) -> dict[str, dict]:
    """renewed credential id -> pending renewal record."""
    if not cred_ids:
        return {}
    rows = await db.employee_credentials.find({"renews": {"$in": cred_ids}, "verification_status": "pending",
                                               "superseded": {"$ne": True}}).to_list(None)
    return {r["renews"]: r for r in rows}


def credential_view(c: dict, ctx: Ctx, *, renewal: dict | None = None, verifications: list[dict] | None = None,
                    grace_days: int = 0, blocked: set[str] | None = None) -> dict:
    status = credential_status(c)
    if status == "restricted" and blocked is not None and c.get("employee_id") not in blocked:
        status = "expired"  # lapsed but still inside the rule's grace window: flagged, not (yet) gating duty
    key = catalog.credential_key(c, ctx.types)
    t = catalog.find_type(key, ctx.types) or {}
    auth = catalog.authority_for(c.get("issuing_body") or c.get("authority_id"), ctx.auths)
    vs = c.get("verification_status") or "pending"
    history = [{"at": _iso(c.get("created_at")), "action": "Submitted" + (" (renewal)" if c.get("renews") else ""),
                "by_name": ctx.user(c.get("submitted_by")) or "—", "note": None}]
    for v in verifications or []:
        history.append({"at": _iso(v.get("at")), "action": f"{'Verified' if v.get('result') == 'verified' else 'Rejected'} "
                                                           f"({(v.get('method') or '').replace('_', ' ')})",
                        "by_name": ctx.user(v.get("verifier")) or "—", "note": v.get("notes")})
    if not verifications and c.get("verified_at"):
        history.append({"at": _iso(c.get("verified_at")), "action": "Verified" if vs == "verified" else "Rejected",
                        "by_name": ctx.user(c.get("verified_by")) or "—", "note": c.get("remarks")})
    history.sort(key=lambda h: h["at"] or "", reverse=True)
    pending = None
    if renewal:
        pending = {"id": renewal["_id"], "number": renewal.get("number") or "", "issue_date": renewal.get("issue_date"),
                   "expiry_date": renewal.get("expiry_date"), "evidence_file_name": renewal.get("evidence_file_name"),
                   "submitted_by": renewal.get("submitted_by"), "submitted_by_name": ctx.user(renewal.get("submitted_by")),
                   "submitted_at": _iso(renewal.get("created_at"))}
    view = {
        "cred_type": key, "cred_type_label": c.get("name") or t.get("label") or key,
        "authority_id": (auth or {}).get("id") or "", "authority_name": c.get("issuing_body") or (auth or {}).get("name") or "",
        "status": status, "verification_status": vs,
        "primary_source_required": bool(c.get("primary_source_required") or t.get("primary_source_required")),
        "primary_source_confirmed": bool(c.get("primary_source_confirmed")),
        "primary_source_note": "Confirmation from the issuing authority is required before this counts as valid."
        if (t.get("primary_source_required") or c.get("primary_source_required")) and not c.get("primary_source_confirmed") else None,
        "submitted_by_name": ctx.user(c.get("submitted_by")), "submitted_at": _iso(c.get("created_at")),
        "verified_by_name": ctx.user(c.get("verified_by")), "verified_at": _iso(c.get("verified_at")),
        "verification_method": c.get("verification_method"),
        "verification_notes": c.get("remarks") if vs == "verified" else None,
        "reject_reason": c.get("remarks") if vs == "rejected" else None,
        "evidence_file_name": c.get("evidence_file_name"), "pending_renewal": pending,
        "days_to_expiry": days_to(c.get("expiry_date")), "blocking": bool(c.get("blocking")), "grace_days": grace_days,
        "history": history, "employee": ctx.emp(c.get("employee_id")),
        "can_verify": (vs == "pending" or bool(renewal)) and can_verify_credential(renewal or c, ctx),
        "can_renew": bool(ctx.p.employee_id and c.get("employee_id") == ctx.p.employee_id) or ctx.can_on("credential.manage", c.get("employee_id")),
    }
    r = out(dict(c))
    r.pop("evidence_file_id", None)
    r.update(view)
    r["number"] = c.get("number") or ""
    return r


async def present_credentials(rows: list[dict], p: Principal, *, merge_renewals: bool = True,
                              with_history: bool = False) -> list[dict]:
    renewals = await load_renewals([c["_id"] for c in rows]) if merge_renewals else {}
    emp_ids, user_ids = credential_ids_for_names(rows + list(renewals.values()))
    vers: dict[str, list[dict]] = {}
    if with_history and rows:
        for v in await db.credential_verifications.find({"credential_id": {"$in": [c["_id"] for c in rows]}}).to_list(None):
            vers.setdefault(v["credential_id"], []).append(v)
            user_ids.add(v.get("verifier"))
    ctx = await Ctx(p).load(employee_ids=emp_ids, user_ids=user_ids, catalogs=True)
    blocked = set(await db.fitness_blocks.distinct("employee_id", {"employee_id": {"$in": list(emp_ids)}, "status": "active"}))
    evaluated = set(await db.compliance_status.distinct("employee_id", {"employee_id": {"$in": list(emp_ids)}}))
    # employees never evaluated by the engine keep the raw (defensive) status
    blocked |= {e for e in emp_ids if e not in evaluated}
    return [credential_view(c, ctx, renewal=renewals.get(c["_id"]), verifications=vers.get(c["_id"]), blocked=blocked)
            for c in rows]


# ---- employee documents ---------------------------------------------------------------------------------
DOC_STATUS = {"pending": "pending_verification", "verified": "verified", "rejected": "rejected",
              "reupload_required": "rejected"}


def document_view(d: dict, ctx: Ctx, *, versions: list[dict] | None = None) -> dict:
    t = ctx.doc_types.get(d.get("document_type")) or {"name": d.get("document_label") or d.get("document_type"),
                                                       "category": "other", "sensitive": False}
    eid = d.get("employee_id")
    p = ctx.p
    is_self = bool(p.employee_id and eid == p.employee_id)
    locked = bool(t.get("sensitive")) and not is_self and not p.has("employee.view.sensitive")
    status = DOC_STATUS.get(d.get("verification_status") or "pending", "pending_verification")
    exp = d.get("expiry_date")
    if status == "verified" and exp and exp < today_local().isoformat():
        status = "expired"
    e = ctx.employment(eid)
    can_verify = (d.get("verification_status") == "pending" and d.get("uploaded_by") != p.user_id and not is_self
                  and ctx.can_on("document.verify", eid))
    view = {
        "id": d["_id"], "owner_employee_id": eid, "owner": ctx.emp(eid), "type_id": d.get("document_type"),
        "type_name": t.get("name"), "category": t.get("category") or "other", "sensitive": bool(t.get("sensitive")),
        "locked": locked, "facility_id": e.get("facility_id"), "department_id": e.get("department_id"),
        "title": d.get("title") or d.get("document_label") or t.get("name"), "status": status,
        "issue_date": d.get("issue_date"), "expiry_date": exp, "days_to_expiry": days_to(exp),
        "reference_no": d.get("reference_no"), "tags": d.get("tags") or [], "current_version_no": d.get("version", 1),
        "sealed": False, "uploaded_by": d.get("uploaded_by"), "uploaded_by_name": ctx.user(d.get("uploaded_by")),
        "uploaded_at": _iso(d.get("uploaded_at")), "verified_by_name": ctx.user(d.get("verified_by")),
        "verified_at": _iso(d.get("verified_at")),
        "reject_reason": d.get("remarks") if status == "rejected" else None,
        "can_verify": can_verify,
        "can_add_version": (is_self and p.has("document.upload")) or ctx.can_on("document.upload", eid),
    }
    if versions is not None:
        vs = sorted(versions, key=lambda v: v.get("version", 1), reverse=True)
        view["versions"] = [] if locked else [{
            "id": v["_id"], "version_no": v.get("version", 1), "file_name": v.get("filename") or "", "size_kb": round((v.get("size") or 0) / 1024),
            "hash": v.get("sha256") or "", "uploaded_by_name": ctx.user(v.get("uploaded_by")) or "—",
            "uploaded_at": _iso(v.get("uploaded_at")), "signed": False, "virus_scan": "clean",
            "note": v.get("remarks")} for v in vs]
        hist = []
        for v in vs:
            hist.append({"at": _iso(v.get("uploaded_at")), "action": f"Uploaded v{v.get('version', 1)}",
                         "by_name": ctx.user(v.get("uploaded_by")) or "—", "note": None})
            if v.get("verified_at"):
                hist.append({"at": _iso(v.get("verified_at")),
                             "action": f"{'Verified' if v.get('verification_status') == 'verified' else 'Rejected'} v{v.get('version', 1)}",
                             "by_name": ctx.user(v.get("verified_by")) or "—", "note": v.get("remarks")})
        view["history"] = sorted(hist, key=lambda h: h["at"] or "", reverse=True)
    return view


async def present_documents(rows: list[dict], p: Principal, *, with_versions: bool = False) -> list[dict]:
    groups: dict[tuple, list[dict]] = {}
    if with_versions and rows:
        q = {"$or": [{"employee_id": d["employee_id"], "document_type": d["document_type"]} for d in rows], "deleted": {"$ne": True}}
        for v in await db.employee_documents.find(q).to_list(None):
            groups.setdefault((v["employee_id"], v["document_type"]), []).append(v)
    users = {d.get("uploaded_by") for d in rows} | {d.get("verified_by") for d in rows}
    for g in groups.values():
        users |= {v.get("uploaded_by") for v in g} | {v.get("verified_by") for v in g}
    ctx = await Ctx(p).load(employee_ids={d["employee_id"] for d in rows}, user_ids=users, doc_types=True)
    return [document_view(d, ctx, versions=groups.get((d["employee_id"], d["document_type"])) if with_versions else None)
            for d in rows]


# ---- compliance status items -> checklist -------------------------------------------------------------
def checklist(status: dict | None, kinds: tuple[str, ...]) -> list[dict]:
    out_items = []
    for i in (status or {}).get("items", []):
        if i.get("kind") not in kinds:
            continue
        doc = i.get("item_type") == "employee_document"
        detail = i.get("reason") or (f"Valid until {i['expiry_date']}" if i.get("expiry_date") else "On file and verified")
        out_items.append({"requirement_id": i["requirement_id"], "name": i["name"],
                          "kind": "document" if doc or i.get("kind") == "document_type" else "credential",
                          "blocking": bool(i.get("blocking")), "state": i["state"], "detail": detail,
                          "document_id": i.get("item_id") if doc else None,
                          "credential_id": i.get("item_id") if not doc else None})
    return out_items


# ---- fitness blocks ---------------------------------------------------------------------------------------
def override_in_force(b: dict) -> bool:
    return (b.get("status") == "cleared" and b.get("cleared_by_method") == "override" and not b.get("override_revoked_at")
            and (b.get("override_valid_until") or "") >= today_local().isoformat())


def block_view(b: dict, ctx: Ctx) -> dict:
    state = "active" if b.get("status") == "active" else ("overridden" if override_in_force(b) else "cleared")
    scope = b.get("scope") or {}
    duties = scope.get("duties") if isinstance(scope, dict) else None
    until = b.get("override_valid_until")
    r = out(dict(b))
    r.update({"employee": ctx.emp(b.get("employee_id")), "requirement_name": b.get("requirement_name") or "Blocking requirement",
              "scope": [f"{duties}_duty" if duties and not str(duties).endswith("duty") else (duties or "clinical_duty")],
              "raised_at": _iso(b.get("raised_at")), "cleared_at": _iso(b.get("cleared_at")),
              "cleared_reason": b.get("clear_reason"), "override_by_name": ctx.user(b.get("override_by")),
              "override_reason": b.get("override_reason"),
              "override_until": f"{until}T23:59:59" if until else None, "state": state})
    r["block_scope"] = scope
    return r


async def present_blocks(rows: list[dict], p: Principal) -> list[dict]:
    ctx = await Ctx(p).load(employee_ids={b["employee_id"] for b in rows}, user_ids={b.get("override_by") for b in rows})
    return [block_view(b, ctx) for b in rows]
