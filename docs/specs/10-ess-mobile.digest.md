# Module 10 — Employee Self-Service (ESS) & Mobile App — Backend Digest

Source: `10-ess-mobile.txt` (all 22 sections read). This digest covers what the FastAPI backend needs. The spec has no code samples: the "Sample — aggregated home dashboard" and "Sample — punch" headings have no payload under them.

## 1. Purpose and boundaries

**What it is:** a presentation and aggregation layer. It has a React Native app (Android/iOS), a React web ESS portal, and a thin FastAPI **BFF / API gateway** under `/api/v1/app`. The BFF does four things:
- authenticates
- passes calls through to each module's RBAC
- aggregates screens (home, approvals inbox)
- handles offline sync, device/session management and push registration/delivery.

**Owns (stores):** only the "artefacts of using the system": devices, sessions, push tokens, notification preferences and app config. The spec says: "The app is a window, not a warehouse."

**Does NOT own:**
- Any domain logic or domain records: attendance validation (M3), capture (M4), roster rules (M5), leave balances (M6), payroll/payslips (M2), profile/documents (M1), performance/training (M9), reimbursement.
- RBAC, the notification service (templates, rendering, routing, localisation), audit, and identity/MFA/SSO config. These belong to Company Admin (M7) and are only consumed here.
- Admin/config UI. This is web console only (M7) and is deliberately not in the app.
- Org-wide reporting. App adoption telemetry is surfaced in Reports/admin (M11), not inside the app.

**Feature areas:**
- A: employee features
- B: architecture and screens
- C: manager self-service and approvals
- D: offline, sync and push
- E: on-device security
- Auth (login, MFA, optional SSO, session/token management)

**Surfaces:**
- Punch: geo-fenced, via M3 + M4, with an optional selfie if enabled.
- Roster: upcoming shifts, swaps, open shifts (M5).
- Leave: balances, apply, track, team calendar (M6).
- Payslips and tax statements (M2).
- Attendance summary and regularisation (M3).
- Profile (as change requests), documents and credential/training expiry (M1, M9). The spec doesn't mention M12 here, but see section 7.
- Approvals for managers: leave, regularisation, swaps/open shifts, reimbursement.
- Announcements and staff directory (Company Admin / Core HR).
- Notifications.

## 2. Roles and permission keys

- **No new permissions.** There is no app-only permission. Every app action maps to an existing backend permission owned by the domain module. The spec names these examples: `attendance.punch.self`, `leave.apply.self`, `leave.approve`, `payslip.view.self` ("etc.").
- **Enforcement:** the gateway forwards the user's JWT and each module authorises against its own permissions and data scope (M7 RBAC). The gateway adds no privileges. Hiding UI is never the security boundary.

Capability matrix:

| Capability | Employee | Manager | HR/Admin |
|---|---|---|---|
| Punch; view own roster, leave, payslips, profile | self | self | self |
| Request leave / regularisation / swap | self | self | self |
| Update profile (as a change request) | self | self | self |
| Team present/absent and calendar | – | own team | by scope |
| Approvals inbox (leave, regularisation, swap, reimbursement) | – | own team | by scope |
| View others' sensitive data | – | – | only per backend scope |
| Admin/config | – | – | web console only (M7) |

- **Manager scope:** the inbox and team views are filtered server-side to the manager's team, by the owning modules.
- **Device binding:** actions carry the device/app token. Sensitive actions (for example viewing a payslip) may require the app to be unlocked (PIN or device biometric) first.

## 3. Data model (MongoDB, owned)

| Collection | Fields (as named in spec) | Indexes / uniqueness |
|---|---|---|
| `app_devices` | `device_id`, `employee_id`, `platform`, `app_version`, `status`, `last_seen` | (`employee_id` + `status`); **unique `device_id`** |
| `push_tokens` | `device_id`, `provider` (`fcm`/`apns`), `token`, `status` | (`device_id`); token lookup index |
| `app_sessions` | `employee_id`, `device_id`, `refresh_token_ref`, `issued_at`, `expires_at`, `revoked` | (`employee_id` + `revoked`); expiry index (TTL candidate) |
| `notification_prefs` | `employee_id`, `category`, `channels[]`, `quiet_hours`, `opt_out` | (`employee_id` + `category`) |
| `app_config` | `key`, `value`, `min_version`, `feature_flags`, `branding` | `key` |

