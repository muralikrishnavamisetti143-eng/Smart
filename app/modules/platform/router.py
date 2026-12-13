"""Super Admin API (`/platform/*`): companies, plans, payments, Super Admin accounts, settings, audit."""
from __future__ import annotations

import datetime as dt
import re
from collections import defaultdict
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, EmailStr, Field, field_validator
from pymongo.errors import DuplicateKeyError

from app.core.config import settings
from app.core.crud import ensure_unique, get_or_404, stamp_new, update_versioned
from app.core.database import db, platform_db
from app.core.deps import client_ip
from app.core.errors import BusinessRuleError, Conflict, Unauthorized
from app.core.pagination import PageParams, page_params, paginate
from app.core.saas_modules import ALL_MODULES, OPTIONAL_MODULES, catalogue
from app.core.security import hash_password, random_token, validate_password_policy, verify_password
from app.core.tenancy import live_companies, seats_used
from app.core.tenant_context import use_company
from app.core.utils import add_months, clean, money, new_id, out, outs, today_local, utcnow
from app.modules.platform import service as svc
from app.modules.platform.service import get_platform_admin

router = APIRouter(prefix="/platform", tags=["SaaS — Super Admin"])


def _money_str(v: Decimal | None) -> str | None:
    return None if v is None else str(money(v))


def _modules(keys: list[str]) -> list[str]:
    if bad := [k for k in keys if k not in ALL_MODULES]:
        raise BusinessRuleError(f"Unknown modules: {bad}", code="VALIDATION_ERROR")
    return [m for m in ALL_MODULES if m in keys or m not in OPTIONAL_MODULES]


# ---- session ------------------------------------------------------------------------------------
@router.get("/me")
async def me(a: dict = Depends(get_platform_admin)):
    return {"id": a["_id"], "name": a["name"], "email": a["email"], "must_change_password": a["must_change_password"]}


class PasswordIn(BaseModel):
    current_password: str
    new_password: str


@router.post("/change-password")
async def change_password(body: PasswordIn, request: Request, a: dict = Depends(get_platform_admin)):
    if not verify_password(body.current_password, a["password_hash"]):
        raise Unauthorized("Current password is incorrect", code="invalid_credentials")
    validate_password_policy(body.new_password)
    await platform_db().users.update_one({"_id": a["_id"]}, {"$set": {"password_hash": hash_password(body.new_password), "must_change_password": False}})
    await svc.log("password.change", a, ip=client_ip(request))
    return {"ok": True}


# ---- dashboard -----------------------------------------------------------------------------------
@router.get("/dashboard")
async def dashboard(_: dict = Depends(get_platform_admin)):
    cfg = await svc.platform_settings()
    companies = [await svc.company_view(c, gst_percent=cfg["gst_percent"]) for c in await live_companies()]
    by_state: dict[str, int] = defaultdict(int)
    monthly = Decimal(0)
    for c in companies:
        by_state[c["subscription_state"]] += 1
        if c["subscription_state"] == "active":
            monthly += Decimal(c["subscription"]["amount"]["net"]) / (12 if c["subscription"].get("billing_cycle") == "yearly" else 1)
    today = today_local()
    soon = [c for c in companies if (e := c["subscription"].get("ends_on")) and c["status"] == "active"
            and dt.date.fromisoformat(e) <= today + dt.timedelta(days=30)]
    first = add_months(today.replace(day=1), -5)
    totals: dict[str, Decimal] = {add_months(first, i).isoformat()[:7]: Decimal(0) for i in range(6)}
    async for p in platform_db().payments.find({"paid_on": {"$gte": first.isoformat()}}):
        if p["paid_on"][:7] in totals:
            totals[p["paid_on"][:7]] += Decimal(p["total"])
    return {"companies": len(companies), "by_state": by_state, "employees": sum(c["employees"]["used"] for c in companies),
            "monthly_recurring": str(money(monthly)), "currency": cfg["currency"],
            "collections": [{"month": k, "amount": str(money(v))} for k, v in totals.items()],
            "expiring": sorted(soon, key=lambda c: c["subscription"]["ends_on"]),
            "recent": sorted(companies, key=lambda c: c["created_at"], reverse=True)[:5],
            "open_requests": await platform_db().requests.count_documents({"status": "open"})}


