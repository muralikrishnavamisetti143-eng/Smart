# Module 11 — Reports, Analytics & Dashboards — Backend Digest

Source: `11-reports-analytics.txt` (all 22 sections read). This is a **read-only** insight layer. It owns metadata (definitions, schedules, runs, outputs, snapshots, audit) but no transactional data.

## 1. Purpose and boundaries

**Owns:**
- Role-based dashboards: KPI tiles, charts, watch/alert tiles, mini-tables, drill-down.
- The governed standard report catalog.
- Statutory/compliance reports on locked, certified, versioned templates.
- The ad-hoc report builder over a governed semantic layer.
- Scheduling, export (PDF, Excel, CSV), distribution (email, portal, mobile), bursting, and retention of generated outputs.
- Governance: row/column security, scoping, PII masking, and an audit of runs and exports.
- A reporting data store (read replica / warehouse plus semantic layer) and caching.

**Does NOT own:**
- Data entry or correction. Fixes happen in the source module and flow back on the next sync.
- Any module business logic (payroll calculation, accrual, attendance validation, expiry logic, statutory rates).
- Permissions. It inherits them and only adds restrictions.
- Raw SQL or direct DB access for end users.
- Replacing an enterprise BI tool. An external BI tool, if any, consumes the semantic layer.
- Non-HR warehousing.
- Notification text, templates and routing (M7).

**Never queries live operational DBs.** It reads only the synced read-only store.

**Boundary rule:** if a number can be seen in a module's own screen, it can be reported here under the same permissions, and never more.

## 2. Roles and permission keys

**No permission key strings are defined in the spec.** Access is inherited from the source modules and Company Admin. Rights that must be modelled as distinct grants:
- view/run
- **export** (separate right)
- **schedule** (separate right)
- build (report author)
- certify/sign-off
- reporting admin: change control of datasets/metrics, compliance templates, distribution lists, and promotion of ad-hoc reports into the catalog

Permission key names need to be defined: Confirm.

| Role | Dashboard | Reports | Data scope |
|---|---|---|---|
| Employee | My Workspace (my attendance, leave balance, latest payslip, goals) | own records | self |
| Manager / Team Lead | Team (attendance %, coverage/gaps, pending approvals, appraisal progress) | team operational | own team / reporting line |
| Department / Facility Head | Department (headcount, turnover, overtime, coverage) | departmental | own department(s)/facility |
| HR Officer / HR Admin | HR Operations | Core HR, leave, recruitment, performance, turnover | assigned facilities |
| Payroll Officer | Payroll (cost, variance, statutory) | payroll summaries and statutory outputs | payroll groups in scope |
| Compliance Officer | Compliance (licence/credential expiry, mandatory training) | compliance and audit | facilities in scope |
| Facility Admin | Facility operations | all facility reports | own facility |
| Super Admin / HR Head | Organisation | all; builder and schedule admin | all facilities |
| Report Author (power user) | – | build/save/share ad-hoc | as granted |

The builder is granted to HR analysts, facility admins, compliance and payroll. Ordinary employees and managers do not build.

**Mechanics:**
- **Row-level security:** filter by facility/department/reporting-line scope **before aggregation**. Forbidden rows are never read.
- **Column-level security / PII masking:** salary, bank, national ID and health-adjacent fields are shown only if permitted in the source module. Otherwise they are omitted or redacted server-side ("never sent then hidden").
- **No escalation through aggregation:** small-cohort suppression below a configured threshold (the value is TBD).
- **Scope is re-checked on every execution:** saved/shared reports and dashboards re-apply the viewer's current scope.

## 3. Data model (MongoDB, owned)

