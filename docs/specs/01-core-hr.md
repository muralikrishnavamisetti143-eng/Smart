# Core HR Management — Frontend Digest (Module 1)

## 1. Purpose
Foundation module: the single authoritative Employee Master (one canonical record per person, keyed by immutable `employee_id`, labelled by human-readable `employee_code` e.g. `KMH-0423`), the employee lifecycle with auditable history, the organisation structure (group → facilities → departments → designations/grades → reporting lines), the employee document vault and clinical credentials. Every other module reads identity/org from here by `employee_id` and never keeps its own copy.

## 2. Roles & permissions
Backend enforces permission + data scope on every call; UI only hides what the backend forbids ("hidden UI is never the security boundary").

| Action | Super Admin | HR Manager | HR Executive | Dept Head | Employee |
|---|---|---|---|---|---|
| Create employee | ✓ | ✓ | ✓ | – | – |
| View employee profile | All | All | All | Own dept | Self |
| Edit core employment (dept, designation, grade, manager) | ✓ | ✓ | – | – | – |
| Edit personal/contact fields | ✓ | ✓ | ✓ | – | Self (request → HR approve) |
| View sensitive fields (bank, national ID, salary band) | ✓ | ✓ | Masked | – | Self (own, masked) |
| Lifecycle transition (confirm, transfer, promote, suspend, separate) | ✓ | ✓ | Initiate only | Initiate (own dept) | – |
| Manage org structure (facility/dept/designation/grade) | ✓ | ✓ | – | – | – |
| Upload document | ✓ | ✓ | ✓ | – | Self |
| Verify / reject document | ✓ | ✓ | ✓ | – | – |
| Manage credentials & verification | ✓ | ✓ | ✓ | View (own dept) | View/update own |
| Bulk import employees | ✓ | ✓ | – | – | – |
| View audit log | ✓ | ✓ (HR scope) | – | – | – |

**Permission codes named in spec:** `employee.create`, `employee.edit.core`, `employee.lifecycle.approve`, `org.manage`, `document.verify`, `credential.manage`. Roles bundle permissions; a role may be scoped to one or more facilities; Super Admin can create custom roles without code changes.

**Data scope rules**
- HR roles: all employees across facilities (or scoped to assigned facilities if configured).
- Department Head: only employees whose current department (or sub-tree) they head; cannot see other departments.
- Employee: own record + public directory fields of others (name, designation, department, official contact) within policy.
- Masked fields (bank account, national ID) render as `****` for partial-access roles and are **never returned in list APIs**.
- Corrections to sensitive fields need elevated permission (S9).

## 3. Screens / pages (web)
Named in spec §13 (components: EmployeeTable, EmployeeFilters, ProfileTabs, EmploymentForm, LifecycleActionModal, DocumentList/DocumentUpload, CredentialList, OrgChart, ImportWizard, ChangeRequestList; built from shared primitives table, form fields, modal, file-upload, badge, toast). Every data view needs: loading (skeletons), empty (clear CTA), error (retry), partial-permission (masked fields with lock icon), success (toast).

**/employees — Employee Directory**
- Who: any permitted user (results per data scope; Dept Head only own dept; Employee sees directory fields only).
- Shows: searchable, filterable, paginated, sortable list with status chips and quick actions. Directory report content: code, designation, department, facility, contact.
- Filters: `q` (name, code), facility, department, designation, status (lifecycle), employment type.
- Actions: open profile, create employee (create permission), export (within permission; audited), bulk import (HR Manager/Super Admin).
- Edge: Dept Head searching outside dept sees nothing cross-department.

**/employees/:id — Employee Profile** (tabs: Personal, Employment, Documents, Credentials, History)
- Fields rendered per viewer permission and data scope; sensitive fields masked with lock icon.
- Personal tab: identity + contact groups. Employment tab: facility, department, designation, grade, type, DOJ, manager, work location, probation, confirmation date; lifecycle state; scheduled (future-dated) changes shown as "scheduled".
- Documents tab → Document panel; Credentials tab → Credential panel; History tab → `GET /employees/{id}/history` (event_type, from, to, effective_date, actor, timestamp).
- Actions: Edit (core vs personal per permission), Activate (pre-boarding), lifecycle action buttons (per allowed transitions and role), self-service "request change" for employee.

**/employees/new, /employees/:id/edit — Create / Edit Employee**
- Multi-step form: identity → contact → employment → clinical (clinical step only for clinical employment types).
- Duplicate-identity handling (see §12) on create.

**Lifecycle Action modals** — Confirm, Transfer, Promote, Suspend, Reinstate, Separate; each with effective date & reason. Future date schedules the change.

