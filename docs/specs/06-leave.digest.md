# Module 6 — Leave Management — Backend Digest

Source: 06-leave.txt (22 sections, read in full). FastAPI + Pydantic + Motor/MongoDB; REST under `/api/v1`, JWT, role + team scope. Apply/approve/cancel transactional and write the ledger; accrual as background job.

## 1. Purpose and boundaries

**Owns:**
- A. Leave types & policies: configurable types; entitlement, accrual, carry-forward, eligibility, notice, documents, effective-dated.
- B. Accrual, balances & encashment: accrual engine, ledger-based balances, carry-forward/lapse, comp-off, encashment day computation.
- C. Holiday calendar & weekly-offs: per-facility holidays, optional/restricted pool, shift-aware weekly-offs (sourced from roster).
- D. Apply & approval workflow: self-service, multi-level approval, half-day/hourly, cancellation.
- E. Roster-aware coverage: show rostered shifts + coverage impact at approval; free shifts on approval; team calendar; concurrency limits.

**Produces:** approved paid/unpaid days (Attendance, Payroll: payable days, LOP); coverage gap / freed shift (Shifts); encashment days + rate basis (Payroll); balances/status/team calendar (ESS).

**Does NOT own:** recording attendance or deriving LOP from punches (Module 3); building/covering the roster, open-shift/swap flow (Module 5); pay calculation & encashment payout money (Module 2); identity (Core HR); medical document storage (Core HR private document vault, Module 1). Dashboards owned by Reports module.

## 2. Roles and permission keys

Roles: Super Admin, HR Manager, Dept Head / Manager, Employee.

| Action | Super Admin | HR Manager | Dept Head/Manager | Employee |
|---|---|---|---|---|
| Apply for leave | - | On behalf | On behalf | Y (self) |
| View own balance & requests | Y | Y | Y | Y (self) |
| Approve / reject leave | Y | Y | Y (own team) | - |
| View team leave calendar | All | All | Own dept | Team (view) |
| Configure leave types & policies | Y | Y | - | - |
| Configure holiday calendar | Y | Y | - | - |
| Adjust / correct balance | Y | Y | - | - |
| Approve comp-off / encashment | Y | Y | Recommend | Request |
| Cancel approved leave | Y | Y | Y (own team) | Y (own, before start / per policy) |
| View leave reports | All | HR scope | Dept scope | Self |
| View audit log | Y | Y (HR scope) | Own team | - |

**Permission keys (exact):** `leave.apply.self`, `leave.approve`, `leave.policy.configure`, `holiday.configure`, `balance.adjust`, `leave.cancel`, `encashment.approve`.
- Facility/team-scoped. Approval follows configured route (reporting manager, then HR/dept head). Self-approval forbidden.
- Data scope: manager sees/approves only own team; employees see own requests/balances and team calendar (names + off dates, NOT reasons); HR sees all within assigned facilities.
- No key named for "apply on behalf", comp-off request/recommend, or report access (see Open Qs).
- Confidentiality: sensitive leave (medical, maternity, sick) may hide reason/medical detail from manager (dates + type only) per policy.

## 3. Data model (MongoDB)

**leave_types** — `code`, `name`, `paid`, `encashable`, `half_day_allowed`, `facility_scope`
- Typical types (configurable): Casual, Sick, Earned/Privilege, Maternity, Paternity, Bereavement, Comp-off, Leave without pay (LWP), Quarantine/medical isolation, Academic/conference.

**leave_policies** — per type, effective-dated/versioned
- `type_code`, `entitlement`, `accrual` (`method`, `rate`), `carry_forward_cap`, `eligibility`, `min_notice`, `docs_required`, `effective_from`
- Further policy settings described but without field names: entitlement by grade/employment type; accrual method monthly/annual/up-front, pro-rata, accrual start (DOJ/confirmation), probation gate; lapse rule; max at once; half-day/hourly allowed + fraction; blackout dates; negative-balance allowed + limit; docs required beyond N days; encashable rate basis + payroll component; approval route (single/multi-level chain); comp-off expiry window; sandwich policy; tenure gate.
- Assigned to employees via grade/employment type; can vary by facility.

**leave_balances** — cache of ledger; `employee_id`, `type_code`, `balance`, `as_of`
- UNIQUE (`employee_id` + `type_code`). Rebuildable from ledger.

