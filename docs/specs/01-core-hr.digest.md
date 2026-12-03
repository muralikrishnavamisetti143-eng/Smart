# Core HR Management (Module 1) — Backend Implementation Digest

Source: 01-core-hr.txt (22 sections, read in full). Stack: FastAPI + Pydantic + Motor/MongoDB, Celery jobs, event outbox. REST under `/api/v1`, JWT auth.
Note: the spec's sample JSON (`employees` document shape, sample create/transfer request bodies) is truncated or missing in the source. Only fragments survive; they are quoted in section 3.

---

## 1. Purpose and boundaries

**Owns (the system's single source of truth):**
- **Employee Master**: one canonical record per person. Keyed by immutable `employee_id`; the human label is `employee_code` (e.g. `KMH-0423`).
- **Employee Lifecycle**: the state machine plus immutable history.
- **Organisation Structure**: group → facilities → departments (nestable) → designations, grades, reporting lines, org chart.
- **Employee Documents**: the vault, with verification, versions and expiry.
- **Clinical Credentials**: registrations, licences and mandatory certifications. These gate clinical activation, rostering and allowances.

**Does NOT own (consumes or references only):**
- Payroll calculation and salary structures → Payroll (Payroll reads grade, employment type and bank refs).
- Attendance, shifts and leave processing → their own modules.
- The recruitment/onboarding workflow and candidate data → Recruitment. Recruitment hands over a hired candidate, and Core HR creates the master record. Recruitment is the only module that writes into Core HR.
- Statutory compliance registers → Compliance (consumes credential/document expiry events).
- The separation workflow → the Separation module. Core HR only sets `Separated` when that workflow completes.
- Logins and passwords → the Auth module. Core HR triggers login creation at activation but stores no credentials.
- Code pattern, probation length, notice period and retention → configured in Company Administration.

**Design rule:** other modules reference `employee_id` only. They never duplicate name, department, salary band or contact data. Changes propagate through events.

## 2. Roles and permission keys

Roles: Super Admin, HR Manager, HR Executive, Dept Head, Employee. Custom roles can be created by the Super Admin without code changes. A role may be scoped to one or more facilities.

**Permission keys named in the spec:** `employee.create`, `employee.edit.core`, `employee.lifecycle.approve`, `org.manage`, `document.verify`, `credential.manage`. More keys will be needed for the other actions in the matrix (view, edit personal, upload, import, audit view); the spec does not name them.

| Action | Super Admin | HR Manager | HR Exec | Dept Head | Employee |
|---|---|---|---|---|---|
| Create employee | Y | Y | Y | – | – |
| View profile | All | All | All | Own dept | Self |
| Edit core employment (dept, designation, grade, manager) | Y | Y | – | – | – |
| Edit personal/contact | Y | Y | Y | – | Self (request → HR approves) |
| View sensitive (bank, national ID, salary band) | Y | Y | Masked | – | Self (own, masked) |
| Lifecycle transition | Y | Y | Initiate only | Initiate (own dept) | – |
| Manage org structure | Y | Y | – | – | – |
| Upload document | Y | Y | Y | – | Self |
| Verify/reject document | Y | Y | Y | – | – |
| Manage credentials and verification | Y | Y | Y | View (own dept) | View/update own |
| Bulk import | Y | Y | – | – | – |
| View audit log | Y | Y (HR scope) | – | – | – |

**Data-scope rules:**
- HR roles see all employees across facilities, or only their assigned facilities if configured.
- A Dept Head sees only employees whose current department, or a department in its sub-tree, they head.
- An Employee sees their own record, plus public directory fields of others (name, designation, department, official contact) within policy.
- Masked fields (bank account, national ID) render as `****` for partial-access roles and are **never returned in list APIs**.
- The backend enforces every rule on every call. The UI only hides what the backend already forbids.

## 3. Data model (MongoDB)

All collections carry `created_at`, `created_by`, `updated_at`, `updated_by` and `is_active`. Data read together is embedded. History, documents and credentials scale independently, so they are referenced by `employee_id`.

### employees
`_id` = `employee_id` (immutable). Fields:
- `employee_code`: assigned at activation. Unique, never reused, never edited.
- `identity{}`: title, first/middle/last name, DOB, gender, photo, blood group, nationality, national ID (sensitive, encrypted, masked), marital status.
- `contact{}`: personal phone, official phone, personal/official email, present address, permanent address, `emergency[]` of `{name, phone}`. At least one phone and one emergency contact are required.
  - Sample fragment: `"contact": { "phone", "email", "emergency": [ {"name","phone"} ] }`.
- `employment{}`: `facility_id`, `department_id`, `designation_id`, `grade_id`, `type`, `doj`, `manager_id`, work location, probation period, `probation_end`, `confirmation_date`. These are core fields; only HR can edit them.
  - Sample fragment: `{ "facility_id":"fac_1","department_id":"dep_icu","designation_id":"des_nurse","grade_id":"gr_b2","type":"permanent","doj":"2026-02-01","manager_id":"emp_55","probation_end":"2026-08-01","confirmation_date":null }`.
- `clinical{}`: `registration_no`, `council`, `specialisation`, qualifications. Present only for clinical employment types.
- `payroll_refs{}`: `grade_band` (e.g. "B2"), `bank_account_enc` (encrypted), `pan`, CTC/band ref, PF/ESI ids. Access is restricted; Payroll reads these.
- Statutory/compliance: background-check status, contract ref, document checklist status. These drive activation gating.
- `lifecycle_state`: the sample uses `"active"`. `is_active`: bool.
- Rehire links to the prior record and adds a new employment spell under the same `employee_id`. The spec does not define a field for spells.
- A version/`updated_at` value supports optimistic concurrency.

**Employment type enum:** permanent, contract, visiting consultant, locum, intern, trainee, outsourced/housekeeping. The exact list is a Confirm item.

**Lifecycle states:** pre-boarding, active, probation, confirmed, on-notice, suspended, separated. "Active" appears in some places as a state, but the transition table activates to Probation or Confirmed (see section 10).

### facilities
`name`, `code`, `address`, `group_id`. Other modules attach a geo-fence, calendar and policies to a facility.

### departments
`name`, `code`, `facility_id`, `parent_department_id` (nesting, e.g. Medicine → Cardiology), `head_employee_id`.

### designations
`name`, `code`.

### grades
`name`, `code`, `rank`. Grade maps to salary banding in Payroll.

### employee_history
Immutable change log. Fields: `employee_id`, `event_type`, `from`, `to`, `effective_date`, `actor_id`, `timestamp`.

### employee_documents
Fields: `document_id`, `employee_id`, `document_type`, `filename`, `storage_key`, `mime_type`, `size`, `version`, `uploaded_by`, `uploaded_at`, `verification_status`, `verified_by`, `verified_at`, `expiry_date`, `remarks`.
- **Document types** (configurable): ID proof, address proof, educational certificates, experience letters, employment contract, offer/appointment letter, PAN/tax, bank proof, photo, clinical certificates.
- Each type is marked required or optional per employment type, and has a flag for whether it has an expiry. This implies a document-type config collection, which the spec does not name.
- **verification_status:** Pending verification, Verified, Rejected (with reason), Re-upload required, Expired. Soft-deleted is a separate flag.

### employee_credentials
Fields: `credential_id`, `employee_id`, `type` (registration / certification / training), `name`, `issuing_body`, `number`, `issue_date`, `expiry_date`, `verification_status`, `verified_by`, `evidence_document_id` (→ employee_documents), `remarks`.
- **verification_status:** Pending, Verified, Rejected, Expired.
- Examples of tracked items: council registration; specialty certifications and qualifications (degree, institution, year); mandatory training (BLS, ACLS, infection control).

### Implied collections (not named in the spec)
- **change_requests**: employee self-updates awaiting HR approval.
- **audit_log**: the security-level audit.
- **outbox**: for event delivery.
- **employee-code sequence counters**.

### Indexes and uniqueness
- employees:
  - unique `employee_code`;
  - compound `employment.facility_id + employment.department_id`;
  - `lifecycle_state`;
  - text/compound index for directory search;
  - **partial unique index on the national-ID hash** (duplicate guard).
- employee_history: `employee_id + timestamp`.
- employee_documents and employee_credentials: `employee_id`, plus `expiry_date` for the expiry job.
- **Integrity:** MongoDB transactions for lifecycle changes and any multi-document write. Pydantic validation at the API, plus MongoDB JSON-schema validators on critical collections.

## 4. State machines and lifecycles

### Employee lifecycle (authoritative; anything else returns `INVALID_TRANSITION`)
| Trigger | From | To | Who |
|---|---|---|---|
| Activate | Pre-boarding | Probation (or Confirmed) | HR |
| Confirm | Probation | Confirmed | HR / Manager |
| Transfer / Promote | Probation or Confirmed | same state (history recorded) | HR |
| Suspend | Confirmed | Suspended | HR |
| Reinstate | Suspended | Confirmed | HR |
| Resign | Probation or Confirmed | On-notice | Employee / HR |
| Exit complete | On-notice | Separated | HR |
| Terminate | Probation or Confirmed | Separated | HR |
| Rehire | Separated | Probation / Confirmed (new spell) | HR |

- Every transition writes one immutable `employee_history` row and emits one event, all in one transaction.
- Transfers and promotions are effective-dated. A future date means the change is scheduled and applied by a job on that date; the UI shows it as "scheduled" until then.
- Probation can be **extended** (S5) with a new date. The table has no "extend" trigger, so model it as a field update with history.
- HR Executives and Dept Heads can only *initiate*. Approval needs `employee.lifecycle.approve` (HR Manager or Super Admin). This means there is an implied pending-approval state for initiated transitions.

### Document lifecycle
Upload → **Pending verification** → Verified / Rejected (with reason) / Re-upload required. If the type has an expiry, the item later becomes **Expired**.
- A re-upload creates a new version. The latest *verified* version is the active one.

### Credential lifecycle
Added (by HR, or by the employee during onboarding) → **Pending** → Verified / Rejected (with reason). On expiry it becomes **Expired** and the employee is flagged.
- A renewal creates a new version. The flag clears when the renewal is verified.

### Change request lifecycle
Employee submits → pending → HR approves (field updated and audited) or rejects (with reason, returned to the employee).

## 5. API endpoints (all under `/api/v1`)
| Method & path | Purpose | Permission (inferred from matrix) |
|---|---|---|
| POST /employees | Create employee (draft/pre-boarding); idempotency key | employee.create |
| GET /employees | List/search; filters `q, facility, department, designation, status, type`; paginated and sorted; no sensitive fields | scoped view |
| GET /employees/{id} | Full profile; fields filtered by permission | scoped view |
| PATCH /employees/{id} | Update fields; core vs personal checked | employee.edit.core / personal edit |
| POST /employees/{id}/activate | Activate after mandatory checks pass | lifecycle (HR) |
| POST /employees/{id}/lifecycle | Transition (confirm/transfer/promote/suspend/reinstate/separate) with effective date and reason | employee.lifecycle.approve (or initiate) |
| GET /employees/{id}/history | Lifecycle and change history | scoped view |
| POST /employees/{id}/change-requests | Employee self-update request | self |
| POST /change-requests/{id}/approve | HR approves or rejects | HR |
| POST /employees/import | Bulk import (multipart); dry-run + commit; idempotency key | HR Manager / Super Admin |
| GET /employees/{id}/documents | List documents | scoped |
| POST /employees/{id}/documents | Upload document | upload |
| POST /documents/{id}/verify | Verify or reject a document | document.verify |
| GET /employees/{id}/credentials | List credentials | scoped |
| POST /employees/{id}/credentials | Add credential | credential.manage / self |
| POST /credentials/{id}/verify | Verify or reject a credential | credential.manage |
| GET/POST/PATCH /org/facilities, /org/departments, /org/designations, /org/grades | Manage org structure | org.manage |
| GET /org/chart | Org hierarchy for the chart view | HR / leadership |

**Conventions:**
- Consistent response envelope.
- Error codes: `VALIDATION_ERROR`, `DUPLICATE_IDENTITY`, `INVALID_TRANSITION`, `FORBIDDEN`, `NOT_FOUND`.
- Idempotency keys on create and import.
- Responses return `employee_code` alongside internal ids.
- FastAPI generates the OpenAPI spec.
- Optimistic concurrency conflicts need a conflict error. The spec names none; 409 is suggested.

**Not in the endpoint list but implied:**
- Signed-URL download for documents.
- Document soft-delete.
- Reports/exports (section 19 of the spec).
- Audit-log view.
- Deactivate/reactivate.
- Code-pattern configuration (lives in Company Administration).

## 6. Business rules and validations
1. **One canonical identity.** One active record per person. `employee_id` is immutable, including across rehire.
2. **Employee code.** Generated by the configured pattern `{FACILITY}-{SEQ}` (or a group-wide sequence) *at activation*. Unique, never reused, never edited.
3. **Mandatory fields before activation:** name, DOB, gender, facility, department, designation, grade, employment type, DOJ, and reporting manager (except the top of the hierarchy). At least one phone and one emergency contact are also required.
4. **Reference integrity.** Facility, department, designation, grade and manager must exist and be active. The department must belong to the selected facility. The manager must be an active employee.
5. **Duplicate guard.**
   - An exact national-ID match hard-blocks creation with `DUPLICATE_IDENTITY` and returns a reference to the existing record.
   - A fuzzy match on (name + DOB + phone) warns, shows the candidate, and offers view or rehire. Override is allowed with an audited reason.
6. **No hard delete.** Soft deactivate only; history is always retained.
7. **Lifecycle legality.** Only the transitions in section 4. Anything else returns `INVALID_TRANSITION` and nothing is partially applied.
8. **Effective dating.** Future-dated changes are scheduled, not applied immediately.
9. **Clinical gating.**
   - A clinical employment type needs a registration number and at least one credential.
   - It cannot be activated until the mandatory registration/licence is **Verified**.
   - An expired mandatory credential flags the employee and can block clinical rostering (Shifts enforces this).
10. **Field-level permission.**
    - Core fields are HR-only.
    - Employee self-edits go through a change request.
    - Sensitive fields are masked and excluded from lists.
    - Corrections to sensitive fields (S9) need elevated permission.
11. **Document rules.**
    - Allow-listed MIME types and extensions, plus a maximum size. Values are configured, not given in the spec.
    - Malware scan where available.
    - Private object storage only; download via short-lived signed URL.
    - A re-upload creates a new version; prior versions are kept.
    - A failed upload creates no partial record.
12. **Audit everything.** Create, update, lifecycle change, verification, download and export. Each entry records actor, action, entity, before/after, timestamp and IP.
13. **Transactional changes.** Transfer (employee + history) and activation (employee + code + login) are atomic.
14. **Policy values are configured.** Probation length, notice period, code pattern and retention come from Company Administration.
15. **Reporting lines must be acyclic.** A manager cycle is rejected.
16. **In-use org entities.** A facility, department, designation or grade referenced by active employees cannot be deleted or deactivated until those employees are reassigned.
17. **Activation blocks list exactly what is missing**: fields, documents and credentials. Activation requires the document checklist to be complete.
18. **Bulk import.**
    - Streaming CSV/Excel parse with per-row validation (mandatory fields, references exist, no duplicate identity).
    - A dry-run report first, then a transactional commit of valid rows.
    - Rejected rows are listed with reasons. A row is never half-imported.
    - Large files are processed by a background job.
19. **Activation side effects.** Generates the employee code, creates the self-service login (via Auth), sets the state, and emits `employee.activated`.

## 7. Events and integrations

**Emitted** (via the outbox; consumers must be idempotent):

| Event | Raised when | Consumers |
|---|---|---|
| employee.created | Record created | Recruitment (close-out), Audit |
| employee.activated | Code and login issued | ESS/Mobile, Payroll, Attendance (also Shifts, Leave) |
| employee.updated | Core/profile fields change | Payroll, Attendance, Directory, ESS |
| employee.transferred | Transfer effective | Attendance (geo-fence), Shifts, Reporting, Leave |
| employee.promoted | Grade/designation change effective | Payroll (band; retro creates arrears), Performance |
| employee.confirmed | Probation confirmed | Payroll, Performance |
| employee.suspended | Suspension applied | Attendance, Shifts, Access |
| employee.separated | Separation completed | Payroll (F&F), Access revoke, Shifts, Leave |
| document.verified | Document verified | (onboarding/compliance) |
| document.expiring | Lead time before expiry | Compliance |
| credential.verified | Credential verified | Compliance, Shifts, Payroll |
| credential.expiring | Lead time before expiry | Compliance |
| credential.expired | Mandatory credential lapses | Shifts (rostering gate), Compliance, Payroll (allowance eligibility) |

Note: the spec does not list `document.expired` as an event, although the job marks documents Expired.

**Consumed:**
- A hired-candidate handover from Recruitment, which creates the record. The mechanism (API call or event) is not specified.
- A separation-complete signal from the Separation module, which sets `Separated`.
- Payroll's `fnf.settled` targets Core HR ("separation close").

**What downstream modules read from Core HR:**

| Module | Reads |
|---|---|
| Payroll | employee, grade/band, employment type, bank refs |
| Attendance | employee, department, facility (geo-fence), manager |
| Shifts | employee, department, designation, credential status |
| Leave | employee, department, reporting manager |
| Performance | employee, manager, designation |
| Compliance | credential and document status |
| ESS | self profile, documents, credentials |

**User notifications** go through the shared notification service, asynchronously, with a dedupe key per recipient/event and safe retries:

| Notification | Recipients | Channels |
|---|---|---|
| Welcome / login created | New employee | Email, in-app |
| Change request pending | HR approver | In-app, email |
| Change request decided | Requesting employee | In-app, push |
| Probation confirmation due | HR, manager | In-app, email |
| Document/credential expiring | Employee, manager, HR | In-app, email, push |
| Transfer/promotion effective | Employee, old and new manager | In-app, email |

## 8. Background jobs (Celery)
1. **Document/credential expiry scanner (daily).**
   - Reminders at configurable lead times (default 90/60/30 days) go to the employee, manager and HR. Each recipient gets exactly one reminder per lead time (a test requirement).
   - On the due date the item is marked Expired, the employee is flagged, and `document.expiring` / `credential.expiring` / `credential.expired` are emitted.
2. **Effective-dated lifecycle applier.** Applies scheduled transfers and promotions on their date, writes history and emits events.
3. **Bulk-import processing** for large files.
4. **Async notification dispatch.**
5. **Probation-due detection.** Prompts a confirmation review and flags overdue confirmations on the HR dashboard. Implied by S5; the trigger is not specified.
6. **Large report exports** run as background jobs and are audited.
7. **Outbox relay and retry.**

## 9. Edge cases, security and privacy, non-functional points
- **Encryption.** National ID and bank account use field-level encryption or tokenisation. They are masked `****` except on the single-record view for permitted roles. Never in list APIs. Never in logs, including partial values.
- **Duplicate prevention needs a deterministic hash** of the national ID to support the partial unique index.
- **Concurrency.** Optimistic concurrency via a version or `updated_at` check. The second writer gets a conflict and must reload.
- **Downstream delivery.** Outbox plus retry gives eventual delivery.
- **Fail closed.** Errors carry a stable code and a message. Nothing sensitive leaks. A `FORBIDDEN` response leaks no data.
- **Two audit layers.** `employee_history` (business level) and the system audit log (security level). Both immutable and exportable.
- **Retention.** Separated employees are retained for the legal period, then soft-archived per policy. Regulatory alignment: HIPAA-style safeguards, GDPR, DPDP/DISHA.
- **Rehire.** The duplicate guard detects the prior record and offers rehire instead of create. Prior documents are available per policy.
- **Transfers.** Downstream modules (geo-fence, roster) pick up the new org via `employee.transferred`.
- **Expired mandatory credential.** Blocks clinical rostering; non-clinical duties are allowed per policy.
- **Reports.** All respect data scope; export to Excel/PDF/CSV; every export is audited. Report list: directory, headcount, joiners and leavers, lifecycle status, probation due, document status, credential expiry (30/60/90), org chart, demographics, audit extract.
- **QA scope.** Positive, negative, permission, boundary (dates, sizes), concurrency and idempotency tests.

## 10. Open questions / Confirm items, and inconsistencies
Confirm list from the spec:
1. Employee-code format, per-facility vs group-wide sequence, and whether the code changes on transfer.
2. The exact employment types and the policies each enables.
3. Exact lifecycle state names, transitions, and who initiates or approves each.
4. Default probation and notice period per grade/type.
5. Mandatory documents and credentials per employment type, and which gate activation vs rostering.
6. Duplicate rule fields and the override policy.
7. Whether a transfer changes the code, and how retro/forward dating is handled.
8. Rehire treatment of prior records, documents and tenure.
9. Payroll treatment of suspension (paid/unpaid) and access rules during suspension.
10. Access revocation timing on separation and the dependency on final settlement.
11. Data residency and retention periods.
12. Department nesting depth.

**Inconsistencies a developer must resolve:**
- **State naming.** "Active" appears as a state (section 4 term, S1 "lifecycle = Active", the sample `"lifecycle_state": "active"`), but the transition table activates to Probation or Confirmed, and the lifecycle-state term lists no "active". Decide: is "active" a derived status, or a real enum value?
- **Suspend is only allowed from Confirmed** (not Probation). Reinstate always returns to Confirmed.
- **Resign vs Separation module.** Resign moves to On-notice; Exit complete is triggered by the Separation module finishing.
- **Separate in the API.** The lifecycle endpoint lists "separate" but not resign, terminate or rehire as actions. Assume all table triggers are valid values.
- **Duplicate rule wording differs.** Section 5 says "(national ID) and/or (name + DOB + phone)". Edge-case table says "name + DOB" for the warning.
- **Unnamed permission keys** for most actions (view, personal edit, upload, import, audit).
- **Sample JSON** for the employee document and the API samples is missing or truncated in the source.

**Biometric:** this module does not mention biometrics at all. There is no conflict with "no biometric attendance". The photo field is a profile photo only.
