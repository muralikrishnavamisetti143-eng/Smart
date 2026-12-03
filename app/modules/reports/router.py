"""Module 11 — Reports, Analytics & Dashboards API (base /api/v1/reporting)."""
from __future__ import annotations

import datetime as dt
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.deps import client_ip, require
from app.core.rbac import Principal
from app.modules.reports import dashboards, schedules, snapshots, widgets
from app.modules.reports import semantic as sem
from app.modules.reports import service as svc

router = APIRouter(prefix="/reporting", tags=["Reports & Analytics"])


# ---- schemas ---------------------------------------------------------------------------------------------
class RunIn(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict, description="facility_id, department_id, employment_type, "
                                                                     "period (YYYY-MM), date_from, date_to, ...")


class ExportIn(RunIn):
    format: str = Field("csv", description="csv | xlsx (excel) | pdf")


class QuerySpec(BaseModel):
    dataset: str
    dimensions: list[str] = Field(default_factory=list)
    measures: list[str] = Field(default_factory=list)
    columns: list[str] = Field(default_factory=list)
    filters: list[dict[str, Any]] = Field(default_factory=list, description="[{field, op, value}]")
    sort: list[str] = Field(default_factory=list)
    limit: int | None = None


class AdhocIn(BaseModel):
    name: str = Field(..., min_length=3, max_length=120)
    description: str | None = None
    spec: QuerySpec


class AdhocPatch(BaseModel):
    name: str | None = None
    description: str | None = None
    spec: QuerySpec | None = None
    version: int | None = None


class ShareIn(BaseModel):
    user_ids: list[str] = Field(default_factory=list)
    employee_ids: list[str] = Field(default_factory=list, description="Share with these employees' logins")
    role_codes: list[str] = Field(default_factory=list)


class DashboardPrefsIn(BaseModel):
    hidden: list[str] = Field(default_factory=list, description="Widget ids to hide (mandatory widgets are ignored)")
    default_period: str | None = Field(None, description="this_month | last_month | last_3_months | last_6_months | last_12_months")


class ReportSignOffIn(BaseModel):
    period: str | None = Field(None, pattern=r"^\d{4}-\d{2}$")
    comment: str | None = None


class PromoteIn(BaseModel):
    code: str | None = None
    name: str | None = None
    description: str | None = None


class ScheduleIn(BaseModel):
    report_key: str
    name: str | None = None
    cadence: str = Field(..., description="daily | weekly | monthly | period-end | one-off | cron")
    cron: str | None = Field(None, description="5-field cron (org timezone) when cadence=cron")
    run_at: dt.datetime | None = None
    params: dict[str, Any] = Field(default_factory=dict, description="period may be 'current' or 'previous'")
    formats: list[str] = Field(default_factory=lambda: ["pdf"])
    burst_by: str | None = Field(None, description="null | department (one slice per department head)")
    distribution_list_id: str | None = None
    recipient_user_ids: list[str] = Field(default_factory=list)
    recipient_emails: list[str] | None = Field(None, description="Recipients by login e-mail (resolved to users)")
    empty_policy: str = "skip"
    active: bool = True


class SchedulePatch(BaseModel):
    name: str | None = None
    cadence: str | None = None
    cron: str | None = None
    run_at: dt.datetime | None = None
    params: dict[str, Any] | None = None
    formats: list[str] | None = None
    burst_by: str | None = None
    distribution_list_id: str | None = None
    recipient_user_ids: list[str] | None = None
    recipient_emails: list[str] | None = None
    empty_policy: str | None = None
    active: bool | None = None


class ListIn(BaseModel):
    name: str
    members: list[dict[str, Any]] = Field(default_factory=list, description="[{type: user, id} | {type: role, code}]")
    member_emails: list[str] = Field(default_factory=list, description="Members by login e-mail")
    facility_scope: list[str] = Field(default_factory=list)


class ListPatch(BaseModel):
    name: str | None = None
    members: list[dict[str, Any]] | None = None
    member_emails: list[str] | None = None
    facility_scope: list[str] | None = None
    active: bool | None = None