**leave_ledger** — append-only, source of truth
- `employee_id`, `type_code`, `delta`, `reason` (enum: `accrual` / `leave` / `cancel` / `adjust` / `carryforward` / `lapse` / `encash`), `ref`, `timestamp`, `actor`
- Index: (`employee_id` + `type_code` + `timestamp`). Opening balances imported as explicit ledger entries during migration (reason value for opening not enumerated — likely `adjust`).

**leave_requests** — `employee_id`, `type_code`, `start_date`, `end_date`, `days`, `half_day`, `reason`, `attachment_id`, `status`, `approvals[]`, `roster_impact`
- `status`: pending / approved / rejected / cancelled (from UI states; multi-level implies intermediate step tracking in `approvals[]`).
- `roster_impact.shifts_released` references Shifts roster_assignments.
- `days` decimal (half-day = 0.5). `attachment_id` -> Core HR document vault.
- Indexes: (`employee_id` + `start_date`); `status`; guard against overlapping approved leave per employee.
- Hourly leave: no field for hours. Client request id for idempotent apply: no field named.
- Document shape sample blank in source.

**holiday_calendars** — `facility_id`, `year`, `holidays[]` (`date`, `name`, `type`: `public` / `optional`); index (`facility_id` + `year`). Optional-holiday selections per employee: no collection named.

**comp_offs** — `employee_id`, `earned_ref`, `days`, `expiry`, `status`

**accrual_runs** — job log/idempotency guard: `period`, `policy_scope`, `status`, `entries_count`

Plus: outbox, audit log, concurrency-limit config (max N of a role off per day per department).

## 4. State machines / lifecycles

**Leave request:** submitted (`pending`, `leave.applied`) -> advances through configured approver chain (each level `approve`) -> `approved` (final: ledger deduction + release rostered shifts, transactional; `leave.approved`) | `rejected` at any level (stops, reason required; `leave.rejected`). `approved` -> `cancelled` (employee before start/per policy, manager own team, HR/admin; exact balance reversal + restore shifts; `leave.cancelled`). Cancellation of pending presumably allowed (not stated). After payroll lock: correction next cycle (`PERIOD_LOCKED`). Approver unavailable -> delegation/escalation (Confirm). Spec says approval "deducts (or reserves then deducts)" — reservation at apply time is an option to confirm.

**Comp-off:** earned (from approved extra/holiday duty in Attendance/Shifts; approval by HR/admin, manager recommends, employee requests) -> credited (`compoff.earned`) -> redeemed as leave (`compoff.redeemed`) | expired/lapsed after window (cannot redeem).

**Balance movements:** accrual (+), leave (-), cancel (+exact), adjust (+/-), carryforward, lapse (-), encash (-).

**Accrual run:** per period; status tracked; re-run is no-op.

**Policy/holiday calendar:** effective-dated versions.

## 5. API endpoints

| Method & path | Purpose | Permission (derived) |
|---|---|---|
| GET/POST/PATCH /leave/types | Manage types | `leave.policy.configure` |
| GET/POST/PATCH /leave/policies | Manage policies | `leave.policy.configure` |
| GET /leave/balances/me | Own balances | self |
| GET /leave/balances/{employeeId} | Balance (permitted) | scope |
| POST /leave/requests | Apply (returns balance + roster impact) | `leave.apply.self` (or on-behalf) |
| GET /leave/requests/mine | My requests | self |
| GET /leave/requests/queue | Approval queue | `leave.approve` |
| POST /leave/requests/{id}/approve | Approve (advances route) | `leave.approve` |
| POST /leave/requests/{id}/reject | Reject | `leave.approve` |
| POST /leave/requests/{id}/cancel | Cancel (reverses balance, restores shifts) | `leave.cancel` / self |
| GET /leave/calendar/team | Team leave calendar | scope |
| GET/POST /holidays | Holiday calendar per facility/year | `holiday.configure` for POST |
| POST /comp-offs | Comp-off earn | (no key) |
| POST /comp-offs/{id}/redeem | Redeem comp-off | self |
| POST /leave/encashment | Compute encashment (to Payroll) | `encashment.approve` |
| POST /leave/balance-adjust | HR balance correction (ledger entry) | `balance.adjust` |
| GET /leave/reports/{key} | Balance, availed, liability, etc. | scoped |

