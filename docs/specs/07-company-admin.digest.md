# Module 7 — Company Administration — Backend Digest

Source: `07-company-admin.txt` (all 22 sections). The "[spec gap]" tag marks a point where the extracted text is missing or truncated. The "[inferred]" tag marks a reasonable implementation reading that the spec does not state.

## 1. Purpose and boundaries

**This module is the control centre and the shared-services backbone.** It stores configuration (rules, lists) and runs the cross-cutting services every other module calls.

**Owns:**
- **A. Organisation and multi-facility setup:** the group, facilities (address, geo-fences, holiday calendar, shift templates, policy overrides), and group-vs-facility configuration.
- **B. Master data and policy engine:** managed lists, policies with scope/override, effective dating.
- **C. Configurable workflows:** a visual builder plus the **shared approval engine (WorkflowEngine)** that runs approval chains for any module.
- **D. Notifications, templates and branding:** notification templates, document templates, the **shared NotificationService**, localisation and branding.
- **E. Users, roles and security:** users, roles, data scope, MFA/SSO, password/session/JWT policy, integration connections. The **RbacService** is the single authority that every module's auth middleware calls.
- **Audit log:** **AuditService** is the only writer of `audit_logs`. The log is append-only and hash-chained, and every module writes to it.

**Does NOT own:**
- Domain records: leave balances, payroll runs, rosters, attendance events (each module owns its own).
- The employee master (Core HR, Module 1). This module only owns the org-structure masters (departments, designations, grades) that Core HR references.

**Principle:** configuration is versioned and effective-dated. Each record a module creates must reference the config version in force when it was created.

**Design rules:**
- Config never rewrites history.
- Referenced master data is deactivated, never deleted.
- The audit log is append-only and tamper-evident.
- Admin duties are segregated.
- A custom role can never exceed its creator's permissions.

**Frontend:** an admin web console only. There is no employee-facing side.

## 2. Roles and permission keys

**Admin roles:** Super Admin, System Admin (IT), HR Admin, Facility Admin.

**Permission keys (exact):** `facility.manage`, `masterdata.manage`, `policy.configure`, `workflow.manage`, `template.manage`, `user.manage`, `role.manage`, `sso.configure`, `settings.manage`, `audit.view`.

`role.manage` is the gate that controls who can grant what. Roles bundle permissions and may be facility-scoped.

**Note:** the matrix includes "Export audit/compliance reports", but no separate export key is listed. [inferred] Either reuse `audit.view` or add a key such as `audit.export` (Confirm).

| Action | Super Admin | System Admin (IT) | HR Admin | Facility Admin |
|---|---|---|---|---|
| Create/manage facilities | ✓ | ✓ | Propose | Own facility (edit) |
| Manage master data | ✓ | – | ✓ | Own facility values |
| Configure policies | ✓ | – | ✓ | Own-facility overrides |
| Build/edit workflows | ✓ | – | ✓ | – |
| Manage notification/document templates | ✓ | ✓ | ✓ | – |
| Manage users and assign roles | ✓ | ✓ | HR scope | Own facility |
| Create custom roles / edit permissions | ✓ | ✓ | – | – |
| Configure MFA/SSO/integrations | ✓ | ✓ | – | – |
| Change system settings/branding | ✓ | ✓ | Branding only | – |
| View audit log | ✓ | ✓ | HR scope | Own facility |
| Export audit/compliance reports | ✓ | ✓ | HR scope | Own facility |

**Data scope values:** `all`, `facility`, `department`, `self`. Each user→role assignment carries its own scope.
- Facility Admin acts only within their facility.
- HR Admin acts only within their assigned facilities.
- System Admin handles technical configuration (users, SSO, integrations) but not HR policy unless also granted it.

**Standard (system) roles that ship with the platform:** Super Admin, HR Manager, Payroll Officer, Department Head, Doctor, Nurse, Technician, Employee, plus others. Use `roles.system=true` for these. Custom roles are created without code.

