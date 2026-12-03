# Module 11 — Reports, Analytics & Dashboards — Frontend Digest

Source: `specs/11-reports-analytics.txt` (all 693 lines read). Route names are suggested labels; the spec names screens, not URLs.

## 1. Purpose
The read-only insight layer over all modules: role dashboards, a governed standard report catalog, locked/certified statutory & compliance reports, a self-service ad-hoc builder over a governed semantic layer, and scheduled export/distribution. It owns no transactional data; every figure reconciles to its source module and access is inherited from source RBAC (never widened). API base: `/api/v1/reporting`.

## 2. Roles & permissions
| Role | Dashboard | Reports they can run | Data scope |
|---|---|---|---|
| Employee | Personal dashboard ("My Workspace": my attendance, leave balance, payslip, goals) | Own records only | Self |
| Manager / Team Lead | Team dashboard (attendance, roster coverage, leave, pending approvals, appraisal progress) | Team operational reports | Own team / reporting line |
| Department / Facility Head | Department dashboard (headcount, turnover, overtime, coverage) | Departmental reports | Own department(s)/facility |
| HR Officer / HR Admin | HR operations dashboard | Core HR, leave, recruitment, performance, turnover reports | Assigned facilities |
| Payroll Officer | Payroll dashboard (cost, variance, statutory) | Payroll summaries & statutory outputs | Payroll groups in scope |
| Compliance Officer | Compliance dashboard (licence/credential expiry, mandatory-training status) | Compliance & audit reports | Facilities in scope |
| Facility Admin | Facility operations dashboard | All facility reports | Own facility |
| Super Admin / HR Head | Organisation dashboard | All reports, all facilities; report-builder & schedule admin | All facilities |
| Report Author (power user) | — | Build/save/share ad-hoc reports within their data scope | As granted |
| Reporting admin (governance) | — | Change-controls datasets/metrics, compliance templates, distribution lists; promotes ad-hoc → standard catalog | — |

Permission mechanics (UI-relevant):
- Row-level security: every query filtered by facility/department/reporting-line before aggregation.
- Column-level security & PII masking: salary, bank, national ID, health-adjacent fields only for roles permitted in source; otherwise **omitted or redacted server-side** (never sent then hidden).
- Small-cohort results may be suppressed per policy.
- **Separate grants**: view, export, schedule, build, certify/sign-off. A user may view but not export/schedule. Export/schedule controls hidden or disabled with tooltip explaining why.
- Builder granted to report authors/power users (HR analysts, facility admins, compliance, payroll); ordinary employees/managers consume only.
- No permission code strings are named in this spec.
- All run/view/export/schedule actions audited (report_audit + shared audit service).

