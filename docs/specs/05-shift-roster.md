# Module 5 — Flexible Shift & Roster Management — Frontend Digest

## 1. Purpose
Decides who is on duty, when and where, keeping every department covered 24×7. Owns shift configuration, roster building/rotation/assisted auto-scheduling, coverage rules & nurse rostering (headcount + skill mix + nurse-to-bed ratio), swaps/open shifts/on-call, and fatigue/fairness rules. Published roster drives Attendance (expected shift, required headcount) and Payroll (differential basis).

## 2. Roles & permissions
| Action | Super Admin | HR Manager | Dept Head / Nursing Supt. | Employee |
|---|---|---|---|---|
| Configure shift types & differentials | ✓ | ✓ | – | – |
| Configure coverage rules & rotation patterns | ✓ | ✓ | Propose (own dept) | – |
| Build / edit roster | ✓ | ✓ | ✓ (own dept) | – |
| Run auto-schedule | ✓ | ✓ | ✓ (own dept) | – |
| Approve / publish roster | ✓ | ✓ | ✓ (own dept) | – |
| View roster | All | All | Own dept | Self + team |
| Request shift swap | – | – | – | ✓ (self) |
| Approve swap | ✓ | ✓ | ✓ (own dept) | – (counterpart accepts) |
| Publish / fill open shift | ✓ | ✓ | ✓ (own dept) | Volunteer |
| Schedule on-call | ✓ | ✓ | ✓ (own dept) | – |
| Override a rule (rest/coverage) | ✓ | ✓ | ✓ with reason (own dept, audited) | – |
| View roster reports | All | HR scope | Dept scope | Self |
| View audit log | ✓ | ✓ (HR scope) | Own dept | – |

**Permission codes:** `shift.configure`, `roster.edit`, `roster.publish`, `coverage.configure`, `swap.approve`, `openshift.manage`, `oncall.manage`, `roster.override`. Roles are facility/department-scoped; swap approval follows the reporting/department line.

**Data scope:** Dept head sees/edits only own department roster and staff; HR sees all within assigned facilities; employees see own shifts and team's *published* roster, read-only.

**Overrides:** some rules overridable by manager with reason (e.g. emergency below-min); always audited and reported; hard legal limits non-overridable (Confirm which).

## 3. Screens / pages

### Web (React)
- **/rosters/:id — Roster grid** (Dept head, HR, Super Admin; edit within scope). Staff rows × day columns; drag-drop a shift into a cell; colour by shift type (paired with icons/labels); per-shift coverage bar; fairness counts (nights per person) updating live; conflict indicators on cells; inline warnings for double-booking, rest, coverage. Published roster shows locked badge; edits after publish allowed as tracked changes with re-notification. Must be keyboard-navigable and handle large departments.
- **Roster list / create** (`GET/POST /rosters`): department + period (week/month); status draft/published.
- **Coverage panel** (side panel of grid): live assigned-vs-required per shift; red when below minimum or missing a role; coverage states ok / warning / below-min.
- **Rotation / auto-schedule**: apply a rotation pattern or run auto-schedule (background job — show job progress "generating"); review draft and unmet constraints; show a diff before committing.
- **Publish**: validate (coverage, rest, caps) then publish; shows blockers and override option (reason, if permitted); hard limits not overridable.
- **Swap & open-shift management**: approve swaps; publish/confirm open shifts (choose one volunteer).
- **On-call scheduling** (`GET/POST /oncall`) — implied by permissions (Dept head/HR/Admin).
- **Shift & coverage admin** (HR/admin): define shift types, differentials, coverage rules; rotation patterns (`/rotation-patterns`).
- **Reports** (§11), **Audit log** (scope per matrix).
- **Team/manager view** (`GET /rosters/team`) and **My roster** (`GET /rosters/me`) data are available to web too, though spec lists employee screens on mobile.

UI states: loading skeletons, empty, error (retry), generating (job progress), published (locked badge), coverage colour states (ok/warning/below-min), conflict indicators. WCAG 2.1 AA; org timezone.

### Mobile-only (React Native)
- **My roster** — upcoming shifts calendar; shift details; change alerts. Offline viewing of last-synced roster.
- **Request swap** — pick my shift + a colleague/their shift; send; track status.
- **Open shifts** — browse eligible open shifts; volunteer.
- **On-call** — my on-call windows.
- **Approvals (managers)** — approve swaps / confirm open shifts on the go.