**Segregation of duties:**
- No single role may both configure a sensitive workflow and approve its outcomes. This is enforced by role design.
- Granting permissions is itself permissioned.
- Super Admin is for sparing, break-glass use, and every Super Admin action is audited.

**Audit log access is itself scoped and logged.**

## 3. Data model (MongoDB)

All config writes create new versions with an effective date, run inside a transaction, and are audited.

| Collection | Key fields (exact) | Notes |
|---|---|---|
| `groups` | name, branding, settings | Top of the org. Branding is set at group level. |
| `facilities` | name, code, group_id, address, geo_fence_ref, calendar_ref, active | `group_id`→groups. `code` is unique within the group. Deactivate only. |
| `master_values` | type (department/designation/grade/…), code, label, attributes, active, effective_from | Unique index on (type + code). Deactivate if referenced. |
| `policies` | key, scope (group/facility/grade), scope_ref, value{}, effective_from, version | Versioned. `scope_ref` points to a facility or grade. |
| `workflow_definitions` | key, applies_to, steps[] (role, condition, escalation), active, version | Published versions are immutable. In-flight instances keep their version. |
| `notification_templates` | event, channel, locale, subject, body, merge_fields[], active | One per event × channel × locale. Versioned and audited. |
| `document_templates` | type, body, merge_fields[], active | Offer/appointment letters, contracts, certificates, payslips. |
| `roles` | name, permissions[], data_scope, facility_scope, system | `permissions` are drawn from the permission catalogue. |
| `user_roles` | user_id, role_id, scope, assigned_by | `user_id`→Users. A user can have many roles. |
| `system_settings` | key, value, scope | Branding, timezone, currency, fiscal year, security policy (password/MFA/session/JWT). |
| `integration_connections` | type, config (non-secret), secret_ref, status | Secrets live in a secrets manager. `status` drives health and `integration.degraded`. |
| `audit_logs` | actor_id, action, entity_type, entity_id, before, after, timestamp, ip, hash_chain | Append-only. Each entry stores a hash over the previous entry. |

**Master list types named in the spec:**
- departments, designations, grades, employment types
- shift templates, leave types, salary components, document types, banks, reasons/categories

Each master value has: code, label, active flag, and optional attributes. A department belongs to a facility. [inferred] Store the facility in the attributes or add a facility_ref. Facility Admins edit "own facility values".

**Policy kinds:** attendance rules, overtime rules, leave policy, salary structure, probation/notice rules, approval route, work-mode policy, coverage/fatigue rules, statutory config, pay policies, and the employee-code pattern.

**Scope hierarchy (most specific wins):** employee/grade → facility → group default. The `policies.scope` field in the data model lists only group/facility/grade. Sections 16 and 22 also mention employment type and employee. Confirm the exact precedence and decide whether `employment_type` and `employee` scopes are needed.

**Undefined collections (gaps):** there is no collection for workflow *instances*, notification delivery records, users, geo-fences or calendars. The spec references them (`geo_fence_ref`, `calendar_ref`, delivery status tracking, `/workflow-instances/{id}`). [inferred] You will need:
- `workflow_instances`: definition key and version, module, record ref, current step, decisions[], SLA due times, status.
- `notification_deliveries`: event, recipient, channel, dedupe_key, status, attempts.
- Possibly `holiday_calendars` and `geo_fences`. These may instead be owned by Leave and Attendance; Confirm.
- `users`, linked to the Core HR `employee_id`.

The spec's own "policy document (shape)" sample is missing from the source [spec gap].

**Indexes:**
- `policies`: (key, scope, scope_ref, effective_from), used for resolution.
- `master_values`: (type, code) **unique**, plus `active`.
- `roles` / `user_roles`: by user and by role.
- `workflow_definitions`: (key, active).
- `audit_logs`: (entity_type, entity_id, timestamp) and (actor_id, timestamp), plus a time-based index for export.

