# Module 12 — Document & Compliance Management — Backend Digest

Source: `12-document-compliance.txt` (all 22 sections read).

This module is the **system of record** for:
- HR documents
- credentials and licences
- compliance status

It is also the **authority for the fitness-to-work gate**. Shifts (M5) and Attendance (M3) enforce that gate.

## 1. Purpose and boundaries

**Owns:**
1. **Document repository.** Typed metadata, immutable versions, access tiers, search, templates, bulk operations, retention.
2. **Credential and licence management.** Capture, verification (including primary-source), expiry, and mapping to role requirements.
3. **E-signature and acknowledgement workflows.** Includes tamper-evident evidence.
4. **Statutory and regulatory compliance.** Requirements catalog, compliance registers, acknowledgement campaigns, audit packs.
5. **Expiry, renewal and alerts engine.** Includes the **fitness-to-work gate**.
6. **Retention and legal hold.**

**Does NOT own:**
- Payroll statutory calculation (Payroll).
- Pre-hire and candidate documents in the ATS (Recruitment). The verified onboarding credential pack is handed over to this module on activation.
- Training delivery and the LMS (Performance). This module only tracks certification validity and expiry, which Performance reports.
- Submission to external regulator portals (manual or integration step).
- Enterprise-wide DMS.
- **Actual rostering and duty decisions.** M5 and M3 consume the gate.
- Notification text and routing (M7).
- RBAC and audit service (M7).

**Storage rule:** files live in encrypted, S3-compatible object storage. The database holds metadata and a storage reference only, never the bytes.

## 2. Roles and permission keys

**No permission key strings are defined in the spec; they need to be defined (Confirm).** Roles and scope come from Company Admin.

| Role | Can do |
|---|---|
| Employee | View own documents and credentials; see own expiry status; upload and renew own credentials; acknowledge and e-sign documents sent to them |
| Manager | View team credential status and compliance flags (**not sensitive document contents**); see fitness blocks affecting their roster |
| HR Officer / HR Admin | Manage employee documents; issue documents for signature; run ack campaigns; view compliance across assigned facilities |
| Credentialing Officer | Verify credentials (including primary-source); approve or reject; manage issuing authorities and role requirements |
| Compliance Officer | Own the requirements catalog; monitor registers; manage audit packs; manage retention policies and legal holds |
| Facility Admin | All document and compliance operations within their facility |
| Auditor (read-only) | Read registers, documents and the audit trail in assigned scope; no edits |
| Super Admin / HR Head | Full access across facilities; configure document types, blocking rules and templates |

**Scope:** facility, department or reporting line. Employees are limited to self.

**Sensitive documents** (health, disciplinary, identity) need an **explicit extra grant** on top of the role. Each access is audited, and a denied attempt is audited too.

**Separation of duties:**
- The person who submitted a credential cannot verify it.
- Only credentialing or compliance roles can change verified status.
- A countersignatory must be distinct from the signer.

**Fitness-block override** is a restricted, reasoned and audited action, allowed only where policy allows it.

## 3. Data model (MongoDB, owned)

