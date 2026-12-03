# Module 4 — Attendance Devices & Kiosks — Frontend Digest

## 1. Purpose
The attendance **capture layer**: the channels staff punch on (shared kiosk/tablet, mobile GPS, web, optional access-card/RFID) and the plumbing that delivers each punch exactly once to Attendance (Module 3). Also device/kiosk registration, kiosk identification (employee code + PIN, QR, card), sync/de-dup/offline buffering, and device monitoring & health. **No biometric (fingerprint/face) is used anywhere.** This module answers "how did the punch get in, from which device?"; Module 3 decides validity and meaning.

## 2. Roles & permissions
Roles in the matrix: Super Admin, IT / Device Admin, HR, Kiosk (device), Employee.

| Action | Super Admin | IT / Device Admin | HR | Kiosk (device) | Employee |
|---|---|---|---|---|---|
| Register / decommission device | ✓ | ✓ | – | – | – |
| Assign device to facility / entry point | ✓ | ✓ | – | – | – |
| Configure kiosk mode & identification | ✓ | ✓ | – | – | – |
| Enrol employee on kiosk / issue card | ✓ | ✓ | ✓ | – | – |
| Punch at kiosk | – | – | – | – | ✓ (identified) |
| Submit punch (device → server) | – | – | – | ✓ (device token) | ✓ (app token) |
| View device monitoring / health | ✓ | ✓ | View | – | – |
| Force sync / re-sync device | ✓ | ✓ | – | – | – |
| Map / revoke access card | ✓ | ✓ | ✓ | – | – |
| View capture/device reports | All | All | HR scope | – | – |
| View audit log | ✓ | ✓ | – | – | – |

**Permission codes:** `device.manage`, `device.assign`, `kiosk.configure`, `channel.enrol`, `device.monitor`, `device.sync`, `card.manage`. Device tokens carry only `capture.submit`. Roles bundle permissions and may be facility-scoped.

**Data scope:** IT/Device Admin manage devices within assigned facilities; HR enrols staff within scope; employees punch for themselves only. Raw capture logs and device tokens are visible only to IT/admin, never to general users.

**Device identity:** kiosks/readers authenticate with their own credential (device token/certificate), separate from user logins. A kiosk is not a user; it submits punches on behalf of identified employees and cannot read, search or export data.

**Role-based rendering (frontend section):** kiosk app runs under a device token (no user browsing); admin/monitoring screens require IT/admin permission; HR sees enrolment and read-only health. API enforces all.

## 3. Screens / pages

### Web — Device-admin (React) — IT/Device Admin, Super Admin
- **/devices — Device registry.** List/register devices; assign facility/entry point; issue/rotate tokens; decommission. Columns implied by registry: device id, name, type (kiosk/reader/app), facility/entry point, status, app/firmware version. Filters: facility, type, status; search by device id/name. Actions: Register, Edit (PATCH), Assign facility/entry point, Issue/rotate token, Decommission (confirm dialog — destructive).
- **/devices/:id/kiosk-config — Kiosk config.** Identification methods, lockdown, show-photo, entry point.
- **/enrolment — Enrolment & cards.** Set PINs, map/revoke access cards. Visible to HR as well (HR can enrol and map/revoke cards). Revoke card = destructive, confirmed.
- **/devices/map — Map view.** Devices placed by facility/entry point.

### Web — Monitoring dashboard (React) — IT/Device Admin, Super Admin; HR read-only
- **/devices/health — Device health.** Live list of all devices (kiosks, readers, registered app installs) with: facility/entry point, type, status (online/offline), last heartbeat, last successful sync, pending buffered count, app/firmware version, battery (where available). Filters: facility, type, status; search by device id/name. Outdated version flagged. Stale sync with growing buffer = warning. Real-time via polling/websocket. Actions (IT/admin only): Force re-sync, Push config update, Restart kiosk app (via MDM), Decommission.
- **/devices/alerts — Alerts.** Offline / stale-sync / large-buffer alerts with actions (same actions as above).
- **/capture/quarantine — Quarantine.** Unresolved captures (bad card/code) to fix. Reviewers: IT/HR (exact reviewer/SLA = Confirm).
- **Reports** (see §11) and **Audit log** (Super Admin, IT only).

States for all web screens: loading skeletons, empty, error (retry); destructive actions (decommission, revoke card) confirmed. Keyboard-navigable, WCAG 2.1 AA, times in organisation timezone.

### Kiosk-only (React Native tablet, kiosk mode) — runs under device token
- **Identify** — big entry: employee code + PIN, QR scan, or card tap; shows name/photo (photo optional, from Core HR) to confirm before punching.
- **Punch** — one large in/out action; instant confirmation; auto-return to Identify.
- **Status strip** — online/offline indicator, pending buffered count, last sync.
- **Admin unlock** — hidden admin gesture + PIN to exit kiosk mode (IT only).
- High-contrast, large-text, single-task; large targets for gloved/quick taps; clear success/failure feedback; fully functional offline; screen stays on during duty hours.

