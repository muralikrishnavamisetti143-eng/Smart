# Module 5 — Flexible Shift & Roster Management — Backend Digest

Source: 05-shift-roster.txt (22 sections, read in full). FastAPI + Pydantic + Motor/MongoDB; REST under `/api/v1`, JWT, role + department scope. Generation runs as background job; publish and swaps are transactional.

## 1. Purpose and boundaries

**Owns:** deciding who is on duty, when, where ("the plan").
- A. Shift configuration: types (morning/general, evening, night, split, 12-hour, on-call/standby, half-day), times, grace, breaks, night window, OT threshold, differentials, effective dating.
- B. Roster building & rotation: calendar roster, rotation patterns, assisted auto-scheduling, publishing.
- C. Coverage rules & nurse rostering: min headcount + skill/grade mix per dept/shift/day type, nurse-to-bed ratios.
- D. Swaps & open shifts, on-call scheduling.
- E. Fatigue, fairness & compliance: rest gap, max consecutive nights, weekly/period hour caps, max consecutive days, fair night/weekend distribution.

**Produces:** expected shift per employee/day + required headcount (to Attendance); shift differentials, night, on-call and OT basis (to Payroll); published roster, changes and open shifts (to ESS/mobile).

**Does NOT own:** capturing punches (Modules 4/3); judging lateness/OT from real punches (Module 3); leave types/balances/approval (Module 6 — read approved leave only); pay rates/calculation (Module 2); employee/department/skill master data (Core HR). Never records actual attendance or sets pay rates. Dashboards are owned by Reports module (sourced here).

## 2. Roles and permission keys

Roles: Super Admin, HR Manager, Dept Head / Nursing Supt., Employee.

| Action | Super Admin | HR Manager | Dept Head / Nursing Supt. | Employee |
|---|---|---|---|---|
| Configure shift types & differentials | Y | Y | - | - |
| Configure coverage rules & rotation patterns | Y | Y | Propose (own dept) | - |
| Build / edit roster | Y | Y | Y (own dept) | - |
| Run auto-schedule | Y | Y | Y (own dept) | - |
| Approve / publish roster | Y | Y | Y (own dept) | - |
| View roster | All | All | Own dept | Self + team |
| Request shift swap | - | - | - | Y (self) |
| Approve swap | Y | Y | Y (own dept) | - (counterpart accepts) |
| Publish / fill open shift | Y | Y | Y (own dept) | Volunteer |
| Schedule on-call | Y | Y | Y (own dept) | - |
| Override a rule (rest/coverage) | Y | Y | Y with reason (own dept, audited) | - |
| View roster reports | All | HR scope | Dept scope | Self |
| View audit log | Y | Y (HR scope) | Own dept | - |

**Permission keys (exact):** `shift.configure`, `roster.edit`, `roster.publish`, `coverage.configure`, `swap.approve`, `openshift.manage`, `oncall.manage`, `roster.override`.
- Roles bundle them; facility/department-scoped. Swap approval follows the reporting/department line.
- Data scope: dept head sees/edits only own department roster & staff; HR sees all within assigned facilities; employees see own shifts + team's published roster, read-only.
- "Propose (own dept)" for coverage rules/rotation patterns implies a proposal/approval flow — not modelled (see Open Qs).
- Overrides: manager with reason, always audited & reported; hard legal limits non-overridable.

## 3. Data model (MongoDB)

**shifts** — shift definitions (effective-dated, versioned)
- `code`, `name`, `type`, `start`, `end`, `crosses_midnight`, `grace`, `breaks`, `night_window`, `ot_threshold`, `differentials[]`, `facility_id`, `effective_from`
- `type` values: morning/general, evening, night, split, 12-hour, on-call/standby, half-day. Split shifts need two blocks (field shape not given — `start`/`end` must become a list of blocks or add blocks[]).
- Each differential is tagged with the payroll component it feeds (night, weekend, shift, on-call allowances).
- Editing creates a new version; published rosters unchanged. Defined per facility; departments use a subset (dept availability field not named).

**rotation_patterns** — `name`, `sequence[]` (shift/off per step), `cycle_length`, `department_scope`

**coverage_rules** — `department_id`, `shift_code`, `day_type` (weekday/weekend/holiday), `min_headcount`, `skill_mix[]`, `nurse_bed_ratio`
- Index: (`department_id` + `shift_code` + `day_type`). Effective-dated per Rule 13 (no field named). Skills/grades must exist in Core HR.