class SnapshotIn(BaseModel):
    period: str = Field(..., pattern=r"^\d{4}-\d{2}$")
    params: dict[str, Any] = Field(default_factory=dict)


class SignoffIn(BaseModel):
    comment: str | None = None


# ---- dashboards ---------------------------------------------------------------------------------------------
@router.get("/dashboards", summary="Role dashboards available to the caller")
async def list_dashboards(p: Principal = Depends(require("report.view"))):
    return dashboards.available_roles(p)


@router.get("/dashboards/{role}/layout", summary="Widget layout + the caller's personalisation for a role dashboard")
async def dashboard_layout(role: str, p: Principal = Depends(require("report.view"))):
    return await widgets.layout(role, p)


@router.put("/dashboards/{role}", summary="Save my dashboard personalisation (hidden widgets, default period)")
async def save_dashboard_prefs(role: str, body: DashboardPrefsIn, p: Principal = Depends(require("report.view"))):
    return await widgets.save_prefs(role, body.model_dump(), p)


@router.get("/dashboards/{role}/widgets/{widget_id}/data", summary="One widget's data (each widget loads/fails independently)")
async def dashboard_widget(role: str, widget_id: str, period: str | None = None, facility_id: str | None = None,
                           department_id: str | None = None, p: Principal = Depends(require("report.view"))):
    return await widgets.widget_data(role, widget_id, p, period=period, facility_id=facility_id, department_id=department_id)


@router.get("/dashboards/{role}", summary="Role dashboard (leadership | hr | payroll | department_head | employee)")
async def get_dashboard(role: str, request: Request, period: str | None = None, facility_id: str | None = None,
                        department_id: str | None = None, employment_type: str | None = None,
                        p: Principal = Depends(require("report.view"))):
    res = await dashboards.build(role, p, period=period, facility_id=facility_id, department_id=department_id,
                                 employment_type=employment_type)
    await svc.raudit("view", p, None, params={"dashboard": role, "period": res["period"], **res["filters"]},
                     ip=client_ip(request))
    return res


# ---- datasets (semantic layer) -------------------------------------------------------------------------------
@router.get("/datasets", summary="Governed datasets the caller may build on (security-filtered)")
async def list_datasets(p: Principal = Depends(require("report.build"))):
    return [sem.describe(ds, p) for ds in sem.DATASETS.values() if sem.can_use(ds, p)]


@router.get("/datasets/{key}")
async def get_dataset(key: str, p: Principal = Depends(require("report.build"))):
    ds = sem.get_dataset(key)
    sem.ensure_use(ds, p)
    return sem.describe(ds, p)


# ---- ad-hoc builder (declared before /reports/{key}) -------------------------------------------------------
@router.post("/reports/adhoc/preview", summary="Validate an ad-hoc query against the semantic layer and preview rows")
async def adhoc_preview(body: QuerySpec, request: Request, p: Principal = Depends(require("report.view", "report.build"))):
    return await svc.adhoc_preview(body.model_dump(exclude_none=True), p, client_ip(request))


@router.post("/reports/adhoc", status_code=201, summary="Save an ad-hoc report (private until shared)")
async def adhoc_save(body: AdhocIn, request: Request, p: Principal = Depends(require("report.view", "report.build"))):
    data = body.model_dump()
    data["spec"] = body.spec.model_dump(exclude_none=True)
    return await svc.adhoc_save(data, p, client_ip(request))


@router.put("/reports/adhoc/{report_id}", summary="Update an ad-hoc report (owner)")
async def adhoc_update(report_id: str, body: AdhocPatch, request: Request,
                       p: Principal = Depends(require("report.view", "report.build"))):
    data = body.model_dump(exclude_none=True)
    if body.spec is not None:
        data["spec"] = body.spec.model_dump(exclude_none=True)
    return await svc.adhoc_update(report_id, data, p, client_ip(request))


@router.delete("/reports/adhoc/{report_id}", status_code=204, summary="Deactivate an ad-hoc report (owner)")
async def adhoc_delete(report_id: str, request: Request, p: Principal = Depends(require("report.view", "report.build"))):
    await svc.adhoc_delete(report_id, p, client_ip(request))