**Uniqueness:**
- Master-value codes are unique within their type.
- Facility codes are unique within the group.
- Same-scope duplicate policies (same key, scope, scope_ref and effective_from) are blocked as ambiguous.

**Concurrency:** use optimistic concurrency (a version field) on all config documents. On a version conflict, the second editor must reload.

**Caching:** cache resolved config, and invalidate it when `config.updated` (and the related events) fire.

## 4. State machines / lifecycles

**Facility:** active → wound down/deactivated.
- A facility cannot be activated for staff until minimum setup is complete: address, calendar, and at least a default policy set.
- Deactivation is blocked while the facility has active employees. Staff must be moved or wound down first.
- A facility can never be deleted while referenced.

**Master value:** active ⇄ inactive.
- An inactive value blocks new use and keeps history.
- Delete is allowed only if the value is unreferenced. Otherwise return `REFERENCED_CANNOT_DELETE`.

**Policy / master version:** each version is effective from a date. A new version supersedes the old one going forward and never edits the old one.

**Workflow definition:** draft → validated → published (versioned, `active`) → superseded or inactive.
- Publishing creates a new version.
- In-flight instances keep the version they started on.

**Workflow instance [inferred from text]:**
1. A module starts the instance.
2. The engine advances step by step.
3. Each step: evaluate its condition (skip the step if the condition is false), route to the approver role, then wait for a decision.
4. If the SLA is breached, escalate to `to_role`. If the approver is absent, route to the delegate.
5. The flow ends in a terminal decision, approved or rejected, plus an optional terminal action (for example `payout`).
6. Step events are emitted back to the owning module.

**Role:** active → deactivated (stops new assignment) → retired/deleted. Deletion is allowed only when no user is assigned the role.

**User:** active ⇄ deactivated. Deactivation is triggered by Core HR's separation event, at the approved time.

**Template:** draft → active. Activation is blocked if any merge field is unresolved. Templates are versioned.

**Integration connection status:** healthy → degraded (raises `integration.degraded`) → escalation on prolonged failure.

**Config change approval (maker-checker):** optional. The notification "Config change needing approval" implies it exists; Confirm.

## 5. API endpoints (REST under `/api/v1`, JWT, admin permission + scope)

| Method and path | Purpose | Permission [inferred where not stated] |
|---|---|---|
| GET/POST/PATCH `/admin/facilities` | Manage facilities | `facility.manage` |
| GET/POST/PATCH `/admin/master/{type}` | Manage one master list | `masterdata.manage` |
| GET/POST/PATCH `/admin/policies` | Manage policies (versioned) | `policy.configure` |
| GET `/admin/policies/resolve?key&employee` | Resolve the effective policy for a context | Internal / any authenticated module service |
| GET/POST/PATCH `/admin/workflows` | Manage workflow definitions | `workflow.manage` |
| POST `/admin/workflows/{key}/instances` | Start a workflow instance (called by modules) | Internal module call |
| POST `/workflow-instances/{id}/decide` | Record an approval or rejection on a step | The current step's approver, or a delegate |
| GET/POST/PATCH `/admin/templates` | Notification and document templates | `template.manage` |
| GET/POST/PATCH `/admin/roles`, `/admin/permissions` | Roles and the permission catalogue | `role.manage` |
| GET/POST `/admin/users`; PUT `/admin/users/{id}/roles` | Users and role assignment | `user.manage`; granting is also bounded by `role.manage` and grantor rights |
| GET/PUT `/admin/settings`, `/admin/sso`, `/admin/integrations` | Settings, SSO, integrations | `settings.manage` / `sso.configure` |
| GET `/admin/audit?filters` | Query the audit log (read-only) | `audit.view`, scoped |
| POST `/notify` (internal) | Raise an event for the notification service | Internal |