| Collection | Fields |
|---|---|
| `document_types` | `_id`, `name`, `metadata_schema`, `access_level`, `signing` (`none`/`ack`/`sign`), `retention_policy_id` |
| `documents` | `_id`, `owner_employee_id`, `type_id`, `facility_id`, `title`, `current_version_id`, `status`, `tags`, `linked_entity` |
| `document_versions` | `_id`, `document_id`, `version_no`, `storage_ref`, `hash`, `uploaded_by`, `uploaded_at`, `signed` (bool), `virus_scan` |
| `issuing_authorities` | `_id`, `name`, `type`, `jurisdiction`, `verification_method`, `contact` |
| `credentials` | `_id`, `employee_id`, `cred_type`, `number`, `authority_id`, `issue_date`, `expiry_date`, `status`, `evidence_version_id`, `verified_by?`, `verified_at?`, `primary_source` (bool) |
| `verifications` | `_id`, `credential_id`, `method`, `result`, `verifier`, `at`, `notes`, `source_ref` |
| `compliance_requirements` | `_id`, `name`, `applies_to` (role/dept/facility/type), `requirement` (credential_type/document_type/training), `blocking` (bool), `grace_days`, `validity_rule`, `version`, `effective_from` |
| `compliance_status` | `_id`, `employee_id`, `requirement_id`, `state`, `due_date`, `evaluated_at` |
| `fitness_blocks` | `_id`, `employee_id`, `requirement_id`, `reason`, `raised_at`, `cleared_at?`, `override_by?`, `scope` (roles/duties) |
| `signature_requests` | `_id`, `document_id`, `version_id`, `signers[]` (order, role, status), `state`, `deadline`, `created_by` |
| `signatures` | `_id`, `request_id`, `signer`, `method`, `signed_at`, `ip_device`, `doc_hash`, `event_trail` |
| `acknowledgements` | `_id`, `campaign_id`, `document_version_id`, `employee_id`, `acknowledged_at`, `version_acked` |
| `ack_campaigns` | `_id`, `document_id`, `target` (population), `status`, `created_by`, `due_date` |
| `retention_policies` | `_id`, `name`, `retain_years`, `purge_rule`, `legal_hold` (bool) |
| `document_audit` | `_id`, `actor`, `action`, `target_id`, `at`, `scope` |

### Exact enums

- `credentials.status`: **captured, active, expiring, expired, restricted, rejected**
- `compliance_status.state`: **compliant, non_compliant, expiring, in_grace**
- `document_types.signing`: **none, ack, sign**
- `compliance_requirements.requirement` kind: **credential_type, document_type, training**

Implied enums that are not given as exact values:
- `signature_requests.state`, from the workflow: draft, sent, viewed, signed/acknowledged, completed, declined, expired
- `signers[].status`
- `ack_campaigns.status`
- `documents.status`
- `virus_scan`: pending, clean, infected/quarantined
- `verifications.result`: verified or rejected; `method` includes primary-source

### Indexes

- `credentials`: (`employee_id`, `cred_type`); `expiry_date` (for expiry scans); `status`
- `compliance_status`: (`employee_id`, `requirement_id`) (should be unique per person-requirement; the spec does not say); `state`
- `fitness_blocks`: `employee_id` + `cleared_at` (active blocks are those with `cleared_at` null)
- `document_versions`: `document_id`
- `signature_requests`: `state` + `deadline`
- `acknowledgements`: (`campaign_id`, `employee_id`)
- `documents`: text index on `title`/`tags`, queried within scope
- **Dedupe rule:** credentials are unique on `number` + `authority_id` (an edge-case rule). The latest verified record is authoritative. Consider a supporting index.

### Integrity and embedding

- Signed `document_versions` are write-once and hash-bound.
- Credentials keep a **full status history.** No history collection is listed, so add one or rely on audit; Confirm.
- Renewal history is preserved, and the prior period remains on record.
- No money is stored.
- Audit is append-only via the shared hash-chained service, plus `document_audit`.
- `signers[]` is embedded in `signature_requests`. Everything else is referenced by ID.

### Not in the data model but needed

- **Legal hold per document.** The spec puts `legal_hold` on `retention_policies`, but holds are logically per document or case.
- **Credential–requirement scope/role mapping.** The spec says "scope/role mapping" exists on a credential, but the field is not listed.
- Alert lead-time configuration per requirement or credential type.
- Escalation state.
- Audit-pack job and snapshot records.
- Templates (with merge fields).
- Sensitive-document grants.
- Provisional-work flags.

## 4. State machines / lifecycles

### Credential (`credentials.status`)

The spec references a diagram that is missing from the text. The lifecycle below is derived from the prose.