## 4. Forms
- **Shift definition** (`POST/PATCH /shifts`): `code`, `name`, `type` (enum: morning/general, evening, night, split, 12-hour, on-call/standby, half-day), `start`, `end` (split = two blocks), `crosses_midnight`, `grace` (minutes), `breaks` (paid/unpaid), `night_window`, `ot_threshold`, `differentials[]` (night, weekend, shift, on-call allowances — each mapped to a payroll component), `facility_id`, `effective_from`.
  - Validation: end after start, or valid midnight-crossing night; split blocks must not overlap; night window within the shift; grace/break sensible fractions of shift; each differential must map to a payroll component. Editing creates a new effective-dated version; published rosters unchanged.
- **Coverage rule** (`POST/PATCH /coverage-rules`): `department_id`, `shift_code`, `day_type` (weekday/weekend/holiday), `min_headcount`, `skill_mix[]` (e.g. 1 senior nurse + 4 staff nurses + 1 technician; specialised roles e.g. OT-trained, dialysis-trained), `nurse_bed_ratio`. Skills/grades must exist in Core HR. Effective-dated.
- **Rotation pattern** (`POST /rotation-patterns`): `name`, `sequence[]` (shift/off per step, e.g. 7 mornings → 7 evenings → 7 nights → off), `cycle_length`, `department_scope`.
- **Create roster** (`POST /rosters`): department + period.
- **Add assignment** (`POST /rosters/{id}/assignments`): employee, date, shift_code, oncall flag; instant validation.
- **Generate** (`POST /rosters/{id}/generate`): auto-schedule or apply rotation.
- **Publish with override**: reason (required for override).
- **Swap request** (`POST /swaps`): my assignment, counterpart employee + their assignment.
- **Open shift** (`POST /open-shifts`): roster, date, shift_code, eligibility.
- **On-call** (`POST /oncall`): department_id, employee_id, window.

## 5. Entities & fields
- **shifts:** `code, name, type, start, end, crosses_midnight, grace, breaks, night_window, ot_threshold, differentials[], facility_id, effective_from`.
- **rotation_patterns:** `name, sequence[], cycle_length, department_scope`.
- **coverage_rules:** `department_id, shift_code, day_type, min_headcount, skill_mix[], nurse_bed_ratio`.
- **rosters:** `department_id, facility_id, period, status (draft/published), published_at, version`.
- **roster_assignments:** `roster_id, employee_id, date, shift_code, status, source (manual/auto/swap), oncall`.
- **swap_requests:** `from_emp, to_emp, from_assignment, to_assignment, status, approvals[]`.
- **open_shifts:** `roster_id, date, shift_code, eligibility, status, filled_by`.
- **oncall_schedules:** `department_id, employee_id, window, status`.

**State machines**
- Roster: `draft` → `published` (locked, versioned; edits = tracked changes, re-notify).
- Swap: requested → counterpart accepts → manager approves (re-validates coverage/rest; rejected if either breaks). Status enum values not specified.
- Open shift: published → volunteers → manager confirms one → filled (`filled_by`); no eligible volunteer → escalates for manual assignment.
- On-call: scheduled; if called in → converts to worked shift (counts toward rest, caps, OT).
- Assignment source: `manual` | `auto` | `swap`. Leave approved after publish → assignment becomes a gap/open shift.
- Coverage UI states: ok / warning / below-min.

## 6. Workflows / scenarios
- **S1 Monthly ICU roster with rotation:** Nursing supt applies rotation for next month → reviews coverage → publishes. Below-min shift flagged before publish.
- **S2 Auto-schedule:** Dept head runs job → draft meeting coverage, respecting leave, rest, consecutive nights, hour caps, balancing nights → review diff, adjust. Infeasible → best partial plan + unmet constraints.
- **S3 Coverage warning:** remove a nurse from night → shift red → publish blocked until fixed or overridden with reason (permission + audited).
- **S4 Swap:** Nurse A requests swap with B → B accepts → manager approves → both rosters update transactionally; would break B's consecutive-night cap → blocked.
- **S5 Open shift:** manager publishes open shift → eligible staff notified, volunteer → manager confirms one → roster updates, others notified it's taken. None → escalate.
- **S6 On-call:** schedule weekend on-call → published; standby allowance tagged for payroll; called-in converts to worked shift.
- **S7 Rest violation:** morning right after night → blocked with explanation; emergency override (if allowed) audited; hard legal limits not overridable.
- **S8 Publish & notify:** locks; staff notified; Attendance gets expected shifts + required headcount; Payroll differential basis.
- **S9 Leave approved after publish:** shift becomes open/cover gap; manager alerted; may drop below min → flagged.
- **S10 Last-minute sick cover:** manager publishes open shift or reassigns; none → escalation + coverage-breach record.
- **S11 Transfer mid-roster:** future assignments in old ward released (become gaps); new ward rosters from effective date.
- **S12 Night across midnight:** 20:00–08:00 = one assignment on its business date; counts once toward caps.