**Error codes:** `DUPLICATE_CODE`, `REFERENCED_CANNOT_DELETE`, `INVALID_WORKFLOW`, `PERMISSION_EXCEEDS_GRANTOR`, `EFFECTIVE_DATE_LOCKED`, `FORBIDDEN`.

**Other conventions:**
- OpenAPI is auto-generated by FastAPI.
- The audit API is read-only. The audit log has no update or delete endpoint.
- Not defined in the spec: report/export endpoints for Section 19, a hash-chain verification endpoint, and a workflow validate-without-publish call. [inferred] Add them.

**Sample workflow definition** (partly truncated in the source [spec gap]):
- Body: `key: "reimbursement.approval"`; steps with `order`, `approver_role`, an optional `condition` (amount > 10000), and `action` (`"payout"` on step 3 with `approver_role: "finance"`); `escalation: { after_hours: 48, to_role: "hr_manager" }`.
- Response: `201 { key, version: 1, active: true }`.

The escalation is shown at definition level in the sample, but the data model puts it per step. [inferred] Support both: a definition default plus a per-step override. The "resolve" sample is missing [spec gap].

**Services:** FacilityService, MasterDataService, PolicyResolver, WorkflowEngine, NotificationService, RbacService, AuditService, SettingsService, IntegrationService.

**Layering:** routers (thin) → services → repositories → Pydantic schemas.

## 6. Business rules and validations (numbered as in spec §16)

1. **Most-specific policy wins.** Resolution order is employee/grade → facility → group default. The group default is the fallback.
2. **Effective dating never rewrites history.** A change creates a new version with a valid-from date. Records already produced keep the version in force when they were created.
3. **Deactivate, don't delete.** A referenced master value, role, facility or template can only be deactivated.
4. **Workflow validity.** A definition must be acyclic, use valid approver roles, and reach a terminal/payout step. Otherwise publishing fails with `INVALID_WORKFLOW`, checked at save/publish.
5. **Custom roles are permission-bounded.** A grantor may grant only permissions they hold. Otherwise return `PERMISSION_EXCEEDS_GRANTOR`. Apply this both when a role is created/edited and when a role is assigned.
6. **The audit log is append-only and tamper-evident.** Entries are never updated or deleted, and each entry chains a hash of the previous one.
7. **Every config change is audited.** This covers facility, master, policy, workflow, template, role and settings changes. Each audit entry records the actor plus before/after.
8. **Segregation of duties.** Granting is permissioned, and configure-and-approve combinations are prevented by role design.
9. **Scope enforcement on every admin action.** Facility and HR admins act only within their scope.
10. **Effective date vs locked data.** An effective-from date cannot predate data already locked under the previous version (for example a closed payroll or leave period). Otherwise return `EFFECTIVE_DATE_LOCKED`.
11. **Unique codes.** Master-value codes are unique per type, and facility codes are unique per group. Otherwise return `DUPLICATE_CODE`.
12. **Templates must resolve.** Every merge field must resolve. A missing field blocks activation and blocks the send; nothing is ever sent blank.
13. **Secrets stay in the vault.** Integration credentials are referenced by `secret_ref` and never stored in documents or logs.
14. **Backend-enforced RBAC** applies to every module's API. Hiding something in the UI is never the boundary. A call without the right permission or scope returns `FORBIDDEN`.
15. **A role in use cannot be deleted.** Reassign its users or deactivate it first.

**Additional rules from Sections 5–9:**
- A facility needs address + calendar + a default policy set before employees can be activated there.
- A facility override is explicit and audited.
- References inside a policy (grades, types) must exist.
- Same-scope duplicate policies are blocked.
- Workflow condition examples: amount over a threshold, leave longer than N days.
- Notification dedupe: one per recipient/event.
- Opt-out and quiet hours are respected where policy allows.
- Branding and templates are versioned and audited.
- Localisation: the template variant is chosen by the recipient's locale.
- Password policy covers length, complexity, expiry and lockout.
- MFA is optional, by OTP over SMS/email or an authenticator app.
- SSO is optional, using SAML/OAuth (for example Azure AD).
- Session policy covers timeout and concurrent sessions. JWT access/refresh settings are configurable.

