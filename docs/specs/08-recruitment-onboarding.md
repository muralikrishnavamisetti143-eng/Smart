# Module 8 — Recruitment & Onboarding: Frontend Digest

Source: `specs/08-recruitment-onboarding.txt` (all 756 lines read). There are three surfaces:
- the recruiter web console (React);
- a public/candidate portal (React);
- mobile touchpoints (React Native).

## 1. Purpose
Runs hiring from a department's manpower requisition through ATS pipeline, interviews and offer, to digital onboarding and credential verification. On activation it creates exactly one canonical Core HR employee with a login. For clinicians, activation is hard-gated on Verified registration/licence.

## 2. Roles & permissions
| Action | Super Admin | HR / Recruiter | Hiring Manager | Interviewer | Candidate |
|---|---|---|---|---|---|
| Raise requisition | ✓ | ✓ | ✓ (own dept) | – | – |
| Approve requisition | ✓ | ✓ | – (HR/budget approves) | – | – |
| Publish job / manage channels | ✓ | ✓ | – | – | – |
| View candidate profile / resume | ✓ | ✓ | Own requisition's candidates | Assigned candidates only | Self |
| Move pipeline stage | ✓ | ✓ | Recommend | – | – |
| Schedule interview | ✓ | ✓ | ✓ (own) | – | Accept slot |
| Record interview feedback | ✓ | ✓ | ✓ | ✓ (own) | – |
| Generate / send offer | ✓ | ✓ | Recommend | – | Receive |
| Accept offer | – | – | – | – | ✓ (self) |
| Manage onboarding tasks | ✓ | ✓ | Own-dept tasks | – | Own tasks |
| Verify credentials | ✓ | ✓ | – | – | Upload own |
| Activate employee (to Core HR) | ✓ | ✓ | – | – | – |
| View recruitment reports | All | HR scope | Own requisitions | – | – |

**Permission codes:**
- `requisition.create`, `requisition.approve`
- `job.publish`
- `candidate.view`
- `pipeline.move`
- `interview.schedule`
- `offer.manage`
- `onboarding.manage`
- `credential.verify`
- `employee.activate`

Roles may be facility- or department-scoped. Requisition and offer approvals follow workflows configured in Company Admin.