### Mobile-only
- The mobile employee punch UI lives in Module 3's app; this module provides only capture/sync plumbing (GPS lat/lng, offline queue, idempotency key). Mobile also shows a personal QR for kiosk identification (QR rotates/expires).

### Web punch
- Web channel exists (logged-in employee in browser, desk-based staff); location optional/none; no offline. The punch UI itself is not specified in this module's screens (Module 3 handles employee punch UI).

## 4. Forms
Spec gives field lists, not full validation; only what is stated:

- **Register / edit device** (`POST /devices`, `PATCH /devices/{id}`): `name`, `type` (enum: `kiosk` / `reader` / `app`), `facility_id`, `entry_point`. Registration issues a scoped device token. App installs are assigned to a person rather than facility/entry point.
- **Kiosk config** (kiosks collection): `identification_methods[]` (options: employee code + PIN, QR, access card — payload method shown as `"pin"` in sample), `lockdown` (bool), `display_photo` (show-photo, bool), `assigned_entry_point`.
- **Channel configuration** (per facility, Confirm): enabled channels; per-channel settings: PIN length, QR expiry, card system.
- **Enrol employee** (`POST /enrollments`): `employee_id`, `channel`, PIN (stored hashed as `pin_hash`; per-employee, resettable), `qr_secret` (server-side), `status`.
- **Map access card** (`POST /access-cards`): `card_uid` (unique), `employee_id`. Re-issue on lost card revokes old mapping; one active mapping per card.
- **Revoke card** (`POST /access-cards/{uid}/revoke`): confirm dialog.
- **Issue/rotate token** (`POST /devices/{id}/token`).
- **Decommission** (`POST /devices/{id}/decommission`): confirm dialog; revokes token.
- **Kiosk identify (kiosk app):** `identify.method` (`pin` / QR / card), `employee_code`, `pin`; then `direction` (`in` / `out`).

## 5. Entities & fields
- **devices:** `device_id`, `name`, `type` (kiosk/reader/app), `facility_id`, `entry_point`, `token_ref`, `status`, `app_version`, `decommissioned`.
- **kiosks:** `device_id`, `identification_methods[]`, `lockdown`, `display_photo`, `assigned_entry_point`.
- **channel_enrollments:** `employee_id`, `channel`, `pin_hash`, `qr_secret`, `status`.
- **access_cards:** `card_uid`, `employee_id`, `status` (`active` / `revoked`), `issued_at`.
- **capture_logs** (raw punches, immutable): `capture_id`, `client_punch_id`, `device_id`, `channel`, `employee_id` (resolved), `direction`, `device_time`, `server_time`, `location?`, `dedup_key`, `status` (`ingested` / `duplicate` / `quarantined`).
- **device_sync_status:** `device_id`, `last_heartbeat`, `last_sync`, `pending_count`, `battery`, `version`.

**Enums / state machines**
- Channel: `kiosk` (sample value), mobile app, web, access-card reader.
- Device lifecycle: provision → active → (update) → decommission (decommission revokes token; history retained).
- Monitoring status: online / offline (offline after missed heartbeats past threshold).
- Capture status: `ingested` | `duplicate` | `quarantined`. Clock skew → "flagged for review" (not a separate status in the model).
- Access card: `active` → `revoked`.
- Direction: `in` / `out`.
- dedup_key = employee + direction + rounded time.

## 6. Workflows / scenarios
- **S1 Kiosk punch:** Nurse enters code + PIN (or card/QR) → kiosk shows name/photo → confirm → tap punch-in → instant confirmation → back to Identify. Capture stored locally, synced, forwarded to Attendance. Wrong code → name mismatch caught before punch. Unidentified tap does nothing.
- **S2 Mobile GPS punch:** in Module 3 app; location + time captured; submitted with app token; offline → queued.
- **S3 Web punch:** authenticated session; Attendance applies work mode.
- **S4 Access-card swipe:** card id → employee via mapping → via connector to ingestion. Unmapped card → quarantined, surfaced to IT/HR.
- **S5 Offline then buffered sync:** punches buffer locally; on reconnect batch sync, per-item ack; device clears only acked punches. Near buffer limit → alert IT.
- **S6 Duplicate collapse:** idempotency key + de-dup window → one capture.
- **S7 Enrol / issue card:** HR/IT sets PIN or maps card for a new joiner; HR gets in-app confirmation. Re-issue on lost card revokes old mapping.
- **S8 Device offline alert:** missed heartbeats → offline → IT alerted (escalated if near shift change: IT + ward manager). Staff fall back to mobile app.
- **S9 Shift-change rush:** fast identify-confirm-punch; app stays responsive.
- **S10 Lost/cloned card:** revoke mapping immediately → further swipes quarantined → issue/map new card.
- **S11 Decommission:** IT retires kiosk → token revoked → submissions rejected and logged; history retained.
- **S12 Clock drift:** server compares device vs server time; large skew flags punches for review; device pulls time reference; persistent drift flagged to IT.
- **Quarantine review:** IT/HR view unresolved captures and resolve (resolution audited; mechanics of "fix" not detailed).