| Collection | Fields |
|---|---|
| `dashboards` | `_id`, `role`, `owner`, `name`, `widgets[]`, `layout`, `is_template`, `scope_rules` |
| `widgets` | `_id`, `dashboard_id`, `type` (`kpi`/`chart`/`table`/`alert`), `metric`, `dimension`, `filters`, `viz`, `refresh` |
| `report_definitions` | `_id`, `code`, `name`, `category` (`standard`/`compliance`/`adhoc`), `dataset`, `columns[]`, `params[]`, `locked`, `version`, `effective_from`, `owner`, `shared_with[]` |
| `datasets` | `_id`, `name`, `subject_area`, `metrics[]`, `dimensions[]`, `source_mapping`, `security_rules`, `pii_fields[]` |
| `scheduled_reports` | `_id`, `report_id`, `cadence`, `params`, `run_as`, `burst_by`, `distribution_list_id`, `formats[]`, `next_run`, `active` |
| `report_runs` | `_id`, `report_id`, `schedule_id?`, `params`, `requested_by`, `status`, `started_at`, `finished_at`, `row_count`, `source_versions`, `error?` |
| `generated_outputs` | `_id`, `run_id`, `format`, `storage_ref`, `size`, `scope`, `retain_until`, `watermark?` |
| `distribution_lists` | `_id`, `name`, `members[]` (users/roles), `facility_scope` |
| `report_snapshots` | `_id`, `report_id`, `period`, `data_ref`, `certified_by?`, `certified_at?`, `template_version` |
| `report_audit` | `_id`, `actor`, `action`, `report_id`, `params`, `scope`, `at`, `output_id?` |

**Indexes:**
- `report_runs`: (`report_id`, `started_at`) and `status`
- `scheduled_reports`: `next_run` + `active`
- `generated_outputs`: `retain_until` (purge) and `run_id`
- `report_audit`: (`actor`, `at`) and (`report_id`, `at`)
- `report_snapshots`: (`report_id`, `period`) **UNIQUE**

**Enums and values:**
- `widgets.type`: kpi | chart | table | alert
- `report_definitions.category`: standard | compliance | adhoc
- `formats`: pdf | excel | csv
- `cadence`: daily | weekly | monthly | period-end | one-off
- `report_runs.status` values are not enumerated. Implied: queued/running/succeeded/failed/partial, because "a partial delivery never marks the run fully successful".
- `report_audit.action`: run | view | export | schedule | certify | distribute | share

**References and embedding:**
- Widgets live in their own collection **and** `dashboards.widgets[]`. Clarify: an array of ids, or embedded.
- `generated_outputs.storage_ref` points to file storage.
- `snapshots.data_ref` points to the stored snapshot data.

**Not modelled in the spec but needed:**
- per-recipient delivery status (needed by `GET /schedules/{id}/runs`)
- KPI threshold/alert definitions (for `kpi.threshold_breached`)
- report job records (`job_id` may be the `report_runs._id`)
- the sign-off/release record (partly covered by snapshot `certified_by`/`certified_at`)
- user dashboard personalisation storage