Samples "apply" and "approve" blank in source. Missing: optional-holiday selection endpoint, ledger view endpoint (UI "Balance management" shows ledger), comp-off approve, accrual trigger/admin endpoint.

**Error codes:** `INSUFFICIENT_BALANCE`, `OVERLAPPING_LEAVE`, `NOT_ELIGIBLE`, `MIN_NOTICE`, `PERIOD_LOCKED`, `FORBIDDEN`. Days computed excluding holidays/weekly-offs; apply idempotent per client request id.

## 6. Business rules and validations (Section 16 numbering)

1. Balance via ledger only; `leave_balances` is reconcilable cache; BalanceLedgerService is the ONLY writer.
2. No overlapping approved leave per employee; prevented at write time.
3. Days charged exclude holidays and weekly-offs (per policy); those are not LOP. Example: Mon–Fri with Wed holiday = 4 days.
4. Balance sufficiency: exceeding blocked unless policy permits negative/advance within limit; LWP needs no balance, becomes LOP.
5. Eligibility (grade/type/tenure/probation) and minimum notice enforced.
6. Accrual per policy, pro-rated for mid-period join/exit, idempotent per period. Example: 1.5 earned days/month.
7. Carry-forward cap at year-end; excess lapses as ledger entry.
8. Cancellation restores exact deducted balance and released shifts.
9. Roster coverage shown at approval (rostered shifts + warning if below minimum); approving frees shifts.
10. Approval route: advance through chain; any rejection stops with reason; no self-approval.
11. Half-day/hourly only where type permits; charged at configured fraction.
12. Locked-period correction: cancellation/adjustment after payroll lock -> correction next cycle, never silent edit.
13. Encashment: only encashable types; module computes days + rate basis; Payroll pays.
14. Confidentiality of sensitive reasons per policy.
15. Audit: application, approval/rejection, cancellation, accrual, carry-forward/lapse, adjustment, encashment with actor + before/after.

Additional:
- Policy validation: monthly x 12 reconciles to annual where both set; carry-forward cap cannot exceed entitlement rules; eligibility references valid Core HR grades/types; encashable type must map to a payroll component.
- Apply checks: eligibility, balance, overlap, notice; docs required beyond N days (sick); max at once; blackout dates.
- Employee uses own facility's holiday calendar; optional-holiday selection capped per pool.
- Weekly-offs come from the roster (Module 5), not fixed Sunday.
- Sandwich policy configurable (Confirm).
- Payable days = present + paid leave + holidays + weekly-offs - LOP (consumed by Payroll via Attendance).
- Coverage impact uses roster's required headcount; where no roster exists, impact informational.
- Over-concurrency limits (max N staff of a role off same day) warn or block; configurable per department/role.
- Approver options: approve and arrange cover; approve with an open shift raised; reject.
- Back-dated leave allowed per policy with approval.
- Negative-balance type at exit: recovered/settled in F&F.
- Comp-off expired cannot be redeemed.
- Transactions: request + ledger + roster impact commit atomically. Concurrent apply/approve: optimistic concurrency + overlap guard.

## 7. Events and integrations

**Emitted:** `leave.applied`, `leave.approved`, `leave.rejected`, `leave.cancelled`, `balance.accrued`, `compoff.earned`, `compoff.redeemed`, `leave.encashed` (outbox).
| Event | Consumers |
|---|---|
| `leave.approved` | Attendance (paid days), Shifts (free shift), Payroll |
| `leave.cancelled` | Attendance, Shifts (restore), Payroll |
| `leave.applied` | Approver, Audit |
| `balance.accrued` | Employee, Reports |
| `compoff.earned` / `compoff.redeemed` | Employee, Payroll |
| `leave.encashed` | Payroll (F&F / year-end) |
(`leave.rejected` consumers not listed.)

**Consumed / inputs:**
- Core HR: employee, department, grade, employment type, DOJ/confirmation/probation, reporting manager, facility; reacts to transfer and separate (separation triggers exit encashment / F&F). Document vault for medical certificates.
- Shifts (Module 5): rostered shifts for the dates, required headcount/coverage rules (synchronous read for roster impact), weekly-offs (actual off-days), release/restore of shifts.
- Attendance/Shifts: extra/holiday duty for comp-off earning.
- Payroll: payroll lock status (for `PERIOD_LOCKED`).

