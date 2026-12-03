# Module 7 — Company Administration: Frontend Digest

Source: `specs/07-company-admin.txt` (all 753 lines read). Web admin console only, React + TS. The spec says "there is no employee-facing side to this module".

## 1. Purpose
The control centre of the HRMS. Super Admin and other admins set up facilities, master data, policies, workflows, templates, users and roles, so the platform is configured rather than hard-coded. The module also exposes the shared services every other module uses: RBAC, the approval/workflow engine, notifications and the append-only audit log.

## 2. Roles & permissions
**Roles (action matrix, Section 3):**

| Action | Super Admin | System Admin (IT) | HR Admin | Facility Admin |
|---|---|---|---|---|
| Create / manage facilities | ✓ | ✓ | Propose | Own facility (edit) |
| Manage master data | ✓ | – | ✓ | Own facility values |
| Configure policies | ✓ | – | ✓ | Own-facility overrides |
| Build / edit workflows | ✓ | – | ✓ | – |
| Manage notification/document templates | ✓ | ✓ | ✓ | – |
| Manage users & assign roles | ✓ | ✓ | HR scope | Own facility |
| Create custom roles / edit permissions | ✓ | ✓ | – | – |
| Configure MFA / SSO / integrations | ✓ | ✓ | – | – |
| Change system settings / branding | ✓ | ✓ | Branding | – |
| View audit log | ✓ | ✓ | HR scope | Own facility |
| Export audit / compliance reports | ✓ | ✓ | HR scope | Own facility |

**Permission codes:** `facility.manage`, `masterdata.manage`, `policy.configure`, `workflow.manage`, `template.manage`, `user.manage`, `role.manage`, `sso.configure`, `settings.manage`, `audit.view`. Roles bundle these and may be facility-scoped. `role.manage` controls who can grant what.

**Data scope:**
- Facility Admin works within their own facility.
- HR Admin works within assigned facilities.
- System Admin handles technical config (users, SSO, integrations), not HR policy unless also granted it.
- Data scope values a role assignment can carry: `all / facility / department / self` (Section 9). Section 4 lists the same four. There is no `team` value in this module.

**Segregation of duties:**
- No single role should both configure a sensitive workflow and approve its outcomes.
- Granting or holding permissions is itself permissioned.
- Super Admin is used sparingly; every Super Admin action is audited.
- Permission-bounded custom roles: a role can be granted only permissions the grantor already holds.

**Standard shipped roles** (Section 9): Super Admin, HR Manager, Payroll Officer, Department Head, Doctor, Nurse, Technician, Employee…

**Role-based rendering:** the console shows only the areas the admin may manage. System Admin sees users/SSO/integrations, HR Admin sees policies/workflows/master data, Facility Admin sees own-facility setup. The API enforces all of it.

## 3. Screens / pages (web admin console only)
General UI states for all screens: loading skeletons, empty, error (retry), version/effective-date badges, inline validation errors, impact-warning dialogs, audit entries streamed/paginated. Dense grids must be keyboard-navigable and virtualised. WCAG 2.1 AA. Use org timezone and locale.

- **/admin/facilities — Facility setup.** Who: Super Admin, System Admin (full); Facility Admin (edit own); HR Admin (propose).
  - Shows: list of facilities. The report "Facility list" adds setup status (geo-fence, calendar, policies), filterable by group and status.
  - Create/edit covers: name, code, address, geo-fence(s), holiday calendar, working-hour/shift templates, policy set/overrides, department mapping.
  - Actions: create, edit, deactivate. Deactivating requires a confirm/impact dialog and is blocked if the facility has active staff.
  - Show a setup-completeness indicator: minimum setup (address, calendar, at least a default policy set) is required before employees can be activated there.
- **/admin/master/:type — Master data editors.** One editor per list: departments, designations, grades, employment types, shift templates, leave types, salary components, document types, banks, reasons/categories.
  - Columns: code, label, active flag, optional attributes, effective_from.
  - Actions: add value, edit, deactivate. Deactivate needs confirmation and an impact statement. Delete is refused for referenced values (`REFERENCED_CANNOT_DELETE`), so offer deactivate instead.
  - Facility Admin edits own-facility values only.
- **/admin/policies — Policy editor.**
  - Define or override policies by scope (group / facility / grade; Section 4 also mentions employment type) with an effective date.
  - Shows the override hierarchy and a "resolve for" preview: pick an employee/context and see the effective policy (uses `GET /admin/policies/resolve`).
  - Shows version and effective-date badges.
  - The effective-date picker must make clear that a change applies forward, not retroactively.
