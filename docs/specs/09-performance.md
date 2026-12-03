# Module 9 — Performance Management: Frontend Digest

Source: `specs/09-performance.txt` (all 770 lines read). The web console (React) is for managers and HR. The mobile app (React Native) is where staff do self-assessment, feedback and training.

## 1. Purpose
Runs goals/KPIs, appraisal cycles with 360 feedback and calibration, probation confirmation, and training & certification. This includes the mandatory clinical training (BLS, ACLS, infection control, fire safety) that can gate clinical rostering. The module produces outcomes such as confirmation, rating, increment basis, promotion, PIP and training status. It hands them to Core HR and Payroll and never changes lifecycle state or pay itself.

## 2. Roles & permissions
| Action | Super Admin | HR Manager | Dept Head / Manager | Employee | Peer / Reviewer |
|---|---|---|---|---|---|
| Configure cycles, scales, criteria | ✓ | ✓ | – | – | – |
| Set / cascade goals | ✓ | ✓ | ✓ (own team) | Propose own | – |
| Submit self-assessment | – | – | – | ✓ (self) | – |
| Manager review & rating | ✓ | ✓ | ✓ (own team) | – | – |
| Give 360 / peer feedback | – | – | ✓ | ✓ (requested) | ✓ (requested) |
| Calibrate ratings | ✓ | ✓ | Participate | – | – |
| Sign off appraisal | ✓ | ✓ | ✓ (own team) | Acknowledge | – |
| Probation confirmation decision | ✓ | ✓ | Recommend | – | – |
| Assign / verify training | ✓ | ✓ | ✓ (own team) | Complete own | – |
| View own goals & final rating | ✓ | ✓ | ✓ | ✓ (self) | – |
| View raw peer/360 feedback | ✓ (admin) | ✓ | Consolidated only | – | Own only |
| View performance reports | All | HR scope | Dept scope | Self | – |

**Permission codes:**
- `cycle.configure`
- `goal.set`
- `appraisal.selfassess`, `appraisal.review`, `appraisal.signoff`
- `feedback.give`
- `calibration.run`
- `probation.decide`
- `training.assign`

Roles are facility- or team-scoped. Appraisal and probation routes follow Company Admin workflows.

**Data scope:**
- Managers see only their team.
- Employees see their own goals, final rating and development plan, but not raw peer feedback.
- HR sees everything within assigned facilities.
- Sensitive outcomes (low ratings, PIPs) are restricted to the manager/HR chain.

**360 anonymity:**
- Raw feedback can be anonymised; employee and manager then see consolidated themes only.
- Who sees raw feedback is configurable per policy.
- Reviewer identity is stored but access-gated to admin/HR and audited.
- A normal user cannot bypass the anonymity setting.

**Role-based rendering:**
- Employees: self (goals, self-assessment, final rating, own training).
- Managers: their team.
- HR: all, plus calibration and config.

## 3. Screens / pages
Common UI states: loading skeletons, empty, error (retry), stage chips, locked-cycle badge, anonymity indicators, expiry warnings. Forms are keyboard-navigable; calibration grids are virtualised. WCAG 2.1 AA; org timezone and locale.

**Web console (React)**
- **/performance/goals — Goal setting.** Who: Manager (own team), HR, Super Admin; employee proposes own.
  - Set/cascade goals with weights. A live sum-to-100 check blocks save until the total is 100%.
  - Alignment view: individual goals → department/organisation goals.
  - Goal rows: title, target, weight, KPI (auto-source or manager-rated), progress, aligned_to, due date.
  - Goals are read-only once the cycle is locked (locked badge).
- **/performance/appraisals/:id — Appraisal form.**
  - Self section and manager section with criteria scores (rating scale) and comments.
  - A stage stepper shows self → manager → 360 → calibration → sign-off.
  - Actions are enabled only for the right role at the right stage: submit self, submit review, request/submit 360, calibrate, sign off, acknowledge.
  - Lists: /perf/appraisals/me and /perf/appraisals/team (team queue for managers).