**Outputs:** Attendance — approved paid/unpaid days (incl. half-day); Shifts — freed/restored shifts; Payroll — payable/unpaid days, encashment (days + rate basis), comp-off; ESS — balances, status, team calendar.

**Notifications:** Leave request to approve -> approver (push, in-app, email); Decision -> requester (push, in-app); Coverage warning -> approver (in-app); Balance accrued -> employee (in-app); Low balance -> employee (in-app); Leave starts tomorrow -> employee + manager (push); Carry-forward/lapse -> employee (in-app, email); Encashment processed -> employee (in-app). Async, dedupe per recipient/event, safe retries.

## 8. Background jobs / schedulers

- Accrual engine (periodic, e.g. monthly; annual/up-front; on confirmation) — idempotent via `accrual_runs`, pro-rata, probation gates; ledger entries; `balance.accrued`.
- Year-end carry-forward (capped) + lapse job.
- Comp-off expiry job (mark lapsed).
- "Leave starts tomorrow" daily notification; low-balance notification.
- Exit encashment on separation event; year-end encashment.
- Outbox publisher with retries.
- Balance cache rebuild/reconciliation (implied).
- Escalation/delegation of stale approvals (Confirm).

## 9. Edge cases, security, non-functional

- Overlap -> `OVERLAPPING_LEAVE`; insufficient -> `INSUFFICIENT_BALANCE`.
- Holiday/weekly-off in span excluded. Half-day on rostered shift = 0.5; blocked if type disallows.
- Late approval vs published roster: shift becomes gap, manager alerted, coverage re-checked.
- Cancellation after payroll lock: balance/shift restored; pay via arrears next cycle.
- Double accrual run: no double-credit. Mid-cycle join/exit: pro-rata.
- Timezone: org timezone; boundary-safe day counting.
- Downstream event failure: outbox + retry; idempotent consumers.
- Security/privacy: health data sensitive — minimisation, access limits, retention per policy; medical docs in private vault shown only to permitted roles; no medical reasons or document contents in logs; reports mask sensitive reasons. Balance adjustments HR/admin only, audited. Ledger = business audit; system audit log covers configuration and access.
- Reports: Leave balance, Leave availed, Pending approvals (with age), Leave liability (monetary value — needs salary/rate data from Payroll), Encashment (days and value), Absence/LOP, Comp-off, Holiday calendar (printable), Team leave calendar, Carry-forward/lapse. Reconcile to ledger; exports audited (Excel/PDF/CSV).
- Days as decimals; use Decimal to avoid float drift in ledger sums.

## 10. Open questions / Confirm items; biometric

Spec Confirm items: leave types & entitlements per grade/employment type; accrual method, start, probation gate, pro-rata rule; carry-forward caps and lapse; encashment types/timing/rate basis; half-day/hourly types and fraction/units; negative/advance types and limit; holiday calendars, optional pools and limits; weekly-off determination & sandwich policy; approval routes, delegation/escalation; comp-off earning rule, expiry, approval; concurrency limits; documents required and confidentiality rules (incl. manager visibility of sick/maternity reasons).

Gaps noticed:
- Reserve-at-apply vs deduct-at-approval not decided ("deducts (or reserves then deducts)").
- No field for hourly leave units, client request id, cancellation reason, payroll-lock/correction flag, optional-holiday selections.
- No permission keys for on-behalf apply, comp-off earn/approve, reports; `encashment.approve` covers comp-off approval per role table wording ("Approve comp-off / encashment").
- Leave liability and encashment "value" in reports need monetary rates; spec says Payroll computes money — clarify source.
- Weekly-off dependency on roster: if employee has no published roster for the dates, how are weekly-offs determined? (Coverage is "informational" without roster, but day-counting needs a fallback.)
- Event naming: Shifts module needs leave approvals; this spec's `leave.approved` must carry dates, half-day and `roster_impact.shifts_released`.
- Sample payloads (apply/approve/leave_request shape) blank in source.

Biometric: no mention of biometrics; no conflict with "no biometric attendance".