Transitions:
- `captured` → `active`. Trigger: a credentialing officer verifies it via `POST /credentials/{id}/verify` with result verified. If primary-source verification is required, the credential is not "verified" until the authority confirms.
- `captured` → `rejected`. Trigger: an officer rejects it.
- `active` → `expiring`. Trigger: the scan, once the alert window is reached (lead time is configurable, for example 90 days).
- `expiring` → `active`. Trigger: renewal (`POST /credentials/{id}/renew`) plus re-verification, which rolls the validity forward.
- `expiring` → `expired`. Trigger: the scan, at expiry. Expiry is end-of-day in the facility timezone.
- `expired` → `restricted`. Applies if the credential is required for the role and blocking. This raises a fitness block.
- `expired` or `restricted` → `active`. Trigger: renewal plus re-verification. The block clears automatically.

Edge rules:
- A retro-dated renewal that covers the gap clears the block, records the retro period, and keeps the lapse in history.
- **Grace:** an expired-but-in-grace item gives a `compliance_status` of `in_grace`. It alerts but does not block until `grace_days` elapse. Grace never applies to strictly-blocking items, which block at the instant of expiry.
  - Note: `credentials.status` has no in-grace value. Confirm how `expired` + grace maps to `restricted`.
- Never hand-set a status to mask a lapse. A credential past its expiry date is never shown as valid.

### Compliance status (per person × requirement)

States: `compliant`, `non_compliant`, `expiring`, `in_grace`.

- The engine evaluates on a schedule **and** on events.
- A person is compliant for a role only if **all** required credentials are present, verified and valid.
- `non_compliant` on a blocking requirement means the block is raised and `compliance.breach` is emitted.

### Fitness block

- **Raised** (`raised_at`, `reason`, `scope` of roles/duties) when a blocking required credential or requirement expires or is missing, and any grace has ended. Emits `fitness_block.raised`.
- **Cleared** (`cleared_at`) automatically on renewal plus re-verification, or by a manual override (`override_by` plus a reason; restricted). Emits `fitness_block.cleared`.
- Raising and clearing are **idempotent**: a repeated scan never double-raises.
- The block is the single source of truth. M5 and M3 check it at assignment time.
- Existing future assignments are **flagged for reallocation**, not cancelled.

### Signature request

- Draft → Sent → (Viewed) → Signed/Acknowledged → Completed. Alternatively → Declined or Expired (deadline passed).
- Every transition is recorded.
- Routing can be sequential or parallel. A countersign is done by a distinct authorised role.
- Reminders are sent until completion or deadline.
- Signing a superseded version is refused; the request moves to the current version or is reissued.

### Document version

- Uploaded via a pre-signed URL → hash recorded and virus scan queued. Possible outcomes:
  - clean: available
  - infected: quarantined and alerted, never available
- A version is not registered until the upload completes and scans clean. Partial uploads are discarded.
- Once signed or acknowledged, a version is sealed. It can be superseded but not altered or deleted while under retention or hold.

### Retention

- Purge happens only when retention has elapsed **and** there is no legal hold.
- If a hold applies, purge is skipped and the reason is logged.
- Erasure requests on statutory or clinical records are refused with a documented reason.

### Ack campaign

- Issued to a population → acknowledgements recorded (per version) → reminders chase outstanding people.
- A new version **re-opens** the requirement.

## 5. API endpoints (base `/api/v1/compliance`)