## 7. API endpoints
`/api/v1`, JWT, role + department scope. Generation = background job (idempotent per job); publish and swaps transactional.

| Method & path | Purpose | Role |
|---|---|---|
| `GET/POST/PATCH /shifts` | Shift definitions | shift.configure (HR/Admin) |
| `GET/POST/PATCH /coverage-rules` | Coverage rules | coverage.configure |
| `GET/POST /rotation-patterns` | Rotation patterns | HR/Admin (dept head propose) |
| `GET/POST /rosters` | List / create roster (dept + period) | roster.edit |
| `POST /rosters/{id}/generate` | Auto-schedule / apply rotation (job) | roster.edit |
| `POST /rosters/{id}/assignments` | Add assignment | roster.edit |
| `DELETE /assignments/{id}` | Remove assignment | roster.edit |
| `GET /rosters/{id}/coverage` | Live coverage vs required per shift | managers |
| `POST /rosters/{id}/publish` | Validate and publish (locks) | roster.publish |
| `GET /rosters/me` · `GET /rosters/team` | Employee / manager views | all / managers |
| `POST /swaps` · `POST /swaps/{id}/accept` · `POST /swaps/{id}/approve` | Swap lifecycle | employee / counterpart / swap.approve |
| `POST /open-shifts` · `POST /open-shifts/{id}/volunteer` · `POST /open-shifts/{id}/confirm` | Open-shift cover | openshift.manage / employee / manager |
| `GET/POST /oncall` | On-call scheduling | oncall.manage |
| `GET /rosters/reports/{key}` | Coverage, fairness, OT projection | per report scope |

Samples ("generate roster", "swap") are named but empty in the export.

**Error codes:** `COVERAGE_BELOW_MIN`, `REST_VIOLATION`, `CONSECUTIVE_NIGHTS_EXCEEDED`, `HOUR_CAP_EXCEEDED`, `DOUBLE_BOOKED`, `ROSTER_LOCKED`, `FORBIDDEN`.

## 8. Business rules & validations affecting UI
1. No double-booking (unique employee+date+shift_code) → DOUBLE_BOOKED.
2. Minimum rest gap (e.g. 11 h) → REST_VIOLATION.
3. Consecutive-night cap → CONSECUTIVE_NIGHTS_EXCEEDED.
4. Weekly/period hour cap incl. OT → HOUR_CAP_EXCEEDED (legal max non-overridable).
5. Consecutive working-day cap before weekly-off.
6. Coverage minimum (headcount + required skill/role) → flagged; cannot publish unless overridden.
7. Swap approved only if both employees still satisfy coverage, rest, consecutive-night.
8. Employee on approved leave cannot be rostered; leave after publish → gap + manager alert.
9. Published roster versioned/locked; edits = tracked changes + re-notify.
10. Midnight-crossing night = one assignment on business date, counted once.
11. Overrides need reason, audited; hard legal limits firm.
12. Differentials tagged for Payroll; no pay rate set here.
13. Effective dating never alters published rosters.
14. Department scope.
15. Audit of edits, publishes, swaps, fills, on-call, overrides (actor, before/after).

UI: validate instantly on drop but server is authoritative (show server reason); coverage asserted only where a rule exists — shifts without a rule must not show covered/uncovered; colour + icon/label for states; show nights/weekends count per person; hide edit for employees; disable override where not permitted / hard limit; show diff before committing rotation/auto-schedule; optimistic concurrency — on version conflict, prompt second editor to reload. Auto-schedule decisions should be explainable (which constraints drove them).

