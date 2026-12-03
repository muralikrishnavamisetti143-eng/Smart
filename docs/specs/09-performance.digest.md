# Module 9 — Performance Management — Backend Digest

Source: `09-performance.txt` (all 22 sections). The "[spec gap]" tag marks a point where the extracted text is missing. The "[inferred]" tag marks a reasonable reading the spec does not state.

## 1. Purpose and boundaries

**Owns:**
- **A. Goals and KPIs:** objectives, measurable KPIs, cascade from department to individual, weighting, progress.
- **B. Appraisal cycles and 360 feedback:** self → manager → 360 → calibration → sign-off, with configured rating scales.
- **C. Probation and confirmation:** tracking probation, auto-created confirmation reviews, confirm or extend.
- **D. Training, certification and development:** required/completed training, including **mandatory clinical training** (BLS, ACLS, infection control, fire safety); expiry tracking; development plans.
- **E. Outcomes:** rating → increment basis, promotion proposal, succession readiness, PIP; the immutable performance history.

**Does NOT own:**
- The employee master or lifecycle state (Core HR). This module triggers confirmation and promotion; Core HR records them.
- Pay or increment calculation (Payroll). This module provides only the basis.
- Licence/credential issuance and verification (Recruitment/Compliance).
- Appraisal/approval workflow configuration (Company Admin).

**Principle (outcome vs record):** this module produces outcomes. It never sets lifecycle state or pay itself.

**Design rules:**
- Appraisals follow a signed-off workflow.
- 360 feedback can be anonymous.
- History is immutable once a cycle is locked.
- Scales, criteria and cycles are configured, not hard-coded.

**Inputs:** read by `employee_id` and never re-keyed.
- From Core HR: employee, manager, designation, grade, probation dates.
- From Attendance: attendance/punctuality KPIs.
- From Company Admin: workflows.

## 2. Roles and permission keys

**Roles:** Super Admin, HR Manager, Dept Head / Manager, Employee, Peer / Reviewer.

**Permission keys (exact):** `cycle.configure`, `goal.set`, `appraisal.selfassess`, `appraisal.review`, `feedback.give`, `calibration.run`, `appraisal.signoff`, `probation.decide`, `training.assign`. Roles are facility- or team-scoped. The appraisal and probation routes follow Company Admin workflows.

| Action | Super Admin | HR Manager | Dept Head/Manager | Employee | Peer/Reviewer |
|---|---|---|---|---|---|
| Configure cycles, scales, criteria | ✓ | ✓ | – | – | – |
| Set/cascade goals | ✓ | ✓ | ✓ own team | Propose own | – |
| Submit self-assessment | – | – | – | ✓ self | – |
| Manager review and rating | ✓ | ✓ | ✓ own team | – | – |
| Give 360/peer feedback | – | – | ✓ | ✓ requested | ✓ requested |
| Calibrate ratings | ✓ | ✓ | Participate | – | – |
| Sign off appraisal | ✓ | ✓ | ✓ own team | Acknowledge | – |
| Probation confirmation decision | ✓ | ✓ | Recommend | – | – |
| Assign/verify training | ✓ | ✓ | ✓ own team | Complete own | – |
| View own goals and final rating | ✓ | ✓ | ✓ | ✓ self | – |
| View raw peer/360 feedback | ✓ admin | ✓ | Consolidated only | – | Own only |
| View performance reports | All | HR scope | Dept scope | Self | – |

**Data scope:**
- Manager: their team only.
- Employee: own goals, final rating, development plan and own training. Never raw peer feedback.
- HR: everything within assigned facilities.

Sensitive outcomes (low ratings, PIPs) are restricted to the manager/HR chain. Who sees raw 360 feedback is configurable per policy.

**Missing permission keys:** none are listed for completing own training, acknowledging, PIP management, or producing outcomes. [inferred] Map these to `training.assign` or `appraisal.signoff` / HR, or add keys (Confirm).