**Data scope:**
- Recruiters/HR: assigned facilities.
- Hiring managers: their department (their own requisitions' candidates).
- Interviewers: only assigned candidates, and only the fields the evaluation needs.
- Candidate portal: self only.
- Public job listings: anonymous (no login), with a privacy notice.

**Confidential data:**
- Background-check and credential data is visible to HR/recruiter only. Never show it to interviewers or the public.
- Evidence documents are in private storage with signed-URL access.

## 3. Screens / pages
Common UI states: loading skeletons, empty, error (retry), stage/status chips, gate-blocked banners, consent prompts (public portal), upload states. WCAG 2.1 AA; the drag-drop board must be keyboard-operable; localisation and org timezone.

**Recruiter web console**
- **/recruitment/requisitions — Requisitions.** Who: HR/Recruiter, Super Admin, Hiring Manager (own dept).
  - Create/track requisitions; show approval status and a budget indicator (headcount vs budgeted; over-budget flag).
  - Status chips use the requisition states (§5).
  - Show fulfilment (hired vs headcount).
  - Actions: create, edit draft, submit, approve/reject (approvers), publish as a job (only if Approved), close.
- **/recruitment/jobs/:id/pipeline — Pipeline board.** Who: Recruiter (full), Hiring Manager (own requisitions; can recommend moves).
  - Kanban per job with columns applied → screened → interview → selected → offer → hired, plus counts per stage (the funnel).
  - Drag-drop is validated: required stages cannot be skipped.
  - Reject/withdraw at any point requires a reason.
  - Flags for duplicate/merged candidates and "former employee — rehire".
- **/recruitment/candidates/:id — Candidate profile.**
  - Shows resume, application history, interview feedback, documents (permissioned), ratings, notes and stage history.
  - Interviewers see restricted fields only.
- **/recruitment/interviews — Interview scheduling.**
  - Book panels or rounds (e.g. screening, technical/clinical, panel, HR) with one or more interviewers.
  - Mode: in-person or online (meeting link).
  - Send invites.
  - Collect feedback/scores and show consolidated feedback.
  - Make the selection decision (Selected / reject with reason). Blocked if required feedback is incomplete.
- **/recruitment/offers — Offer.**
  - Generate the offer from a document template and preview the merged letter before sending.
  - Send, then track status (sent/accepted/declined).
  - On decline: revise and resend, or close the application.
- **/recruitment/onboarding — Onboarding dashboard.**
  - Checklist of tasks with owners, due dates, mandatory flag and status. Highlight overdue tasks.
  - Credential-verification status per credential: Verified / Pending / Rejected.
  - Activation gate panel listing outstanding mandatory docs/credentials (and tasks).
  - The **Activate** button is disabled with a reason until the gate passes.
- **/recruitment/reports — Reports:** funnel/conversion, time-to-hire, source effectiveness and the others in §11.

**Candidate portal (public / candidate-facing)**
- **/careers — Job listings** (public, no login): browse approved public openings.
- **/careers/:slug — Job detail.**
- **/careers/:id/apply — Apply:** submit application + resume, with a consent/privacy notice. Consent capture is required.
- **/candidate/application — My application** (candidate, self): track status; respond to (confirm/propose) interview slots.
- **/candidate/preboarding — Pre-boarding:** upload documents and credentials, fill forms, view onboarding tasks. Mandatory items are flagged.

**Mobile-only (React Native)**
- Hiring managers approve requisitions/offers on the go.
- Interviewers view the assigned candidate and submit structured feedback.

## 4. Forms
Exact types are not specified; field names follow the spec and data model.

- **Requisition:**
  - Fields: title, role/designation (designation_id), department_id, facility_id, headcount, employment type, grade_id, target join date (target_date), justification; for clinicians, required credentials/skills.
  - Masters (designation/grade/department) come from Company Admin.
  - Over-budget needs a documented override (reason) to approve.
- **Requisition approval/rejection:** decision plus reason (rejection requires a reason); over-budget override justification.
- **Job posting:**
  - Fields: requisition_id, title, description, location, type, channels[], closing_at, visibility (`internal` / `public`).
  - Allowed only from an Approved requisition.
- **Public apply (candidate):**
  - Fields: name, email, phone, resume upload (resume_file_id), source, consent (consent_version).
  - Strictly validated, minimal and rate-limited.
- **Stage move:** target stage; reason required for reject/withdraw.
- **Schedule interview:** application, round, interviewer_ids[], scheduled_at, mode (in-person/online + meeting link).
- **Interview feedback:**
  - Scores against configured criteria (e.g. clinical competence, communication, culture fit).
  - Comments.
  - Recommendation: `proceed` / `hold` / `reject`.
- **Selection decision:** Selected or reject + reason; the system records who decided and when.
- **Offer:** role, terms, letter (from template; letter_ref). Decline captures a reason / renegotiation.
- **Onboarding task:** name, owner, due_date, mandatory (bool), status. Typical tasks: employee-code issue, system access, asset issue, orientation, department induction.
- **Credential verification (per credential):**
  - Fields: type (registration/licence, qualification, specialty certification/mandatory training e.g. BLS/ACLS, background check), issuing_body, number, issue_date / expiry_date, evidence upload (evidence_ref).
  - verification_status: `Verified` / `Pending` / `Rejected` (rejected requires a reason).
- **Pre-boarding forms/doc upload (candidate):** mandatory items are flagged. The required set per employment type is TBD.

## 5. Entities & fields
| Collection | Fields |
|---|---|
| requisitions | title, department_id, designation_id, grade_id, facility_id, headcount, target_date, requested_by, status, approvals[] |
| job_postings | requisition_id, title, description, location, type, channels[], published_at, closing_at, visibility, status |
| candidates | name, email, phone, resume_file_id, source, consent_version, prior_employee_id? |
| applications | candidate_id, job_id, stage, source, submitted_at, status |
| interviews | application_id, round, interviewer_ids[], scheduled_at, mode, feedback[], outcome |
| offers | application_id, role, terms, letter_ref, status (sent/accepted/declined), sent_at |
| onboarding_records | candidate_ref, employee_code?, details, status, activation_gate |
| onboarding_tasks | onboarding_id, name, owner, due_date, mandatory, status |
| credential_verifications | onboarding_id, type, issuing_body, number, issue/expiry_date, verification_status, evidence_ref |

**State machines:**
- **Requisition:** Draft → Submitted → Under review → Approved / Rejected → Open (published) → Filled / Closed.
  - Publishing is only allowed from Approved.
  - It stays Open until headcount is filled or it is closed.
  - Hiring beyond headcount needs re-approval.
- **Application stage:** applied → screened → interview → selected → offer → hired.
  - Reject/withdraw is possible at any point, with a reason.
  - Valid transitions only; required stages cannot be skipped.
- **Offer status:** sent / accepted / declined.
- **Credential verification_status:** Verified / Pending / Rejected.
- **Interview recommendation:** proceed / hold / reject.
- **Job posting visibility:** internal / public. Status values are not enumerated (publish / close actions exist).
- **Onboarding record:** status values are not enumerated. The spec implies pre-activation → complete (activated). activation_gate is a computed pass/fail with a list of missing items.

## 6. Workflows / scenarios
- **S1 Requisition.**
  1. The hiring manager raises a requisition (e.g. 2 ICU nurses).
  2. It routes via the Company Admin approval workflow (HR and/or finance), which checks budgeted headcount.
  3. If over budget: flagged `OVER_BUDGET`, and a documented override is needed.
  4. The approver gets the "Requisition needs approval" notification. On approval the `requisition.approved` event fires.
- **S2 Publish & apply.**
  1. The recruiter publishes an approved requisition as a posting (careers page/channels).
  2. Candidates apply via the public portal.
  3. The recruiter inbox gets "Application received".
  4. Publishing an unapproved requisition is blocked (`REQUISITION_NOT_APPROVED`).
- **S3 Screen & move.** The recruiter moves applied → screened → interview; rejects close with a reason. Duplicate applications are merged/flagged.
- **S4 Interview & feedback.**
  1. Schedule a panel; the candidate and interviewers are notified, and the candidate can confirm/propose a slot.
  2. Interviewers submit structured feedback. They see only their own feedback until the recruiter consolidates (configurable).
  3. If someone no-shows, reschedule.
  4. Missing feedback blocks the decision per policy. Interviewers get "Feedback pending".
- **S5 Offer.**
  1. Generate from template, preview, send. The candidate gets "Offer sent / reminder" by email.
  2. If the candidate accepts, onboarding starts and the recruiter/HM are notified.
  3. If the candidate declines or renegotiates, issue a revised offer or close the application.
- **S6 Pre-boarding (candidate).** Upload docs and fill forms in the portal before day one. A missing mandatory doc will block activation later. The candidate gets "missing docs" reminders.
- **S7 Credential gating (HR).** HR verifies council registration/licence against the issuing body or evidence. If unverifiable/expired: activation is blocked and the person cannot be clinically rostered.
- **S8 Activate (HR).**
  1. HR completes the tasks and clicks Activate.
  2. The system creates one Core HR employee + self-service login transactionally, carries verified credentials (with expiry), links a rehire to prior_employee_id, and marks onboarding complete.
  3. `employee.activated` fires.
  4. If incomplete: blocked, listing what's missing. HR sees "Activation complete / blocked".
- **S9 Rejected/withdrawn.** Closed with reason; data retained per policy. Erasure requests are handled under retention rules.
- **S10 Duplicate candidate.** Matched on email/phone/fuzzy name and merged. A former employee is flagged for rehire.
- **S11 Internal transfer/rehire.** Links to the existing Core HR identity (rehire = new spell). An internal transfer creates no new identity.
- **S12 Task orchestration.** Tasks are assigned to HR/IT/Admin owners with due dates. Overdue tasks trigger reminder/escalation. Activation depends on mandatory tasks.

## 7. API endpoints
Base path is `/api/v1`. Internal endpoints use JWT + RBAC. Public `/portal/*` endpoints are unauthenticated, rate-limited and carry a privacy notice.

| Method & path | Purpose |
|---|---|
| GET/POST/PATCH `/requisitions` | List/create/update requisitions |
| POST `/requisitions/{id}/submit` | Submit for approval |
| POST `/requisitions/{id}/approve` | Approve (approvers) |
| POST `/jobs/{id}/publish` | Publish a posting (recruiter; requires approved requisition) |
| PATCH `/jobs/{id}/close` | Close a posting |
| GET `/portal/jobs` | Public job list |
| GET `/portal/jobs/{slug}` | Public job detail |
| POST `/portal/jobs/{id}/apply` | Public apply |
| GET `/applications` | Pipeline list |
| PATCH `/applications/{id}/stage` | Move stage |
| POST `/applications/{id}/interviews` | Schedule interview |
| POST `/interviews/{id}/feedback` | Record feedback |
| POST `/applications/{id}/offer` | Generate/send offer |
| POST `/offers/{id}/accept` · `/offers/{id}/decline` | Candidate accepts/declines |
| POST `/onboarding` | Create onboarding (after acceptance) |
| POST `/onboarding/{id}/tasks` | Add tasks |
| PATCH `/onboarding-tasks/{id}` | Update task status |
| POST `/onboarding/{id}/credentials/verify` | Verify a credential |
| POST `/onboarding/{id}/activate` | Activate → create Core HR employee (idempotent, transactional) |
| GET `/recruitment/reports/{key}` | Funnel, time-to-hire, etc. |

**Error codes:**
- `REQUISITION_NOT_APPROVED`
- `OVER_BUDGET`
- `DUPLICATE_CANDIDATE`
- `CREDENTIAL_NOT_VERIFIED`
- `ACTIVATION_BLOCKED` (lists missing items)
- `FORBIDDEN`

The sample request/response bodies ("move pipeline stage", "activate") are missing from the export.

## 8. Business rules & validations affecting UI
1. **Approved requisition to publish.** Disable Publish otherwise.
2. **Budgeted headcount.** Show the budget indicator. Over budget requires a documented override. Hires beyond headcount need re-approval.
3. **Pipeline integrity.** Valid transitions only. Block invalid drops on the board.
4. **Consent & retention.** Consent capture is mandatory on apply; data is retained/erased per policy.
5. **No duplicate candidate.** Show merge/rehire flags.
6. **Feedback gate.** Disable the hire decision until the configured feedback is complete.
7. **Offer before onboarding.** Onboarding can't be created before acceptance.
8. **Activation gate.** All mandatory docs and, for clinical hires, Verified mandatory credentials. Otherwise `ACTIVATION_BLOCKED`.
9. **Clinical credential gate.** Enforced server-side. No activation or clinical rostering until registration/licence is Verified. Non-clinical hires have their own required docs but no licence gating.
10. **One canonical employee.** A rehire links to the prior employee_id.
11. **Credential handover.** Credentials go to Core HR and Compliance with expiry.
12. **Public portal.** Rate-limited, validated, privacy notice; only approved jobs are visible.
13. **Interviewer scope.** Only assigned candidates; only own feedback.
14. **Workflows and templates come from Company Admin.**
15. **Audit.** Requisition approval, stage changes, interview decisions, offers, verifications and activation are audited (also data exports).

**Masking:**
- Report exports mask PII unless the viewer is permitted.
- Interviewers see limited fields.
- Credential numbers and background checks are hidden from non-HR.

## 9. Integrations with other modules
- **Company Admin (input):**
  - requisition/offer workflows (shared approval engine)
  - offer/document templates
  - departments/designations/grades
  - roles
  - the notification service
- **Candidates (input):** applications, resumes, uploaded documents and credentials via the portal.
- **Core HR (output):** on activation, creates one employee + login (`employee.activated`); rehire/transfer links to the existing identity. Core HR's duplicate-identity guard backs this up.
- **Compliance / Core HR credentials (output):** verified credentials with expiry dates for ongoing expiry tracking.
- **Payroll, Attendance, Shifts:** pick up the new employee after `employee.activated`. Clinical rostering is blocked if credentials are unverified.

## 10. Notifications & events
**Events:**
- `requisition.approved`
- `job.published`
- `application.received`
- `application.stage.changed`
- `interview.scheduled`
- `offer.sent`
- `offer.accepted`
- `candidate.hired`
- `credential.verified`
- `employee.activated`

**User notifications:**

| Notification | Recipients | Channels |
|---|---|---|
| Requisition needs approval | Approver (HR/finance) | In-app, email |
| Application received | Recruiter | In-app |
| Interview invite / reschedule | Candidate + interviewers | Email, in-app |
| Feedback pending | Interviewer | In-app, email |
| Offer sent / reminder | Candidate | Email |
| Offer accepted | Recruiter, hiring manager | In-app |
| Pre-boarding tasks / missing docs | Candidate | Email, in-app |
| Onboarding task assigned / overdue | Task owner (IT/HR/admin) | In-app, email |
| Activation complete / blocked | HR | In-app |

Candidate-facing messages are primarily email.

## 11. Reports / dashboards / widgets
All reports respect role scope. Exports are audited and available as Excel/PDF/CSV with PII masked. Drill-down to requisition/application; the funnel highlights the biggest drop-offs.

| Report | Content | Filters |
|---|---|---|
| Open requisitions | positions open, headcount vs filled, ageing | department, facility, status |
| Pipeline / funnel | candidates by stage, conversion | job, period |
| Time-to-hire | days requisition/posting → activation | department, role, period |
| Source effectiveness | applications & hires by source/channel | source, period |
| Interview feedback | scores & outcomes per role/panel | job, interviewer |
| Offer acceptance rate | sent vs accepted/declined | period, role |
| Onboarding status | new hires by onboarding/activation stage | facility, status |
| Credential-verification status | clinical hires verified/pending/blocked | facility, status |
| Rejection / withdrawal reasons | drop-out reasons | stage, reason |

Further widgets:
- Stage counts on the pipeline board.
- Budget indicator on requisitions.
- Gate state on the onboarding dashboard.
- Time-in-stage is tracked.

## 12. Edge cases & error states
| Case | UI handling |
|---|---|
| Duplicate candidate/application | Merged; `DUPLICATE_CANDIDATE` |
| Over budgeted headcount | `OVER_BUDGET`; override required |
| Publish unapproved requisition | `REQUISITION_NOT_APPROVED` |
| Offer declined / renegotiation | Record decline; revise & resend or close |
| Candidate withdraws | Close with reason; retain/erase per consent |
| Credential failed/pending at join | `CREDENTIAL_NOT_VERIFIED`; activation blocked; not clinically rosterable |
| Activation with incomplete onboarding | `ACTIVATION_BLOCKED` listing missing docs/tasks |
| Rehire | Links prior employee_id (new spell) |
| Internal transfer hire | No new identity; updates existing employee via Core HR |
| Retention/erasure request | Erased/anonymised per policy |
| Interview no-show | Reschedule; missing feedback blocks decision |
| Public-portal abuse | Rate-limited (show friendly rate-limit error) |
| Concurrent stage edits | Optimistic concurrency; handle conflict and refresh board |
| Core HR create fails during activation | Rolls back; onboarding stays pre-activation; safe retry (idempotent) |
| Unauthorised (e.g. interviewer opens unassigned candidate) | `FORBIDDEN` |

## 13. Open questions / Confirm items
- **Brochure vs full ATS:** the brief says "recruitment brochure". If only a careers page is wanted, feature areas B–C narrow.
- Job channels & careers portal: public vs internal, branding/domain, external job boards.
- Exact pipeline stages and role-specific variations.
- Interview rounds, scoring criteria, and whether feedback is blind until consolidation.
- Requisition/offer approval routes and budgeted-headcount rules.
- Mandatory onboarding documents per employment type, and which of them gate activation.
- Credential sources & verification method (portal/manual); background-check scope/provider.
- Exact activation conditions (docs + credentials + tasks) and who may activate.
- Candidate data retention period and erasure handling.
- Consent wording.
- Rehire policy (prior records/tenure treatment, with Core HR).

## 14. Inconsistencies noticed
- **Biometrics:** no biometric/fingerprint/face mentions in this module.
- **Mobile approvals vs matrix:** mobile says hiring managers "approve requisitions/offers on the go", but the matrix says Hiring Manager cannot approve requisitions ("HR/budget approves") and can only "Recommend" offers.
- **Garbled table row:** the API table row for offers is split ("`POST /offers/{id}/accept" / "decline`"); read it as accept|decline.
- **Missing samples:** the sample bodies and "application document (shape)" are missing from the export.
- **Garbled text:** "Compliance (Module ongoing credential-expiry tracking)" is garbled; the Compliance module number is missing.
- **Offer status vs workflow:** offer status has only sent/accepted/declined, yet revise/renegotiate and "reminder" flows imply more states (e.g. revised).
- **Activation gate wording:**
  - Section 8: docs + credentials.
  - S8 and §20: tasks too ("missing docs/tasks").
  - Open question: lists docs + credentials + tasks.
- **Event meaning:** `candidate.hired` is defined as "selected/offer accepted", which is ambiguous.
- **Missing internal endpoints:** none listed for listing/creating job postings (other than publish/close), candidate GET, interview/offer/onboarding listing, credential upload by candidate, or candidate-portal authentication/login.
- **Job posting status:** the enum is undefined; only the requisition state "Open (published)" is given.