**Document panel** — upload, view (signed URL), verify/reject, version history, expiry badges.

**Credential panel** — add, verify, expiry status, evidence link.

**/org — Org Structure admin** — manage facilities, departments, designations, grades; org chart view (`GET /org/chart`; report filters facility, root node). Super Admin / HR Manager only.

**/employees/import — Bulk Import wizard** — Upload → dry-run report → commit → results (valid rows committed, rejects listed with per-row reasons).

**/change-requests — Change-request inbox (HR)** — approve/reject employee self-updates (with reason on reject).

**Reports** (§19, see §11 of this digest) and **audit log / audit extract** for Super Admin / HR Manager.

**HR dashboard** items implied: overdue probation confirmations flagged (S5); headcount and expiry reports surface on role dashboards (owned by Reports module).

**Mobile / ESS (not web):** employee edits phone/address "on the app" (S2); ESS/Mobile consumes self profile, documents, credentials.

Responsiveness: laptop and tablet widths (HR mostly desktop); keyboard navigable, labelled inputs, WCAG 2.1 AA, localised dates/numbers.

## 4. Forms
Library: React Hook Form + schema validation; client validation mirrors backend (required, formats, reference existence); inline field errors + summary on submit; no optimistic UI for lifecycle/financial actions.

**Create/Edit Employee (multi-step)**
- Identity: `employee_code` (system-generated at activation, read-only, never edited after assignment), title, first/middle/last name (**required**), DOB (**required**), gender (**required**), photo, blood group, nationality, national ID (sensitive/masked; exact match hard-blocks duplicates), marital status.
- Contact: personal phone, official phone, personal email, official email, present address, permanent address, emergency contact(s) `{name, phone}` — **at least one phone + emergency contact required**.
- Employment (core, HR-edit only): facility (**req**), department (**req**, options filtered by facility; must belong to facility), designation (**req**), grade (**req**), employment type (**req**), date of joining (**req**), reporting manager (**req except top of hierarchy**; picker filtered by facility/department; must be active employee; no cycles), work location, probation period, confirmation date.
- Employment type options: permanent, contract, visiting consultant, locum, intern, trainee, outsourced/housekeeping (exact list to Confirm; API sample uses `permanent`).
- Clinical (only for clinical employment types): registration no., council/registry, specialisation, qualifications. Clinical types require registration number and ≥1 credential before clinical activation.
- Payroll refs (access-restricted): CTC/band ref, bank account (masked), PAN/tax id, PF/ESI ids.
- Statutory/compliance: background-check status, contract ref, document checklist status (drives activation gating).
- All references must exist and be active.

**Lifecycle modals** — each: effective date (date picker; future = scheduled) + reason. Transfer: new facility / department / designation / manager + effective date. Promote: new designation / grade + effective date. Suspend: reason + dates. Confirm: confirm or extend (new probation date).

**Change request (employee self-update)** — personal/contact fields only (e.g. phone, address); core employment not self-editable.

**Change request decision (HR)** — approve / reject with reason.

**Document upload** — document type (configurable list: ID proof, address proof, educational certificates, experience letters, employment contract, offer/appointment letter, PAN/tax, bank proof, photo, clinical certificates; each required/optional per employment type, with has-expiry flag), file (allow-listed MIME/extension, max size), expiry date (when type has expiry), remarks.

**Document verify** — Verified / Rejected (reason) / Re-upload required.

**Credential add** — type (`registration` / `certification` / `training`), name, issuing_body, number, issue_date, expiry_date, evidence document (link to document vault), remarks.

**Credential verify** — Verified / Rejected (with reason).

**Org forms** — Facility: name, code, address, group_id. Department: name, code, facility_id, parent_department_id (nesting), head_employee_id. Designation: name, code. Grade: name, code, rank.

**Bulk import** — CSV/Excel file upload (multipart); dry-run then commit; idempotency key.

## 5. Entities & fields
**employees** — `employee_id` (_id), `employee_code`, `identity{}`, `contact{ phone, email, emergency:[{name, phone}] }`, `employment{ facility_id, department_id, designation_id, grade_id, type, doj, manager_id, probation_end, confirmation_date }`, `clinical{ registration_no, council, specialisation }`, `payroll_refs{ grade_band, bank_account_enc, pan }`, `lifecycle_state`, `is_active`, created_by/at, updated_by/at. (Example values: `fac_1`, `dep_icu`, `des_nurse`, `gr_b2`, `permanent`, `"2026-02-01"`, `emp_55`, `grade_band: "B2"`, `lifecycle_state: "active"`.)