## 3. Data model (MongoDB)

| Collection | Key fields (exact) | Notes |
|---|---|---|
| `appraisal_cycles` | name, type (annual/half-yearly/probation), period, rating_scale, criteria[], status | Criteria are weighted (competencies + goals). Has an open window, then closes and locks. Appraisals reference the cycle's **config version**. |
| `goals` | employee_id, cycle_id, title, target, weight, kpi_ref, progress, aligned_to | `aligned_to` points to a department/org goal (cascade). Also description and due date (§5). Qualitative or quantitative. |
| `appraisals` | employee_id, cycle_id, self_assessment, manager_review, final_rating, status, signoff | **Unique (employee_id, cycle_id).** Status index for workflow queues. [inferred] Add manager_id (supports handover), calibration adjustments[] with notes, acknowledgement, workflow_instance_id, appeal, adjustments[] (post-lock), version. |
| `feedback_360` | appraisal_id, reviewer_id, anonymous, scores, comments | `reviewer_id` is stored but access-gated and audited. Index on (appraisal_id). [inferred] Add requested/assigned reviewer list and status (requested/submitted). |
| `probation_reviews` | employee_id, probation_end, recommendation, decision, new_end?, decided_by | `decision` is confirm / extend / do-not-confirm, each with a reason. Index on (probation_end) for the scheduler. |
| `trainings` | name, type, mandatory_for_roles[], validity_months | The training catalogue. |
| `training_records` | employee_id, training_id, completed_at, expiry_date, status, evidence_ref | Also provider (§8). Index on (employee_id, status) and on expiry_date for the expiry job. |
| `development_plans` | employee_id, actions[], review_date, status | Actions include training, mentoring, stretch goals. |

**Missing collections:** none are defined for **PIPs**, **outcomes** (increment/promotion/succession recommendations and their hand-off status), **department/org goals** (cascade targets), **appeals**, or **post-lock adjustments**. [inferred] Add `pips` (employee_id, objectives, support, review_date, outcome improved/closed/escalated), `performance_outcomes` (appraisal_id, type increment/promotion/succession/pip, basis, effective_date, handoff_status, idempotency key) and an outbox collection. The "appraisal document (shape)" sample is missing [spec gap].

**Final rating:** a weighted roll-up of criteria and goals that must be reproducible from the stored inputs. Store the inputs, the weights and the scale version.

## 4. State machines / lifecycles

**Appraisal cycle [inferred states]:** draft (configured) → open (`cycle.started`) → closed → **locked** (immutable). On close, all appraisals are finalised and outcomes handed off.

**Appraisal (via the shared approval engine):** `self-assessment → manager review → 360/peer → calibration → sign-off → acknowledged`.
- The order is strict. A stage cannot be skipped or acted on out of turn.
- Manager review requires the self-assessment first, per policy (`SELF_ASSESSMENT_REQUIRED`).
- Sign-off is done by a manager or HR. An employee can never sign off their own appraisal.
- The employee acknowledges after sign-off.
- After lock, changes are made only as tracked adjustments (`CYCLE_LOCKED` for edits).
- **Optional appeal:** within the appeal window, the employee raises an appeal. The original rating and the appeal outcome are both recorded.
- Missing 360 feedback triggers a reminder. The decision proceeds on the available feedback, per policy.

**Goal:** draft/proposed (the employee can propose) → agreed → progress updates → fixed when the cycle locks. Goals are set only within an open cycle.

**Probation review:**
- Auto-created a configurable lead time before `probation_end` (`probation.due`).
- The manager recommends; HR decides **Confirm** (`probation.confirmed`, handed to Core HR as Probation → Confirmed with the confirmation date), **Extend** (`new_end`, next review scheduled, every extension recorded), or **do-not-confirm** (rare, with reason).
- If the end date passes without a decision, the review is overdue: flagged and escalated (`PROBATION_OVERDUE`).

