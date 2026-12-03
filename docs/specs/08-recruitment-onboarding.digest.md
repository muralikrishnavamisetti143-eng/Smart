# Module 8 — Recruitment & Onboarding — Backend Digest

Source: `08-recruitment-onboarding.txt` (all 22 sections). The "[spec gap]" tag marks a point where the extracted text is missing. The "[inferred]" tag marks a reasonable reading the spec does not state.

## 1. Purpose and boundaries

**Owns the hiring journey up to activation:**
- **A.** Requisition and approval against budgeted headcount.
- **B.** Job posting and the applicant tracking system (ATS): careers page/channels, pipeline, resume store.
- **C.** Interviews and selection: scheduling, structured feedback/scores, the hire decision.
- **D.** Offer and digital onboarding: offer letter, acceptance, pre-boarding, task checklist, activation.
- **E.** Credential and licence verification: the hospital-critical gate on clinical activation.

**Produces:**
- On activation, exactly **one canonical Core HR employee plus a login**. This is the only module that writes a new employee into Core HR.
- Verified credentials, with expiry dates, sent to Core HR and Compliance.

**Does NOT own:**
- The employee record after activation (Core HR).
- Payroll, attendance and rostering. Those modules pick the person up on `employee.activated`.
- Workflow and template configuration (Company Admin; this module only runs them).

**Boundary:** Recruitment is responsible until activation; Core HR is responsible from activation onward.

**Principle:** a candidate is not an employee. A rehire or internal mover links to the existing `employee_id` and is never duplicated.

**Scope caveat (Confirm):** the brief says "recruitment brochure". The spec assumes a full ATS. If only a careers page is wanted, areas B and C shrink.

## 2. Roles and permission keys

**Roles:** Super Admin, HR / Recruiter, Hiring Manager, Interviewer, Candidate (portal), plus anonymous public visitors (job listings).

**Permission keys (exact):** `requisition.create`, `requisition.approve`, `job.publish`, `candidate.view`, `pipeline.move`, `interview.schedule`, `offer.manage`, `onboarding.manage`, `credential.verify`, `employee.activate`. Roles bundle these and may be facility- or department-scoped.

| Action | Super Admin | HR/Recruiter | Hiring Manager | Interviewer | Candidate |
|---|---|---|---|---|---|
| Raise requisition | ✓ | ✓ | ✓ own dept | – | – |
| Approve requisition | ✓ | ✓ | – (HR/budget approves) | – | – |
| Publish job / manage channels | ✓ | ✓ | – | – | – |
| View candidate profile/resume | ✓ | ✓ | Own requisition's candidates | Assigned candidates only | Self |
| Move pipeline stage | ✓ | ✓ | Recommend | – | – |
| Schedule interview | ✓ | ✓ | ✓ own | – | Accept slot |
| Record interview feedback | ✓ | ✓ | ✓ | ✓ own | – |
| Generate/send offer | ✓ | ✓ | Recommend | – | Receive |
| Accept offer | – | – | – | – | ✓ self |
| Manage onboarding tasks | ✓ | ✓ | Own-dept tasks | – | Own tasks |
| Verify credentials | ✓ | ✓ | – | – | Upload own |
| Activate employee (to Core HR) | ✓ | ✓ | – | – | – |
| View recruitment reports | All | HR scope | Own requisitions | – | – |

**Data scope:**
- Recruiters/HR: assigned facilities.
- Hiring manager: own department and own requisitions.
- Interviewer: assigned candidates only, and only the fields the evaluation needs.
- Candidate portal: self only.
- Public listings: anonymous, carrying a privacy notice.

**Restricted data:** background-check and credential data is visible to HR/recruiter only. It is never shown to interviewers or the public.

## 3. Data model (MongoDB)

