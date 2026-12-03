# Module 12 — Document & Compliance Management — Frontend Digest

Source: `specs/12-document-compliance.txt` (all 656 lines read). Route names are suggested labels; the spec names screens, not URLs.

## 1. Purpose
The HR document repository and compliance backbone: versioned, access-controlled document storage; clinical credential/licence capture, verification and expiry tracking; e-signature and acknowledgement workflows; statutory compliance registers and audit packs; and the **fitness-to-work gate** that blocks scheduling/assignment when a blocking required credential lapses. It is the system of record for credentials, compliance status and HR documents. API base: `/api/v1/compliance`.

## 2. Roles & permissions
| Role | Can do |
|---|---|
| Employee | View own documents and credentials, see own expiry status, upload/renew own credentials, acknowledge and e-sign documents sent to them (scope: self) |
| Manager | View team members' credential status and compliance flags (**not sensitive document contents**), see fitness-to-work blocks affecting their roster |
| HR Officer / HR Admin | Manage employee documents, issue documents for signature, run acknowledgement campaigns, view compliance status across assigned facilities |
| Credentialing Officer | Verify credentials/licences (incl. primary-source), approve/reject, manage issuing authorities and role requirements |
| Compliance Officer | Own the compliance requirements catalog, monitor registers, manage audit packs, manage retention policies and legal holds |
| Facility Admin | All document/compliance operations within their facility |
| Auditor (read-only) | Read compliance registers, documents and audit trail for assigned scope; no edits |
| Super Admin / HR Head | Full access across facilities; configure document types, blocking rules, templates |

Mechanics:
- Scope: facility/department/reporting-line; employees = self. Roles/scope from Company Administration.
- **Sensitive documents** (health, disciplinary, identity) require an explicit grant beyond the role; access itself audited.
- **Separation of duties**: submitter cannot verify; verification restricted to credentialing roles; countersignatory must differ from signer.
- Only credentialing/compliance roles change verified status; employees submit/renew but cannot self-verify.
- Fitness-to-work override/clear: restricted, audited, recorded reason.
- No permission code strings are named in this spec.

## 3. Screens / pages
**Web (React) — officers/HR full management surface**
- **/compliance/documents** — Document library (HR, Facility Admin, Super Admin, Auditor read-only; scoped). Searchable/filterable list by person, type, facility, expiry window, status; full-text + metadata search. Actions: upload (drag-drop, multi-file), generate from template, bulk upload/import, bulk issue, bulk export.
- **/compliance/documents/:id** — Document detail: metadata, version history, access, audit trail; download (pre-signed); add new version; signed/acknowledged versions shown as sealed/immutable. Sensitive types show a clear access gate and record access.
- **/compliance/employees/:id/credentials** — Credential wallet (per employee): all credentials with status colour + icon + label (valid / expiring / expired / restricted), expiry dates, evidence, verification state; soonest-expiring first, countdowns, "renew" next action.
- **/compliance/verification-queue** — Credentialing officers: pending credentials to review; verify/reject with notes; primary-source actions; discrepancy flags.
- **/compliance/dashboard** & **/compliance/registers** — compliant / non-compliant / expiring by facility, role, requirement; drill to people and missing items and evidence; last-evaluated marker; fitness-to-work blocks list.
- **/compliance/fitness-blocks** — active (and historical) blocks; override action (restricted, reason required).
- **/compliance/signatures** — E-sign & acknowledgement management: issue documents, configure signers/countersigners (order, sequential/parallel), deadline, track status; **/compliance/campaigns** — run and monitor acknowledgement campaigns (completion, outstanding, chase).
- **/compliance/audit-packs** — Audit pack builder: select facility scope and as-of date, compile (async), export.
- **/compliance/requirements** — requirements catalog CRUD (Compliance Officer); issuing authorities & role requirements (Credentialing Officer); retention policies & legal holds (Compliance Officer); document types/blocking rules/templates config (Super Admin) — implied by roles/APIs.
- **Operational views / work queues**: items to verify, credentials expiring in next window, outstanding acknowledgements, newly raised blocks.
- Employee web (via ESS): my documents, my credentials, pending signatures/acks (`GET /signature-requests?assignee=me`).

**Mobile (React Native via ESS) — employee**
- **My documents** — view/download personal documents.
- **My credentials** — status and expiry at a glance, alerts; upload/renew via camera (client-side compression).
- **Sign & acknowledge** — evidence-grade e-signature and policy acknowledgement; download completed PDF.

UX: status unmistakable — consistent colour + icon + text label (never colour alone) for valid/expiring/expired/blocked in light/dark; expiry front-and-centre; honest signing (signer sees exact version and meaning of signature); optimistic status with server confirmation; virtualised lists; keyboard nav, screen-reader labels, scalable fonts.