- **/admin/workflows — Workflow builder.**
  - Visual drag-drop editor: nodes = steps. Each step has an approver role, an optional condition, and escalation.
  - Live validation: no cycles, valid roles, reachable terminal/payout step.
  - Actions: validate, publish. Publishing creates a new version; in-flight instances keep their old definition.
  - Must be operable without a mouse.
  - Report view: "Workflow catalogue" (definitions + versions; filters applies-to, active).
- **/admin/templates — Template editor.**
  - Covers notification templates (per event × channel email/SMS/push/WhatsApp × locale) and document templates (offer, appointment letter, contract, certificate, payslip).
  - Has a merge-field helper, a preview, and localisation (language variants).
  - Activation is blocked if a merge field is unresolved.
- **/admin/roles — Role & permission matrix.**
  - Create/edit roles, including cloning an existing role (S3).
  - Grid: roles × permissions. Set data scope and facility scope. Assign users.
  - Permissions the current admin does not hold cannot be granted (`PERMISSION_EXCEEDS_GRANTOR`). Consider disabling them in the UI; the API is the boundary.
  - Retiring a role in use is blocked; deactivate it to stop new assignments while reassigning.
- **/admin/users — Users.**
  - Manage user accounts (usually linked to a Core HR employee): create, activate/deactivate, reset password, MFA.
  - Assign one or more roles, each with a data scope.
  - Report: "User access report" (users, roles, scope, last login; filters facility, role, status).
- **/admin/settings — Settings / SSO / integrations.**
  - Branding: logo, colours, name; group level and per facility where allowed.
  - System settings: timezone, currency, fiscal year, security policy.
  - Password policy, MFA, session policy, JWT access/refresh config.
  - SSO (SAML/OAuth, e.g. Azure AD).
  - Integration connections and their health status (e.g. degraded).
  - Changing the security policy needs a confirm/impact dialog.
- **/admin/audit — Audit viewer.**
  - Search/filter the audit log by date, actor, entity, action. Paginated or streamed.
  - Export (Excel/PDF/CSV) with hash-chain integrity. You are notified "Audit export completed" in-app.
  - Results are scoped: Facility Admin sees only their own facility.
- **Reports (admin/compliance)** — see Section 11 of this digest.

Mobile-only or public screens: none.

## 4. Forms
The spec lists fields but not field types or required flags beyond the rules below.

- **Facility:**
  - Fields: name, code (unique within group), group_id, address, geo-fence (geo_fence_ref), holiday calendar (calendar_ref), shift templates, policy overrides, department mapping, active.
  - Validation: code unique. Minimum setup is required before staff can be activated.
- **Master value:**
  - Fields: type (`department` / `designation` / `grade` / … per the list types above), code, label, attributes (optional), active, effective_from.
  - Validation: (type + code) must be unique, otherwise `DUPLICATE_CODE`.
- **Policy:**
  - Fields: key, scope (`group` / `facility` / `grade`), scope_ref, value{} (rule-specific object), effective_from.
  - Validation:
    - Scope references must exist.
    - No ambiguous same-scope duplicates.
    - effective_from cannot predate locked data (`EFFECTIVE_DATE_LOCKED`).
  - Policy kinds named: attendance rules, overtime rules, leave policy, salary structure, probation/notice rules, approval route.
- **Workflow definition:**
  - Fields: key (e.g. `reimbursement.approval`), applies_to, steps[] (order, approver_role, condition, action e.g. `payout`), escalation { after_hours, to_role }, active.
  - Validation: acyclic, valid roles, reachable terminal step; otherwise `INVALID_WORKFLOW`.
- **Notification template:**
  - Fields: event, channel (email/SMS/push/WhatsApp), locale, subject, body, merge_fields[], active.
  - Validation: merge fields must resolve before activation.
- **Document template:**
  - Fields: type (offer / appointment / contract / certificate / payslip), body, merge_fields[], active.
- **Role:**
  - Fields: name, permissions[], data_scope, facility_scope, system (flag for shipped roles).
  - Validation: permissions ⊆ grantor's permissions.
- **User role assignment:**
  - Fields: user_id, role_id, scope (data scope), assigned_by (set by the server).
- **Security settings:**
  - Password: length, complexity, expiry, lockout.
  - MFA: optional; OTP via SMS/email/authenticator.
  - Session: timeout, concurrent sessions.
  - JWT access/refresh configuration.