## 3. Screens / pages (web React = full experience)
- **/reports/dashboard** — Dashboard canvas (all roles; role template + personal). Responsive grid of widgets: KPI tiles (number + trend + comparison, e.g. "Headcount 1,248 ▲ 12 vs last month", "Attendance 96.2%", "Open requisitions 18", "Overtime 412 hrs"), charts (trend lines, bar/column, donuts e.g. headcount by department, leave by type, roster coverage by ward), watch/alert tiles (licences expiring soon, uncovered shifts, pending approvals, failed punches), mini-tables (top-N e.g. departments over overtime budget, employees with credentials expiring). Global filters: period, facility, department (re-scope whole page). Each tile: last-updated marker, independent loading skeleton, cached value with refresh affordance, click-through drill-down. Personalisation: reorder/hide tiles, default facility/period (mandatory tiles set by admin can't be hidden). Active scope always visible.
- **/reports/catalog** — report catalog list filtered by `category=standard|compliance|adhoc` (only reports the user may run).
- **/reports/:id** — Report viewer: parameter panel (date range, facility, department, employment type, status; defaults to user's facility/period, pre-filtered to scope) → sortable, paginated, groupable table with subtotals, optional chart view; drill-down links (summary → detail → source module record); export buttons PDF/Excel/CSV gated by rights. Large results → async job with progress + ready notification. Virtualised tables for big sets. Empty state "no data for these parameters". "Data as of" banner if sync incomplete.
- **Compliance report view** (same viewer, locked template): parameters only (period/scope); shows template version, snapshot, sign-off status; actions generate, sign-off/certify (named role), release/distribute.
- **/reports/builder** — Ad-hoc builder (Report Author): pick dataset → drag dimensions/measures into rows/columns → filters → aggregation (sum, average, count, min/max) with subtotals/grouping → visual (table or simple chart), sort, top-N → live preview (capped rows) → save private / share with roles/users.
- **/reports/schedules** — Schedule manager: create/edit schedules (cadence, params, formats, bursting, distribution list); run history with per-recipient delivery status; retry failures. Plus distribution list management.
- **/reports/my-reports** — My Reports: delivered and saved outputs with download and re-run.
- **Mobile (via ESS)**: role dashboard as condensed tile list; key reports (my attendance, team coverage, leave liability); view/download delivered outputs. Builder and full schedule management are web-only.

UX: color-blind-safe palette, legends, axis labels, light/dark themes; numbers right-aligned; consistent currency/percent formatting; clickable aggregates visibly interactive; keyboard navigation; chart screen-reader labels with summary + data-table fallback; scalable fonts; charts downsampled server-side.

## 4. Forms
- **Dashboard global filter bar**: period, facility, department.
- **Dashboard personalisation**: tile order, hidden tiles, default facility, default period → `PUT /dashboards/{id}`.
- **Report run parameters**: date range, facility, department, employment type, status (per report; catalog lists per-domain filters in §11). Body `{params, scope, format?}`.
- **Ad-hoc builder**: dataset (select from `GET /datasets`), dimensions (facility, department, role, grade, time period, shift, employment type), measures (count, hours, cost…), filters (date range, status, employment type), aggregation enum: sum | average | count | min | max, subtotals/grouping, visual: table | chart, sort, top-N, name; share targets (roles/users within scope). Invalid query → 409/422.
- **Schedule**: report, cadence (daily, weekly, monthly, period-end, or one-off), params (fixed at schedule time), run_as (owner), burst_by (e.g. facility, manager), distribution list, formats[] (PDF/Excel/CSV), active.
- **Distribution list**: name, members[] (users/roles), facility_scope.
- **Compliance sign-off**: named sign-off action (e.g. payroll/compliance officer).
- No field-level required/validation rules are given beyond the above.

## 5. Entities & fields
- `dashboards`: `_id, role, owner, name, widgets[], layout, is_template, scope_rules`
- `widgets`: `_id, dashboard_id, type (kpi/chart/table/alert), metric, dimension, filters, viz, refresh`
- `report_definitions`: `_id, code, name, category (standard/compliance/adhoc), dataset, columns[], params[], locked, version, effective_from, owner, shared_with[]`
- `datasets`: `_id, name, subject_area, metrics[], dimensions[], source_mapping, security_rules, pii_fields[]`
- `scheduled_reports`: `_id, report_id, cadence, params, run_as, burst_by, distribution_list_id, formats[], next_run, active`
- `report_runs`: `_id, report_id, schedule_id?, params, requested_by, status, started_at, finished_at, row_count, source_versions, error?`
- `generated_outputs`: `_id, run_id, format, storage_ref, size, scope, retain_until, watermark?`
- `distribution_lists`: `_id, name, members[] (users/roles), facility_scope`
- `report_snapshots`: `_id, report_id, period, data_ref, certified_by?, certified_at?, template_version` (unique on report_id+period)
- `report_audit`: `_id, actor, action, report_id, params, scope, at, output_id?`

Enums: widget `type` = kpi | chart | table | alert; report `category` = standard | compliance | adhoc; export formats PDF | Excel | CSV; cadence daily | weekly | monthly | period-end | one-off. `report_runs.status` values not enumerated (job states implied: queued/running/success/failed; partial delivery never marks run fully successful). Money as exact decimals (Decimal128-consistent); periods/timezones normalised at sync.

## 6. Workflows / scenarios
1. **HR headcount drill**: HR dashboard (scoped) → Headcount tile 1,248 with MoM trend → by department bar chart → Nursing down → joiners/leavers detail → open leaver record in Core HR.
2. **Manager team attendance**: Team Attendance report → last month + ward → register with lateness/overtime subtotals → export Excel (has right) → drill row to Attendance punches.
3. **Compliance licence expiry**: run Licence & Credential Expiry → buckets valid / expiring-soon / expired (from Module 12) → schedule weekly burst to each facility lead → sign off month snapshot.
4. **Payroll statutory file**: after payroll close open locked template for period → reconciles to payroll run → generate authority-format file → requires their sign-off → release audited; re-run of closed period identical from snapshot.
5. **Scheduled board pack**: period-end schedule fires after payroll close → background worker → PDF → emailed to leadership list; one delivery fails → flagged + retried; run log shows per-recipient status.
6. **Ad-hoc**: analyst picks Attendance dataset → role + facility dims, overtime hours measure → last quarter → save → share with two facility heads → each sees only own facility.
7. **Permission change mid-use**: manager moves teams → old-team reports/tiles return no rows; drill-downs refused.
- **Async run flow**: `POST /reports/{id}/run` → inline data or `{job_id}` → poll `GET /reports/jobs/{job_id}` or receive `report.ready` → data or `output_id` → `GET /outputs/{output_id}`.
- **Promotion**: admin reviews ad-hoc → names/documents → promotes to standard catalog.

## 7. API endpoints (`/api/v1/reporting`)
Dashboards
- GET `/dashboards` — available dashboards (role template + personal).
- GET `/dashboards/{id}` — definition with widgets and layout.
- GET `/dashboards/{id}/widgets/{wid}/data?period=&facility=&dept=` — computed tile/chart data, scoped.
- PUT `/dashboards/{id}` — save personalisation.
Reports
- GET `/reports?category=standard|compliance|adhoc` — runnable catalog.
- GET `/reports/{id}` — definition, parameters, column metadata.
- POST `/reports/{id}/run` — `{params, scope, format?}`; small → inline, large → `{job_id}`.
- GET `/reports/jobs/{job_id}` — status; success returns data or `output_id`.
- GET `/outputs/{output_id}` — download artifact, export-right checked.
Ad-hoc builder (Report Author)
- GET `/datasets`, GET `/datasets/{id}` — security-filtered datasets with metrics/dimensions.
- POST `/reports/adhoc/preview` — validate + preview (capped rows).
- POST `/reports/adhoc`, PUT `/reports/adhoc/{id}` — save; POST `/reports/{id}/share` — share within scope.
Scheduling & distribution
- GET|POST|PUT|DELETE `/schedules` — manage schedules.
- GET `/schedules/{id}/runs` — run history with per-recipient delivery status.
- GET|POST|PUT `/distribution-lists` — recipient groups.
Conventions: paginated; row caps & query-cost limits; Celery async; errors **403** scope/export denial, **404** out-of-scope ids, **409/422** invalid builder queries, **413 / 202+job** oversized results; every run/export/distribute audited.

## 8. Business rules & validations affecting the UI
- Read-only: no create/edit of source data anywhere in UI.
- Always display active scope (facility/department/period).
- Show last-updated marker on every cached value; never present stale as live; critical/compliance reads bypass cache/fresh snapshot.
- Hide/disable export & schedule buttons without rights + tooltip explaining why; blocked export shows explanation.
- Masked columns arrive omitted/redacted — render as masked, don't expect values.
- Rates with zero denominator render "—" (never NaN/Infinity).
- Money summed within a currency; cross-currency totals shown per currency.
- Compliance templates locked: user only edits period/scope params; no column/layout editing.
- Sign-off required before release for certain compliance reports.
- Large results → async job with progress; offer narrow scope or schedule.
- Sensitive exports may be watermarked (requester + timestamp).
- Reconciliation drift → flag affected measure instead of showing a wrong number.
- Shared report with narrower viewer scope → may be empty, by design (not error).
- Builder: only curated fields; raw tables/keys never exposed.

## 9. Integrations with other modules
Reads (read-only, via synced reporting store): Core HR (employee master, org/position, movement, documents); Payroll (cost, variance, statutory liabilities, overtime cost); Attendance (hours, lateness, absence, overtime); Attendance Devices & Kiosks (capture-channel health, device status); Flexible Shift & Roster (roster, coverage/gaps, differentials, fatigue rules); Leave (balances, liability, applications, encashment); Company Administration (RBAC, facility/department master, policies, audit, notification service); Recruitment & Onboarding (requisitions, funnel, time-to-fill); Performance (ratings, appraisal progress, training & certification status); ESS/Mobile (adoption telemetry; mobile surface for dashboards/outputs); Document & Compliance (Module 12: credential/licence and training-expiry data for compliance reports). Drill-down deep-links into the owning module's screens.

## 10. Notifications & events
Emitted (delivered via Company Admin notification service, in-app/push/email):
- `report.ready` — link to output.
- `report.delivery_failed` — to owner for retry.
- `report.shared` — report shared with user/role.
- `kpi.threshold_breached` — watched KPI crossed threshold (coverage below target, overtime over budget, credentials-expiring count rising) → responsible role.
- `compliance.certified` / `compliance.signoff_required`.
- `reconciliation.drift` — to reporting admins.
Critical items (compliance sign-off, reconciliation drift) may be non-optional. Consumed: domain sync events, period-close events (snapshots), permission-change events.

## 11. Reports / dashboards / widgets — full catalogue
**Dashboards by role (§19 catalog)**
| Role | Dashboard | Headline tiles |
|---|---|---|
| Employee | My Workspace | My attendance (this month), leave balance, latest payslip, my goals/tasks |
| Manager | Team | Attendance % (& lateness), roster coverage & gaps, leave calendar, pending approvals, appraisal progress |
| HR | HR Operations | Headcount & movement, turnover, recruitment funnel, probation due, training compliance |
| Payroll | Payroll | Payroll cost, variance vs last run, statutory liabilities, overtime cost, exceptions |
| Compliance | Compliance | Licence/credential expiry buckets, mandatory-training status, audit findings |
| Facility/Org head | Organisation | Multi-facility headcount, coverage, cost, turnover, compliance side by side |
Also named in §3 roles table: Department dashboard (headcount, turnover, overtime, coverage) for Department/Facility Head; Facility operations dashboard for Facility Admin.

**Standard reports**
| Domain | Reports | Key columns / filters |
|---|---|---|
| Core HR | Headcount & movement, joiners/leavers, org/position report, employee directory, document status | Facility, dept, grade, period |
| Attendance | Daily/period attendance register, lateness & early-out, absence, overtime hours | Period, facility, dept, shift |
| Leave | Balances & liability, applications & approvals, leave calendar, encashment | Leave type, period, dept |
| Shifts & Roster | Published roster, coverage & gaps, shift differentials, swap log | Facility, ward, period |
| Payroll | Payroll summary, cost by department, variance vs last run, overtime cost | Pay period, group, dept |
| Recruitment | Requisition status, pipeline/funnel, time-to-fill, source effectiveness | Requisition, stage, period |
| Performance | Appraisal progress, rating distribution, probation due, training completion | Cycle, dept, rating |
| Turnover & workforce | Attrition rate, tenure distribution, grade/role mix | Period, facility, reason |

**Compliance / statutory reports**
| Report | Content | Controls |
|---|---|---|
| Statutory payroll outputs | Deduction/contribution returns, tax statements, bank/disbursement files | Locked template, certified, signed-off, snapshot |
| Licence & credential expiry | Valid/expiring/expired by facility & dept | From Document & Compliance, version-controlled |
| Mandatory-training compliance | Completion & expiry per role | Flags fitness-to-work gaps |
| Working-time & roster compliance | Rest-period/consecutive-nights/hour-cap adherence | From Shifts fatigue rules |
| Audit & regulatory returns | Workforce composition, accreditation & inspection packs | Multi-module, reproducible |
Named examples: "Team Attendance" standard report, "Monthly Board Pack" schedule. Mobile key reports: my attendance, team coverage, leave liability.

## 12. Edge cases & error states
- Over row cap → async job; UI offers narrow scope or schedule.
- Timeout → graceful stop with guidance (reduce range/scope, run as job); never show partial as complete.
- Export too large → job → downloadable output.
- Stale cache → last-updated; compliance bypasses cache.
- Partial/failed sync → "data as of" banner; compliance runs may be refused until sync completes.
- Reconciliation mismatch → measure flagged.
- Permission revoked → zero rows, refused drill-down.
- Out-of-scope drill-down → graceful "not available".
- Empty → "no data for these parameters".
- Zero denominator → "—".
- Timezone/period boundaries → facility timezone.
- Multi-currency → per-currency totals.
- Distribution failure → per-recipient log, owner notified, retry with backoff; partial delivery ≠ success.
- Burst with empty slice → "nothing to report" output or skipped per policy.
- HTTP: 403, 404, 409/422, 413, 202+job.

## 13. Open questions / TBDs
- Built-in vs external enterprise BI (which tool, consuming semantic layer)?
- Store: MongoDB read replica, analytical warehouse, or both; sync mechanism (CDC/event/batch) and cadence.
- Which dashboards near-real-time vs scheduled; freshness SLAs.
- Retention windows for outputs and snapshots; purge rules.
- Exact regulator statutory formats; country/region returns.
- Small-cohort suppression threshold; per-field masking policy.
- Who owns/approves the initial catalog and metric definitions.
- Localisation: languages and locale formatting.

## 14. Inconsistencies noticed
- Biometrics: only mention is the assumption "No biometric data is processed" — consistent.
- Dashboard catalog (§19) lists 6 dashboards; §3 roles table additionally names a "Department dashboard" (Department/Facility Head) and "Facility operations dashboard" (Facility Admin) not in the catalog; §19 merges "Facility/Org head" into "Organisation".
- §15 source table omits Document & Compliance (Module 12) although §7/§15 text says it supplies credential/training-expiry data; mandatory-training is sourced from Performance in §15 but Module 12 also tracks certification expiry — confirm which is the source for the Mandatory-training compliance report.
- Bucket naming varies: "valid / expiring / expired" vs "valid / expiring-soon / expired"; Module 12 adds "restricted".
- `[[hospital-hrms-project]]` wiki-link artefacts appear in the text.
- Manager dashboard: §5 includes "leave calendar" and "team attendance & lateness", §19 headline tiles omit leave calendar.
- `report_runs.status` values and job statuses are not enumerated.
- Header date blank ("Prepared by Krishns ·").