## 7. Events and integrations

**Events emitted:**

| Event | Raised when | Consumed by |
|---|---|---|
| `config.updated` | Any configuration change | All modules' config caches (invalidate), Audit |
| `policy.changed` | A policy version changes | Modules that resolve that policy |
| `workflow.updated` | A workflow definition changes | WorkflowEngine and affected modules |
| `template.updated` | A template changes | NotificationService |
| `role.changed`, `user.role.assigned` | Access changes | RBAC caches, Audit |
| `facility.created`, `facility.updated` | A facility changes | Attendance (geo-fence), Leave (calendar), Reports |
| `integration.degraded` | A connection starts failing | IT admin alerts |

**Workflow step events** go back to the calling module. The spec does not name them. [inferred] Suggest `workflow.step.completed`, `workflow.approved`, `workflow.rejected`, `workflow.escalated`.

**Consumed:** Core HR's separation event. It deactivates the user and revokes access at the approved time.

**What each module reads from Company Admin:**
- **Core HR:** departments, designations, grades; the employee-code pattern; document types; roles.
- **Payroll:** salary components, statutory config, pay policies, approval routes.
- **Attendance:** facility geo-fences, attendance/overtime rules, work-mode policy.
- **Shifts:** shift templates, coverage/fatigue rules.
- **Leave:** leave types and policies, holiday calendar, approval routes.
- **Recruitment and Performance:** requisition/appraisal workflows, templates.
- **All modules:** RBAC decisions, the approval engine, the notification service; every module writes to the audit log.
- **Reports module:** reads configuration and audit data from here.

**Shared-service contracts (the most important part for other teams):**
- **RbacService:** `check(user, permission, scope/resource)` → allow/deny with data scope. Every module's auth middleware calls it. Cache per user and invalidate on `role.changed` / `user.role.assigned`.
- **PolicyResolver:** input is (key, employee → facility, grade, employment type; date). It walks the scope precedence, picks the version effective on that date, and returns `value{}` plus the version id so the caller can stamp its record. Results are cached; hot paths such as payroll and leave must not hit the DB each time.
- **WorkflowEngine:** `start(key, module, record_ref, context)` → instance. Each `decide(instance, actor, decision, comment)` evaluates conditions, routes, escalates on SLA breach, handles delegation and emits step events. The calling module owns its record; the engine owns the route and the decision history.
- **NotificationService:** `POST /notify` with event, recipients and merge data. It selects template + channel + locale, validates merge fields, dispatches asynchronously through provider adapters (email/SMS/push/WhatsApp), uses a dedupe key per recipient/event, retries safely, and tracks delivery status. Failed deliveries are visible. If a gateway fails, sends are queued.
- **AuditService:** the single writer. Each entry is (actor_id, action, entity_type, entity_id, before, after, timestamp, ip, hash_chain). For sensitive actions, the audit write is part of the transaction: the action is not confirmed until its audit entry is written.

**Integration connections:**
- biometric-free attendance devices, through Module 4's connector
- bank files
- SMS/email/WhatsApp gateways
- accounting
- SSO/IdP

## 8. Background jobs / schedulers

The spec does not have an explicit jobs section. These are implied:
1. **Workflow SLA/escalation sweeper.** Escalates steps not actioned within `after_hours` (for example 48h) to `to_role`, and applies delegation for absent approvers.
2. **Notification dispatcher workers.** An async queue with retry/backoff, dedupe and delivery-status tracking. It holds sends during quiet hours.
3. **Integration health monitor.** Marks connections degraded, emits `integration.degraded`, alerts IT (in-app, email, and SMS when critical), and escalates on prolonged failure.
4. **Effective-date activation / cache invalidation.** Makes sure future-dated versions take effect on their date. Resolution by date handles this; caches must expire or be keyed by date.
5. **Audit export job.** Async, raises "Audit export completed" in-app, and carries the hash-chain integrity data. Exports are themselves audited.
6. [inferred] **Periodic hash-chain verification job.**