| Collection | Key fields (exact) | Notes |
|---|---|---|
| `requisitions` | title, department_id, designation_id, grade_id, facility_id, headcount, target_date, requested_by, status, approvals[] | Reference Company Admin masters. Also capture from §5: employment type, justification, required credentials/skills (clinical). [inferred] Add `filled_count`, over-budget flag, override justification, workflow_instance_id. |
| `job_postings` | requisition_id, title, description, location, type, channels[], published_at, closing_at, visibility (internal/public), status | One requisition can have many postings. The portal uses a `slug` (add the field). |
| `candidates` | name, email, phone, resume_file_id, source, consent_version, prior_employee_id? | One record per person. `prior_employee_id` flags a rehire. |
| `applications` | candidate_id, job_id, stage, source, submitted_at, status | Candidate × job. Also stage history, ratings, notes, reject/withdraw reason. Needs a version field for optimistic concurrency. |
| `interviews` | application_id, round, interviewer_ids[], scheduled_at, mode, feedback[], outcome | `mode` is in-person or online (meeting link). Each feedback entry holds interviewer, criteria scores, and a recommendation (proceed/hold/reject). |
| `offers` | application_id, role, terms, letter_ref, status (sent/accepted/declined), sent_at | Revised offers are allowed. The letter comes from a Company Admin document template. |
| `onboarding_records` | candidate_ref, employee_code?, details, status, activation_gate | `activation_gate` is the computed gate state. Set `employee_id` after activation (needed for idempotency). |
| `onboarding_tasks` | onboarding_id, name, owner, due_date, mandatory, status | Examples: employee-code issue, system access, asset issue, orientation, department induction. |
| `credential_verifications` | onboarding_id, type, issuing_body, number, issue/expiry_date, verification_status, evidence_ref | `verification_status` is Verified / Pending / Rejected (with reason). `evidence_ref` points to private storage. |

**Credential types:** registration/licence (medical or nursing council number and validity), qualifications (degree/diploma, institution), specialty certifications and mandatory training (BLS/ACLS), and background checks (identity, prior employment, criminal record per policy). [inferred] Each needs a `mandatory` flag and a `clinical` flag, driven by requisition/role configuration.

**Missing from the model:** no collection for pre-boarding documents/forms, and no budgeted headcount store. [inferred] Add `onboarding_documents` (type, file_ref, mandatory, status). Budgeted headcount probably lives in Company Admin or Core HR; Confirm. The "application document (shape)" sample is missing [spec gap].

**Indexes:**
- `applications`: (job_id, stage) for the pipeline board; (candidate_id) for duplicate detection; status.
- `candidates`: email, phone, plus a fuzzy name match for de-duplication.
- `requisitions`: (department_id, status).
- `credential_verifications`: (onboarding_id, status).
- `onboarding_tasks`: (onboarding_id, status, due_date).

**Uniqueness [inferred]:** one candidate per identity (email/phone); one active application per candidate × job.

## 4. State machines / lifecycles

**Requisition:** `Draft → Submitted → Under review → Approved | Rejected → Open (published) → Filled | Closed`.
- Submitted by: the hiring manager (`POST /requisitions/{id}/submit`).
- Reviewed and approved by: the HR/finance workflow through the shared engine (`/approve`).
- Rejected requisitions stop and carry a reason.
- A requisition becomes Open when a job is published, and Filled when hired count = headcount. HR can close it at any time.
- Hiring more than the approved headcount requires re-approval.

**Job posting [inferred states]:** draft → published (`POST /jobs/{id}/publish`, requires an Approved requisition) → closed (`PATCH /jobs/{id}/close`, or when `closing_at` passes).

**Application pipeline:** `applied → screened → interview → selected → offer → hired`.
- Reject or withdraw is allowed from any stage, with a reason.
- Moves are valid transitions only. Required stages cannot be skipped.
- Stage moves are made by Recruiter/HR. The hiring manager can only recommend.
- Moving to selected requires the configured feedback to be complete.
- The stages are configurable (Confirm).
- Decline of an offer either closes the application or reopens it.

**Interview:** scheduled → (rescheduled on no-show) → feedback submitted → outcome. The candidate can confirm a slot or propose another where enabled.