**Reporting store (not owned):**
- A read replica / warehouse synced via CDC, event stream or batch.
- Each sync records a data-version.
- Money is exact decimals (consistent with Payroll's Decimal128).
- Periods and timezones are normalised at sync.

## 4. State machines / lifecycles

**Report run**
- Requested (interactive, or fired by schedule) → running (inline, or async job on Celery) → succeeded / failed / partial-delivery.
- Each run records `source_versions` and `row_count`.
- Delivery is tracked per recipient. Failures are retried with backoff, and the owner is notified via `report.delivery_failed`.

**Interactive vs job**
- Small results return inline.
- Over the row cap or the cost budget, the request becomes a job (202 + `job_id`). The client polls `/reports/jobs/{job_id}` or gets a `report.ready` notification.
- On timeout the run stops gracefully. Nothing partial is presented as complete.

**Compliance output**
- Generated on a locked template version → `compliance.signoff_required` → named sign-off (payroll/compliance officer) → certified/released (`compliance.certified`) → snapshot immutable.
- Releases and recipients are recorded.

**Template version**
- A new version is published with `effective_from`.
- Past outputs stay reproducible on the version in force at the time.

**Ad-hoc report**
- private → shared (with roles/users within the author's scope) → optionally promoted to the standard catalog by an admin (reviewed, named, documented).

**Generated output**
- created with `retain_until` → purged after the retention window.
- Compliance outputs have a longer retention.

**Schedule:** `active` true/false; `next_run` advances after each fire.

## 5. API endpoints (base `/api/v1/reporting`)

All endpoints are read-oriented except CRUD on definitions and schedules the user owns. Scope is enforced server-side before any query.

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET | `/dashboards` | role template + personal dashboards | authenticated, scoped |
| GET | `/dashboards/{id}` | definition with widgets and layout | scoped |
| GET | `/dashboards/{id}/widgets/{wid}/data?period=&facility=&dept=` | computed tile/chart data | scoped (RLS/CLS) |
| PUT | `/dashboards/{id}` | save personalisation (reorder/hide tiles, defaults) | owner; admin sets mandatory tiles |
| GET | `/reports?category=standard\|compliance\|adhoc` | catalog the user may run | scoped |
| GET | `/reports/{id}` | definition, params, column metadata | scoped |
| POST | `/reports/{id}/run` | body `{params, scope, format?}`; inline result or `{job_id}` | run right |
| GET | `/reports/jobs/{job_id}` | status; on success returns data or `output_id` | requester |
| GET | `/outputs/{output_id}` | download artifact | **export right**, entitlement re-checked |
| GET | `/datasets`, `/datasets/{id}` | governed datasets (security-filtered) | report author |
| POST | `/reports/adhoc/preview` | validate and preview (capped rows) | report author |
| POST | `/reports/adhoc` | save ad-hoc report | report author |
| PUT | `/reports/adhoc/{id}` | update ad-hoc report | owner |
| POST | `/reports/{id}/share` | share within scope | owner |
| GET, POST, PUT, DELETE | `/schedules` | manage schedules (cadence, params, burst, formats, distribution list) | **schedule right** |
| GET | `/schedules/{id}/runs` | run history with per-recipient delivery status | schedule owner/admin |
| GET, POST, PUT | `/distribution-lists` | manage recipient groups | reporting admin |

**Not listed but implied:** sign-off/certify, promote to catalog, KPI threshold configuration, My Reports (delivered outputs), snapshot creation (system), and dataset/template admin CRUD.

**Errors:**

| Code | Meaning |
|---|---|
| 403 | scope or export denial |
| 404 | out-of-scope id (do not leak existence) |
| 409 / 422 | invalid builder query |
| 413, or 202 + job | oversized result |

**Other conventions:**
- Pagination and row caps everywhere.
- Every run/export/distribute writes to `report_audit`.

## 6. Business rules and validations

1. **Reconcile to source.** Every figure equals the owning module's figure for the same parameters. A mismatch is an incident and raises `reconciliation.drift`; the affected measure is flagged rather than published wrong.
2. **Read-only.** Nothing is created, edited or corrected here.
3. **RBAC is inherited and never widened.** Scope is facility/department/reporting line.
4. **Aggregation never reveals** an individual value the user couldn't open directly. Small-cohort suppression applies per policy and threshold.
5. **PII masking** happens in the query layer, never the UI.
6. **Export and schedule are separate rights** from view.
7. **Compliance templates are locked**, change-controlled and versioned. Users supply only parameters (period/scope).
8. **Snapshots are immutable.** Re-running a closed period gives identical results on the template version then in force.
9. **Each run records `source_versions`.**
10. **Freshness is explicit.** There is a last-updated marker, and stale data is never presented as live. Critical/compliance reads bypass the cache or require a fresh snapshot.
11. **Scope is re-checked on every run.** A permission change takes effect immediately (zero rows, refused drill-down).
12. **Sharing shares the report, not the data.** Each viewer sees their own scope; a narrower scope may give an empty result by design.
13. **Guardrails:** row caps, query-cost limits and async execution. Oversized interactive requests become jobs.
14. **Retention:** outputs are purged after the window. Compliance outputs have their own, longer retention.
15. **Everything is audited** immutably: run, view, export, certify, distribute, schedule, share, with params and scope.
16. **Divide-by-zero** renders as "—", not NaN.
17. **Period boundaries:** facility timezone; each record falls in exactly one period, matching the source.
18. **Money** is summed only within a currency. Cross-currency totals are shown per currency and never combined.
19. **Sensitive exports** are watermarked with the requester and timestamp. A stored output re-checks the viewer's entitlement, and files carry only the data the requester was entitled to at run time.
20. **Partial/failed source sync:** show a "data as of" banner, refuse compliance runs until the sync completes, and never mix versions.
21. **Schedule scope:** a schedule runs as `run_as` (the owner's permissions), with params and scope fixed at schedule time. Bursting gives each recipient only their slice. An empty burst slice gets a "nothing to report" output or is skipped, per schedule policy.

## 7. Events and integrations

**Emitted** (rendered by M7's notification service; shown in-app and on mobile via ESS):
- `report.ready`
- `report.delivery_failed`
- `report.shared`
- `kpi.threshold_breached` (examples: coverage below target, overtime over budget, credential-expiring count rising), sent only to the responsible role
- `compliance.certified`, `compliance.signoff_required`
- `reconciliation.drift` (to reporting admins)

Compliance sign-off and drift alerts may be non-optional notifications.

**Consumed:**
- Domain change / sync events, which drive ETL and cache invalidation.
- Period-close events (payroll close, month-end), which trigger snapshot creation.
- Permission-change events from M7, which trigger scope re-evaluation.

**Integrations** (all one-way reads into the store):

| Source | Data |
|---|---|
| Core HR | employee master, org/position, lifecycle movement, documents |
| Payroll | cost, variance, statutory liabilities, overtime cost |
| Attendance | worked hours, lateness, absence, overtime |
| Devices & Kiosks | capture-channel health, device status |
| Shifts & Roster | published roster, coverage/gaps, differentials, swap log, fatigue-rule adherence (rest periods, consecutive nights, hour caps) |
| Leave | balances, liability, applications, encashment |
| Company Admin | RBAC, facility/department master, policies, audit service (the basis for scoping) |
| Recruitment | requisitions, funnel, time-to-fill, source |
| Performance | ratings, appraisal progress, training and certification status |
| ESS / Mobile | app adoption telemetry (active devices, version spread, login success, push delivery/opt-in rates, offline-sync failures, crash/ANR) |
| **Document & Compliance (M12)** | credential/licence expiry and training-expiry data; certified compliance status is M12's and **must reconcile** |

**Outbound:** the mobile app (M10) surfaces role dashboards (a condensed tile list), a few key reports (my attendance, team coverage, leave liability) and delivered outputs. Building and full schedule management are web-only.

## 8. Background jobs / schedulers

- **Celery/Redis workers:** heavy, scheduled and bursting runs, producing `report_runs` and `generated_outputs`, and emitting ready/failed events. Workers scale horizontally.
- **Scheduler:** polls `scheduled_reports` (`next_run` + `active`), resolves bursting into per-recipient scoped runs, and dispatches distribution.
- **ETL sync:** CDC, event stream or batch into the reporting store. Each sync records a data-version, which invalidates the Redis cache.
- **Snapshot writer:** runs at period boundaries (payroll close, month-end).
- **Reconciliation checker:** compares key totals against the source and alerts on drift beyond tolerance (the tolerance is TBD).
- **Retention purge** of `generated_outputs` by `retain_until`.
- **Delivery retry** with backoff.
- **KPI threshold evaluator.** Implied; its cadence is not specified.
- **Example:** a Monthly Board Pack runs at period-end after payroll close, renders a PDF and emails the leadership list. A Licence Expiry report bursts weekly to each facility's compliance lead.

## 9. Edge cases, security, non-functional

**Query layer (semantic):**
- Expands metrics and dimensions.
- Injects RLS/CLS and masking.
- Builds MongoDB `$match → $group → $project` pipelines (or warehouse SQL).
- Uses pre-aggregated roll-ups.
- This is the single place a metric is defined.

**Caching:** Redis, keyed by (report, params, scope, data-version). Invalidated on sync/snapshot or TTL.

**Security:**
- Least-privilege, read-only credentials to the store.
- Encryption in transit and at rest.
- Audit goes to M7's append-only, hash-chained audit service, in addition to `report_audit`.
- Audit and snapshots are tamper-evident.
- Charts are downsampled server-side.

**Edge cases:**
- Huge result: convert to a job and offer to narrow scope or schedule.
- Export too large: run as a job and deliver a download.
- Empty result: show "no data for these parameters".
- Out-of-scope drill-down: "not available".

**Non-functional:**
- Dashboards and common reports must return within budget from cache.
- Reporting must not degrade live operations.
- Accessibility: data-table fallback for charts.

## 10. Open questions, Confirm items, biometric

**Open questions in the spec:**
- Built-in vs external BI (and which tool).
- Store technology (MongoDB replica vs warehouse vs both), sync mechanism and cadence.
- Which dashboards need near-real-time data, and the freshness SLAs.
- Retention windows and purge rules (operational vs compliance).
- Exact statutory formats and region-specific returns.
- Small-cohort threshold and per-field masking policy.
- Who signs off the initial catalog and metric definitions.
- Localisation.

**Gaps found while digesting:**
- No permission key strings.
- No `report_runs.status` enum.
- No per-recipient delivery collection.
- No threshold-config collection.
- No sign-off/promote endpoints.
- `dashboards.widgets[]` vs the separate `widgets` collection is ambiguous.
- Reconciliation tolerance is unspecified.

**Biometric:** none processed. The spec states this explicitly as an assumption, consistent with geo-fenced attendance. There are no conflicts.