- **/performance/calibration — Calibration.** Who: HR (managers participate).
  - Cross-team rating view with a distribution chart to spot skew.
  - Adjusting a rating requires a note.
- **/performance/probation — Probation dashboard.** Who: HR, managers.
  - Shows upcoming and overdue confirmations (overdue is flagged and escalated).
  - Review & decide: Confirm / Extend (new end date) / do-not-confirm, each with a reason. Managers recommend; HR decides.
- **/performance/training — Training catalogue & assignment.**
  - Catalogue: name, type, mandatory_for_roles, validity_months.
  - Assign required training (sessions, deadlines).
  - Track completion and expiry, and verify completion.
  - Overdue/expiring mandatory items are shown prominently.
- **/performance/outcomes — Outcomes.** Increment, promotion and PIP recommendations, plus hand-off status to Payroll/Core HR. Succession readiness also sits here.
- **/performance/reports — Reports:** completion, rating distribution, training status, succession, and the rest in §11.

**Mobile-only (React Native)**
- **My goals:** view goals and progress.
- **Self-assessment:** complete the self-review.
- **Give feedback:** submit 360/peer feedback, with anonymity clearly indicated.
- **My training:** required/completed training; complete/renew; expiry alerts.
- **My appraisal:** final rating, acknowledgement, development plan.

The spec puts employee self-service on mobile. Whether the web also exposes employee self views is not stated; role-based rendering says "Employees see self".

## 4. Forms
- **Appraisal cycle (HR config):**
  - Fields: name, type (`annual` / `half-yearly` / `probation`), period (open window), rating_scale (e.g. 1–5 or defined bands), criteria[] (competencies + goals, weighted), status.
- **Goal:**
  - Fields: employee_id, cycle_id, title, description, target, due date, weight (%), kpi_ref (valid data source, or manager-rated), aligned_to (department/org goal), type qualitative/quantitative, progress.
  - Validation: the weights of a set must total 100% (`WEIGHTS_NOT_100`). Goals can only be set within an open cycle.
- **Self-assessment:** self rating(s) against criteria plus comments.
- **Manager review:** criteria scores, rating, comments. Requires a submitted self-assessment (per policy).
- **360 / peer feedback:** scores, comments, anonymous flag. Only requested/assigned reviewers can submit.
- **Calibration adjustment:** adjusted rating plus a mandatory note.
- **Sign-off:** by manager/HR (never self). Employee **Acknowledge** action.
- **Probation decision:**
  - Fields: recommendation (manager), decision `Confirm` / `Extend` / do-not-confirm, reason (required), new_end (required when Extend), decided_by.
- **Training (catalogue):** name, type, mandatory_for_roles[], validity_months.
- **Training record:**
  - Fields: employee_id, training_id, name/type/provider, completed_at, issue/expiry_date (expiry_date computed or entered), status, evidence upload (evidence_ref).
- **Development plan:**
  - Fields: employee_id, actions[] (training, mentoring, stretch goals), review_date, status.
- **PIP:** objectives, support, review timeline/date. Outcome: `improved` / `closed` / `escalated`.
- **Outcome:** type (increment / promotion / PIP / succession), with the increment basis (percentage/amount tied to rating band) and an effective date.

## 5. Entities & fields
| Collection | Fields |
|---|---|
| appraisal_cycles | name, type (annual/half-yearly/probation), period, rating_scale, criteria[], status |
| goals | employee_id, cycle_id, title, target, weight, kpi_ref, progress, aligned_to |
| appraisals | employee_id, cycle_id, self_assessment, manager_review, final_rating, status, signoff |
| feedback_360 | appraisal_id, reviewer_id, anonymous, scores, comments |
| probation_reviews | employee_id, probation_end, recommendation, decision, new_end?, decided_by |
| trainings | name, type, mandatory_for_roles[], validity_months |
| training_records | employee_id, training_id, completed_at, expiry_date, status, evidence_ref |
| development_plans | employee_id, actions[], review_date, status |