## 4. Forms
- **Document upload / create**: file(s) (drag-drop multi; mobile camera), document type (sets required metadata, access level, retention, signing), owner employee, facility/department, title, issue/expiry dates, reference numbers, tags, linked entity (employee, credential, contract, policy campaign). Metadata validated against type's `metadata_schema` (422 on invalid). Type/size limits enforced; oversize → 413 / multipart. Optional OCR suggests type/metadata (e.g. licence number, expiry) for the uploader to confirm.
- **New version**: file upload to pre-signed URL.
- **Generate from template**: template + merge fields (employee name, role, dates, terms).
- **Credential capture/update**: cred_type, number, issuing authority (`authority_id`), issue_date, expiry_date, scope/role mapping, evidence document. (Employee or officer.)
- **Verify credential**: `{method, result, notes}` (+ primary-source action/source_ref). Result: verify/approve or reject.
- **Renew credential**: new evidence, new dates → re-verification.
- **Fitness-block override**: reason (required).
- **Signature request (issue)**: `{document, version, signers[] (order, role), deadline}`; countersigner distinct from signer; sequential or parallel.
- **Sign**: review exact version, authenticate, sign. **Acknowledge**: "I have read and understood".
- **Acknowledgement campaign**: document (version), target population, due_date.
- **Compliance requirement**: name, applies_to (role / dept / facility / employment type), requirement (credential_type / document_type / training), blocking (bool), grace_days, validity_rule, version, effective_from.
- **Retention policy**: name, retain_years, purge_rule, legal_hold (bool).
- **Issuing authority**: name, type, jurisdiction, verification_method, contact.
- **Audit pack**: facility, as-of date, scope (selected registers, credential evidence, acknowledgements, documents).

## 5. Entities & fields
- `document_types`: `_id, name, metadata_schema, access_level, signing (none/ack/sign), retention_policy_id`
- `documents`: `_id, owner_employee_id, type_id, facility_id, title, current_version_id, status, tags, linked_entity`
- `document_versions`: `_id, document_id, version_no, storage_ref, hash, uploaded_by, uploaded_at, signed (bool), virus_scan`
- `issuing_authorities`: `_id, name, type, jurisdiction, verification_method, contact`
- `credentials`: `_id, employee_id, cred_type, number, authority_id, issue_date, expiry_date, status, evidence_version_id, verified_by?, verified_at?, primary_source (bool)`
- `verifications`: `_id, credential_id, method, result, verifier, at, notes, source_ref`
- `compliance_requirements`: `_id, name, applies_to, requirement, blocking (bool), grace_days, validity_rule, version, effective_from`
- `compliance_status`: `_id, employee_id, requirement_id, state, due_date, evaluated_at`
- `fitness_blocks`: `_id, employee_id, requirement_id, reason, raised_at, cleared_at?, override_by?, scope (roles/duties)`
- `signature_requests`: `_id, document_id, version_id, signers[] (order, role, status), state, deadline, created_by`
- `signatures`: `_id, request_id, signer, method, signed_at, ip_device, doc_hash, event_trail`
- `acknowledgements`: `_id, campaign_id, document_version_id, employee_id, acknowledged_at, version_acked`
- `ack_campaigns`: `_id, document_id, target (population), status, created_by, due_date`
- `retention_policies`: `_id, name, retain_years, purge_rule, legal_hold (bool)`
- `document_audit`: `_id, actor, action, target_id, at, scope`

**Enums / state machines**
- `document_types.signing`: `none` | `ack` | `sign`.
- `credentials.status`: `captured` | `active` | `expiring` | `expired` | `restricted` | `rejected`. Lifecycle: captured → verified/active (or rejected) → expiring soon → renewed → active, or → expired → (if required for role) restricted, raising the fitness-to-work block. Engine: active → expiring soon → expired. UI wallet labels: valid / expiring / expired / restricted.
- `compliance_status.state`: `compliant` | `non_compliant` | `expiring` | `in_grace` ("expired-in-grace": flagged, alerting, not yet blocking until grace ends).
- Signature workflow `state`: Draft → Sent → (Viewed) → Signed/Acknowledged → Completed, or Declined / Expired; each transition recorded.
- Fitness block: active (cleared_at null) → cleared (auto on renewal + re-verification, or manual override with reason).
- `documents.status`, `ack_campaigns.status`, `signers[].status`, `virus_scan` values not enumerated (virus scan: clean vs quarantined implied).

