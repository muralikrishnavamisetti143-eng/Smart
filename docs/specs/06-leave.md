# Module 6 — Leave Management — Frontend Digest

## 1. Purpose
Self-service leave requests governed by configurable policy: leave types & policies, ledger-based accrual/balances/carry-forward/comp-off/encashment, holiday calendar & shift-aware weekly-offs, multi-level apply/approve workflow, and **roster-aware coverage** (approver sees shift/coverage impact; approval frees rostered shifts). Feeds Attendance and Payroll (paid/unpaid days, LOP, encashment).

## 2. Roles & permissions
| Action | Super Admin | HR Manager | Dept Head / Manager | Employee |
|---|---|---|---|---|
| Apply for leave | – | On behalf | On behalf | ✓ (self) |
| View own balance & requests | ✓ | ✓ | ✓ | ✓ (self) |
| Approve / reject leave | ✓ | ✓ | ✓ (own team) | – |
| View team leave calendar | All | All | Own dept | Team (view) |
| Configure leave types & policies | ✓ | ✓ | – | – |
| Configure holiday calendar | ✓ | ✓ | – | – |
| Adjust / correct balance | ✓ | ✓ | – | – |
| Approve comp-off / encashment | ✓ | ✓ | Recommend | Request |
| Cancel approved leave | ✓ | ✓ | ✓ (own team) | ✓ (own, before start / per policy) |
| View leave reports | All | HR scope | Dept scope | Self |
| View audit log | ✓ | ✓ (HR scope) | Own team | – |

**Permission codes:** `leave.apply.self`, `leave.approve`, `leave.policy.configure`, `holiday.configure`, `balance.adjust`, `leave.cancel`, `encashment.approve`. Facility/team-scoped; approval follows configured route (reporting manager, then HR/dept head).

**Data scope:** manager sees/approves only own team; employees see own requests/balances and team calendar (names + off dates, **not private reasons**); HR sees all within assigned facilities.

**Confidentiality:** sensitive leave (medical, maternity; Sec 17 also lists sick) may hide reason/medical detail from the manager — show only dates and type as policy allows (Confirm).

## 3. Screens / pages

