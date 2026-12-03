# Module 4 — Attendance Devices & Kiosks — Backend Digest

Source: 04-devices-kiosks.txt (22 sections, read in full). Stack: FastAPI + Pydantic + Motor/MongoDB, Celery for jobs. REST under `/api/v1`.

## 1. Purpose and boundaries

**Owns (the "capture layer"):** answers "how did the punch get in, from which device?"
- A. Capture channels: kiosk/tablet, mobile app (GPS), web, optional access-card/RFID.
- B. Device & kiosk management: register, assign to facility/entry point (or to a person for app installs), locked kiosk mode, lifecycle, decommission.
- C. Kiosk identification: employee code + PIN, QR, or access card at a shared device.
- D. Sync, de-duplication, offline buffering: push/pull sync, idempotent + de-duplicated ingestion.
- E. Device monitoring & health: online status, last heartbeat/sync, pending buffer, versions, alerts.

**Produces:** a "raw-but-clean punch" (who, when, which device/channel, optional location) handed to Attendance (Module 3) as an attendance event via `capture.ingested`. Device-health signals to IT/monitoring.

**Does NOT own:**
- Geo-fence/work-mode validation, shift matching, daily status, overtime, regularisation, first-in/last-out -> Attendance (Module 3).
- Employee identity/enrolment source of truth -> Core HR (Module 1) (this module only maps channels to identities).
- Payroll calculation -> Payroll (Module 2).
- The mobile employee punch UI (lives in Module 3's app; Module 4 supplies capture/sync plumbing).
- Attendance reports (present/absent/OT) -> Module 3. This module's reports are capture-layer operational only.
- Biometric capture: explicitly not used anywhere.

## 2. Roles and permission keys

Roles: Super Admin, IT / Device Admin, HR, Kiosk (device), Employee.

| Action | Super Admin | IT/Device Admin | HR | Kiosk | Employee |
|---|---|---|---|---|---|
| Register / decommission device | Y | Y | - | - | - |
| Assign device to facility/entry point | Y | Y | - | - | - |
| Configure kiosk mode & identification | Y | Y | - | - | - |
| Enrol employee on kiosk / issue card | Y | Y | Y | - | - |
| Punch at kiosk | - | - | - | - | Y (identified) |
| Submit punch (device -> server) | - | - | - | Y (device token) | Y (app token) |
| View device monitoring/health | Y | Y | View | - | - |
| Force sync / re-sync device | Y | Y | - | - | - |
| Map / revoke access card | Y | Y | Y | - | - |
| View capture/device reports | All | All | HR scope | - | - |
| View audit log | Y | Y | - | - | - |

**Permission keys (exact):** `device.manage`, `device.assign`, `kiosk.configure`, `channel.enrol`, `device.monitor`, `device.sync`, `card.manage`. Device tokens carry ONLY `capture.submit`.
- Roles bundle permissions and may be facility-scoped.
- Device identity: kiosks/readers authenticate with their own credential (device token / client certificate), separate from user logins. A kiosk is not a user; it submits on behalf of identified employees.
- Data scope: IT/Device Admin manage devices within assigned facilities; HR enrols staff within scope; employees punch for themselves only. Raw capture logs and device tokens visible only to IT/admin, never general users.
- Admin/user endpoints: normal JWT + RBAC. Mobile/web punches use the user's app token.

## 3. Data model (MongoDB)

All collections owned by this module. Type info is not given in spec beyond names; inferred types in brackets are suggestions.

**devices** — registered devices
- `device_id`, `name`, `type` (enum: `kiosk` / `reader` / `app`), `facility_id`, `entry_point`, `token_ref`, `status`, `app_version`, `decommissioned`
- App installs are "assigned devices" tied to a person (spec implies an employee link; no field named — see Open Qs).
- Index: (`facility_id` + `status`).

**kiosks** — kiosk config (1:1 with a kiosk device; referenced by `device_id`)
- `device_id`, `identification_methods[]` (values: pin / qr / card), `lockdown`, `display_photo`, `assigned_entry_point`

**channel_enrollments** — employee-channel links
- `employee_id`, `channel`, `pin_hash`, `qr_secret`, `status`
- PIN stored hashed; QR secret used to generate short-lived single-use QR tokens.

**access_cards** — card mappings
- `card_uid`, `employee_id`, `status` (enum: `active` / `revoked`), `issued_at`
- Index: UNIQUE on `card_uid`; index on `employee_id`. One active mapping per card; re-issue revokes old mapping.

**capture_logs** — raw punches, IMMUTABLE (insert-only)
- `capture_id`, `client_punch_id`, `device_id`, `channel`, `employee_id` (resolved; null when quarantined), `direction` (in/out), `device_time`, `server_time`, `location?` (optional; mobile only), `dedup_key`, `status` (enum: `ingested` / `duplicate` / `quarantined`)
- `dedup_key` = employee + direction + rounded time.
- A clock-skew flag is required by rules (no field named — add e.g. a skew/flag field; see Open Qs).
- Indexes: UNIQUE on `client_punch_id` (idempotency); index on `dedup_key`; (`device_id` + `server_time`); `status` (quarantine review).
- NOTE: the spec's "capture_logs document (shape)" sample is empty in the source export.

**device_sync_status** — sync & health
- `device_id`, `last_heartbeat`, `last_sync`, `pending_count`, `battery`, `version`
- Indexes: `device_id`, `last_heartbeat` (for the offline job).

Relationships: `employee_id` -> Core HR employees; `device_id` -> devices. A resolved, non-duplicate capture_log -> Attendance `attendance_events` (Module 3), which keeps `capture_id` for traceability. Health/sync history must be retained (implies history beyond the latest-state doc). An outbox is required for forwarding to Attendance. Audit log (actor, timestamp, IP; immutable, exportable).

## 4. State machines / lifecycles

**Device:** `provision` -> `active` -> (update) -> `decommission`. Triggered by IT/Device Admin (`device.manage`). Decommission revokes token; further submissions rejected (`DEVICE_REVOKED`) and logged; history retained. Token can be issued/rotated (`POST /devices/{id}/token`). Online/offline is a separate health status driven by heartbeat (system).

**Access card:** `active` -> `revoked` (HR/IT via `card.manage`; on lost/cloned card or re-issue). Swipes on revoked card -> quarantined. New card -> new active mapping.

**Channel enrolment:** has `status` (values not enumerated; implies active/revoked). PIN resettable; lockout on repeated failures.

**Capture:** terminal outcome on ingestion: `ingested` | `duplicate` | `quarantined`. Quarantined captures are retained and surfaced to IT/HR for resolution (resolution is audited; mechanism/states of resolution not specified). Skew flag is orthogonal ("flagged for review").

**Device-side buffered punch:** stored locally -> sent -> acknowledged by server -> cleared on device.

## 5. API endpoints

| Method & path | Purpose | Auth / permission (derived from role table) |
|---|---|---|
| POST /devices | Register device | `device.manage` |
| GET /devices | List devices | `device.manage` / `device.monitor` (facility-scoped) |
| PATCH /devices/{id} | Update device (incl. assignment) | `device.manage` / `device.assign` |
| POST /devices/{id}/decommission | Retire device (revokes token) | `device.manage` |
| POST /devices/{id}/token | Issue/rotate device token | `device.manage` |
| POST /capture/punch | Single kiosk/app punch | device token (`capture.submit`) or app token |
| POST /capture/sync | Batch push buffered punches; per-item ack | device token / app token |
| GET /capture/config | Device pulls config + server time | device token |
| POST /devices/{id}/heartbeat | Liveness ping | device token |
| GET /devices/health | Monitoring dashboard data | `device.monitor` (HR read-only) |
| POST /enrollments | Enrol channel (set PIN etc.) | `channel.enrol` |
| POST /access-cards | Map card | `card.manage` |
| POST /access-cards/{uid}/revoke | Revoke card | `card.manage` |
| GET /capture/quarantine | Unresolved captures for review | IT/HR (permission key not named) |
| GET /capture/reports/{key} | Device/channel reports | All for admin; HR scope |

Not listed but implied by features: force re-sync, push config update, restart kiosk app (via MDM), kiosk config editing (`kiosk.configure`), quarantine resolution. Spec lists no endpoints for these — confirm.

**Sample — kiosk punch** `POST /capture/punch`:
```
{ "client_punch_id": "k12-7781", "channel": "kiosk",
  "identify": { "method": "pin", "employee_code": "KMH-0423", "pin": "****" },
  "direction": "in", "device_time": "2026-03-10T08:58:10Z" }
-> 201 { "capture_id": "cap_55a", "employee_id": "emp_0c9", "status": "ingested", "forwarded_to_attendance": true }
```
**Sample — batch sync** `POST /capture/sync`:
```
{ "punches": [ { "client_punch_id": "k12-7781", ... }, { "client_punch_id": "k12-7782", ... } ] }
-> 200 { "results": [ { "client_punch_id": "k12-7781", "status": "ingested" }, { "client_punch_id": "k12-7782", "status": "duplicate" } ] }
```
**Error codes:** `DEVICE_UNREGISTERED`, `DEVICE_REVOKED`, `IDENTIFY_FAILED`, `UNMAPPED_CARD`, `CLOCK_SKEW`, `FORBIDDEN`. Duplicate submission returns the same result. Device tokens scoped and rotatable.

## 6. Business rules and validations (spec Section 16 numbering)

1. Registered & authenticated devices only; unregistered/revoked rejected.
2. Resolve to exactly one employee (session, code+PIN, QR, mapped card); unresolved -> quarantined, never guessed.
3. Idempotent ingestion: repeated `client_punch_id` returns existing capture.
4. De-dup window: duplicates of same punch within configured window collapse to one (`dedup_key` = employee + direction + rounded time).
5. No loss: device clears buffered punch only after server ack.
6. Time integrity: keep `device_time`; compare to `server_time`; large skew flags capture for review (threshold configurable — Confirm).
7. Kiosk identification required; unidentified interaction creates no capture.
8. No biometric data captured/stored on any channel.
9. Immutable capture_logs; corrections happen on the attendance event in Module 3.
10. Clean hand-off: only resolved, non-duplicate captures forwarded; `capture_id` carried.
11. Card lifecycle: revoked/lost card swipes quarantined; one active mapping per card; re-issue revokes old.
12. Decommission: token revoked; submissions rejected and logged; history retained.
13. Scoped device tokens: only `capture.submit`; cannot read/export.
14. Facility scope for device management, enrolment, monitoring.
15. Audit: registration, token issue/rotation, enrolment, card map/revoke, decommission, sync, quarantine actions.

Additional:
- Ingestion pipeline order: (1) authenticate device -> (2) idempotency lookup on `client_punch_id` -> (3) resolve employee via channel_enrollments / access_cards (fail -> quarantine with `UNMAPPED_CARD` / `IDENTIFY_FAILED`) -> (4) de-dup via `dedup_key` -> (5) time-skew check -> (6) persist capture_log + forward to Attendance + emit events.
- Pipeline must be order-independent: re-sent batches and out-of-order syncs converge to same state.
- PIN: per-employee, hashed, resettable, lockout on repeated failures. QR: short-lived, single-use, rotating. Kiosk shows name (+ optional photo from Core HR) for confirmation before punch.
- Every kiosk capture records identified employee, device id and entry point.
- Location stored only for the mobile channel.
- Per-facility channel config: enabled channels, PIN length, QR expiry, card system (Confirm).
- App/firmware mismatch: flag for update, keep capturing; block only if incompatible.

## 7. Events and integrations

**Emitted:**
| Event | When | Consumers |
|---|---|---|
| `capture.ingested` | resolved punch accepted | Attendance (Module 3) — drives hand-off |
| `capture.duplicate` | duplicate collapsed | Audit / metrics |
| `capture.quarantined` | cannot resolve employee | IT / HR review |
| `device.registered` | device registered | Audit, Monitoring |
| `device.offline` | missed heartbeats | Monitoring, IT alerts |
| `device.synced` | batch delivered | Monitoring |

**Consumed / inputs:** Core HR — employee identity, employee code, optional photo, enrolment references (to resolve punches). No explicit Core HR events consumed are named (implicitly, separation/suspension should revoke enrolments — not stated).

**Outputs:** Attendance gets a clean punch (who, when, device/channel, optional location, `capture_id`); delivery via outbox with retries, Attendance idempotent. IT/Monitoring gets health events. Notification service (Company Administration templates/preferences).

**Notifications:** Device offline -> IT/device admin (facility): in-app, email, SMS (critical). Stale sync/large buffer -> IT: in-app, email. Kiosk offline into shift change -> IT + ward manager: in-app, SMS. Capture quarantined -> IT/HR: in-app. Enrolment/card issued -> HR: in-app. Device token expiring -> IT: in-app, email. Async, dedupe key (one per device/event), safe retries.

## 8. Background jobs (Celery)

- Health monitor: mark devices offline on missed heartbeats (threshold configurable), raise `device.offline` + alerts; escalate if a kiosk at a key ward stays offline into a shift change (needs shift-change times — likely from Module 5).
- Stale-sync / large-buffer alerting (not synced in N minutes; buffer near limit).
- Retry/ack reconciliation for syncs.
- Outbox forwarder to Attendance (retry on failure).
- Quarantine notifications.
- Token-rotation reminders (device token expiring).
- Scheduled report emails to IT.
- Implied: retention purge of raw captures (time-limited, configurable).

## 9. Edge cases, security, non-functional

- Offline/long outage: buffer locally, alert IT, sync+ack on reconnect; near buffer limit -> escalate.
- Clock drift: keep device time, flag large skew, device pulls server time; persistent drift -> flag to IT.
- Rapid in-out-in taps collapse; Attendance applies first-in/last-out.
- Network partition mid-sync: partial batches re-sent safely.
- Kiosk crash: buffer persists; MDM relaunches app. Power loss: nothing confirmed to user until stored locally.
- Resolve succeeds but Attendance forward fails: capture stored; forward retried via outbox.
- Wrong identity at shared kiosk: name/photo confirm; otherwise regularisation in Module 3.
- Security: TLS for all device-server traffic; connector/gateway (one per site) is the only inbound path from hospital network for on-prem devices; batches, retries, authenticates. Kiosk lockdown via MDM, exit by hidden admin gesture + PIN. Kiosk cannot browse/search/export.
- Never log PINs, card secrets or tokens. Card ids stored as mappings, not raw dumps.
- Audit with actor, timestamp, IP; immutable and exportable; every sync batch audited.
- Privacy: no continuous tracking; capture retention time-limited and configurable.
- Real-time health via polling/websocket; times shown in organisation timezone; throughput at shift-change rush (dozens of punches/minutes per kiosk) — ingestion must be fast; batch sync.
- Exports (Excel/PDF/CSV) audited. Reports: Device uptime/health, Punches by channel, Kiosk usage/throughput, Sync success/failure, Offline incidents, Quarantine report, Enrolment coverage (vs headcount from Core HR), Device inventory.

## 10. Open questions / Confirm items; biometric

Spec Confirm items: channels deployed and where; kiosk hardware/OS and MDM; identification method mix, PIN length/policy, QR expiry; access-card system existence and RFID type; sync protocol & cadence (push frequency, batch size, connector placement); offline buffer limits; de-dup window; time source and skew threshold; quarantine reviewer and SLA; device-token rotation period and revocation process; decommission steps and retention; capture retention (incl. mobile location); per-facility channel config; per-kiosk identification methods.

Gaps noticed by digest author:
- No field for skew flag, lockout counters, PIN failure count, quarantine resolution status/notes, or entry_point on capture_logs (rule says entry point is recorded on every kiosk capture).
- App-install devices are "assigned to a person" but devices has no `employee_id` field.
- No endpoints for force-sync, config push, kiosk config, quarantine resolve, PIN reset, health history; no permission key named for quarantine review or reports.
- Mobile/web punches "talk to ingestion directly" with an app token — is the app install registered (device) for web too? Web is "no offline", likely no device record.
- QR token generation endpoint (mobile app shows personal QR) is not specified.
- Document-shape samples in Section 11 are blank in the source.
- Kiosk offline "into a shift change" escalation needs shift times from Module 5 — dependency not stated in integration table.

Biometric: the module explicitly excludes fingerprint/face/any biometric capture or storage on all channels (Rule 8, Sections 1, 2, 5, 7, 17). Consistent with "no biometric attendance". Only note: optional employee photo from Core HR shown on kiosk for visual confirmation — display only, not biometric matching.