**Offer:** (draft/preview) → `sent → accepted | declined`. A decline or renegotiation can be followed by a revised offer that is sent again. Acceptance emits `offer.accepted` and `candidate.hired`.

**Onboarding record:** created only after offer acceptance → pre-boarding (docs, forms) → tasks and verifications in progress → gate passes → activated (complete). If activation fails, the record stays pre-activation.

**Onboarding task:** open → done, with overdue triggering reminder/escalation.

**Credential verification:** `Pending → Verified | Rejected (reason)`.

## 5. API endpoints (REST `/api/v1`)

Internal endpoints use JWT + RBAC. The public portal endpoints are separate, unauthenticated and rate-limited.

| Method and path | Purpose | Permission [inferred mapping] |
|---|---|---|
| GET/POST/PATCH `/requisitions` | Manage requisitions | `requisition.create` (scoped) |
| POST `/requisitions/{id}/submit` | Submit for approval | `requisition.create` |
| POST `/requisitions/{id}/approve` | Approve (via the shared workflow) | `requisition.approve` |
| POST `/jobs/{id}/publish` | Publish a posting | `job.publish` |
| PATCH `/jobs/{id}/close` | Close a posting | `job.publish` |
| GET `/portal/jobs` | Public job list (approved jobs only) | Public |
| GET `/portal/jobs/{slug}` | Public job detail | Public |
| POST `/portal/jobs/{id}/apply` | Apply (resume + consent) | Public, rate-limited |
| GET `/applications` | Pipeline list | `candidate.view` (scoped) |
| PATCH `/applications/{id}/stage` | Move stage | `pipeline.move` |
| POST `/applications/{id}/interviews` | Schedule an interview | `interview.schedule` |
| POST `/interviews/{id}/feedback` | Record feedback | Assigned interviewer / HR |
| POST `/applications/{id}/offer` | Generate/send an offer | `offer.manage` |
| POST `/offers/{id}/accept`, POST `/offers/{id}/decline` | Candidate response | Candidate (self) |
| POST `/onboarding` | Create an onboarding record | `onboarding.manage` |
| POST `/onboarding/{id}/tasks` | Add tasks | `onboarding.manage` |
| PATCH `/onboarding-tasks/{id}` | Update a task | Task owner / `onboarding.manage` |
| POST `/onboarding/{id}/credentials/verify` | Verify a credential | `credential.verify` |
| POST `/onboarding/{id}/activate` | Activate, creating the Core HR employee | `employee.activate` |
| GET `/recruitment/reports/{key}` | Funnel, time-to-hire, and so on | Report scope |

**Error codes:** `REQUISITION_NOT_APPROVED`, `OVER_BUDGET`, `DUPLICATE_CANDIDATE`, `CREDENTIAL_NOT_VERIFIED`, `ACTIVATION_BLOCKED`, `FORBIDDEN`.

**Conventions:**
- Activation is **idempotent and transactional**.
- Public schemas are strictly validated and minimal.
- OpenAPI is auto-generated.
- The "move stage" and "activate" samples are missing [spec gap].

**Candidate-portal endpoints are not listed but are needed** for "My application", slot responses and pre-boarding uploads/forms. [inferred] Examples: `/portal/me/applications`, `/portal/me/onboarding/documents`, interview slot confirmation, and candidate authentication.

**Services:** RequisitionService, JobPostingService, PipelineService, InterviewService, OfferService, OnboardingService, TaskEngine, CredentialVerificationService, ActivationService, CandidateDedupService.

## 6. Business rules and validations (numbered as in spec §16)