@router.get("/reports/jobs/{job_id}", summary="Report job status / paged result (requester)")
async def get_job(job_id: str, page: int = Query(1, ge=1), page_size: int = Query(200, ge=1, le=1000),
                  p: Principal = Depends(require("report.view"))):
    return await svc.get_job(job_id, p, page, page_size)


# ---- catalogue ------------------------------------------------------------------------------------------------
@router.get("/reports", summary="Report catalogue the caller may run")
async def list_reports(category: str | None = None, p: Principal = Depends(require("report.view"))):
    return await svc.list_definitions(p, category)


@router.get("/reports/{key}", summary="Definition, params and column metadata")
async def get_report(key: str, p: Principal = Depends(require("report.view"))):
    return svc.present_definition(await svc.get_definition(key, p), p)


@router.post("/reports/{key}/run", summary="Run a report: inline result, or 202 + job_id for large results")
async def run_report(key: str, body: RunIn, request: Request, p: Principal = Depends(require("report.view"))):
    status, payload = await svc.run_interactive(key, body.params, p, client_ip(request))
    return JSONResponse(status_code=status, content=payload)


@router.post("/reports/{key}/export", status_code=201, summary="Export CSV / XLSX / PDF (separate right; audited)")
async def export_report(key: str, body: ExportIn, request: Request,
                        p: Principal = Depends(require("report.view", "report.export"))):
    return await svc.export_report(key, body.params, body.format, p, client_ip(request))


@router.post("/reports/{key}/share", summary="Share an ad-hoc report within scope (owner)")
async def share_report(key: str, body: ShareIn, request: Request, p: Principal = Depends(require("report.view", "report.build"))):
    return await svc.share(key, body.model_dump(), p, client_ip(request))


@router.post("/reports/{key}/promote", summary="Promote an ad-hoc report into the standard catalogue (reporting admin)")
async def promote_report(key: str, body: PromoteIn, request: Request, p: Principal = Depends(require("report.manage"))):
    return await svc.promote(key, body.model_dump(exclude_none=True), p, client_ip(request))


@router.post("/reports/{key}/snapshots", status_code=201, summary="Freeze a period snapshot (immutable)")
async def create_snapshot(key: str, body: SnapshotIn, request: Request,
                          p: Principal = Depends(require("report.manage", "compliance.report.signoff", any_of=True))):
    if not p.has("report.view"):
        from app.core.errors import Forbidden
        raise Forbidden("Missing permission: report.view", code="FORBIDDEN")
    return await snapshots.create_snapshot(key, body.period, body.params, p, client_ip(request))


@router.post("/reports/{key}/sign-off", summary="Freeze the period snapshot, or certify a pending one (separation of duties)")
async def report_sign_off(key: str, body: ReportSignOffIn, request: Request,
                          p: Principal = Depends(require("report.manage", "compliance.report.signoff", any_of=True))):
    if not p.has("report.view"):
        from app.core.errors import Forbidden
        raise Forbidden("Missing permission: report.view", code="FORBIDDEN")
    return await snapshots.sign_off_report(key, body.period, body.comment, p, client_ip(request))


# ---- outputs ------------------------------------------------------------------------------------------------
@router.get("/outputs", summary="My delivered / exported outputs")
async def my_outputs(p: Principal = Depends(require("report.view"))):
    return await svc.my_outputs(p)


@router.get("/outputs/{output_id}", summary="Fresh signed download link (export right, entitlement re-checked)")
async def get_output(output_id: str, request: Request, p: Principal = Depends(require("report.view", "report.export"))):
    return await svc.get_output(output_id, p, client_ip(request))


# ---- snapshots / sign-off ----------------------------------------------------------------------------------------
@router.get("/snapshots", summary="Period snapshots (org-wide scope required)")
async def list_snapshots(report_key: str | None = None, period: str | None = None,
                         p: Principal = Depends(require("report.view"))):
    return await snapshots.list_snapshots(p, report_key, period)