- **Types are not given in the spec.** Reasonable inferences:
  - `revoked` and `opt_out` are booleans
  - `issued_at`, `expires_at` and `last_seen` are datetimes in UTC
  - `channels` is an array of strings
  - `status` enums are not enumerated. Something like active/revoked for devices and active/invalid for tokens is implied.
- **References:** `app_devices.employee_id` and `app_sessions.employee_id` reference Core HR. `push_tokens.device_id` references `app_devices`. `notification_prefs` drives the channel selection of the shared notification service (M7).
- **Client-side only (not server collections):**
  - `offline_queue`: offline actions with idempotency keys, kept in the secure local store.
  - Read cache: last-synced roster, balance and payslip, with a timestamp.
- **Read-through, never stored:** attendance events, roster assignments, leave requests/balances, payslips, profile/documents, performance/credentials. All are fetched live by `employee_id`.
- **Idempotency:** the punch key is `client_punch_id`. The server must remember keys, or rely on the owning module to dedupe. **The spec does not say which side stores processed keys**: OfflineSyncService "forwards idempotently", and Attendance de-duplicates.
- **Integrity:** no authoritative domain data here. A bug cannot corrupt attendance, leave or payroll.

## 4. State machines / lifecycles

The spec defines no formal state machines. The implied lifecycles are:

**Device** (`app_devices.status`)
- registered/active → revoked. Revoked by the user or IT via remote logout (`DELETE /app/devices/{id}`).
- A revoked device cannot act, and its local cache is wiped on next launch.
- Re-registering requires re-authentication.
- There is a "limited active devices" cap. The number is not specified.

**Session** (`app_sessions`)
- issued → refreshed (refresh rotation) → expired or revoked.
- Revoked by logout, remote logout, or forced re-auth per central policy (M7).

**Push token**
- registered on login → refreshed → pruned. Pruned when delivery fails or the token is invalid, or deregistered on logout or remote wipe.

**Offline queued action** (client)
- queued (with idempotency key and captured timestamp) → sent → server-acknowledged → cleared.
- The client clears an action only after the server acknowledges it.
- Replays happen in order and survive an app restart.

**App version**
- If below `min_version`, there is a forced-update hard block, signalled via `/app/config`.

Domain lifecycles (leave, swap and so on) belong to their modules. "Already actioned elsewhere" must show the current state.

## 5. API endpoints

Base: `/api/v1/app`. The table writes paths as `/app/...`; confirm whether the full path is `/api/v1/app/...`. All endpoints are JWT-authenticated. OpenAPI is auto-generated by FastAPI.

| Method | Path | Purpose | Permission |
|---|---|---|---|
| POST | `/app/auth/login` | Login (password, or SSO) | public |
| POST | `/app/auth/mfa` | OTP / MFA verification | partial-auth |
| POST | `/app/auth/refresh` | Refresh token rotation | refresh token |
| POST | `/app/auth/logout` | Logout: revoke session, deregister push | authenticated |
| POST | `/app/devices` | Register a device (binding) | authenticated; may require re-auth |
| DELETE | `/app/devices/{id}` | Revoke a device (remote logout) | self (own devices) / IT |
| PUT | `/app/push-token` | Register or update the push token | authenticated device |
| GET, PUT | `/app/notification-prefs` | Get/set per-category preferences | self |
| GET | `/app/config` | App config, feature flags, `min_version` (forced update) | authenticated (possibly pre-auth for min version) |
| GET | `/app/home` | Aggregated home: shift, punch state, balances, approvals, notifications | user token, passed through |
| GET | `/app/approvals` | Aggregated manager approvals inbox across modules | manager scope, via modules |
| POST | `/app/punch` | Punch: proxies to Attendance; idempotent via `client_punch_id` | `attendance.punch.self` |
| * | `/app/leave/*`, `/app/roster/*`, `/app/payslips/*`, `/app/profile/*` | Proxy to the owning modules | owning module's keys |

**Implied, but not in the API table:**
- a "list my devices" endpoint (users can see and revoke their devices)
- a notification centre with read/unread state and badge counts
- endpoints for the attendance summary/regularisation, performance and documents proxies
- the approve/reject relay
- an OfflineSyncService batch endpoint