- **SSO:**
  - Protocol SAML/OAuth, IdP (e.g. Azure AD).
  - Secrets go to the secrets manager and are never shown or stored in config.
- **Integration connection:**
  - Fields: type, config (non-secret), secret_ref, status.
  - Types named: attendance devices connector, bank files, SMS/email/WhatsApp gateways, accounting, SSO/IdP.
- **System setting:** key, value, scope.
- **Audit filter form:** date, actor, entity, action.

## 5. Entities & fields
| Collection | Fields |
|---|---|
| groups | name, branding, settings |
| facilities | name, code, group_id, address, geo_fence_ref, calendar_ref, active |
| master_values | type, code, label, attributes, active, effective_from |
| policies | key, scope (group/facility/grade), scope_ref, value{}, effective_from, version |
| workflow_definitions | key, applies_to, steps[] (role, condition, escalation), active, version |
| notification_templates | event, channel, locale, subject, body, merge_fields[], active |
| document_templates | type, body, merge_fields[], active |
| roles | name, permissions[], data_scope, facility_scope, system |
| user_roles | user_id, role_id, scope, assigned_by |
| system_settings | key, value, scope |
| integration_connections | type, config (non-secret), secret_ref, status |
| audit_logs | actor_id, action, entity_type, entity_id, before, after, timestamp, ip, hash_chain |

**Sample workflow definition** (partially preserved in the spec):
```
steps: [ ..., { "order": 3, "approver_role": "finance", "action": "payout" } ],
"escalation": { "after_hours": 48, "to_role": "hr_manager" }
→ 201 { "key": "reimbursement.approval", "version": 1, "active": true }
```
A condition such as "> 10000" on the amount appears in a truncated fragment.

**States and lifecycle:**
- Config entities have an `active` flag (active / deactivated) and a `version` + `effective_from`. Every config write creates a new version.
- Workflow: validated, then published, which creates a version (active).
- Workflow decisions: approved / rejected.
- Integration `status`: the spec names "degraded" (and healthy / failing implied). The full enum is not specified.
- No other formal state machines are given.

## 6. Workflows / scenarios
- **S1 Add facility (Super Admin).**
  1. Create the facility with address, geo-fence, holiday calendar and policy set.
  2. Map its departments.
  3. Result: the facility is ready. If minimum setup is missing, staff activation is blocked until it is complete.
- **S2 Multi-level reimbursement workflow (HR Admin).**
  1. Build 3 steps (manager → finance → payout).
  2. Add an amount condition and escalation.
  3. Publish. A circular or invalid step is blocked at save.
- **S3 Custom role (System Admin).**
  1. Clone "HR Executive".
  2. Remove payroll access and scope the role to one facility.
  3. Granting a permission the creator lacks is blocked.
- **S4 Effective-dated policy change (HR Admin).**
  1. Update the earned-leave accrual rate effective next quarter.
  2. This creates a new version; current balances are unchanged.
  3. An effective date before a locked period is rejected.
- **S5 Add master value (HR Admin).** The new designation is available across modules immediately. A duplicate code is blocked.
- **S6 Notification template (HR/System Admin).**
  1. Edit the "payslip ready" email with branding and merge fields.
  2. Add a local-language variant.
  3. An unresolved merge field is flagged before activation.
- **S7 Deactivate referenced master value.** The old grade is deactivated. Delete is blocked (deactivate only).
- **S8 Export audit log (Compliance/Admin).** Filter by date/entity/actor and export as a tamper-evident file. Scope limits what a Facility Admin sees.
- **S9 Enable SSO (System Admin).** Configure SAML with the IdP. On misconfiguration, fall back to password login and surface an error, never a lockout.
- **S10 Facility override (Facility Admin).** Set a facility holiday calendar and overtime rule. The admin can only override within their scope.
- **S11 Retire role in use (System Admin).** Blocked; reassign users first. The admin can deactivate the role to stop new assignments.
- **S12 Integration failure (System).** The SMS gateway fails. Sends retry, an admin alert is raised, and health shows degraded. Prolonged failure escalates.
- **Shared approval engine (used by every module):**
  1. A module starts an instance (`POST /admin/workflows/{key}/instances`).
  2. The engine advances steps, evaluates conditions, routes to approvers, and handles escalation (SLA) and delegation (absent approver).
  3. Each decision is recorded (`POST /workflow-instances/{id}/decide`).
  4. Step events are emitted back to the module.

## 7. API endpoints
Base path is `/api/v1`. All calls use JWT plus admin permission and scope.