**Training record:** assigned (`training.assigned`) → completed (`training.completed`, verified) → expiring (90/60/30-day alerts) → overdue/expired (`training.overdue`, Compliance flag, possible rostering block) → renewed (clears the flag).

**PIP:** active → review → `improved | closed | escalated`.

**Development plan:** active → reviewed (`review_date`) → closed [inferred].

## 5. API endpoints (REST `/api/v1`, JWT, role + team scope)

| Method and path | Purpose | Permission [inferred mapping] |
|---|---|---|
| GET/POST/PATCH `/perf/cycles` | Manage cycles, scales, criteria | `cycle.configure` |
| GET/POST `/perf/goals`, PATCH `/perf/goals/{id}` | Set/update goals | `goal.set` (employee: propose own) |
| GET `/perf/appraisals/me` | My appraisals | Self |
| GET `/perf/appraisals/team` | Team appraisals | `appraisal.review` (team scope) |
| POST `/perf/appraisals/{id}/self` | Submit self-assessment | `appraisal.selfassess` (self) |
| POST `/perf/appraisals/{id}/review` | Manager review and rating | `appraisal.review` |
| POST `/perf/appraisals/{id}/feedback` | Submit 360/peer feedback | `feedback.give` (requested reviewers only) |
| POST `/perf/appraisals/{id}/calibrate` | Calibrate (note required) | `calibration.run` |
| POST `/perf/appraisals/{id}/signoff` | Sign off | `appraisal.signoff` (not self) |
| GET/POST `/perf/probation` | Probation reviews | HR/manager |
| POST `/perf/probation/{id}/decide` | Confirm/extend decision | `probation.decide` |
| GET/POST `/perf/trainings` | Training catalogue | `training.assign` / `cycle.configure` |
| POST `/perf/training-records` | Record completion/assignment | `training.assign`, or employee for own completion |
| POST `/perf/appraisals/{id}/outcome` | Produce an outcome (increment/promotion/PIP) | HR |
| GET `/perf/reports/{key}` | Completion, rating distribution, training status | Report scope |

**Error codes:** `WEIGHTS_NOT_100`, `SELF_ASSESSMENT_REQUIRED`, `NOT_ASSIGNED_REVIEWER`, `CYCLE_LOCKED`, `PROBATION_OVERDUE`, `FORBIDDEN`.

**Conventions:**
- 360 endpoints respect anonymity: read models strip reviewer identity.
- Outcomes are handed off transactionally and idempotently.
- The "manager review" and "probation decision" samples are missing [spec gap].

**Not listed but needed [inferred]:**
- Acknowledge a signed appraisal.
- Request 360 reviewers.
- Appeal.
- PIP CRUD.
- Development-plan CRUD.
- Post-lock adjustment.
- Cycle close/lock.
- Training assignment to employees or roles.

**Services:** CycleService, GoalService, AppraisalWorkflow, FeedbackService, CalibrationService, ProbationService, TrainingService, OutcomeService. Events go through an outbox for reliable publication.

## 6. Business rules and validations (numbered as in spec §16)