@router.get("/modules")
async def modules(_: dict = Depends(get_platform_admin)):
    return catalogue()


# ---- plans --------------------------------------------------------------------------------------------
class PlanIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=60)
    description: str | None = Field(None, max_length=300)
    price_per_employee: Decimal = Field(..., ge=0, le=1_000_000)
    billing_cycle: Literal["monthly", "yearly"] = "monthly"
    employee_limit: int = Field(..., ge=1, le=1_000_000)
    modules: list[str]


class PlanPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=60)
    description: str | None = Field(None, max_length=300)
    price_per_employee: Decimal | None = Field(None, ge=0, le=1_000_000)
    billing_cycle: Literal["monthly", "yearly"] | None = None
    employee_limit: int | None = Field(None, ge=1, le=1_000_000)
    modules: list[str] | None = None
    active: bool | None = None
    version: int | None = None


@router.get("/plans")
async def list_plans(_: dict = Depends(get_platform_admin)):
    plans = await platform_db().plans.find({}).sort("created_at", 1).to_list(None)
    return [{**out(p), "company_count": await platform_db().companies.count_documents({"subscription.plan_id": p["_id"]})} for p in plans]


@router.post("/plans", status_code=201)
async def create_plan(body: PlanIn, request: Request, a: dict = Depends(get_platform_admin)):
    await ensure_unique(platform_db().plans, {"name": body.name}, "A plan with this name already exists")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "price_per_employee": _money_str(body.price_per_employee),
                     "modules": _modules(body.modules), "active": True}, a["_id"])
    await platform_db().plans.insert_one(doc)
    await svc.log("plan.create", a, details={"plan": body.name}, ip=client_ip(request))
    return out(doc)


@router.patch("/plans/{plan_id}", summary="Changes apply to companies assigned from now on; existing subscriptions keep their terms")
async def update_plan(plan_id: str, body: PlanPatch, request: Request, a: dict = Depends(get_platform_admin)):
    changes = clean(body.model_dump(exclude={"version"}))
    if "name" in changes:
        await ensure_unique(platform_db().plans, {"name": changes["name"]}, "A plan with this name already exists", exclude_id=plan_id)
    if "price_per_employee" in changes:
        changes["price_per_employee"] = _money_str(changes["price_per_employee"])
    if "modules" in changes:
        changes["modules"] = _modules(changes["modules"])
    doc = await update_versioned(platform_db().plans, plan_id, changes, a["_id"], body.version)
    await svc.log("plan.update", a, details={"plan": doc["name"], "fields": sorted(changes)}, ip=client_ip(request))
    return out(doc)


# ---- companies ------------------------------------------------------------------------------------------
class AddressIn(BaseModel):
    line1: str = Field(..., min_length=2, max_length=200)
    city: str = Field(..., min_length=2, max_length=80)
    state: str | None = Field(None, max_length=80)
    postal_code: str | None = Field(None, max_length=12)


class CompanyIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    code: str = Field(..., description="Short unique code used in careers links and when a login exists in several companies")
    admin_name: str = Field(..., min_length=2, max_length=100)
    admin_email: EmailStr
    contact_phone: str | None = Field(None, max_length=20)
    address: AddressIn
    plan_id: str
    employee_limit: int | None = Field(None, ge=1, le=1_000_000, description="Defaults to the plan's limit")
    trial: bool = False

    @field_validator("code")
    @classmethod
    def _code(cls, v: str) -> str:
        v = v.strip().lower()
        if not re.fullmatch(r"[a-z][a-z0-9-]{1,29}", v):
            raise ValueError("Use 2-30 lowercase letters, digits or hyphens, starting with a letter")
        return v


class CompanyPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=120)
    contact_phone: str | None = Field(None, max_length=20)
    modules: list[str] | None = None
    version: int | None = None


class SubscriptionIn(BaseModel):
    plan_id: str | None = Field(None, description="Switch plan: takes the plan's price, cycle and modules")
    employee_limit: int | None = Field(None, ge=1, le=1_000_000)
    price_per_employee: Decimal | None = Field(None, ge=0, le=1_000_000)
    billing_cycle: Literal["monthly", "yearly"] | None = None
    ends_on: dt.date | None = None


class ReasonIn(BaseModel):
    reason: str = Field(..., min_length=3, max_length=300)


async def _company(cid: str) -> dict:
    return await get_or_404(platform_db().companies, cid, "Company")


async def _view(cid: str) -> dict:
    return await svc.company_view(await _company(cid), gst_percent=(await svc.platform_settings())["gst_percent"])


async def _active_plan(plan_id: str) -> dict:
    plan = await get_or_404(platform_db().plans, plan_id, "Plan")
    if not plan["active"]:
        raise BusinessRuleError("This plan is no longer offered", code="PLAN_INACTIVE")
    return plan


@router.get("/companies")
async def list_companies(q: str | None = None, status: str | None = None, _: dict = Depends(get_platform_admin)):
    gst = (await svc.platform_settings())["gst_percent"]
    rows = [await svc.company_view(c, gst_percent=gst) for c in await live_companies()]
    if q:
        rows = [r for r in rows if q.lower() in f"{r['name']} {r['code']} {r['admin_email'] or ''}".lower()]
    if status:
        rows = [r for r in rows if r["subscription_state"] == status]
    return rows


@router.post("/companies", status_code=201, summary="Create a company: own database, roles, starter setup and first Company Admin")
async def create_company(body: CompanyIn, request: Request, a: dict = Depends(get_platform_admin)):
    plan = await _active_plan(body.plan_id)
    cfg = await svc.platform_settings()
    today, cid = today_local(), new_id()
    ends = today + dt.timedelta(days=int(cfg["trial_days"]) - 1) if body.trial else svc.period_end(today, plan["billing_cycle"])
    company = stamp_new({
        "_id": cid, "code": body.code, "name": body.name.strip(), "db_name": f"{settings.MONGO_DB}__{cid}", "status": "provisioning",
        "is_default": False, "modules": plan["modules"], "branding": {}, "admin_email": body.admin_email.lower(),
        "contact": {"name": body.admin_name, "email": body.admin_email.lower(), "phone": body.contact_phone, "address": body.address.model_dump()},
        "subscription": {"plan_id": plan["_id"], "plan_name": plan["name"], "billing_cycle": plan["billing_cycle"],
                         "price_per_employee": plan["price_per_employee"], "employee_limit": body.employee_limit or plan["employee_limit"],
                         "status": "trial" if body.trial else "active", "starts_on": today.isoformat(), "ends_on": ends.isoformat()}}, a["_id"])
    try:
        await platform_db().companies.insert_one(company)
    except DuplicateKeyError:
        raise Conflict("This company code is already in use", code="DUPLICATE_CODE") from None
    login = await svc.provision(company, admin_name=body.admin_name, admin_email=body.admin_email, address=clean(body.address.model_dump()) | {"country": "IN"})
    await svc.log("company.create", a, company=company, details={"plan": plan["name"], "admin": login["email"]}, ip=client_ip(request))
    return {"company": await _view(cid), "admin_login": login}


@router.get("/companies/{cid}")
async def get_company(cid: str, _: dict = Depends(get_platform_admin)):
    payments = await platform_db().payments.find({"company_id": cid}).sort("paid_on", -1).to_list(50)
    history = await platform_db().audit.find({"company_id": cid}).sort("at", -1).to_list(30)
    return {**await _view(cid), "payments": outs(payments), "history": outs(history)}