**Conventions:**
- Aggregation fails soft: a down module yields that card in an error state, and no data is fabricated.
- Errors from proxied calls pass through the owning module's codes.
- Responses may be briefly cached "where safe".

## 6. Business rules and validations (spec section 16, numbered)

1. **Enforce, don't re-implement.** The owning module authorises and validates every action. The BFF never re-implements rules or grants permissions.
2. **RBAC pass-through.** Calls carry the user's token. The gateway adds no privileges.
3. **Device bound and authenticated.** Actions are accepted only from a registered, authenticated device. A revoked device cannot act.
4. **Idempotent offline actions.** Every offline action carries an idempotency key, and re-sends never duplicate (a punch posts to Attendance exactly once).
5. **Read-through, no duplicate store.** Data is cached for display only, marked, and advisory.
6. **Cache is advisory.** Cached data is never used as the basis for a binding decision. Actions validate against the live module.
7. **Deep links re-authorise.** Permission is re-checked when a deep link (for example from a push) is opened.
8. **Notifications respect scope and preferences.** Pushes go only to permitted recipients, honour preferences and quiet hours, and are sent once per recipient per event.
9. **Aggregation fails soft.** A failure degrades the card, not the screen.
10. **Forced update.** Below the minimum version the app blocks; a critical security fix means a hard block.
11. **Secure tokens.** Tokens are short-lived access tokens with refresh rotation, kept in Keychain/Keystore only. Nothing sensitive goes in logs.
12. **Remote revocation.** A device can be logged out server-side, and its cache wipes on next launch.
13. **No biometric attendance.**
14. **Consistency with web.** An action taken in the app produces the same record and the same audit as on the web.
15. **Sensitive-view audit.** Payslip and document views/downloads are audited by the owning module, including device/session context.

**Additional rules:**
- Payslip download uses a signed URL, and the user can access only their own payslip.
- Profile edits (for example phone or address) go as change requests to Core HR for HR approval. Core fields are not self-editable.
- Approve/reject carries a comment and is relayed to the owning module, which applies and audits it.
- Leave items in the inbox show coverage/balance context, read through from M5 and M6 and never recomputed.
- Deduplication is one push per recipient per event.
- A user with several devices receives pushes on all active ones.

## 7. Events and integrations

**Consumed** (to trigger push and invalidate caches):
- `roster.published`
- `leave.approved`
- `payslip.generated`
- `credential.expiring` (note: M12 emits `credential.expiring`)
- "etc."

**Emitted** (for audit/analytics): `app.device.registered`, `app.session.revoked`, `push.delivered`.

**Push trigger catalogue** (each owned by its source module):

| Source | Triggers |
|---|---|
| Leave | approved/rejected; awaiting your action |
| Shifts | roster published, shift changed, swap request/approval, open shift offered |
| Attendance | missed-punch reminder; regularisation approved |
| Payroll | payslip available |
| Performance | appraisal task due; goal assigned |
| Core HR / Company Admin | document expiring; policy acknowledgement required; broadcast |

- **Push flow:** M7's notification service renders from templates and dispatches. PushService delivers via FCM/APNs, honours preferences, dedupes and prunes invalid tokens. If push is undeliverable, M7 falls back to SMS/email per policy. Critical items (for example roster publish) may be non-optional.

**Integrations (read / send):**

| Module | App reads | App sends |
|---|---|---|
| Core HR (M1) | profile, org, documents, lifecycle status | profile-update and document requests |
| Attendance (M3) | punch state, daily/monthly status, hours, live present/absent board | punch (geo-fenced, offline-idempotent), regularisation |
| Devices & Kiosks (M4) | – | shared-kiosk punch capture (fallback channel) |
| Shifts (M5) | published roster, upcoming and open shifts, coverage | swap requests, open-shift pick-up, raise open shift |
| Leave (M6) | balances, history, holiday calendar, team calendar | apply; manager approve/reject |
| Payroll (M2) | payslips, YTD earnings/deductions (PDF), tax statements | none (view only) |
| Performance (M9) | goals, ratings, pending tasks, training status | self-assessment, task completion, nudges |
| Company Admin (M7) | auth/SSO, RBAC, policies, templates, config | device/push registration, policy acknowledgement, audit context |
| Reimbursement | approvals items | approve/reject |
| M11 Reports | – | the app surfaces role dashboards and delivered outputs (per M11); adoption telemetry feeds M11 |
| M12 Document & Compliance | per M12: view documents, credential expiry, sign/acknowledge, upload/renew | e-sign flows go through ESS |