## 6. Workflows / scenarios
1. **Onboarding pack verified**: new nurse's pack (registration, BLS, ID) from Recruitment → credentialing officer reviews each, primary-source verifies registration → verified → role requirement (ICU nurse) satisfied → compliant & schedulable.
2. **Licence renewed in time**: 60 days out → expiring soon → alerts to nurse, manager, credentialing officer at 60/30/7 days → nurse uploads renewal → officer re-verifies → validity rolls forward, status active, no block.
3. **Licence lapses**: alerts ignored → expired → blocking requirement → fitness-to-work block raised → Shifts refuses clinical assignments, future assignments flagged for reallocation → renewal + verification → block clears automatically.
4. **Policy acknowledgement campaign**: HR publishes infection-control policy → campaign to all clinical staff → staff acknowledge on web/mobile → register shows completion; reminders chase outstanding; compliance officer sees who acknowledged which version.
5. **Accreditation pack**: compliance officer compiles facility pack as-of date (credential evidence, register, mandatory-document status, acknowledgements) → snapshot-based, reproducible, export audited; auditor reviews read-only.
6. **Mobile e-sign**: HR issues contract amendment from template → employee signs then HR countersigns → evidence sealed (identity, time, device, hash) → both receive completed PDF; immutable thereafter.
7. **Training certification expiry**: BLS completed in Performance tracked here → alert to re-certify → lapse + required → gate applies.
- **Upload flow**: POST create shell → pre-signed URL → upload → server records hash + queues virus scan (+ optional OCR) → version available only after clean scan. Interrupted upload → not registered.
- **Escalation**: unactioned items escalate up the chain (manager, then compliance officer) and in frequency.

## 7. API endpoints (`/api/v1/compliance`)
Documents
- GET `/documents?owner=&type=&facility=&q=` — list within scope.
- POST `/documents` — create shell + pre-signed upload URL for first version.
- POST `/documents/{id}/versions` — add version (pre-signed upload); hash + virus scan queued.
- GET `/documents/{id}`, GET `/documents/{id}/versions` — metadata, version history.
- GET `/documents/{id}/versions/{vid}/download` — pre-signed download URL (access + audit checked).
Credentials & verification
- GET `/credentials?employee=&type=&status=&expiring_before=` — query incl. expiry windows.
- POST `/credentials`, PUT `/credentials/{id}` — capture/update (employee or officer).
- POST `/credentials/{id}/verify` — `{method, result, notes}` (credentialing role).
- POST `/credentials/{id}/renew` — new evidence, dates → re-verification.
- GET `/authorities`, GET `/requirements` — issuing authorities, role requirements.
Compliance & fitness-to-work
- GET `/compliance/status?facility=&role=&state=` — register data (scoped).
- GET `/compliance/requirements` / CRUD (compliance role).
- GET `/fitness-blocks?employee=` — active blocks; POST `/fitness-blocks/{id}/override` — restricted, reasoned, audited.
- GET `/compliance/audit-pack` — compile/export point-in-time pack (async job).
E-signature & acknowledgement
- POST `/signature-requests` — issue `{document, version, signers[], deadline}`.
- GET `/signature-requests?assignee=me` — my pending signatures/acks.
- POST `/signature-requests/{id}/sign`, POST `/signature-requests/{id}/acknowledge` — complete with evidence.
- POST `/ack-campaigns`, GET `/ack-campaigns/{id}/status` — run/track campaigns.
- POST `/signatures/callback` — external e-sign provider webhook (if used; not a UI call).
Conventions: pre-signed URLs short-lived, single-file, entitlement re-checked; async jobs for audit packs, bulk imports, heavy scans (poll or events); errors **403** scope/sensitive-doc denial, **404** out-of-scope ids, **409** verify/sign on wrong state, **422** invalid metadata, **413** oversize upload; every view/download/upload/verify/sign/ack/override audited.

## 8. Business rules & validations affecting the UI
- Compliant for a role only when every required credential is present, verified and valid.
- Disable "Verify" for the user who submitted the credential (self-verify blocked); verification actions only for credentialing roles.
- Countersigner picker must exclude the signer.
- Primary-source-flagged credentials not shown as "verified" until authority confirms.
- Signed/acknowledged versions immutable: no edit/delete; show sealed state; changes require new version + new signatures.
- Acknowledgements version-specific; a new version re-opens the requirement.
- A credential past expiry is never shown as valid; statuses are derived by engine, not hand-set (no manual status edit control).
- Sensitive documents: show access gate; managers see status/flags, not contents.
- Override of fitness block requires reason; restricted role.
- Grace applies only where configured; never to strictly-blocking items.
- Retention: no purge while legal hold; signed versions can't be deleted under retention/hold.
- Uploads: type/size validation; file unavailable until virus scan clean; quarantined files not available.
- Expiry evaluated in facility timezone; valid "through" a date = to end-of-day.
- Signing requires connectivity; offline → queued draft, completed on reconnect.
- Signing a superseded version refused → move signer to current version or reissue.
- Health-adjacent/identity data masked in registers/reports for non-permitted roles.