@router.patch("/companies/{cid}")
async def update_company(cid: str, body: CompanyPatch, request: Request, a: dict = Depends(get_platform_admin)):
    changes = clean(body.model_dump(exclude={"version", "contact_phone"}))
    if body.contact_phone is not None:
        changes["contact.phone"] = body.contact_phone
    if "modules" in changes:
        changes["modules"] = _modules(changes["modules"])
    c = await update_versioned(platform_db().companies, cid, changes, a["_id"], body.version)
    await svc.log("company.update", a, company=c, details={"fields": sorted(changes)}, ip=client_ip(request))
    return await _view(cid)


@router.put("/companies/{cid}/subscription")
async def set_subscription(cid: str, body: SubscriptionIn, request: Request, a: dict = Depends(get_platform_admin)):
    c = await _company(cid)
    sub, changes = dict(c["subscription"]), {}
    if body.plan_id and body.plan_id != sub.get("plan_id"):
        plan = await _active_plan(body.plan_id)
        sub.update(plan_id=plan["_id"], plan_name=plan["name"], billing_cycle=plan["billing_cycle"], price_per_employee=plan["price_per_employee"],
                   employee_limit=plan["employee_limit"])
        changes["modules"] = plan["modules"]
    if body.employee_limit is not None:
        sub["employee_limit"] = body.employee_limit
    if body.price_per_employee is not None:
        sub["price_per_employee"] = _money_str(body.price_per_employee)
    if body.billing_cycle:
        sub["billing_cycle"] = body.billing_cycle
    if body.ends_on:
        sub["ends_on"] = body.ends_on.isoformat()
    with use_company(c):
        used = await seats_used()
    if sub["employee_limit"] is not None and sub["employee_limit"] < used:
        raise BusinessRuleError(f"The company already has {used} employees; the limit cannot be lower", code="LIMIT_BELOW_USAGE")
    await update_versioned(platform_db().companies, cid, {"subscription": sub, **changes}, a["_id"])
    await svc.log("subscription.update", a, company=c, details={"plan": sub["plan_name"], "employee_limit": sub["employee_limit"], "ends_on": sub["ends_on"]},
                  ip=client_ip(request))
    return await _view(cid)


@router.post("/companies/{cid}/suspend", summary="Stops every sign-in and API call of the company immediately; data is kept")
async def suspend(cid: str, body: ReasonIn, request: Request, a: dict = Depends(get_platform_admin)):
    c = await _company(cid)
    if c["status"] != "active":
        raise Conflict("Company is not active", code="INVALID_STATE")
    await update_versioned(platform_db().companies, cid, {"status": "suspended"}, a["_id"])
    await svc.log("company.suspend", a, company=c, details={"reason": body.reason}, ip=client_ip(request))
    return await _view(cid)


@router.post("/companies/{cid}/activate")
async def activate(cid: str, request: Request, a: dict = Depends(get_platform_admin)):
    c = await _company(cid)
    if c["status"] != "suspended":
        raise Conflict("Company is not suspended", code="INVALID_STATE")
    await update_versioned(platform_db().companies, cid, {"status": "active"}, a["_id"])
    await svc.log("company.activate", a, company=c, ip=client_ip(request))
    return await _view(cid)