### Web (React) — managers & HR
- **/leave/approvals — Approval inbox** (managers within team, HR, Super Admin). Pending requests with balance, dates, leave type, roster/coverage impact (applicant's rostered shifts for the dates; coverage warning banner if approving drops a shift below minimum). Actions: Approve (options per spec: approve and arrange cover / approve with open shift raised), Reject (with reason). Self-approval not allowed. Sensitive reasons masked where policy requires.
- **/leave/calendar — Team leave calendar.** Department view of who is off when; concurrency warnings (max N of a role off same day — warn or block). Keyboard-navigable; exportable for notice boards. Scope: All (Admin/HR), own dept (manager), team view (employee).
- **/leave/admin/policies — Policy & types admin** (HR/admin): configure types, policies, accrual, carry-forward.
- **/leave/admin/holidays — Holiday calendar admin** (HR/admin): maintain holidays per facility/year.
- **/leave/balances — Balance management** (HR/admin adjust; others view ledger): view ledger explaining every balance movement; adjust/correct balance (audited, ledger entry).
- **/leave/reports — Reports**: balance, availed, liability, encashment (and others in §11).
- Implied by roles: HR/manager **apply on behalf**; HR **encashment** compute; **comp-off** approve; **audit log**.

UI states: loading skeletons, empty, error (retry); statuses pending/approved/rejected/cancelled; coverage-warning banner; attachment upload states. WCAG 2.1 AA, org timezone and locale dates.

### Mobile-only (React Native) — employees (and managers)
- **Balances** — all leave-type balances with accrual/used breakdown.
- **Apply** — type, dates, half-day, reason, attachment; shows days charged + balance after.
- **My requests** — status; cancel where allowed.
- **Team calendar** — who's off (within scope).
- **Approvals (managers)** — approve/reject with coverage warning.

Note: spec places employee apply/balances on mobile; web lists manager/HR screens. Same API.

## 4. Forms
- **Apply leave** (`POST /leave/requests`): `type_code` (select from eligible types), `start_date`, `end_date`, `half_day` (only if type allows; hourly where policy allows), `reason`, `attachment_id` (required when policy demands, e.g. medical certificate beyond N days). Display before submit: days charged (excluding holidays/weekly-offs), balance after, roster impact. Checks: eligibility, sufficient balance (unless negative allowed within limit; LWP needs no balance), no overlap, minimum notice, max at once, blackout dates. Idempotent per client request id. HR/manager may apply on behalf.
- **Approve / reject** (`POST /leave/requests/{id}/approve` · `/reject`): reject requires a reason.
- **Cancel** (`POST /leave/requests/{id}/cancel`): confirmation stating balance will be restored and shift freed/restored.
- **Leave type** (`/leave/types`): `code`, `name`, `paid`, `encashable`, `half_day_allowed`, `facility_scope`. Typical types: Casual, Sick, Earned/Privilege, Maternity, Paternity, Bereavement, Comp-off, Leave without pay (LWP), Quarantine/medical isolation, Academic/conference.
- **Leave policy** (`/leave/policies`): `type_code`, `entitlement` (per period; by grade/employment type), `accrual` (method: monthly/annual/up-front (or on confirmation); rate; pro-rata; accrual start from DOJ/confirmation), `carry_forward_cap`, `eligibility` (grade, employment type, tenure/probation gate), `min_notice`, `docs_required`, `effective_from`; also described: max at once, half-day/hourly, blackout dates, negative balance allowed + limit, encashable + rate basis, approval route (single/multi-level).
  - Validation: entitlement/accrual consistent (monthly × 12 reconciles to annual where both set); carry-forward cap cannot exceed entitlement rules; eligibility references valid Core HR grades/types; encashable type must map to a payroll component. Edits create a new effective-dated version.
- **Holiday calendar** (`POST /holidays`): `facility_id`, `year`, `holidays[]` each `{date, name, type: public/optional}`.
- **Balance adjust** (`POST /leave/balance-adjust`): employee, type, delta (±), reason — creates ledger entry (HR/admin only).
- **Comp-off earn** (`POST /comp-offs`) and **redeem** (`POST /comp-offs/{id}/redeem`).
- **Encashment** (`POST /leave/encashment`): compute days + rate basis for Payroll.

## 5. Entities & fields
- **leave_types:** `code, name, paid, encashable, half_day_allowed, facility_scope`.
- **leave_policies:** `type_code, entitlement, accrual (method, rate), carry_forward_cap, eligibility, min_notice, docs_required, effective_from`.
- **leave_balances** (cache): `employee_id, type_code, balance, as_of`.
- **leave_ledger** (append-only): `employee_id, type_code, delta, reason, ref, timestamp, actor`; reason enum: `accrual` / `leave` / `cancel` / `adjust` / `carryforward` / `lapse` / `encash`.
- **leave_requests:** `employee_id, type_code, start_date, end_date, days, half_day, reason, attachment_id, status, approvals[], roster_impact` (`roster_impact.shifts_released` references Shifts assignments).
- **holiday_calendars:** `facility_id, year, holidays[] (date, name, type: public/optional)`.
- **comp_offs:** `employee_id, earned_ref, days, expiry, status`.
- **accrual_runs:** `period, policy_scope, status, entries_count`.

Days are decimals (half-day = 0.5).

**State machines**
- Leave request: pending → (advances through approver chain) → approved | rejected (with reason; any rejection stops it) ; approved → cancelled (before start / per policy; reverses balance and restores shifts). UI statuses: pending/approved/rejected/cancelled.
- Comp-off: earned → redeemed; expired → cannot redeem, shown as lapsed.
- Balance = sum of ledger entries: accrual (+), approved leave (−), cancellation reversal (+), adjustment (±), carry-forward, lapse, encash.

## 6. Workflows / scenarios
- **S1 Casual leave:** check balance → apply 2 days with reason → routes to manager → approve deducts working days; attendance/payroll see paid leave. Insufficient → blocked (or negative if policy).
- **S2 Sick leave with coverage impact:** nurse applies on rostered shifts → ward head sees coverage warning → approves and raises open shift → balance deducts, shift freed. Doc beyond N days → prompt to attach.
- **S3 Half-day:** 0.5 deducted; blocked if type disallows.
- **S4 Maternity:** apply with documents; eligibility checked; fixed entitlement; confidential reason. Not eligible (tenure) → blocked with reason.
- **S5 Comp-off:** earned for holiday duty (from Attendance/Shifts) → credited → redeemed as leave; expired → cannot redeem.
- **S6 Cancel approved leave:** before start → balance reversed exactly, shifts restored, audited. After payroll lock → correction next cycle.
- **S7 Year-end carry-forward:** up to cap carries, excess lapses (ledger entries); notify employee.
- **S8 Encashment at exit:** HR/System encashes unused encashable leave → days + rate basis to Payroll (F&F); non-encashable excluded.
- **S9 Holiday in span:** Mon–Fri with Wed holiday → 4 days charged; weekly-off also excluded.
- **S10 Insufficient balance:** blocked unless negative allowed; LWP always allowed → LOP.
- **S11 Multi-level approval:** Employee → Manager → HR; any rejection stops; approver away → delegate/escalation (Confirm).
- **S12 Late leave vs published roster:** shift becomes gap; manager alerted; coverage re-checked; below-min flagged.
- **Optional holiday selection:** employee chooses from pool — "a lightweight request", capped per policy.

## 7. API endpoints
`/api/v1`, JWT, role + team scope. Apply/approve/cancel transactional with ledger. Accrual is a background job.

| Method & path | Purpose | Role |
|---|---|---|
| `GET/POST/PATCH /leave/types` · `/leave/policies` | Manage types & policies | leave.policy.configure |
| `GET /leave/balances/me` | Own balances | all |
| `GET /leave/balances/{employeeId}` | Balances (permitted) | manager/HR in scope |
| `POST /leave/requests` | Apply (returns balance + roster impact) | employee self; HR/manager on behalf |
| `GET /leave/requests/mine` | My requests | all |
| `GET /leave/requests/queue` | Approval queue | leave.approve |
| `POST /leave/requests/{id}/approve` · `/reject` | Decide (advances route) | leave.approve |
| `POST /leave/requests/{id}/cancel` | Cancel (reverses balance, restores shifts) | leave.cancel |
| `GET /leave/calendar/team` | Team leave calendar | scoped |
| `GET/POST /holidays` | Holiday calendar per facility/year | holiday.configure for POST |
| `POST /comp-offs` · `POST /comp-offs/{id}/redeem` | Comp-off earn / redeem | — |
| `POST /leave/encashment` | Compute encashment (to Payroll) | encashment.approve |
| `POST /leave/balance-adjust` | HR balance correction (ledger entry) | balance.adjust |
| `GET /leave/reports/{key}` | Balance, availed, liability, etc. | per scope |

Samples ("apply for leave", "approve") are named but empty in the export.

**Error codes:** `INSUFFICIENT_BALANCE`, `OVERLAPPING_LEAVE`, `NOT_ELIGIBLE`, `MIN_NOTICE`, `PERIOD_LOCKED`, `FORBIDDEN`.

## 8. Business rules & validations affecting UI
1. Balances only via ledger — no direct balance edit field; adjustments are ledger entries.
2. No overlapping approved leave → OVERLAPPING_LEAVE.
3. Days charged exclude holidays/weekly-offs (per policy); not LOP.
4. Balance sufficiency → INSUFFICIENT_BALANCE unless negative allowed within limit; LWP needs no balance (becomes LOP).
5. Eligibility (grade/type/tenure/probation) & minimum notice → NOT_ELIGIBLE / MIN_NOTICE.
6. Accrual per policy, pro-rated, idempotent.
7. Carry-forward capped; excess lapses.
8. Cancellation restores exact balance and released shifts.
9. Approval surfaces rostered shifts + coverage warning; approving frees shifts.
10. Approval route; rejection stops with reason; **no self-approval** (hide/disable approve on own request).
11. Half-day/hourly only where type permits (disable toggle otherwise).
12. Locked-period: cancellation/adjustment after payroll lock → correction next cycle (PERIOD_LOCKED).
13. Only encashable types encash.
14. Confidentiality: mask sensitive reasons/medical docs from managers per policy; team calendar shows off dates, not reasons.
15. Audit of all actions with actor and before/after.

Other UI: show days charged and balance after before submit; prompt for attachment when docs required; over-concurrency limit warns or blocks; where no roster exists, coverage impact is informational; employee cancel only before start/per policy; back-dated leave allowed per policy with approval; dates in org timezone, boundary-safe counting; low balance notice.

## 9. Integrations with other modules
- **Core HR (Module 1):** employee, department, grade, reporting manager; transfer/separate; medical certificates stored in Core HR private document vault.
- **Shifts (Module 5):** reads rostered shifts and required headcount for impact/coverage warning; weekly-offs come from the roster; approval frees shifts (gaps/open shifts), cancel restores.
- **Attendance (Module 3):** approved paid/unpaid days (not counted absent; half-day reflected); comp-off earning source.
- **Payroll (Module 2):** payable/unpaid days, LOP, encashment (year-end / F&F); statutory maternity treatment.
- **ESS/Mobile:** balances, status, team calendar.
- **Reports module:** balance, liability, LOP feed HR/finance dashboards.
- **Company Administration:** notification templates/preferences.

## 10. Notifications & events
Events: `leave.applied`, `leave.approved`, `leave.rejected`, `leave.cancelled`, `balance.accrued`, `compoff.earned`, `compoff.redeemed`, `leave.encashed`.

| Notification | Recipients | Channels |
|---|---|---|
| Leave request to approve | Approver (manager, then HR) | Push, in-app, email |
| Leave decision (approved/rejected) | Requesting employee | Push, in-app |
| Coverage warning on approval | Approver | In-app |
| Balance accrued | Employee | In-app |
| Low balance | Employee | In-app |
| Leave starts tomorrow | Employee + manager | Push |
| Carry-forward / lapse at year-end | Employee | In-app, email |
| Encashment processed | Employee | In-app |

## 11. Reports / dashboards / widgets
| Report | Content | Filters |
|---|---|---|
| Leave balance | Per-employee by type (accrued, used, available) | facility, department, type |
| Leave availed | Leave taken by type | period, department, type |
| Pending approvals | Awaiting decision, with age | department, approver |
| Leave liability | Monetary value of accrued unused leave | facility, type, as-of |
| Encashment | Encashed days and value | period, type |
| Absence / LOP | Unpaid leave/LOP per employee | period, facility |
| Comp-off | Earned, redeemed, expiring | period, department |
| Holiday calendar | Per facility/year (printable) | facility, year |
| Team leave calendar | Who is off when | department, month |
| Carry-forward / lapse | Year-end movements per employee | year, type |

Drill-down to ledger; holiday & team calendar export for notice boards; Excel/PDF/CSV (audited); sensitive reasons masked; figures reconcile to ledger. Widgets: balance cards with accrual/used breakdown; coverage-warning banner.

## 12. Edge cases & error states
Overlapping leave; insufficient balance; holiday/weekly-off in span; back-dated leave (locked period → next-cycle correction); cancellation after payroll lock (restored; arrears next cycle); half-day on rostered shift (0.5; blocked if disallowed); late approval vs roster (gap, alert); mid-cycle join/exit pro-rata; double accrual run (no double credit); negative-balance type at exit (recovered/settled in F&F); concurrent apply/approve (optimistic concurrency + overlap guard — one outcome; UI must refresh on conflict); comp-off expired (lapsed); timezone/date boundary; approver unavailable (delegation/escalation, Confirm); downstream failure (outbox retry); employee calling HR-only endpoint → FORBIDDEN.

## 13. Open questions / Confirm items
Leave types & per-grade/employment-type entitlements; accrual method/start/probation/pro-rata; carry-forward caps & lapse; encashment types/timing/rate basis; half-day/hourly types and fraction/units; negative/advance types and limits; holiday calendars, optional-holiday pools and limits; weekly-offs & sandwich policy; approval routes & delegation/escalation; comp-off earning/expiry/approval; concurrency limits per department/role; documents required and confidentiality rules (what managers see).

## 14. Inconsistencies noticed
- No biometric mentions.
- `leave_requests.status` values not enumerated in the data model; only UI states pending/approved/rejected/cancelled are given — no intermediate status for multi-level approval.
- Hourly leave is mentioned but `leave_types` has only `half_day_allowed` and `leave_requests` only `half_day`; no hourly fields.
- Many policy settings (max at once, blackout dates, negative limit, encashable rate basis, approval route, pro-rata) aren't in `leave_policies` key fields.
- Holiday `type` enum is `public/optional`, but "restricted" holidays are also described (treated as same pool).
- Confidential leave types: Sec 3 says medical/maternity; Sec 17 says sick, maternity, medical.
- Employee can "Request" and manager "Recommend" encashment/comp-off, but there's no request/recommend endpoint; `POST /leave/encashment` only computes. No approve endpoint for comp-off.
- No endpoints for: optional-holiday selection, ledger listing (Balance management "view ledger"), HR apply-on-behalf parameter, approve-with-open-shift option, audit log, `comp_offs` listing.
- No error codes for half-day not allowed, missing required document, blackout dates, or concurrency limit block.
- Super Admin has "–" for Apply for leave (not even on behalf), while HR/Manager can apply on behalf.
- `leave_request document (shape)` and both API samples are empty in the export.