There is one unique appraisal per (employee_id + cycle_id). Appraisals reference the cycle's configuration version. In anonymous read models the reviewer identity is stripped.

**State machines:**
- **Appraisal stages** (strict order, no skipping): self-assessment → manager review → 360/peer → calibration → sign-off, then employee acknowledgement. The spec does not enumerate the exact `status` string values.
- **Cycle:** open window → closed/locked (immutable). Post-lock changes are tracked adjustments. `CYCLE_LOCKED` is returned on edit.
- **Probation decision:** Confirm (→ Core HR Probation → Confirmed) / Extend (new end date, next review scheduled) / do-not-confirm.
- **PIP outcome:** improved / closed / escalated.
- **Training status** (report categories): valid / expiring / overdue. Expiry alerts fire at 90/60/30 days (configurable).
- **KPI:** automatic (data source) or manager-rated. If the source is unavailable, fall back to a manager rating and flag the missing KPI.

## 6. Workflows / scenarios
- **S1 Goals.**
  1. The dept head sets team goals.
  2. Individual goals are agreed (the employee may propose) and weighted to 100%.
  3. If the weights are not 100%, save is blocked.
- **S2 Annual appraisal.**
  1. Cycle started; the employee gets "self-assessment due".
  2. Self-assessment.
  3. The manager gets "Manager review pending" and does the review/rating.
  4. Peers get "360 feedback requested" and submit.
  5. HR calibrates (gets "Calibration/sign-off pending").
  6. Manager/HR signs off. The employee gets "rating available" and acknowledges.
  7. A missing self-assessment or feedback blocks progress per policy.
- **S3 Probation.**
  1. A review is auto-created a configurable lead time before probation end. Manager and HR get "confirmation due".
  2. The manager recommends; HR confirms.
  3. `probation.confirmed` fires and Core HR records Probation → Confirmed.
  4. Overdue cases are flagged and escalated (`PROBATION_OVERDUE`).
- **S4 Mandatory training expiring.**
  1. Alerts go out at 90/60/30 days to employee, manager and HR (push, in-app, email).
  2. On lapse: `training.overdue`, Compliance flags it, and clinical rostering can be blocked.
  3. Recording a renewal clears the flag.
- **S5 Rating → increment.** HR produces an increment outcome; the basis goes to Payroll (`outcome.increment`). Payroll computes the money.
- **S6 Promotion.** `outcome.promotion` goes to Core HR (new designation/grade from the effective date) and Payroll (band). Retro-effective changes are handled by Payroll arrears.
- **S7 PIP.** A low rating leads to a PIP with objectives and a review date. Progress is tracked and the outcome recorded. With no improvement, escalate. Manager and employee get "PIP review due".
- **S8 360 request.**
  1. Peers are invited (anonymous).
  2. Consolidated themes are shown.
  3. Non-responders get reminders; the decision uses the available feedback.
- **S9 Mid-cycle transfer.** Triggered by a Core HR event. The appraisal carries over and the new manager continues. Prior input is retained; the handover is audited.
- **S10 New joiner mid-cycle.** Pro-rated/short cycle or deferral per policy. The probation cycle applies first.
- **S11 Rating appeal.** The employee raises an appeal through the configured process. The original and the outcome are recorded; the appeal window is enforced.
- **S12 Cycle close & lock.** HR closes the cycle. All appraisals are finalised, history locked, outcomes handed off.

## 7. API endpoints
Base path is `/api/v1`, JWT plus role + team scope.