@router.post("/companies/{cid}/reset-admin-password", summary="New one-time password for the Company Admin (shown once)")
async def reset_admin(cid: str, request: Request, a: dict = Depends(get_platform_admin)):
    c = await _company(cid)
    if not c.get("admin_email"):
        raise BusinessRuleError("This company's admin is managed outside the platform", code="NO_PLATFORM_ADMIN")
    temp = random_token(9) + "A1!"
    with use_company(c):
        user = await db.users.find_one_and_update({"email": c["admin_email"]}, {
            "$set": {"password_hash": hash_password(temp), "must_change_password": True, "failed_logins": 0, "locked_until": None}, "$inc": {"token_version": 1}})
        if not user:
            raise BusinessRuleError("The original Company Admin login no longer exists", code="NOT_FOUND")
        await db.refresh_tokens.update_many({"user_id": user["_id"]}, {"$set": {"revoked": True}})
    await svc.log("company.reset_admin_password", a, company=c, ip=client_ip(request))
    return {"email": c["admin_email"], "temporary_password": temp}


# ---- payments ----------------------------------------------------------------------------------------------
class PaymentIn(BaseModel):
    company_id: str
    paid_on: dt.date
    method: Literal["bank_transfer", "upi", "cheque", "card", "cash"]
    reference: str = Field(..., min_length=2, max_length=80)
    extend: bool = Field(True, description="Extend the subscription by one billing period")


@router.get("/payments")
async def list_payments(company_id: str | None = None, params: PageParams = Depends(page_params), _: dict = Depends(get_platform_admin)):
    return await paginate(platform_db().payments, {"company_id": company_id} if company_id else {}, params, default_sort="-paid_on")


@router.post("/payments", status_code=201, summary="Record a payment received outside the system (no card is charged here)")
async def record_payment(body: PaymentIn, request: Request, a: dict = Depends(get_platform_admin)):
    c = await _company(body.company_id)
    if body.paid_on > today_local():
        raise BusinessRuleError("The payment date cannot be in the future", code="VALIDATION_ERROR")
    sub = c["subscription"]
    if not sub.get("employee_limit"):
        raise BusinessRuleError("Set an employee limit and price for this company first", code="SUBSCRIPTION_INCOMPLETE")
    if await platform_db().payments.find_one({"company_id": c["_id"], "reference": body.reference}):
        raise Conflict("A payment with this reference is already recorded for the company", code="DUPLICATE_PAYMENT")
    amount = svc.subscription_amount(sub, (await svc.platform_settings())["gst_percent"])
    seq = await platform_db().counters.find_one_and_update({"_id": "invoice"}, {"$inc": {"n": 1}}, upsert=True, return_document=True)
    doc = {"_id": new_id(), "invoice_no": f"INV-{body.paid_on:%Y}-{seq['n']:05d}", "company_id": c["_id"], "company": c["name"], "plan": sub["plan_name"],
           "employees": sub["employee_limit"], "price_per_employee": sub["price_per_employee"], "billing_cycle": sub["billing_cycle"], **amount,
           "paid_on": body.paid_on.isoformat(), "method": body.method, "reference": body.reference, "recorded_by": a["name"], "created_at": utcnow()}
    if body.extend:
        ends = sub.get("ends_on")
        start = max(dt.date.fromisoformat(ends) + dt.timedelta(days=1), today_local()) if ends else today_local()
        doc["period"] = {"from": start.isoformat(), "to": svc.period_end(start, sub["billing_cycle"]).isoformat()}
        await platform_db().companies.update_one({"_id": c["_id"]}, {
            "$set": {"subscription.ends_on": doc["period"]["to"], "subscription.status": "active", "updated_at": utcnow()}, "$inc": {"version": 1}})
    await platform_db().payments.insert_one(doc)
    await svc.log("payment.record", a, company=c, details={"invoice": doc["invoice_no"], "total": doc["total"]}, ip=client_ip(request))
    return out(doc)


# ---- requests from companies ----------------------------------------------------------------------------------
@router.get("/requests")
async def list_requests(status: str = "open", _: dict = Depends(get_platform_admin)):
    return outs(await platform_db().requests.find({} if status == "all" else {"status": status}).sort("created_at", -1).to_list(200))


class RequestDecision(BaseModel):
    decision: Literal["approve", "decline"]
    note: str | None = Field(None, max_length=300)