**facilities** — name, code, address, group_id. **departments** — name, code, facility_id, parent_department_id, head_employee_id. **designations** — name, code. **grades** — name, code, rank. All carry created/updated, is_active.

**employee_history** (immutable) — employee_id, event_type, from, to, effective_date, actor_id, timestamp.

**employee_documents** — document_id, employee_id, document_type, filename, storage_key, mime_type, size, version, uploaded_by, uploaded_at, verification_status, verified_by, verified_at, expiry_date, remarks.

**employee_credentials** — credential_id, employee_id, type (registration/certification/training), name, issuing_body, number, issue_date, expiry_date, verification_status, verified_by, evidence_document_id, remarks.

**Lifecycle states:** pre-boarding, active, probation, confirmed, on-notice, suspended, separated.

**Lifecycle state machine (authoritative, anything else → `INVALID_TRANSITION`):**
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

**Document verification statuses:** Pending verification → Verified | Rejected (reason) | Re-upload required; Expired (set by job when expiry due). Re-upload of same type = new version; latest verified version is active; prior versions retained.

**Credential verification statuses:** Pending, Verified, Rejected, Expired.

**Change request:** pending → approved | rejected (with reason).

## 6. Workflows / scenarios
- **S1 New hire creation & activation (HR):** create record (or arrives from Recruitment, pre-filled identity/contact) → state pre-boarding, `employee_id` generated → fill employment → collect & verify mandatory documents and (clinicians) credentials → Activate. Outcome: employee code + self-service login generated, `employee.created` / `employee.activated`, welcome notification. Activation blocked listing exactly which fields/documents/credentials are missing; duplicate guard may trigger.
- **S2 Employee self-updates contact:** employee edits phone/address (app) → change request → HR inbox ("Change request pending") → approve (field updates, audited) or reject (returns to employee with reason; "Change request decided").
- **S3 Transfer:** HR/Dept Head initiates, HR approves; select new facility/department/designation/manager + effective date → history row; downstream (attendance geo-fence, roster, reporting) update via events. Future date = scheduled. Whether code changes: Confirm.
- **S4 Promotion / grade change (HR):** new designation/grade + effective date → history; Payroll applies new band from effective date; retro promotions → arrears in Payroll.
- **S5 Probation confirmation (HR/Manager):** at probation end system prompts review ("Probation confirmation due") → confirm (Probation → Confirmed) or extend with new date; overdue confirmations flagged on HR dashboard.
- **S6 Suspension (HR):** reason + dates → Suspended; access/rostering restricted via events; reversible by Reinstate. Payroll treatment: Confirm.
- **S7 Resignation / exit:** employee/HR initiates; Separation module owns workflow; on completion Core HR sets Separated, disables login at approved time, retains record; `employee.separated`.
- **S8 Rehire (HR):** duplicate guard detects prior record and offers rehire instead of create; links to prior `employee_id` as new employment spell; prior documents available per policy.
- **S9 Data correction (HR):** before/after captured in audit; sensitive fields need elevated permission.
- **S10 Bulk import:** upload → dry-run validation report → commit valid rows → rejects listed with reasons (missing references / duplicate identity rejected, never partially imported).
- **S11 Document/credential expiry (system):** reminders at 90/60/30 days (configurable) to employee, manager, HR; on expiry item flagged, mandatory clinical credential blocks clinical rostering; renewal upload creates new version and clears flag on verification.
- **S12 Directory search & profile view:** results/fields per role and scope; sensitive masked.
- **S13 Duplicate prevention:** exact national-ID match hard-blocks; fuzzy (name+DOB(+phone)) warns, shows candidate, offers view/rehire, override allowed with reason (audited).
- **Document flow:** select type → upload → backend validates MIME/size/malware → Pending verification → HR verifies/rejects/re-upload required → expiry tracked → download via short-lived signed URL (audited).
- **Credential flow:** add (HR or employee during onboarding) with dates + evidence → HR verifies (Verified / Rejected with reason) → expiry alerts → Expired + employee flagged.