All endpoints are scope- and permission-checked and audited. File bytes move only via short-lived, single-file pre-signed URLs.

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET | `/documents?owner=&type=&facility=&q=` | List documents within scope | scoped |
| POST | `/documents` | Create a document shell and get a pre-signed upload URL for v1 | HR, officer, or employee (own) |
| POST | `/documents/{id}/versions` | Add a version; server records the hash and queues a virus scan | scoped |
| GET | `/documents/{id}` | Metadata | scoped; sensitive grant needed |
| GET | `/documents/{id}/versions` | Version history | scoped; sensitive grant needed |
| GET | `/documents/{id}/versions/{vid}/download` | Pre-signed download URL | access re-checked; audited |
| GET | `/credentials?employee=&type=&status=&expiring_before=` | Query, including expiry windows | scoped |
| POST | `/credentials` | Capture a credential | employee (own) or officer |
| PUT | `/credentials/{id}` | Update a credential | employee (own) or officer |
| POST | `/credentials/{id}/verify` | Body `{method, result, notes}` | credentialing role only; not the submitter |
| POST | `/credentials/{id}/renew` | New evidence and dates; triggers re-verification | employee or officer |
| GET | `/authorities` | Issuing authorities | scoped (credentialing officer manages them) |
| GET | `/requirements` | Role requirements | scoped |
| GET | `/compliance/status?facility=&role=&state=` | Register data | scoped |
| GET | `/compliance/requirements` | List the requirements catalog | scoped |
| CRUD | `/compliance/requirements` | Manage the catalog | compliance role |
| GET | `/fitness-blocks?employee=` | Active blocks | scoped (managers see their roster) |
| POST | `/fitness-blocks/{id}/override` | Restricted override; requires a reason; audited | restricted |
| GET | `/compliance/audit-pack` | Compile and export a point-in-time pack (async job) | compliance officer |
| POST | `/signature-requests` | Body `{document, version, signers[], deadline}` | HR |
| GET | `/signature-requests?assignee=me` | My pending signatures and acks | self |
| POST | `/signature-requests/{id}/sign` | Sign, capturing evidence | assigned signer |
| POST | `/signature-requests/{id}/acknowledge` | Acknowledge, capturing evidence | assigned signer |
| POST | `/ack-campaigns` | Run an acknowledgement drive | HR |
| GET | `/ack-campaigns/{id}/status` | Track a campaign | HR |
| POST | `/signatures/callback` | External e-sign provider webhook (if a provider is used) | provider-authenticated |

**Error codes:**

| Code | Meaning |
|---|---|
| 403 | Scope or sensitive-document denial |
| 404 | Out-of-scope ID |
| **409** | Verify or sign on the wrong state |
| 422 | Invalid metadata |
| 413 | Oversize upload (use multipart / pre-signed upload) |

**Async jobs:** audit packs, bulk imports and heavy scans. Clients poll or receive an event.

**Gaps:**
- There is no internal "is employee X blocked for role/duty Y" check endpoint for M5 and M3. `GET /fitness-blocks?employee=` is the closest. Recommend a fast internal endpoint plus an event-maintained local projection.
- No endpoints are listed for:
  - document types, templates, retention policies and legal holds
  - credential-request reject/decline
  - signature decline
  - bulk import and bulk issue
  - audit-pack status and download
- `GET /compliance/audit-pack` for an async compile should probably be POST to create the job plus GET for status. Confirm.

## 6. Business rules and validations

1. **Required credentials gate work.** A person is compliant for a role only when every required credential is present, verified and valid. A lapsed blocking required credential raises a fitness block.
2. **The gate is honoured downstream.** M5 and M3 refuse to assign a blocked person to duties that need that credential. The block clears only on renewal plus re-verification, or by a restricted, reasoned override.
3. **Separation of duties.** The submitter cannot verify. Verification is limited to credentialing roles. The countersigner must differ from the signer.
4. **Primary-source verification where flagged.** Such a credential is not "verified" until the issuing authority confirms it. If the authority's data conflicts with the submitted data, the **authority value wins** and the discrepancy is flagged for the officer.
5. **Signed versions are immutable** and hash-bound. Any change requires a new version and new signatures.
6. **Acknowledgements are version-specific.** A new version re-opens the requirement.
7. **Evidence is mandatory.** Each signature records identity, authentication method, timestamp, IP/device, document hash and the event trail. No evidence means no valid signature.
8. **Status is derived, continuous and honest.** It comes from the engine (scheduled and event-driven) and is never hand-set.
9. **Sensitive documents need an explicit grant.** Every access is audited.
10. **Retention:** purge only when retention has elapsed and there is no hold. A hold always wins.
11. **Grace is explicit and bounded** (`grace_days`). It never applies to strictly-blocking items. After grace, the block applies.
12. **Verification and override are restricted.** Both require a reason and are audited.
13. **One certified compliance state.** Reporting (M11) must reconcile to it.
14. **Handover integrity.** The Recruitment pack carries its verification provenance and is not silently re-trusted without a record.
15. **Everything is audited.** This covers views, downloads, uploads, verifications, signatures, acks, block raise/clear/override and purges.