@router.post("/requests/{rid}/decide", summary="Approve raises the employee limit at once")
async def decide_request(rid: str, body: RequestDecision, request: Request, a: dict = Depends(get_platform_admin)):
    if body.decision == "decline" and not (body.note or "").strip():
        raise BusinessRuleError("Give the company a reason", code="REASON_REQUIRED")
    r = await platform_db().requests.find_one_and_update({"_id": rid, "status": "open"}, {"$set": {
        "status": "approved" if body.decision == "approve" else "declined", "note": body.note, "decided_by": a["name"], "decided_at": utcnow()}}, return_document=True)
    if not r:
        raise Conflict("This request was already decided", code="ALREADY_DECIDED")
    c = await _company(r["company_id"])
    if body.decision == "approve":
        await platform_db().companies.update_one({"_id": c["_id"]}, {"$set": {"subscription.employee_limit": r["employee_limit"]}, "$inc": {"version": 1}})
    await svc.log(f"request.{body.decision}", a, company=c, details={"employee_limit": r["employee_limit"]}, ip=client_ip(request))
    return out(r)


# ---- settings, Super Admins, audit ----------------------------------------------------------------------------------
class SettingsIn(BaseModel):
    gst_percent: Decimal = Field(..., ge=0, le=100)
    trial_days: int = Field(..., ge=1, le=365)
    support_email: EmailStr | Literal[""] = ""
    support_phone: str = Field("", max_length=20)


@router.get("/settings")
async def get_settings(_: dict = Depends(get_platform_admin)):
    return await svc.platform_settings()


@router.put("/settings")
async def put_settings(body: SettingsIn, request: Request, a: dict = Depends(get_platform_admin)):
    await platform_db().settings.update_one({"_id": "settings"}, {"$set": body.model_dump() | {"gst_percent": _money_str(body.gst_percent)}}, upsert=True)
    await svc.log("settings.update", a, ip=client_ip(request))
    return await svc.platform_settings()


class AdminIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=100)
    email: EmailStr


class StatusIn(BaseModel):
    status: Literal["active", "disabled"]


def _admin_out(u: dict) -> dict:
    return {"id": u["_id"], "name": u["name"], "email": u["email"], "status": u["status"], "last_login_at": u.get("last_login_at"), "created_at": u["created_at"]}


@router.get("/admins")
async def list_admins(_: dict = Depends(get_platform_admin)):
    return [_admin_out(u) for u in await platform_db().users.find({}).sort("created_at", 1).to_list(None)]


@router.post("/admins", status_code=201)
async def create_admin(body: AdminIn, request: Request, a: dict = Depends(get_platform_admin)):
    temp = random_token(9) + "A1!"
    u = await svc.create_platform_user(email=body.email, name=body.name, password=temp, must_change_password=True)
    await svc.log("admin.create", a, details={"email": u["email"]}, ip=client_ip(request))
    return {"admin": _admin_out(u), "temporary_password": temp}


@router.patch("/admins/{uid}")
async def set_admin_status(uid: str, body: StatusIn, request: Request, a: dict = Depends(get_platform_admin)):
    if uid == a["_id"]:
        raise BusinessRuleError("You cannot change your own access", code="SELF_CHANGE_FORBIDDEN")
    u = await platform_db().users.find_one_and_update({"_id": uid}, {"$set": {"status": body.status}, "$inc": {"token_version": 1}}, return_document=True)
    if not u:
        raise BusinessRuleError("Super Admin not found", code="NOT_FOUND", status_code=404)
    await svc.log("admin.status", a, details={"email": u["email"], "status": body.status}, ip=client_ip(request))
    return _admin_out(u)


@router.get("/audit")
async def audit_log(company_id: str | None = None, params: PageParams = Depends(page_params), _: dict = Depends(get_platform_admin)):
    return await paginate(platform_db().audit, {"company_id": company_id} if company_id else {}, params, default_sort="-at")