**rosters** — `department_id`, `facility_id`, `period`, `status` (`draft` / `published`), `published_at`, `version`
- Index: (`department_id` + `period`) unique per version.

**roster_assignments** — atomic entry: one employee, one shift, one date
- `roster_id`, `employee_id`, `date` (business date), `shift_code`, `status`, `source` (`manual` / `auto` / `swap`), `oncall`
- Indexes: UNIQUE (`employee_id` + `date` + `shift_code`) — double-booking; (`roster_id`); (`department_id` + `date`) for coverage (implies `department_id` denormalised onto assignment); (`employee_id` + `date`) for rest checks.
- Status values not enumerated; spec implies at least assigned/gap (released by leave/transfer). Shape sample is blank in source.
- Note: unique index on (employee+date+shift_code) does NOT prevent overlapping different shifts on same/adjacent dates — Rule 1 says "overlapping"; needs validator check too.

**swap_requests** — `from_emp`, `to_emp`, `from_assignment`, `to_assignment`, `status`, `approvals[]`; index by status and department.

**open_shifts** — `roster_id`, `date`, `shift_code`, `eligibility`, `status`, `filled_by`; index by status and department. Volunteers list field not named.

**oncall_schedules** — `department_id`, `employee_id`, `window`, `status`

Also: outbox (events), audit log with before/after + override reason, override records, coverage-breach records, auto-schedule job records (idempotent per job).

Relationships: `employee_id`/`department_id` -> Core HR; `shift_code` -> shifts; coverage rules -> Core HR skills/grades; assignments read by Attendance (expected shift) and Payroll (differentials). Leave's `roster_impact.shifts_released` references these assignments.

## 4. State machines / lifecycles

**Roster:** `draft` -> (validate coverage/rest/caps) -> `published` (locked, versioned). Triggered by Dept Head/HR/Admin (`roster.publish`). Post-publish edits allowed only as tracked changes (new version) with re-notification; edits on locked roster without that path -> `ROSTER_LOCKED`. Concurrent edits: optimistic concurrency on `version`.

**Auto-schedule job:** queued -> generating (progress) -> done (draft + unmet constraints) / partial (infeasible: best partial plan + unmet constraints). Diff shown before commit. Idempotent per job.

**Swap:** requested (employee, `POST /swaps`) -> accepted by counterpart (`/accept`) -> approved by manager (`/approve`, re-validates coverage + rest + consecutive nights for both; if violated -> rejected) -> both assignments updated transactionally. Rejection terminal. (Counterpart decline/cancel not specified.)