| Method & path | Purpose |
|---|---|
| GET/POST/PATCH `/perf/cycles` | Manage cycles, scales, criteria (HR) |
| GET/POST `/perf/goals` · PATCH `/perf/goals/{id}` | Set / update goals |
| GET `/perf/appraisals/me` | My appraisals |
| GET `/perf/appraisals/team` | Team appraisals |
| POST `/perf/appraisals/{id}/self` | Submit self-assessment |
| POST `/perf/appraisals/{id}/review` | Manager review & rating |
| POST `/perf/appraisals/{id}/feedback` | Submit 360/peer feedback |
| POST `/perf/appraisals/{id}/calibrate` | Calibrate (note required) |
| POST `/perf/appraisals/{id}/signoff` | Sign off |
| GET/POST `/perf/probation` · POST `/perf/probation/{id}/decide` | Probation reviews & decision |
| GET/POST `/perf/trainings` · POST `/perf/training-records` | Training catalogue & records |
| POST `/perf/appraisals/{id}/outcome` | Produce outcome (increment/promotion/PIP) |
| GET `/perf/reports/{key}` | Completion, rating distribution, training status |

**Error codes:**
- `WEIGHTS_NOT_100`
- `SELF_ASSESSMENT_REQUIRED`
- `NOT_ASSIGNED_REVIEWER`
- `CYCLE_LOCKED`
- `PROBATION_OVERDUE`
- `FORBIDDEN`

360 endpoints respect anonymity. The sample bodies ("manager review", "probation decision") are missing from the export.

## 8. Business rules & validations affecting UI
1. **Goal weights sum to 100%.** Block save and show the running total.
2. **Stage order.** No skipping or out-of-turn actions. Disable actions outside the current stage/role.
3. **Self before manager.** Disable manager review until self is submitted (per policy).
4. **No self-approval.** Hide or disable sign-off on one's own appraisal.
5. **360 anonymity.** Hide identity from unauthorised roles. Show an anonymity indicator.
6. **Reviewer scope.** Only requested reviewers submit; managers see their team only.
7. **Probation timeliness.** Flag overdue items.
8. **Confirmation via Core HR.** Show hand-off status, not a direct state change.
9. **Rating feeds outcomes, not pay.** Never show computed pay here; show the basis only.
10. **Mandatory-training gating.** Surface overdue items prominently.
11. **Calibration notes.** Adjustments require a note.
12. **Locked cycle immutable.** Read-only plus locked badge; corrections are tracked adjustments.
13. **Final rating.** A weighted roll-up of criteria/goals, reproducible from the inputs. The UI may display the breakdown.
14. **Config from Company Admin.**
15. **Audit.** Goals, stages, calibration, probation, training verification and outcomes are audited.

Exports mask ratings/feedback unless permitted.

## 9. Integrations with other modules
- **Core HR (input):** employee, manager, designation, grade, probation dates. Mid-cycle transfer events come from Core HR.
- **Attendance (input):** attendance/punctuality KPI inputs (automatic KPIs).
- **External / HIS (Confirm):** patient-feedback and clinical-quality KPIs.
- **Company Admin:** cycles/scales/criteria config, appraisal/probation workflows (shared engine), notification templates.
- **Core HR (output):** confirmation (Probation → Confirmed), promotion (designation/grade), rating history.
- **Payroll (output):** increment basis tied to the rating band, and the promotion band.
- **Compliance and Shifts (output):** mandatory-training status. Overdue training can gate clinical rostering.

## 10. Notifications & events
**Events:**
- `cycle.started`
- `appraisal.submitted`, `appraisal.signed`
- `rating.finalized`
- `probation.due`, `probation.confirmed`
- `training.assigned`, `training.overdue`, `training.completed`
- `outcome.increment`, `outcome.promotion`

**User notifications:**

| Notification | Recipients | Channels |
|---|---|---|
| Cycle started / self-assessment due | Employee | In-app, email |
| Manager review pending | Manager | In-app, email |
| 360 feedback requested | Peers / reviewers | In-app, email |
| Calibration / sign-off pending | HR / manager | In-app |
| Appraisal signed / rating available | Employee | In-app, email |
| Probation confirmation due / overdue | Manager, HR | In-app, email |
| Mandatory training expiring / overdue | Employee, manager, HR | Push, in-app, email |
| PIP review due | Manager, employee | In-app |

Probation-due and training alerts are time-sensitive.

## 11. Reports / dashboards / widgets
All reports respect role scope. Exports are audited and available as Excel/PDF/CSV with ratings/feedback masked. They support drill-down to an appraisal/record.