| Method & path | Purpose |
|---|---|
| GET/POST/PATCH `/admin/facilities` | Manage facilities |
| GET/POST/PATCH `/admin/master/{type}` | Manage a master list |
| GET/POST/PATCH `/admin/policies` | Manage policies (versioned) |
| GET `/admin/policies/resolve?key&employee` | Resolve the effective policy for a context ("resolve for" preview) |
| GET/POST/PATCH `/admin/workflows` | Manage workflow definitions |
| POST `/admin/workflows/{key}/instances` | Start a workflow (called by modules) |
| POST `/workflow-instances/{id}/decide` | Record an approval/rejection step |
| GET/POST/PATCH `/admin/templates` | Notification/document templates |
| GET/POST/PATCH `/admin/roles` · `/admin/permissions` | Roles & permission catalogue |
| GET/POST `/admin/users` · PUT `/admin/users/{id}/roles` | Users & role assignment |
| GET/PUT `/admin/settings` · `/admin/sso` · `/admin/integrations` | Settings, SSO, integrations |
| GET `/admin/audit?filters` | Query the audit log (read-only) |
| POST `/notify` (internal) | Raise an event for the notification service (not for the UI) |

**Error codes:**
- `DUPLICATE_CODE`
- `REFERENCED_CANNOT_DELETE`
- `INVALID_WORKFLOW`
- `PERMISSION_EXCEEDS_GRANTOR`
- `EFFECTIVE_DATE_LOCKED`
- `FORBIDDEN`

OpenAPI is auto-generated by FastAPI. No DELETE verbs are listed; removal happens via deactivate (PATCH active).

## 8. Business rules & validations affecting UI
1. **Most-specific policy wins.** Precedence is employee/grade → facility → group default. Show the hierarchy in the policy editor.
2. **Effective dating never rewrites history.** Show version badges and make forward-only clear.
3. **Deactivate, don't delete.** Applies to referenced master values, roles, facilities and templates. Hide or disable delete; offer deactivate with an impact confirmation.
4. **Workflow validity.** A definition must be acyclic, use valid roles and reach a terminal step. Disable Publish until valid.
5. **Custom roles are bounded.** Block permissions the grantor lacks.
6. **Audit is append-only.** No edit/delete UI in the audit viewer.
7. **Every config change is audited.** Changes are recorded with before/after.
8. **Segregation of duties.** Prevented by role design.
9. **Scope enforcement on every admin action.**
10. **Effective date vs locked data.** An effective date cannot predate locked data.
11. **Unique codes.** Master values and facility codes must be unique within their type/group.
12. **Templates resolve.** A missing merge field blocks activation/send.
13. **Secrets stay in the vault.** Never display or echo secrets; show secret_ref or a "set" state only.
14. **Backend-enforced RBAC.** UI hiding is not the boundary.
15. **Role in use cannot be deleted.**

Further UI rules:
- Destructive or sensitive changes need explicit confirmation stating the impact. Examples: deactivate master value, retire role, change security policy.
- Optimistic concurrency: on a version conflict, prompt the second editor to reload. No lost config.
- Facility deactivation is blocked while it has active staff.

## 9. Integrations with other modules
What each module reads from here:

| Module | Reads |
|---|---|
| Core HR | departments/designations/grades, employee-code pattern, document types, roles |
| Payroll | salary components, statutory config, pay policies, approval routes |
| Attendance | facility geo-fences, attendance/overtime rules, work-mode policy |
| Shifts | shift templates, coverage/fatigue rules |
| Leave | leave types & policies, holiday calendar, approval routes |
| Recruitment / Performance | requisition/appraisal workflows, templates |
| All modules | RBAC decisions, approval engine, notification service; all write to audit log |

Two flows run from Core HR into this module:
- Core HR's separation event drives user deactivation: access is revoked at the approved time.
- User accounts are usually linked to a Core HR employee.

## 10. Notifications & events
**Events emitted:**
- `config.updated`
- `policy.changed`
- `workflow.updated`
- `template.updated`
- `role.changed`
- `user.role.assigned`
- `facility.created` / `facility.updated`
- `integration.degraded`

**Admin notifications:**

| Notification | Recipients | Channels |
|---|---|---|
| Config change needing approval | Approver admin | In-app, email |
| Integration/SSO failure | System Admin / IT | In-app, email, SMS (critical) |
| Role/permission change | Security admin | In-app |
| Audit export completed | Requesting admin | In-app |