1. **Publishing requires an approved requisition.** Otherwise return `REQUISITION_NOT_APPROVED`.
2. **Budgeted headcount.** Approval checks against sanctioned headcount. Over budget returns `OVER_BUDGET` and needs a documented override. Hires cannot exceed the approved headcount without re-approval.
3. **Pipeline integrity.** Valid transitions only; required stages cannot be skipped.
4. **Consent and retention.** Each application captures consent (store `consent_version`). Candidate PII is retained or erased per policy.
5. **No duplicate candidate.** Match on email, phone and fuzzy name, then merge (`DUPLICATE_CANDIDATE`). A former employee is flagged for rehire, not re-created.
6. **Feedback gate.** The hire decision requires the configured feedback to be complete.
7. **Offer before onboarding.** Onboarding can start only after the offer is accepted.
8. **Activation gate.** All mandatory documents must be present and, for clinical hires, mandatory credentials must be Verified. Otherwise return `ACTIVATION_BLOCKED`, listing what is missing. Mandatory tasks are also included per S8/S12 (Confirm).
9. **Clinical credential gate.** No activation and no clinical rostering until registration/licence is Verified, enforced server-side (`CREDENTIAL_NOT_VERIFIED`).
10. **One canonical employee.** Exactly one Core HR identity is created. A rehire links to the prior `employee_id` as a new spell. An internal transfer creates no new identity and updates the existing employee via Core HR.
11. **Credential handover.** Verified credentials, with expiry dates, are written to the Core HR record and surfaced to Compliance.
12. **Public-portal safety.** Rate-limited, input-validated, privacy notice shown, only approved jobs visible.
13. **Interviewer scope.** An interviewer sees only assigned candidates and submits only their own feedback. Other interviewers' scores stay hidden until the recruiter consolidates them; this blindness is configurable.
14. **Workflows and templates come from Company Admin.** This covers requisition/offer routes and offer/document templates.
15. **Audit.** Requisition approval, stage changes, interview decisions, offers, verifications, data exports and activation are all audited with actor plus before/after.

**Also:**
- Non-clinical hires have their own required documents but no licence gating.
- Each decision records who decided and when.
- The offer letter is previewed with merge fields resolved before sending.

## 7. Events and integrations

**Events emitted:** `requisition.approved`, `job.published`, `application.received`, `application.stage.changed`, `interview.scheduled`, `offer.sent`, `offer.accepted`, `candidate.hired`, `credential.verified`, `employee.activated`.

| Event | Consumers |
|---|---|
| `requisition.approved` | Reports, Audit |
| `candidate.hired` | Onboarding, Reports |
| `credential.verified` | Activation gate, Compliance |
| `employee.activated` | Core HR (owns the record), Payroll, Attendance, Shifts. **This is the key hand-off.** |
| `application.received` | Recruiter inbox |

**Inputs:**
- From Company Admin: requisition/offer workflows (shared engine), offer/document templates, departments/designations/grades, roles. Also the notification service and the audit service.
- From candidates, via the portal: applications, resumes, documents, credentials.
- Workflow step events from the engine drive requisition and offer status.