## 9. Edge cases, security/privacy, non-functional

**Edge cases (spec §20):**
- Deactivating a referenced master value is allowed; deleting it is refused.
- Overlapping scopes resolve by precedence; ambiguous same-scope duplicates are blocked.
- A circular or invalid workflow returns `INVALID_WORKFLOW`.
- A past effective date that would touch locked data returns `EFFECTIVE_DATE_LOCKED`; otherwise it is allowed and audited.
- Deleting a role in use is blocked.
- Granting a permission the admin lacks returns `PERMISSION_EXCEEDS_GRANTOR`.
- SSO misconfiguration falls back to password login with a clear error. It must never cause a full lockout.
- A gateway or bank failure triggers retry, marks the connection degraded, alerts IT and queues dependent sends.
- If the audit write fails, the action is not confirmed.
- Concurrent edits use optimistic concurrency.
- A missing merge field blocks activation or sending.
- A facility with active staff cannot be deactivated.
- A stale cache is invalidated via `config.updated`.
- Super Admin misuse is covered because every Super Admin action is audited and break-glass use is reviewable.

**Security:**
- RbacService is the single authority, with least privilege by default.
- No secrets, tokens or sensitive payloads appear in application logs.
- Secrets live in a secrets manager.
- Access is revoked on separation.
- Audit log access is scoped and logged.
- Audit retention follows legal requirements (Confirm).

**Reports (spec §19):** all scope-respecting; exports are audited; formats are Excel/PDF/CSV.
- Audit log export (filters: date, actor, entity, action), tamper-evident with hash-chain verification.
- Config/policy register (key, scope, facility).
- Facility list with setup status (group, status).
- Role–permission matrix (role, module).
- User access report: roles, scope, last login (facility, role, status). This requires tracking last login.
- Workflow catalogue (applies-to, active).
- Master-data lists (type, facility).
- Integration health (type, status).
- Segregation-of-duties review: users/roles with sensitive permission combinations (module). This needs a configurable list of conflicting permission pairs.

**Non-functional:**
- Hot-path config caching.
- Admin grids that work with large lists (virtualised; the API should paginate).
- Audit entries streamed or paginated.
- Org timezone and locale.
- Compliance evidence for NABH/JCI.

## 10. Open questions / Confirm items, and biometric notes

**Confirm items (spec §22):**
1. The facility list and hierarchy, including sub-units and roll-up.
2. The exact policy scope precedence (group → facility → grade → employee) and which policies are overridable where.
3. Which workflows are configurable and which are fixed.
4. The role catalogue, who may create custom roles, and the segregation-of-duties rules.
5. Whether SSO is used, which IdP (for example Azure AD), and which protocol (SAML/OAuth).
6. MFA: required or not, and which methods.
7. Notification channels and gateway providers.
8. Branding and localisation: languages, and whether branding varies per facility.
9. The set of document templates and their merge fields.
10. Audit retention and export/archival rules.
11. Maker-checker for sensitive config changes.
12. Which secrets store to use (for example a cloud KMS/secrets manager).

**Additional gaps noticed:**
- No permission key for audit export.
- No collections defined for workflow instances or delivery logs.
- The policy-shape and resolve samples are missing.
- Escalation placement is inconsistent between the sample and the data model.
- The scope enum in the model is narrower than the stated precedence.
- `PATCH` is listed for master values, but no DELETE endpoint appears. Deactivation is done via PATCH with `active=false`.

**Biometric:** the only mention is in §9, "Integration connections": *"biometric-free attendance devices via Module 4's connector"*. This is consistent with no biometric attendance. Do not model any biometric template storage or device type here. Integration connection types should exclude biometric devices.