@router.get("/snapshots/{snapshot_id}", summary="Snapshot with frozen data + integrity check")
async def get_snapshot(snapshot_id: str, p: Principal = Depends(require("report.view"))):
    return await snapshots.get_snapshot(snapshot_id, p)


@router.post("/snapshots/{snapshot_id}/signoff", summary="Named sign-off -> compliance.certified")
async def signoff(snapshot_id: str, body: SignoffIn, request: Request,
                  p: Principal = Depends(require("report.view", "compliance.report.signoff"))):
    return await snapshots.signoff(snapshot_id, body.comment, p, client_ip(request))


# ---- reconciliation ------------------------------------------------------------------------------------------
@router.post("/reconciliation/run", summary="Reconcile report figures with source modules")
async def reconcile(p: Principal = Depends(require("report.manage"))):
    res = await snapshots.run_reconciliation()
    await svc.raudit("reconcile", p, None, extra={"checks": res["checks"], "drift": res["drift"]})
    return res


@router.get("/reconciliation", summary="Reconciliation check history")
async def reconciliation_history(status: str | None = None, _p: Principal = Depends(require("report.manage"))):
    return await snapshots.list_checks(status)


# ---- schedules ---------------------------------------------------------------------------------------------
@router.get("/schedules")
async def list_schedules(p: Principal = Depends(require("report.schedule"))):
    return await schedules.list_schedules(p)


@router.post("/schedules", status_code=201, summary="Create a schedule (runs as the owner; bursting optional)")
async def create_schedule(body: ScheduleIn, request: Request,
                          p: Principal = Depends(require("report.view", "report.schedule"))):
    return await schedules.create_schedule(body.model_dump(), p, client_ip(request))


@router.put("/schedules/{schedule_id}")
async def update_schedule(schedule_id: str, body: SchedulePatch, request: Request,
                          p: Principal = Depends(require("report.view", "report.schedule"))):
    return await schedules.update_schedule(schedule_id, body.model_dump(exclude_none=True), p, client_ip(request))


@router.delete("/schedules/{schedule_id}", status_code=204)
async def delete_schedule(schedule_id: str, request: Request, p: Principal = Depends(require("report.schedule"))):
    await schedules.delete_schedule(schedule_id, p, client_ip(request))


@router.get("/schedules/{schedule_id}/runs", summary="Run history with per-recipient delivery status")
async def schedule_runs(schedule_id: str, p: Principal = Depends(require("report.schedule"))):
    return await schedules.schedule_runs(schedule_id, p)


@router.post("/schedules/{schedule_id}/run", summary="Fire a schedule now")
async def run_schedule_now(schedule_id: str, p: Principal = Depends(require("report.view", "report.schedule"))):
    return await schedules.run_now(schedule_id, p)


@router.post("/schedules/{schedule_id}/runs/{run_id}/retry", summary="Retry the failed deliveries of a run")
async def retry_schedule_run(schedule_id: str, run_id: str, p: Principal = Depends(require("report.view", "report.schedule"))):
    return await schedules.retry_run(schedule_id, run_id, p)


# ---- distribution lists (reporting admin) ----------------------------------------------------------------------
@router.get("/distribution-lists")
async def list_distribution_lists(_p: Principal = Depends(require("report.schedule"))):
    return await schedules.list_lists()


@router.post("/distribution-lists", status_code=201)
async def create_distribution_list(body: ListIn, p: Principal = Depends(require("report.manage"))):
    return await schedules.create_list(body.model_dump(), p)


@router.put("/distribution-lists/{list_id}")
async def update_distribution_list(list_id: str, body: ListPatch, p: Principal = Depends(require("report.manage"))):
    return await schedules.update_list(list_id, body.model_dump(exclude_none=True), p)


# ---- report audit -------------------------------------------------------------------------------------------------
@router.get("/audit", summary="Report run / export / distribution audit")
async def report_audit(report_id: str | None = None, actor: str | None = None, limit: int = Query(100, ge=1, le=500),
                       p: Principal = Depends(require("report.manage"))):
    return await svc.audit_log(p, report_id, actor, limit)