## 7. API endpoints
All under `/api/v1`. Admin/user endpoints: JWT + RBAC. Device endpoints: device token (`capture.submit`).

| Method & path | Purpose | Role |
|---|---|---|
| `POST /devices` · `GET /devices` | Register / list devices | Admin (device.manage) |
| `PATCH /devices/{id}` | Update device | Admin |
| `POST /devices/{id}/decommission` | Retire device (revokes token) | Admin |
| `POST /devices/{id}/token` | Issue/rotate device token | Admin |
| `POST /capture/punch` | Single kiosk/app punch | Device or app token |
| `POST /capture/sync` | Batch push buffered punches; per-item ack | Device/app |
| `GET /capture/config` | Device pulls config + server time | Device |
| `POST /devices/{id}/heartbeat` | Liveness ping | Device |
| `GET /devices/health` | Monitoring dashboard data | IT/admin; HR view |
| `POST /enrollments` | Enrol channel | Admin/IT/HR (channel.enrol) |
| `POST /access-cards` | Map card | card.manage |
| `POST /access-cards/{uid}/revoke` | Revoke card | card.manage |
| `GET /capture/quarantine` | Unresolved captures for review | IT/HR |
| `GET /capture/reports/{key}` | Device/channel reports | Admin all; HR scope |

**Sample — kiosk punch** request: `{ "client_punch_id": "k12-7781", "channel": "kiosk", "identify": { "method": "pin", "employee_code": "KMH-0423", "pin": "****" }, "direction": "in", "device_time": "2026-03-10T08:58:10Z" }` → `201 { "capture_id": "cap_55a", "employee_id": "emp_0c9", "status": "ingested", "forwarded_to_attendance": true }`.

**Sample — batch sync:** `{ "punches": [ {client_punch_id...}, ... ] }` → `200 { "results": [ { "client_punch_id": "k12-7781", "status": "ingested" }, { "client_punch_id": "k12-7782", "status": "duplicate" } ] }`.

**Error codes:** `DEVICE_UNREGISTERED`, `DEVICE_REVOKED`, `IDENTIFY_FAILED`, `UNMAPPED_CARD`, `CLOCK_SKEW`, `FORBIDDEN`. Repeated `client_punch_id` returns the same result.

## 8. Business rules & validations affecting UI
1. Registered & authenticated devices only; unregistered/revoked rejected.
2. Every capture resolves to exactly one employee; unresolved → quarantined, never guessed.
3. Idempotent ingestion by `client_punch_id`.
4. De-dup window collapses repeat submissions.
5. No loss: device clears a buffered punch only after server ack (kiosk shows pending count).
6. Time integrity: large skew flags capture for review.
7. Kiosk identification required before a punch; unidentified interaction creates no capture.
8. No biometric.
9. Immutable capture logs — no edit UI for captures; corrections happen on attendance event in Module 3.
10. Clean hand-off: only resolved, non-duplicate captures forwarded; `capture_id` carried.
11. Card lifecycle: revoked/lost card swipes quarantined; one active mapping per card; re-issue revokes old.
12. Decommission revokes token; further submissions rejected and logged; history retained.
13. Scoped device tokens (capture.submit only).
14. Facility scope on management, enrolment, monitoring.
15. Audit of register, token issue/rotation, enrolment, card map/revoke, decommission, sync, quarantine actions.

UI implications: mask PIN entry (sample shows `"****"`); never display PINs, card secrets or tokens; raw capture logs/tokens hidden from non-IT users; PIN lockout on repeated identify failures (show locked state); confirm destructive actions; kiosk must not confirm a punch until stored locally; monitoring read-only for HR (hide/disable action buttons); flag outdated versions; app/firmware mismatch → flag for update, continue capturing, block only if incompatible.

## 9. Integrations with other modules
- **Core HR (Module 1):** employee identity, employee code, optional photo (shown on kiosk confirm), enrolment references.
- **Attendance (Module 3):** receives clean punch as attendance event (`capture.ingested`) with `capture_id`; Module 3 owns mobile punch UI, geo-fence/work-mode validation, regularisation (wrong-identity fallback).
- **IT / Monitoring:** device health, offline and sync events.
- **Company Administration:** notification templates and channel preferences.