**Open shift:** published (manager) -> volunteers collected (eligible staff) -> confirmed (manager picks one; roster updated transactionally; others notified it's taken) -> filled. No eligible volunteer -> escalation for manual assignment.

**On-call:** scheduled -> (called in) converted to worked shift (counts toward rest, caps, OT basis). Standby allowance tagged for payroll.

**Assignment:** created (manual/auto/swap) -> changed -> released to gap (leave approved after publish, transfer) -> restored (leave cancelled).

**Shift definition:** versioned by `effective_from`.

## 5. API endpoints

| Method & path | Purpose | Permission (derived) |
|---|---|---|
| GET/POST/PATCH /shifts | Manage shift definitions | `shift.configure` (GET broader) |
| GET/POST/PATCH /coverage-rules | Manage coverage rules | `coverage.configure` |
| GET/POST /rotation-patterns | Manage rotation patterns | `coverage.configure`? (key not stated) |
| GET/POST /rosters | List / create roster (department + period) | `roster.edit` |
| POST /rosters/{id}/generate | Auto-schedule / apply rotation (background job) | `roster.edit` |
| POST /rosters/{id}/assignments | Add assignment | `roster.edit` |
| DELETE /assignments/{id} | Remove assignment | `roster.edit` |
| GET /rosters/{id}/coverage | Live coverage vs required per shift | `roster.edit` / view |
| POST /rosters/{id}/publish | Validate and publish (locks) | `roster.publish` (+ `roster.override` for overrides) |
| GET /rosters/me | Employee view | self |
| GET /rosters/team | Manager/team view | scope |
| POST /swaps | Request swap | self |
| POST /swaps/{id}/accept | Counterpart accepts | counterpart |
| POST /swaps/{id}/approve | Manager approves | `swap.approve` |
| POST /open-shifts | Publish open shift | `openshift.manage` |
| POST /open-shifts/{id}/volunteer | Volunteer | eligible employee |
| POST /open-shifts/{id}/confirm | Confirm volunteer | `openshift.manage` |
| GET/POST /oncall | On-call scheduling | `oncall.manage` |
| GET /rosters/reports/{key} | Coverage, fairness, OT projection reports | scoped |

Samples "generate roster" and "swap" are blank in the source. Missing endpoints: reject swap, PATCH assignment, override submission, roster version/changes history, open-shift listing for employees, on-call call-in conversion.

**Error codes:** `COVERAGE_BELOW_MIN`, `REST_VIOLATION`, `CONSECUTIVE_NIGHTS_EXCEEDED`, `HOUR_CAP_EXCEEDED`, `DOUBLE_BOOKED`, `ROSTER_LOCKED`, `FORBIDDEN`.

## 6. Business rules and validations (Section 16 numbering)

1. No double-booking: no two overlapping assignments per employee; unique index at write time.
2. Minimum rest between two shifts (configurable, example 11 hours from end to next start); violations blocked.
3. Consecutive-night cap: configured max; after it a break/day-off required.
4. Hour cap per week/period incl. overtime; legal max non-overridable.
5. Consecutive-day cap before a weekly-off.
6. Coverage minimum: below min headcount or missing required skill/role -> flagged; cannot publish unless overridden (where permitted).
7. Swap preserves rules: after swap both employees satisfy coverage, rest, consecutive-night.
8. Leave collision: employee on approved leave cannot be rostered; leave approved after publish turns assignment into gap + alerts manager.
9. Published = source of truth: versioned, locked; edits are tracked changes and re-notify.
10. Night business date: midnight-crossing night is one assignment on its business date; counts once toward caps.
11. Overrides audited (reason required); hard legal limits (max hours/rest) non-overridable.
12. Differentials to payroll: each worked shift's differentials/night/OT basis tagged; no pay rate set here.
13. Effective dating: shift and coverage-rule changes never alter published rosters.
14. Department scope for managers; coverage/skills reference Core HR.
15. Audit: edits, publishes, swaps, open-shift fills, on-call, overrides with actor + before/after.

Additional validations:
- Shift: end after start or valid midnight crossing; split blocks non-overlapping; night window within shift; grace/break sensible fractions of shift; differential must map to a payroll component.
- Coverage asserted only where a rule exists (no false covered/uncovered). Rules vary by day type and shift; nurse-to-bed ratio can drive required headcount dynamically (needs occupied-bed input — source not specified).
- Specialised roles (OT-trained, dialysis-trained) can be required; seniors/juniors balanced.
- Coverage uses current dept staff and skills/grades from Core HR.
- ConstraintValidator runs on every assignment, swap, auto-schedule result, publish, open-shift fill, on-call change. Enforcement server-side; UI cannot bypass.
- No swap/open-shift fill/on-call change may leave a shift below min or break rest/consecutive-night rule.
- AutoScheduler: coverage (headcount + skill mix) as objectives; rest/consecutive-night/hour-cap as hard constraints; respects approved leave; balances nights/weekends; deterministic given inputs; explainable (which constraints drove decisions); never silently violates a hard rule.
- RotationEngine applies a pattern deterministically (e.g. 7 mornings -> 7 evenings -> 7 nights -> off).
- Fairness: per-person nights/weekend counts visible; weekly-off rotation.
- All thresholds are configuration.

## 7. Events and integrations

**Emitted:** `roster.published`, `shift.assigned`, `shift.changed`, `swap.requested`, `swap.approved`, `openshift.published`, `openshift.filled`, `coverage.below_min`, `oncall.scheduled` (via outbox).
| Event | Consumers |
|---|---|
| `roster.published` | Attendance (expected shifts), ESS/Mobile |
| `shift.assigned` / `shift.changed` | Attendance, Payroll (differential basis), Employee |
| `coverage.below_min` | Manager alerts, Monitoring |
| `swap.approved` | Attendance, Payroll, both employees |
| `openshift.published` / `openshift.filled` | Eligible staff, Manager |
| `oncall.scheduled` | Payroll (standby allowance), Employee |

**Consumed:**
- Core HR: employee, department, designation, skills/grade; reacts to transfer (release future assignments in old dept from effective date; new dept can roster from effective date), suspend, separate.
- Leave (Module 6): approved leave (exclude from rostering); `leave.approved` after publish -> assignment becomes gap + manager alert + coverage re-check; `leave.cancelled` -> restore. Leave also reads this module's roster + required headcount synchronously for roster-impact at approval.

**Outputs:** Attendance — expected shift per employee/day (incl. grace, OT threshold, night window) and required headcount for live coverage board; Payroll — differentials, night, on-call basis, OT projection; ESS/mobile.

**Notifications:** New roster published -> all rostered staff (push, in-app); Your shift changed -> affected employee (push, in-app); Swap request to review -> counterpart then manager (push, in-app); Swap decision -> requester (push, in-app); Open shift available -> eligible staff (push, in-app); Coverage below minimum -> manager/superintendent (in-app, email, SMS critical); On-call assigned -> employee (push, in-app); Leave created a roster gap -> manager (in-app, email). Async, dedupe per recipient/event, safe retries.

## 8. Background jobs / schedulers

- Auto-schedule / rotation generation job (`POST /rosters/{id}/generate`), with progress, idempotent per job.
- Outbox publisher with retry (consumers idempotent).
- Event consumers: Leave events (gap/restore), Core HR transfer/suspend/separate.
- Notification dispatch (async).
- Escalations: open shift without eligible volunteer; sick cover with no cover -> escalation + coverage-breach record (mechanism timing not specified).
- Scheduled reports implicitly (not explicit).

## 9. Edge cases, security, non-functional

- Understaffed shift: flag, block publish unless overridden; hard safety minimum non-overridable.
- Double-booking -> `DOUBLE_BOOKED`. Swap breaking coverage/rest -> `COVERAGE_BELOW_MIN` / `REST_VIOLATION`, not applied.
- Night across midnight: one assignment on business date; one Attendance session.
- Last-minute sick cover: open shift or reassign; audited.
- Transfer mid-roster: released shifts become gaps.
- Auto-schedule infeasible: best partial + unmet constraints.
- Concurrent edits: optimistic concurrency (version check); no lost updates.
- On-call called in counts toward rest/caps and OT basis.
- Downstream delivery failure: outbox + retry.
- Transactions: publish (assignment + status + events) and swaps; Mongo replica set needed for multi-doc transactions.
- Security: RBAC + department scope server-side; config restricted to HR/admin. Roster is personal data (work schedules), shown only in scope, retained per policy; no clinical/patient data; no secrets in logs.
- Compliance evidence for labour law and NABH/JCI.
- Performance: grid handles large departments; live coverage/fairness recalculation as cells change (fast incremental validation endpoint helpful). Mobile offline viewing of last-synced roster. Org timezone.
- Reports: Duty roster (PDF/print), Coverage vs required, Night-shift distribution, Weekend/weekly-off fairness, Overtime projection, Swap history, On-call schedule, Understaffing incidents, Rule-override log. Produced from published rosters; exports audited; Excel/CSV.

## 10. Open questions / Confirm items; biometric

Spec Confirm items: shift definitions per dept; rotation patterns and which departments; coverage minimums & skill mix; nurse-to-bed ratios and values; rest gap; consecutive-night cap + required break; hour caps (legal vs policy); consecutive-day cap; swap policy (approver, eligibility, limits); open-shift eligibility and confirmation; on-call rules (allowance, conversion, rest impact); auto-schedule objectives and whether advisory or can publish; override policy (which rules overridable); publish cadence and change/notice policy; whether hard safety minimums are non-overridable; whether minimums/thresholds are per-department config.

Gaps noticed:
- Split shift times modelled as single `start`/`end` — needs blocks.
- Assignment `status` values, swap/open-shift/on-call status enums not enumerated.
- `department_id` index on roster_assignments but field not in the key fields list.
- Unique (employee+date+shift_code) does not catch overlapping different shifts; validator must.
- Occupied-bed count source for nurse-to-bed ratio unspecified (no bed-management module named).
- "Propose (own dept)" for coverage rules lacks a workflow.
- No swap reject/decline endpoint; no explicit employee open-shift listing endpoint; no on-call call-in endpoint.
- Weekly-off: Leave treats roster as source of actual off-days, but this module has no explicit weekly-off entity (only "off" steps in rotation) — needs a representation (e.g. assignment of type off) for Leave day-counting.
- Holiday day_type requires holiday calendar from Leave (Module 6) — dependency not listed in integration table.
- Sample payloads (generate, swap, assignment shape) blank in source.

Biometric: no mention of biometrics in this module; no conflict with "no biometric attendance".