## 7. API endpoints (REST `/api/v1`, JWT, consistent envelope, paginated/filter/search/sort lists)
| Method & path | Purpose | Roles (per §3) |
|---|---|---|
| POST /employees | Create employee (draft/pre-boarding); idempotency key | Super Admin, HR Mgr, HR Exec |
| GET /employees | List/search; filters `q, facility, department, designation, status, type`; paginated; no sensitive fields | scoped |
| GET /employees/{id} | Full profile, fields filtered by permission | scoped |
| PATCH /employees/{id} | Update fields (core vs personal checked by permission) | HR (core: Super Admin/HR Mgr) |
| POST /employees/{id}/activate | Activate after mandatory checks pass | HR |
| POST /employees/{id}/lifecycle | Transition (confirm/transfer/promote/suspend/reinstate/separate) with effective date | HR; initiate by HR Exec/Dept Head |
| GET /employees/{id}/history | Lifecycle & change history | scoped |
| POST /employees/{id}/change-requests | Employee self-update request | Employee |
| POST /change-requests/{id}/approve | HR approves/rejects a change request | HR |
| POST /employees/import | Bulk import (multipart); dry-run + commit; idempotency key | Super Admin, HR Mgr |
| GET /employees/{id}/documents · POST /employees/{id}/documents | List / upload documents | per §3 |
| POST /documents/{id}/verify | Verify / reject document | HR roles |
| GET /employees/{id}/credentials · POST /employees/{id}/credentials | List / add credentials | per §3 |
| POST /credentials/{id}/verify | Verify / reject credential | HR roles |
| GET/POST/PATCH /org/facilities · /org/departments · /org/designations · /org/grades | Manage org structure | Super Admin, HR Mgr |
| GET /org/chart | Org hierarchy for chart view | HR & leadership |

Responses return human references (`employee_code`) alongside internal ids. Error codes: `VALIDATION_ERROR`, `DUPLICATE_IDENTITY` (with existing record reference), `INVALID_TRANSITION`, `FORBIDDEN`, `NOT_FOUND`; plus conflict on concurrent edit (optimistic concurrency via version/updated_at). Sample request bodies ("create employee", "lifecycle transition (transfer)") are referenced but missing from the export.

## 8. Business rules & validations affecting the UI
1. One canonical identity; `employee_id` immutable across rehire.
2. Employee code unique, generated at activation by configured pattern (`{FACILITY}-{SEQ}` or group-wide; set in Company Administration), never reused, never editable → render read-only; empty before activation.
3. Mandatory before activation: name, DOB, gender, facility, department, designation, grade, employment type, DOJ, reporting manager (except top).
4. References exist and are active; department belongs to facility; manager is active employee → filter dropdowns to active, dependent options.
5. Duplicate guard: exact national ID hard-block; fuzzy (name + DOB + phone) warns + offers existing/rehire.
6. No hard delete — only deactivate/reactivate (soft); no "Delete" buttons for employees.
7. Only allowed transitions → show only valid lifecycle actions for current state.
8. Effective dating: future-dated changes scheduled, shown "scheduled" until applied.
9. Clinical gating: clinical type cannot activate without Verified mandatory registration/licence; expired mandatory credential flags employee.
10. Field-level permission: core fields HR-only; employee self-edits → change request; sensitive fields masked (`****`, lock icon), excluded from lists.
11. Documents: allow-listed types & size, private storage, signed-URL download, re-upload = new version.
12. Audit everything (create, update, lifecycle, verification, download, export).
13. Multi-document changes atomic.
14. Policy values (probation length, notice period, code pattern, retention) come from Company Administration — never hard-code.
- Org: in-use facility/department/designation/grade cannot be deleted; deactivation blocked until employees reassigned. Reporting lines acyclic.
- Clinical fields/step appear only for clinical employment types.

## 9. Integrations with other modules
- **Recruitment & Onboarding:** hands a hired candidate to Core HR → creates master record (pre-fills identity/contact); onboarding reads document checklist completeness to allow activation.
- **Payroll:** reads employee, grade/band, employment type, bank refs; reacts to activated, promoted, confirmed, separated (F&F); clinical allowances depend on valid credential.
- **Attendance:** reads employee, department, facility (geo-fence), manager; reacts to activated, transferred, suspended.
- **Shifts & Roster:** reads employee, department, designation, credential status (rostering gate); reacts to activated, transferred, credential.expired.
- **Leave:** employee, department, reporting manager; activated, transferred, separated.
- **Performance:** employee, manager, designation; confirmed, promoted.
- **Compliance:** credential & document status; expiring/expired events.
- **ESS / Mobile:** self profile, documents, credentials; activated (login), updated.
- **Separation module** owns exit workflow; **Auth module** owns logins/passwords; **Company Administration** owns code pattern, policies, templates; **Reports module** owns dashboards.
- Exception deep-link from Payroll leads to employee bank details here.

## 10. Notifications & events
User notifications: Welcome / login created (new employee; email, in-app); Change request pending (HR approver; in-app, email); Change request decided (requesting employee; in-app, push); Probation confirmation due (HR, manager; in-app, email); Document/credential expiring (employee, manager, HR; in-app, email, push); Transfer/promotion effective (employee, old & new manager; in-app, email). Async, deduped.
Domain events: employee.created, employee.activated, employee.updated, employee.transferred, employee.promoted, employee.confirmed, employee.suspended, employee.separated, document.verified, document.expiring, credential.verified, credential.expiring, credential.expired.