| Report | Content | Filters |
|---|---|---|
| Appraisal completion | cycle progress by stage/team | cycle, department |
| Rating distribution | ratings by team/grade (calibration) | cycle, department, grade |
| Probation due / overdue | pending or past-end confirmations | facility, status |
| Training & certification status | mandatory clinical: valid/expiring/overdue | facility, training type |
| Goal achievement | goal progress, KPI attainment | cycle, department |
| PIP tracking | active PIPs & outcomes | department, status |
| Succession readiness | talent/succession view | department, role |
| Development plans | plans & progress | department, status |
| Appraisal history | an employee's rating/goal history | employee |

Further widgets:
- Probation upcoming/overdue on the HR/manager dashboard.
- Rating-distribution chart in calibration.
- Expiry warnings.

## 12. Edge cases & error states
| Case | UI handling |
|---|---|
| Mid-cycle transfer/manager change | Appraisal carries over; prior input retained |
| Probation overdue | `PROBATION_OVERDUE` flag/escalation |
| 360 not submitted | Reminder; proceed on available feedback |
| Rating dispute/appeal | Appeal within window; original + outcome recorded |
| Mandatory training expired | Compliance flag; rostering may block; renewal clears |
| Incomplete self-assessment | Manager review blocked (`SELF_ASSESSMENT_REQUIRED`) |
| Weights ≠ 100% | `WEIGHTS_NOT_100` |
| Locked cycle edit | `CYCLE_LOCKED`; use tracked adjustment |
| New joiner mid-cycle | Pro-rated/short cycle or deferral; probation first |
| Self-sign-off attempt | Rejected |
| Unassigned reviewer submits | `NOT_ASSIGNED_REVIEWER` |
| Anonymity breach attempt | Identity hidden; access audited |
| Outcome hand-off fails | Rollback or outbox retry; no partial outcome (show pending/failed hand-off status) |
| Concurrent appraisal edits | Optimistic concurrency |
| KPI source unavailable | Manager rating fallback; flag missing auto KPI |

## 13. Open questions / Confirm items
- Rating scale (1–5 or bands) and criteria/competencies per role.
- Cycle frequency (annual, half-yearly, quarterly) and probation-cycle timing.
- 360 participants and anonymity (to whom).
- Default probation length per grade/type, and who confirms/extends.
- KPI definitions & sources (clinical-quality, patient-feedback via HIS/survey) and which are automatic.
- Mandatory training list per role and validity periods.
- Increment linkage: rating band → increment %.
- Whether calibration is used, and how.
- PIP policy: triggers, duration, outcomes.
- Appeal process and window.
- Whether succession/talent mapping is in scope.

## 14. Inconsistencies noticed
- **Biometrics:** no biometric/fingerprint/face mentions in this module.
- **Cycle types:** `quarterly` is raised in the open questions, but the data model type enum is annual/half-yearly/probation only.
- **Scenario actor:** S8 "360 feedback request" lists "Recruiter/Manager" as the actor; Recruiter is not a role in this module.
- **Missing data structures:**
  - No PIP, outcome, calibration-adjustment or appeal collections are in the data model, though screens and flows need them.
  - Appraisal and training `status` enums are undefined.
- **Missing events and endpoints:** no events for probation extend/do-not-confirm or PIP, and no endpoints for PIP updates, development plans, appeals, acknowledgement, 360 request/invite, or tracked adjustments.
- **Missing permission codes:** none for PIP/outcomes/reports/training completion (`training.assign` only).
- **Dept Head 360 permission:** the matrix gives Dept Head / Manager unconditional ✓ for "Give 360 feedback", while others are "(requested)". Rule 6 says only requested/assigned reviewers can submit.
- **Missing samples:** the sample bodies and "appraisal document (shape)" are missing from the export.
- **Module numbering:** Attendance is called Module 3 here, while Module 7 refers to "Module 4's connector" for attendance devices.
- **Employee self-service platform:** it is listed only under mobile; it is unclear whether web employee views exist.