## 9. Integrations with other modules
- **Core HR:** employee, department, designation, skills/grade; reacts to transfer/suspend/separate.
- **Leave (Module 6):** approved leave blocks rostering; late approval turns assignment into gap.
- **Attendance (Module 3):** expected shift per employee/day; required headcount for live coverage board (present-vs-required).
- **Payroll (Module 2):** shift differentials, night, on-call basis; OT projection.
- **ESS/Mobile:** published roster, changes, open shifts.
- **Reports module:** coverage, fairness, understaffing feed ops/leadership dashboards.
- **Company Administration:** notification templates/preferences.

## 10. Notifications & events
Events: `roster.published`, `shift.assigned`, `shift.changed`, `swap.requested`, `swap.approved`, `openshift.published`, `openshift.filled`, `coverage.below_min`, `oncall.scheduled`.

| Notification | Recipients | Channels |
|---|---|---|
| New roster published | All rostered staff | Push, in-app |
| Your shift changed | Affected employee | Push, in-app |
| Swap request to review | Counterpart, then manager | Push, in-app |
| Swap decision | Requesting employee | Push, in-app |
| Open shift available | Eligible staff | Push, in-app |
| Coverage below minimum | Manager / superintendent | In-app, email, SMS (critical) |
| On-call duty assigned | Employee | Push, in-app |
| Leave created a roster gap | Manager | In-app, email |

## 11. Reports / dashboards / widgets
| Report | Content | Filters |
|---|---|---|
| Duty roster | Published roster, printable | department, period |
| Coverage vs required | Assigned vs required per shift; breaches | period, department, shift |
| Night-shift distribution | Nights per person; imbalance | period, department |
| Weekend/weekly-off fairness | Weekend shifts and offs per person | period, department |
| Overtime projection | Rostered hours beyond shift; projected OT | period, department |
| Swap history | Requested/approved/rejected | period, employee |
| On-call schedule | Windows and called-in conversions | period, department |
| Understaffing incidents | Shifts published/worked below min (with overrides) | period, facility |
| Rule-override log | Rest/coverage overrides, by whom, why | period, department |

Drill-down to shift/assignment; duty roster PDF/print for notice boards; Excel/CSV exports (audited). Produced from published rosters. In-grid widgets: coverage bar, fairness counts.

## 12. Edge cases & error states
Understaffed shift (block unless override; hard safety minimum non-overridable); DOUBLE_BOOKED; swap breaks coverage/rest (COVERAGE_BELOW_MIN / REST_VIOLATION, not applied); leave after publish → gap; night across midnight; sick cover with no cover → escalation + breach record; transfer mid-roster; auto-schedule infeasible → partial + unmet constraints; concurrent edits → version check, reload; HOUR_CAP_EXCEEDED; on-call converted; edit after publish (tracked, ROSTER_LOCKED for silent edits); downstream delivery failure (outbox retry); manager editing another department → FORBIDDEN.

## 13. Open questions / Confirm items
Shift definitions per department; rotation patterns and which depts; coverage minimums & skill mix (config, not hard-coded); nurse-to-bed ratios; rest rule gap; consecutive-night cap + required break; hour caps (legal vs policy); consecutive-day cap; swap policy (approver, eligibility, limits); open-shift eligibility and confirmation; on-call rules; auto-schedule objectives and whether advisory or can publish; override policy (which rules are hard); publish cadence & notice policy; whether hard safety minimums are non-overridable; all thresholds configurable.

## 14. Inconsistencies noticed
- No biometric mentions.
- Roster status enum is only `draft/published`, but matrix and text speak of "Approve / publish" and an "approved roster" — no separate approved status or approve endpoint.
- Status values for `roster_assignments`, `swap_requests`, `open_shifts`, `oncall_schedules` are not enumerated.
- Dept head may "Propose" coverage rules/rotation patterns, but no proposal flow/endpoint exists.
- No endpoints for: swap reject/decline by counterpart or manager, listing swaps/open shifts (GET), PATCH rotation patterns, rule override (presumably on publish/assignment), on-call call-in conversion, job status polling for generate, audit log.
- Swap re-check is "at approval" (Sec 8/14), but acceptance test says a rule-breaching swap is rejected "when submitted".
- `roster_assignment document (shape)` and both API samples are empty in the export.
- Rule references in Sec 21 (e.g. auto-schedule cites Rule 11) loosely map to the numbered list.
- "Leave collision" says an employee on leave "cannot be rostered", while Leave module frees shifts — consistent, but the UI must block assigning on approved-leave days with no named error code.