## 11. Reports / dashboards / widgets
All respect data scope; export Excel/PDF/CSV; large exports are background jobs; audited; interactive filters & drill-down; schedulable email.
| Report | Content | Filters |
|---|---|---|
| Employee directory | Active staff: code, designation, department, facility, contact | facility, department, designation, status |
| Headcount summary | Counts by facility/department/designation/grade/employment type | facility, department, period |
| Joiners & leavers | New hires & separations over period | period, facility, department |
| Lifecycle status | State distribution (probation, confirmed, suspended, on-notice) | facility, department |
| Probation due | Probation ending soon | lead time, facility |
| Document status | Missing/pending/verified/expired per employee | document type, status |
| Credential expiry | Expiring/overdue clinical credentials | lead time (30/60/90), facility, department |
| Org chart / structure | Reporting hierarchy, department tree | facility, root node |
| Demographics | Age/gender/tenure/qualification | facility, department |
| Audit extract | Changes to employee records | entity, actor, date range |
Dashboard widgets: headcount and expiry (on role dashboards, Reports module); overdue probation confirmations (HR dashboard). Expiry badges on documents/credentials.

## 12. Edge cases & error states
- Exact national-ID duplicate → hard block, `DUPLICATE_IDENTITY` with link to existing record.
- Possible duplicate (name + DOB) → warning with candidate, "view / rehire", override with reason.
- Missing mandatory at activation → block, list exactly what's missing (fields/documents/credentials).
- Invalid transition → `INVALID_TRANSITION`, nothing applied.
- Concurrent edit → conflict; second writer reloads.
- Deactivating referenced department/designation/grade → blocked, require reassignment.
- Manager cycle → rejected.
- Upload failure / wrong type / too large → clear message, no partial record.
- Expired mandatory credential → employee flagged; clinical rostering blocked (Shifts); non-clinical allowed per policy.
- Future-dated transfer/promotion → "scheduled" badge until effective.
- Rehire → link to existing `employee_id`.
- Bulk import mixed rows → commit valid, per-row reasons for invalid.
- `FORBIDDEN` → no data leakage; action hidden too.
- Errors return stable code + human-readable message; nothing sensitive in errors.

## 13. Open questions / Confirm items
- Employee-code format: pattern, per-facility vs group-wide, changes on transfer?
- Exact employment-type list and policies each enables.
- Exact lifecycle state names, transitions, who initiates/approves each.
- Default probation length & notice period per grade/type.
- Mandatory documents & credentials per employment type; which gate activation vs rostering.
- Duplicate rule fields and override policy.
- Transfer effect on employee code; retro/forward effective dating.
- Rehire treatment of prior records, documents, tenure.
- Suspension payroll treatment (paid/unpaid) and access.
- Access revocation timing on separation; final-settlement dependency.
- Data residency & retention periods.
- Org depth (department nesting, how deep).

## 14. Inconsistencies noticed
- **Lifecycle "active" state ambiguity:** state list includes `active` and S1/doc sample say lifecycle = Active / `"lifecycle_state": "active"`, but the authoritative transition table has Activate → Probation (or Confirmed) with no Active state. Clarify the enum the API returns.
- Section 2 flow "Pre-boarding → active → probation/confirm → … → notice → separated" vs state table.
- Probation **extension** (S5) is not in the transition table.
- `POST /employees/{id}/lifecycle` lists confirm/transfer/promote/suspend/reinstate/separate; Resign, Exit complete, Terminate, Rehire triggers are not listed by action name. Activate has its own endpoint.
- Suspend is only allowed from Confirmed (not Probation) — confirm intended.
- Transfer: table says Who = HR, but S3 says HR/Dept Head initiates, HR approves; roles table gives Dept Head "Initiate (own dept)"; no explicit initiate/approve API or pending-transition state described.
- Change-request approve and reject share one endpoint `/approve`; body shape not given.
- Sample payloads ("create employee", "lifecycle transition") and the start of the employees document shape are missing/truncated in the export.
- Acceptance tests reference rule numbers loosely (e.g. "Rule 12" for credential reminders, but rule 12 is Audit everything).
- Acceptance criterion "Given an active clinician with an unverified licence, when activation is attempted" — contradictory (already active).
- Prompt mentions a "team" data scope; this spec defines only all/facility (HR), department sub-tree (Dept Head) and self.
- Biometrics: no biometric/fingerprint/face mentions in this module (document type "photo" is just a file).