**Other rules:**
- **Uploads:** virus-scanned and validated for type and size. Limits are TBD. Optional OCR suggests type and metadata, such as licence number and expiry, and the uploader confirms them.
- **Dedupe:** duplicates are detected on `number` + authority. The latest verified record wins.
- **Expiry time:** expiry is evaluated in the facility timezone. A credential is valid through the end of its expiry date.
- **Default alert lead times:** 90, 60 and 30 days before expiry, then 7 days. These are configurable per requirement or credential type.
- **Alert recipients:** the employee, their manager and the credentialing/compliance officer.
- **Escalation:** unactioned alerts escalate up the chain (manager, then compliance officer) and increase in frequency.
- **Verification pending but the person must work:** policy decides between a provisional window (if allowed and non-blocking) and no assignment. The state must be explicit, never a silent pass.
- **Requirements are versioned and effective-dated,** so past states are reproducible.
- **Audit packs** are snapshot-based and reproducible, scoped to a facility and an as-of date. Their export is audited.
- **Offline mobile signing is not allowed.** An offline attempt is queued as a draft and completed with evidence on reconnect.
- **Data-subject erasure:** statutory and clinical records are exempt, with the decision documented.
- **Masking:** health-adjacent and identity data is masked in registers and reports for roles not permitted to see it.
- **Logs** never contain document contents or signature secrets.

## 7. Events and integrations

### Emitted

- `credential.expiring` (lead-time alerts)
- `credential.expired`
- `verification.required`, `verification.completed`
- `document.issued`
- `signature.requested`, `signature.completed`, `signature.declined`
- `acknowledgement.due`, `acknowledgement.completed`
- `compliance.breach`
- **`fitness_block.raised`, `fitness_block.cleared`.** These are a **system contract** to M5 and M3. They must be delivered reliably and idempotently, regardless of user notification preferences (outbox pattern recommended).
- `auditpack.ready`

### Consumed

- Employee lifecycle events from Core HR (joiner, leaver, role-change). These re-evaluate which requirements apply.
- Training completion from Performance. This creates or renews a tracked certification and its expiry.
- Onboarding activation from Recruitment. This brings in the verified credential pack.
- Policy and requirement changes from Company Admin. These re-run compliance evaluation.

### Integrations

| Module | Direction | Data |
|---|---|---|
| Core HR | in / out | Employee master and lifecycle in; employee documents stored and surfaced back |
| Recruitment & Onboarding | in | Verified credential pack with provenance |
| Performance | in | Training and certification completions and their expiry (for example BLS, ACLS, radiation safety) |
| Company Admin | in | RBAC, policy, workflow, audit service, notification templates |
| **Flexible Shift & Roster (M5)** | out | **Fitness-to-work gate.** A blocked person cannot be scheduled for duties needing the credential. Future shifts are flagged for reallocation. |
| **Attendance (M3)** | out | Duty eligibility. Blocked staff cannot be assigned to duties needing the credential. |
| Reporting (M11) | out | Certified compliance status, credential expiry and ack data for compliance reports (must reconcile) |
| ESS / Mobile (M10) | out | View documents and credential expiry; sign and acknowledge; upload or renew via camera; download the signed PDF |