## 10. Notifications & events
Events: `capture.ingested` (Attendance), `capture.duplicate` (audit/metrics), `capture.quarantined` (IT/HR review), `device.registered` (audit, monitoring), `device.offline` (monitoring, IT alerts), `device.synced` (monitoring).

User notifications:
| Notification | Recipients | Channels |
|---|---|---|
| Device offline | IT / device admin (facility) | In-app, email, SMS (critical) |
| Stale sync / large buffer | IT | In-app, email |
| Kiosk offline into shift change | IT + ward manager | In-app, SMS |
| Capture quarantined (unmapped card/code) | IT / HR | In-app |
| Enrolment / card issued | HR (confirmation) | In-app |
| Device token expiring | IT | In-app, email |

Dedupe key one per device/event.

## 11. Reports / dashboards / widgets
| Report | Content | Filters |
|---|---|---|
| Device uptime / health | Online %, offline incidents, last sync per device | period, facility, device type |
| Punches by channel | Capture volume by kiosk/mobile/web/card | period, facility, channel |
| Kiosk usage / throughput | Punches per kiosk, peak-time throughput, queue indicators | date, kiosk |
| Sync success / failure | Batch outcomes, retries, pending buffers | period, device |
| Offline incidents | When/where offline, duration | period, facility |
| Quarantine report | Unresolved captures + resolution status | period, reason |
| Enrolment coverage | Staff enrolled per channel (PIN/QR/card) vs headcount | facility, channel |
| Device inventory | All devices, assignment, version, status | facility, type, status |

Interactive filters, drill-down to device or capture, scheduled email to IT, export Excel/PDF/CSV (audited). Device health and channel volumes feed IT/operations dashboard.

## 12. Edge cases & error states
- Device offline/long outage → buffer, alert IT, escalate near buffer limit.
- Clock drift → flagged (CLOCK_SKEW).
- Duplicate/rapid punches → one capture; batch result item `duplicate`.
- Unregistered/revoked device → DEVICE_UNREGISTERED / DEVICE_REVOKED, logged.
- Lost/cloned card → revoke, swipes quarantined.
- Unmapped card / wrong code → quarantine (UNMAPPED_CARD / IDENTIFY_FAILED); never guess.
- Shared-kiosk wrong identity → name/photo confirm; else Module 3 regularisation.
- Network partition during sync → retry; partial batches re-send safely.
- App/firmware mismatch → flag; block only if incompatible.
- Decommissioned device still sending → rejected, logged.
- Kiosk app crash → buffer persists; MDM relaunches.
- Power loss mid-punch → no confirmation until stored locally.
- Forward to Attendance fails → capture stored; retried via outbox.
- Non-admin calling device-management endpoints → FORBIDDEN.

## 13. Open questions / Confirm items
- Channels deployed (kiosk/mobile/web/access-card) and where; channel config per facility.
- Kiosk hardware & OS, MDM for lockdown.
- Kiosk identification methods per kiosk; PIN length/policy; QR expiry.
- Access-card system existence, RFID type, how ids are read.
- Sync protocol & cadence, batch size, connector placement.
- Offline buffer limits (size/retention before escalation).
- De-dup window.
- Time sync source and acceptable skew threshold.
- Quarantine handling — who reviews and SLA.
- Device-token rotation period and revocation process.
- Decommission policy and retention.
- Capture retention (raw capture_logs and mobile location).

## 14. Inconsistencies noticed
- **Biometrics:** all mentions are explicit exclusions ("no fingerprint/face") — consistent with removal. Kiosk "photo" is a display photo from Core HR for visual confirmation, not biometric matching.
- `devices` has both `status` and `decommissioned` fields; `status` enum values are not listed (lifecycle says provision/active/decommission; monitoring says online/offline, with online status in device_sync_status-derived data).
- `channel_enrollments.status` values not defined.
- Kiosk config label "show-photo" (UI) vs field `display_photo`.
- QR described as "rotates/expires" (Sec 7) vs "short-lived and single-use" (Sec 17).
- Access card status enum is `active/revoked` only, but "lost" is a scenario (modelled as revoke).
- `CLOCK_SKEW` is listed as an error code, but rules say skewed captures are kept and flagged (not rejected); capture_logs has no "flagged" status/field.
- The "capture_logs document (shape)" block is empty in the export.
- No API listed for: quarantine resolution action, kiosk config update (beyond `PATCH /devices/{id}`), force re-sync/push config/restart app, alerts list, audit log, map view data, enrolment PIN reset or listing enrolments/cards.
- Roles matrix: "Punch at kiosk" is ✓ only for Employee; Super Admin/IT/HR get "–" (they presumably punch as employees). "View audit log" has no permission code; reports have no permission code.
- Section 3 says HR "View" for monitoring, but quarantine review is "IT/HR" — HR's access to the quarantine screen is implied by notifications, not the matrix.