1. **Goal weights sum to 100%.** Otherwise return `WEIGHTS_NOT_100`. For example, a set totalling 90% is rejected. Criteria weights also sum to 100%.
2. **Appraisal stage order.** self → manager → 360 → calibration → sign-off. No stage can be skipped or acted on out of turn.
3. **Self before manager.** Manager review requires the self-assessment, per policy (`SELF_ASSESSMENT_REQUIRED`).
4. **No self-approval.** Sign-off is by manager or HR only.
5. **360 anonymity.** When feedback is anonymous, reviewer identity is never exposed to unauthorised roles. It is stored access-gated, and every access is audited. A normal user cannot bypass the anonymity setting.
6. **Reviewer scope.** Only requested/assigned reviewers can submit feedback (`NOT_ASSIGNED_REVIEWER`). Managers review only their team.
7. **Probation timeliness.** The decision is due before or at the probation end. Overdue cases are flagged and escalated (`PROBATION_OVERDUE`).
8. **Confirmation via Core HR.** Confirmation and promotion trigger a Core HR lifecycle change. This module never sets the state itself.
9. **Rating feeds outcomes, not pay.** The module produces an increment basis (percentage/amount tied to the rating band). Payroll computes the money.
10. **Mandatory-training gating.** Overdue mandatory clinical training is surfaced to Compliance and can block clinical rostering via Compliance/Shifts.
11. **Calibration is recorded.** Every adjustment requires a note.
12. **A locked cycle is immutable.** Goals and appraisals cannot be edited (`CYCLE_LOCKED`). Corrections are tracked adjustments.
13. **The final rating is a defensible roll-up.** It is a weighted roll-up of criteria and goals, reproducible from the inputs.
14. **Configuration comes from Company Admin.** This covers cycles, scales, criteria and the appraisal/probation routes. Probation length and confirm authority come from Company Admin / Core HR.
15. **Audit.** Goal changes, each appraisal stage, calibration, probation decisions, training verification and outcome hand-offs are audited with actor plus before/after.

**Also:**
- A KPI must reference a valid data source or be manager-rated.
- Automatic KPIs pull from the owning module.
- If a KPI source is unavailable, fall back to a manager rating and flag the missing KPI.
- Expiry alert lead times are configurable; the default is 90/60/30 days.
- A new joiner mid-cycle gets a pro-rated or short cycle, or a deferral, per policy. The probation cycle applies first.
- On a mid-cycle transfer or manager change (a Core HR event), the appraisal carries over and the new manager continues. The prior manager's input is retained, and the ownership handover is audited.

## 7. Events and integrations

**Events emitted:** `cycle.started`, `appraisal.submitted`, `appraisal.signed`, `rating.finalized`, `probation.due`, `probation.confirmed`, `training.assigned`, `training.overdue`, `training.completed`, `outcome.increment`, `outcome.promotion`.

| Event | Consumers |
|---|---|
| `probation.confirmed` | Core HR (lifecycle), Payroll |
| `outcome.promotion` | Core HR (designation/grade), Payroll (band) |
| `outcome.increment` | Payroll (applies from the effective date) |
| `rating.finalized` | Core HR (history), Reports |
| `training.overdue` | Compliance, Shifts (rostering gate) |
| `training.completed` | Compliance, Employee |

**Consumed:**
- Core HR transfer/manager-change events (S9).
- Core HR new-joiner and probation dates, which are the trigger for probation tracking. These likely come from `employee.activated` (Module 8) and the onboarding record.
- Attendance KPI data.
- Company Admin workflow step events, cycle/criteria config, and templates.

**Outputs:**
- **Core HR:** confirmation (Probation → Confirmed plus the date), promotion (new designation/grade plus effective date), rating history.
- **Payroll:** increment basis. Retro-effective promotions are handled through Payroll arrears.
- **Compliance/Shifts:** mandatory-training status.

**Overlap:** Recruitment hands BLS/ACLS credentials to Compliance at hire, and this module tracks ongoing mandatory training. Agree which side owns the BLS/ACLS expiry record so they do not double-track.

**User notifications** (via the shared service):
- Cycle started / self-assessment due → employee (in-app, email).
- Manager review pending → manager (in-app, email).
- 360 requested → reviewers (in-app, email).
- Calibration/sign-off pending → HR/manager (in-app).
- Appraisal signed / rating available → employee (in-app, email).
- Probation due/overdue → manager and HR (in-app, email).
- Mandatory training expiring/overdue → employee, manager and HR (push, in-app, email).
- PIP review due → manager and employee (in-app).

Probation and training alerts are time-sensitive.

## 8. Background jobs / schedulers