**Outputs:**
- **Core HR:** a create-employee + login call (via Core HR's API/service, transactional), or a link to a prior identity for a rehire, or an update to the existing employee for an internal transfer. Core HR's duplicate-identity guard is the backstop.
- **Compliance / Core HR credentials:** verified credentials with issue/expiry dates, so ongoing expiry tracking can continue.
- **Shifts:** cannot roster a clinician clinically until verified. This is enforced through activation and the credential status.

**User notifications** (via the shared service; candidate-facing messages are mainly email):
- Requisition needs approval → approver (in-app, email).
- Application received → recruiter (in-app).
- Interview invite/reschedule → candidate and interviewers (email, in-app).
- Feedback pending → interviewer (in-app, email).
- Offer sent/reminder → candidate (email).
- Offer accepted → recruiter and hiring manager (in-app).
- Pre-boarding tasks / missing documents → candidate (email, in-app).
- Onboarding task assigned/overdue → task owner (in-app, email).
- Activation complete/blocked → HR (in-app).

## 8. Background jobs / schedulers

These are implied; there is no explicit jobs section.
1. **Onboarding task overdue job:** reminders and escalation for overdue tasks.
2. **Offer reminder job:** reminders for unanswered offers.
3. **Feedback-pending reminders:** for interviewers.
4. **Pre-boarding missing-documents reminders:** for candidates.
5. **Posting auto-close at `closing_at`** [inferred].
6. **Candidate data retention/erasure job:** anonymise or erase after the policy period following a decision.
7. **Async notification dispatch and outbox for events** [inferred].

## 9. Edge cases, security/privacy, non-functional

**Edge cases (spec §20):**
- A duplicate candidate is merged; there is no duplicate pipeline.
- An over-budget requisition returns `OVER_BUDGET` and needs an override.
- Publishing an unapproved requisition is blocked.
- A declined offer is followed by a revise-and-resend or a close.
- A withdrawal is closed with a reason, and the data is retained or erased per consent.
- A credential that fails or is still pending at join returns `CREDENTIAL_NOT_VERIFIED`, and the person cannot be clinically rostered.
- Incomplete onboarding returns `ACTIVATION_BLOCKED` with the missing list.
- A rehire links to the prior identity.
- An internal transfer creates no new identity.
- Erasure requests anonymise the data.
- An interview no-show leads to a reschedule; missing feedback blocks the decision.
- Portal abuse is handled by rate limits and validation.
- Concurrent stage edits use optimistic concurrency.
- **If Core HR's create fails during activation, roll back; onboarding stays pre-activation and is safe to retry (idempotent).**

**Security and privacy:**
- Candidate PII is minimised.
- Consent records what is held, why, and for how long.
- Retention and erasure follow GDPR/DPDP-style rights.
- Evidence documents live in private storage with signed-URL access.
- No candidate PII, background-check content or credential numbers appear in application logs.
- Report exports mask PII unless the viewer is permitted, and are audited.
- The public portal exposes no internal data.

**Reports (spec §19):**
- Open requisitions: headcount vs filled, ageing (department, facility, status).
- Pipeline/funnel: conversion by stage (job, period).
- Time-to-hire: days from requisition/posting to activation (department, role, period). This requires timestamps on requisition, posting and activation.
- Source effectiveness (source, period).
- Interview feedback: scores per role/panel (job, interviewer).
- Offer acceptance rate (period, role).
- Onboarding status (facility, status).
- Credential-verification status: verified/pending/blocked (facility, status).
- Rejection/withdrawal reasons (stage, reason).

Exports are Excel/PDF/CSV. These reports feed the Reports module dashboards. Stage history with timestamps is required for time-in-stage.

**Non-functional:**
- The public portal must be fast and mobile-friendly.
- Mobile (React Native): hiring-manager approvals and interviewer feedback.
- Localisation and org timezone.

## 10. Open questions / Confirm items, and biometric notes

**Confirm items (spec §22):**
1. Brochure vs full ATS.
2. Job channels and careers portal: public vs internal, branding/domain, external job-board integrations.
3. The exact pipeline stages and any role-specific variants.
4. Interview rounds per role, scoring criteria, and whether feedback is blind until consolidation.
5. Requisition/offer approval routes and the budgeted-headcount rules.
6. The mandatory onboarding documents per employment type, and which of them gate activation.
7. Credential sources and verification method (portal or manual), and background-check scope/provider.
8. The exact activation conditions (docs + credentials + tasks) and who may activate.
9. Candidate data retention period and erasure handling.
10. The consent wording.
11. Rehire policy: treatment of prior records and tenure (with Core HR).

**Additional gaps noticed:**
- No pre-boarding document collection.
- No store for budgeted headcount; ownership is unclear.
- Candidate-portal authentication is undefined (magic link or OTP?).
- No endpoints for candidate self-service, merging, or erasure.
- The `employee_code` source should come from Company Admin's employee-code pattern / Core HR.
- Where the "clinical" classification of a role is decided is unspecified. [inferred] A designation attribute in Company Admin masters.

**Biometric:** none. The module contains no mention of biometrics. Do not collect biometric data during onboarding or provisioning.