Typed module clients: Attendance, Shifts, Leave, Payroll, Core HR, Performance. The spec lists no M12 or Reimbursement client; add them.

## 8. Background jobs / schedulers

The spec does not list jobs explicitly. Implied work:
- PushService delivery workers and invalid-token pruning when delivery fails.
- Event subscribers that consume module events for push and cache invalidation.
- Expired-session cleanup (via the `app_sessions` expiry index).
- OfflineSyncService processing queued batches.
- Missed-punch reminders are triggered by Attendance, not here.

## 9. Edge cases, security, privacy, non-functional

**Clock tampering**
- The server trusts its own receive time plus the captured monotonic/attested time, not the raw device clock. (Attendance applies this; the BFF must forward the captured timestamp.)
- Timestamps are stored in UTC; the owning module applies the facility timezone.

**GPS**
- Denied, inaccurate or suspected-spoofed GPS means the punch is flagged per Attendance rules, never silently accepted, and the user is told why.
- Location is used only at punch time and never tracked continuously.

**Auth and permissions**
- A token that expires mid-action triggers a silent refresh. If the refresh fails, the action is preserved and retried after re-login.
- A role revoked server-side returns 403 on the next call, and the app refreshes its menu from RBAC.

**Concurrency and links**
- An approval already actioned elsewhere returns its current state, not a duplicate action.
- A deep link to a deleted or forbidden record shows a graceful "not available".

**Offline and resilience**
- A partial sync or a killed app keeps the queue persisted; actions replay in order.
- Unexpected errors are logged without sensitive data and retried with backoff where safe.

**Uploads:** documents that are too large or of an unsupported type are rejected client-side. The limits are TBD.

**Security**
- TLS everywhere.
- MFA is an OTP. SSO goes via the hospital IdP (configured in M7), and an SSO failure falls back to password. A wrong OTP issues no token, and lockout applies.
- Optional root/jailbreak detection and OS-version checks (Confirm).
- No tokens, payslip figures or personal data in app or gateway logs.
- Aligns with data-protection law and with MDM where used.

**Non-functional:** fast cold start; minimal payloads; works on low-end devices and 2G/3G; AggregationService fans out in parallel; WCAG 2.1 AA; localisation and org timezone.

## 10. Open questions, "Confirm" items, biometric notes

**Open questions in the spec:**
- Platforms and minimum OS versions; whether a tablet layout is needed.
- MDM, and enforcement of managed-device policy (for example blocking payslip screenshots).
- Exactly which manager actions are allowed on mobile vs web-only.
- Offline retention window for cached payslips/roster, and whether offline payslip viewing is allowed at all.
- Root/jailbreak handling: block or warn (also marked "Confirm" in section 9).
- Which notification categories are mandatory.
- In-app document upload at launch, with size/type limits.
- Languages.

**Gaps found while digesting:**
- No limit is given for "limited active devices".
- No status enums for devices or tokens.
- Who stores idempotency keys, and for how long.
- Path prefix ambiguity (`/api/v1/app` + `/app/...`).
- Sample payloads are missing.
- No endpoints for listing devices, the notification centre (read/unread), or approval decisions.
- No offline batch endpoint is defined.
- No M12 client, although credential/document screens and e-sign live in ESS.
- The "Profile & documents" row cites M1/M9 for credential expiry, but M12 is the credential authority.

**Biometric:**
- The rule throughout is "no biometric attendance". Device biometrics (fingerprint/face) are used ONLY as an app-unlock lock alongside a PIN, and are never attendance evidence.
- The backend never receives biometric data, so no biometric fields should exist in any collection.
- The optional **selfie** at punch ("if enabled", owned by Attendance/Capture) is the only face-image capture mentioned. Confirm it is not used for face matching, so that it does not conflict with the no-biometric rule.
- Shared kiosks are the fallback for staff without smartphones (M4).