**Shared notification service** (relevant to the template UI and delivery views):
- Resolves template + channel + locale and renders merge fields.
- Dispatches asynchronously with a dedupe key (one per recipient/event) and safe retries.
- Tracks delivery status; failed deliveries are visible and retried safely.
- Respects opt-out and quiet hours where policy allows.

## 11. Reports / dashboards / widgets
All reports respect admin scope; exports are audited and available as Excel/PDF/CSV. They support interactive filters and drill-down.

| Report | Content | Filters |
|---|---|---|
| Audit log export | who/what/when/before-after, tamper-evident (hash-chain) | date, actor, entity, action |
| Config / policy register | policies with scope, value, effective date | key, scope, facility |
| Facility list | facilities with setup status (geo-fence, calendar, policies) | group, status |
| Role–permission matrix | roles × permissions and data scope | role, module |
| User access report | users, roles, scope, last login | facility, role, status |
| Workflow catalogue | definitions and versions | applies-to, active |
| Master-data lists | active/inactive values | type, facility |
| Integration health | connections and status | type, status |
| Segregation-of-duties review | users/roles with sensitive permission combos | module |

Operational dashboards live in the Reports module.

## 12. Edge cases & error states
| Case | UI handling |
|---|---|
| Deactivate referenced master value | Allowed; delete refused `REFERENCED_CANNOT_DELETE` |
| Overlapping policy scopes | Precedence resolves; ambiguous same-scope duplicates blocked |
| Circular/invalid workflow | `INVALID_WORKFLOW` at save |
| Past effective date vs locked data | `EFFECTIVE_DATE_LOCKED`; otherwise allowed with audit |
| Delete role in use | Blocked; reassign/deactivate first |
| Grant permission admin lacks | `PERMISSION_EXCEEDS_GRANTOR` |
| SSO/IdP misconfiguration | Fall back to password login; clear error; never full lockout |
| Integration failure | Retry; connection marked degraded; IT alerted; dependent sends queued |
| Audit write failure | Action not confirmed complete until audit written; UI should not show success early |
| Concurrent config edits | Version check; second editor reloads |
| Template missing merge field | Blocked at activation/send |
| Facility deactivated with active staff | Blocked |
| Stale config cache | Invalidated by `config.updated` |
| Super Admin misuse | All actions audited; break-glass reviewable |
| Missing permission/scope | `FORBIDDEN` |

## 13. Open questions / Confirm items
- Facility list & hierarchy (sub-units, roll-up).
- Policy scope levels: the exact precedence (group → facility → grade → employee) and which policies are overridable where.
- Which workflows are configurable vs fixed.
- Role catalogue & segregation rules; who may create custom roles.
- SSO usage, IdP (e.g. Azure AD), protocol (SAML/OAuth).
- MFA policy: required or not, and method(s).
- Notification channels & gateway providers.
- Branding & localisation: languages, and whether branding varies per facility.
- Document/letter template set and merge fields.
- Audit retention and export/archival rules.
- Config-change approval (maker-checker) for sensitive changes.
- Secrets store to integrate with.

## 14. Inconsistencies noticed
- **Leftover attendance-device mention (biometrics removed):** Section 9 lists "biometric-free attendance devices via Module 4's connector" under integration connections. It is worded as biometric-free, but it is a leftover device reference worth confirming or removing from the integration types.
- **Module numbering:** this spec calls the attendance connector "Module 4's", but Module 9 refers to "Attendance (Module 3)". Leave is called Module 6 here.
- **Data scope values:** the spec lists `all / facility / department / self`, with no `team`. The project-wide scope set includes `team`.
- **Policy scope values disagree:**
  - Section 4: group default, facility, grade or employment type.
  - Data model: group/facility/grade.
  - Rule 1: employee/grade → facility → group.
- **Workflow terminal step:** validation wording says "reachable payout" / "terminal/payout step", which is reimbursement-specific, while the general rule says "terminal step".
- **Garbled source content:**
  - The sample workflow JSON is truncated (`<<<`, `]]>` artefacts; missing opening steps).
  - The "Sample — resolve a policy" and "policy document (shape)" bodies are missing.
  - The policy scope hierarchy list in Section 6 is cut off ("<<<").
- **Roles:** the roles in the matrix (System Admin, HR Admin, Facility Admin) are not in the shipped standard role list (HR Manager, Payroll Officer…). S8 uses a "Compliance" actor that is not in the matrix.
- **Maker-checker:** a "Config change needing approval" notification exists while maker-checker is still an open question.
- **Facility Admin and master data:** the matrix gives Facility Admin "Own facility values" for master data, but role-based rendering says Facility Admin sees only own-facility setup.