1. **Probation scheduler (ProbationService).** Creates confirmation reviews a configurable lead time before `probation_end`, emits `probation.due`, and flags and escalates overdue reviews. It uses the `probation_end` index.
2. **Training expiry engine (TrainingService).** Raises 90/60/30-day alerts and, on lapse, emits `training.overdue` to Compliance/Shifts. It uses the `expiry_date` index.
3. **Reminder jobs** for pending self-assessments, manager reviews, 360 non-responders, PIP reviews, development-plan review dates and training deadlines.
4. **Automatic KPI refresh** from Attendance and other sources where available.
5. **Outbox publisher** with retries. Consumers must be idempotent.
6. [inferred] **Cycle window close/lock** at the end of the period, and enforcement of the appeal window.

## 9. Edge cases, security/privacy, non-functional

**Edge cases (spec §20):**
- A mid-cycle manager change carries the appraisal over and is audited.
- Overdue probation is flagged and escalated.
- Missing 360 feedback triggers a reminder and the decision proceeds.
- Appeals respect the appeal window.
- Expired mandatory training for an active clinician triggers a Compliance flag and a possible rostering block; renewal clears it.
- A missing self-assessment blocks manager review.
- Weights that do not total 100% are rejected.
- Editing a locked cycle returns `CYCLE_LOCKED`.
- A new joiner mid-cycle is pro-rated or deferred.
- Self sign-off is rejected.
- An anonymity breach attempt keeps the identity hidden and audits the access.
- **If an outcome hand-off fails, roll back or retry via the outbox. There must be no partial outcome.**
- Concurrent edits use optimistic concurrency.
- An unavailable KPI source falls back to a manager rating.

**Security:**
- RBAC + team scope on every call.
- Feedback read models strip identity.
- No rating details, feedback content or reviewer identities appear in application logs.
- Retention follows policy.
- Exports are audited, and ratings/feedback are masked unless the viewer is permitted.

**Reports (spec §19):**
- Appraisal completion (cycle, department).
- Rating distribution (cycle, department, grade).
- Probation due/overdue (facility, status).
- Training and certification status: valid/expiring/overdue (facility, training type). This is clinical-governance evidence.
- Goal achievement (cycle, department).
- PIP tracking (department, status).
- Succession readiness (department, role).
- Development plans (department, status).
- Appraisal history (employee).

Exports are Excel/PDF/CSV and feed the Reports module dashboards.

**Non-functional:**
- Calibration grids must handle large teams (paginate or aggregate on the server).
- The mobile app covers self-assessment, feedback and training.
- Org timezone and locale.
- Evidence for NABH/JCI.

## 10. Open questions / Confirm items, and biometric notes

**Confirm items (spec §22):**
1. Rating scale (1–5 or bands) and criteria/competencies per role.
2. Cycle frequency (annual, half-yearly, quarterly) and probation-cycle timing.
3. 360 participants and anonymity: who gives feedback, and whether and to whom it is anonymous.
4. Probation length per grade/type, and who confirms or extends.
5. KPI definitions and sources: patient-feedback and clinical-quality KPIs from HIS/survey systems, and which KPIs are automatic.
6. Mandatory training list per role and validity periods.
7. Increment linkage from rating band to percentage (Payroll owns the calculation).
8. The calibration process.
9. PIP policy: triggers, duration, outcomes.
10. Appeal process and window.
11. Whether succession/talent mapping is in scope.

**Additional gaps noticed:**
- No collections for PIP, outcomes, org goals or appeals.
- No endpoints for acknowledge, appeal, lock or PIP.
- S8 names "Recruiter/Manager" as the actor for 360 requests; this is likely a typo for HR/Manager.
- Ownership overlap with Compliance and Module 8 over training and certification expiry.
- The "Assign/verify training" permission for Employees ("Complete own") has no key.

**Biometric:** none. No mention of biometrics. The attendance/punctuality KPI comes from Attendance (Module 3), which must be non-biometric. Nothing here conflicts with the no-biometric rule.