## 9. Integrations with other modules
| Module | Direction | What flows |
|---|---|---|
| Core HR | in / out | Employee master + lifecycle events in; employee documents stored and surfaced back |
| Recruitment & Onboarding | in | Verified onboarding credential pack on activation (carries verification provenance) |
| Performance | in | Training/certification completions and expiry |
| Company Administration | in | RBAC, policy, workflow, shared audit service, notification templates |
| Flexible Shift & Roster | out | Fitness-to-work gate — blocks scheduling; future assignments flagged for reallocation |
| Attendance | out | Duty eligibility — blocked staff cannot be assigned duties needing the credential |
| Reporting (M11) | out | Certified compliance status, credential expiry, acknowledgement data (must reconcile) |
| ESS / Mobile (M10) | out | View documents, credential expiry, sign/acknowledge, upload/renew |

## 10. Notifications & events
Emitted: `credential.expiring` (lead-time e.g. 90/60/30/7 days → employee, manager, credentialing officer); `credential.expired`; `verification.required` / `verification.completed`; `document.issued`; `signature.requested` / `signature.completed` / `signature.declined`; `acknowledgement.due` / `acknowledgement.completed`; `compliance.breach`; `fitness_block.raised` / `fitness_block.cleared` (system contract to Shifts/Attendance, independent of user prefs); `auditpack.ready`.
Consumed: employee lifecycle (joiner/leaver/role-change), training completion, onboarding activation, policy/requirement changes.
Signature reminders sent until completion or deadline. Expiry/breach alerts escalate (manager, then compliance officer). Alerts surface on dashboards; channels in-app, push, email.

## 11. Reports / dashboards / widgets (registers)
| Register / output | Content | Key columns / filters |
|---|---|---|
| Credential expiry register | Credentials by bucket valid / expiring / expired / restricted | Facility, department, role, credential type, expiry window |
| Mandatory-document compliance | Who holds / is missing each required document | Facility, role, document type, state |
| Training & certification compliance | Completion and expiry of mandatory trainings/certs | Role, training, expiry window |
| Acknowledgement status | Completion per campaign | Campaign, population, acknowledged/outstanding |
| Fitness-to-work blocks | Active and historical, reason, raised/cleared | Facility, employee, requirement, state |
| Role-requirement coverage | Who is fully compliant | Facility, role, requirement, % compliant |
| Accreditation / audit pack | Point-in-time evidence set | Facility, as-of date, scope |
Behaviour: scoped and live with last-evaluated marker; drill from count → people → missing/expiring items → evidence; packs snapshot-based; figures reconcile with Module 11. Operational work queues listed in §3.

## 12. Edge cases & error states
- Verification pending but must work: policy — provisional window (if allowed, non-blocking) or no assignment; state explicit.
- Retro-dated renewal: clears block; lapse remains in history.
- Conflicting authority data: authority value wins; discrepancy flagged for officer.
- Duplicate credential: de-duplicated on number + authority; latest verified authoritative.
- Expiry timezone / grace vs strict / idempotent scans (no double alerts/blocks).
- Interrupted upload → discarded; virus hit → quarantined, uploader + security alerted; large file → multipart/pre-signed.
- Sign superseded version → refused.
- Block/unblock race → deterministic by current block state.
- Future assignments on new block → flagged, not cancelled.
- Offline mobile sign → queued draft.
- Legal hold vs purge → retained, logged; erasure request on exempt record → retained with documented reason.
- HTTP: 403 (incl. sensitive doc without grant — attempt audited), 404, 409 wrong state, 422, 413.

## 13. Open questions / TBDs
- Which credentials require primary-source verification; available sources/integrations (registry APIs, manual attestation).
- E-signature built-in vs integrated provider; legal standard required.
- Blocking set: which requirements block vs advisory; grace periods per credential type.
- Statutory retention per document/credential type; erasure-exemption list.
- Default alert lead-times and escalation paths.
- Regulator/accreditation pack formats.
- Provisional-work policy while verification pending.
- Initial document type catalog, sensitivity tiers, extra-grant rules.
- Localisation of documents, templates, notices.

## 14. Inconsistencies noticed
- Biometrics: only "No biometric data is collected/processed" — consistent.
- Status vocabulary drift: data model `captured/active/expiring/expired/restricted/rejected`; UI wallet/register uses "valid" (= active?) and UX principles say "blocked" instead of "restricted"; no explicit "pending verification" status although a verification queue exists (presumably `captured`).
- §6 says "The diagram shows the states and transitions" — the diagram is not in the export.
- Two requirement endpoints: GET `/requirements` (role requirements) and GET `/compliance/requirements` (catalog) — confirm whether they are the same resource.
- GET `/compliance/audit-pack` is used to "compile/export" an async job — a GET for a compile action; confirm method/params.
- Module 10 attributes credential/training expiry to Core HR/Performance; this module says it is the authority — ESS screens should call this module.
- `[[hospital-hrms-project]]` wiki-link artefacts in text; header date blank.