### Registers

These are the certified sources for M11:
- credential expiry (valid, expiring, expired, restricted)
- mandatory-document compliance
- training and certification compliance
- acknowledgement status
- fitness blocks (active and historical)
- role-requirement coverage (% compliant)
- accreditation and audit pack

Registers carry a last-evaluated marker and support drill-down from counts to people, items and evidence.

**Operational queues:**
- items awaiting verification
- items expiring within the window
- outstanding acks
- newly raised blocks

## 8. Background jobs / schedulers

All of these are Celery jobs that run off the request path, scale horizontally and retry with backoff.

- **Expiry/renewal engine.** A scheduled scan by `expiry_date` over credentials, mandatory documents and tracked trainings. It transitions statuses, fires lead-time and escalation alerts, and drives re-verification. It is **idempotent**: running it twice near midnight sends no double alerts or blocks.
- **Compliance evaluation engine.** Runs on a schedule and on events. It writes `compliance_status` and raises or clears `fitness_blocks`.
- **Retention/purge job.** Respects legal holds and logs skips.
- **Virus-scan and OCR pipeline.** Async; runs before a version becomes available.
- **Signature reminders and deadline expiry.** Uses the (`state`, `deadline`) index.
- **Ack campaign reminders.**
- **Audit-pack compilation.** Async; emits `auditpack.ready`.
- **Bulk import, issue and export jobs.**

## 9. Edge cases, security, non-functional

**Gate concurrency:**
- Block state is the single source of truth, and M5 and M3 check it **at assignment time**.
- A just-raised block prevents the assignment; a just-cleared block allows it, deterministically.
- Recommendation: M5 and M3 should do a synchronous check, or keep a projection updated by events, plus a periodic reconcile.

**Storage and transfer:**
- Pre-signed URLs are short-lived and single-file, and entitlement is re-checked on download.
- Large files never pass through the API (multipart / pre-signed upload).
- Encryption in transit (TLS) and at rest.
- Object storage lifecycle rules support purge.

**Upload safety:** a virus hit quarantines the file and alerts both the uploader and security.

**Integrity:** content hash on every version, and tamper-evident signature evidence.

**Mobile:** camera capture with client-side compression.

**Non-functional:**
- Scans finish within their window.
- Accessibility: status shown as text plus icon (valid, expiring, expired, blocked).

## 10. Open questions, Confirm items, biometric

### Open questions in the spec

- Which credentials need primary-source verification, and the sources (council/registry APIs or manual attestation).
- Built-in vs provider e-signature, and the legal standard it must meet.
- The **blocking set** (blocking vs advisory requirements) and grace periods per credential type.
- Retention periods and the erasure-exemption list.
- Default alert lead times and escalation paths.
- Regulator and accreditation pack formats.
- **Provisional-work policy** while verification is pending.
- The initial document-type catalog and its sensitivity tiers.
- Localisation.

### Gaps found while digesting

- The credential lifecycle diagram is missing from the text.
- No in-grace credential status exists (only `compliance_status.in_grace`). Also, "expiring soon" in prose is the `expiring` enum value.
- `legal_hold` sits on the retention policy rather than per document.
- There is no credential status-history collection.
- No permission keys are defined.
- There is no fast internal gate-check API for M5 and M3.
- `GET` is used for the async audit-pack compile.
- Several admin endpoints are missing (types, templates, retention, holds, authorities CRUD, decline).
- Uniqueness on `compliance_status` (`employee_id`, `requirement_id`) is not stated.
- **Fitness-block scope semantics:** `scope` (roles/duties) must map to M5's shift/role/duty model. The vocabulary needs agreeing with M5 and M3.

### Biometric

No biometric data is collected. This is stated explicitly, consistent with the HRMS's geo-fenced, non-biometric attendance. E-sign evidence is identity, auth method, time, IP/device and hash, not biometric signatures. There is no conflict.
