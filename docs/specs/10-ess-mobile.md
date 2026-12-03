# Module 10 — Employee Self-Service (ESS) & Mobile App — Frontend Digest

Source: `specs/10-ess-mobile.txt` (all 676 lines read). Route names below are suggested route-style labels; the spec names screens/areas, not URLs.

## 1. Purpose
The day-to-day surface for staff and managers: punch, roster, leave, payslips, profile/documents, approvals and notifications on Android/iOS (React Native) plus a matching web ESS portal (React). It is a **presentation and aggregation layer only** — a client over the owning modules' APIs via a thin BFF (`/api/v1/app`). It owns no domain logic or records; it stores only device/session/push/prefs/app-config data.

## 2. Roles & permissions
- **No new permissions.** Every app capability maps to an existing backend permission defined by the owning module. Named examples: `attendance.punch.self`, `leave.apply.self`, `leave.approve`, `payslip.view.self` ("etc." — the full list lives in the owning modules).
- Enforcement is server-side on every call (Module 7 RBAC + data scope). "Hiding UI is never the security boundary — the API is." The BFF aggregates only what the user may see.

| App capability | Employee (self) | Manager | HR / Admin |
|---|---|---|---|
| Punch; view own roster/leave/payslips/profile | yes (self) | yes (self) | yes (self) |
| Request leave / regularisation / swap | yes (self) | yes (self) | yes (self) |
| Update profile (as a change request) | yes (self) | yes (self) | yes (self) |
| Team present/absent & calendar | – | yes (own team) | By scope |
| Approvals inbox (leave/regularisation/swap/reimbursement) | – | yes (own team) | By scope |
| View others' sensitive data | – | – | Only per backend scope |
| Admin/config | – | – | Web console only (Module 7) — never in the app |

- Data scope: employees = self; managers = own team (inbox and team views scope-filtered server-side); HR/Admin = by their backend scope.
- Device binding: actions carry the device/app token; sensitive actions may require app unlock (PIN/biometric).
- Role revoked server-side → next call returns forbidden → UI removes the screen and refreshes the menu from RBAC.

## 3. Screens / pages

### 3A. Web ESS (React) — "the same self-service for staff at a desk"
Spec lists: profile, attendance, leave, payslips, documents, approvals — same role model, responsive layout, consumes the same BFF. Implied web screens (mirroring mobile):
- **/ess/home** (all) — home dashboard: today's shift + punch state, leave balance, latest payslip, pending approvals (managers), recent notifications. One BFF call (`GET /app/home`); each card fails soft (partial state).
- **/ess/attendance** (all, self) — monthly attendance calendar (present/absent/leave/holiday), hours, overtime, late/early marks; action: raise regularisation. (Web punch: Module 3 supports web punch per Assumptions — "mobile GPS, web, shared kiosk".)
- **/ess/roster** (all, self) — upcoming shifts, swaps, open shifts; actions: request swap, volunteer/pick up open shift.
- **/ess/leave** (all, self) — balances per type, applied/approved history, upcoming holidays, team calendar; action: apply leave.
- **/ess/payslips** (all, self) — current + historical payslips, YTD earnings/deductions, tax statements; action: download PDF (signed URL). Empty state "no payslip yet".
- **/ess/profile** (all, self) — profile view; edit phone/address etc. submits a change request to Core HR (core fields not self-editable).
- **/ess/documents** (all, self) — personal + issued documents and expiry status; credential/training expiry.
- **/ess/performance** ("My performance") — goals, ratings, pending tasks, training/certification status (from Performance).
- **/ess/approvals** (Manager; HR by scope) — unified approvals inbox (see 3B).
- **/ess/team** (Manager; HR by scope) — team present/absent, team leave calendar, coverage.
- **/ess/notifications** — notification history, read/unread.
- **/ess/settings/notifications** — per-category preferences, quiet hours (where policy allows).
- **/ess/settings/devices** — "the user can see and revoke their devices".
- **Announcements & directory** — hospital notices; staff directory within permission (Company Admin / Core HR).
- Auth: login, OTP/MFA, SSO, forgot password.

### 3B. Mobile app (React Native)
Navigation: bottom tabs **Home, Attendance/Roster, Leave, Profile** + a **Manager** tab when applicable; deep links route to specific screens.

| Area | Screens | Notes |
|---|---|---|
| Auth | Login, OTP/MFA, SSO, forgot password, biometric/PIN unlock | SSO failure falls back to password; wrong OTP/lockout handled |
| Home | Role dashboard: today's shift, one-tap punch, balances, approvals, notifications | Assembled by BFF in one call; manager sees pending approvals |
| Attendance | Punch (map/GPS), attendance history, regularisation | Optional selfie if enabled; accepted/flagged result shown instantly; poor GPS → guided retry |
| Roster | My shifts, swap request, open shifts | Change alerts; swap rejected by Shifts shows reason |
| Leave | Balances, apply, requests, team calendar | Shows days charged + status; insufficient balance blocked by Leave |
| Payroll | Payslips, tax statements (download) | Re-prompt app lock before viewing payslip |
| Profile | Profile, documents, credential/training expiry | Change requests; expiry push deep-links here |
| Manager | Approvals inbox, team present/absent, coverage | Scope-filtered to own team |
| Notifications | List + deep-link targets | Read/unread, badge counts |
| System | Forced-update screen, offline banner, "not available" screen | From `/app/config` min_version |

**Approvals inbox (manager)**: single list aggregating leave, attendance regularisation, shift swaps/open shifts, reimbursement (Section 19 also mentions appraisals in the pending count). Each item deep-links to detail with decision context: coverage/roster impact (from Shifts), balance (from Leave). Actions: Approve / Reject with comment. If already actioned elsewhere → show current state ("already approved").
**Team view**: present/absent now (from Attendance live board), team leave calendar (Leave), coverage indicators for current shift where a roster exists (Shifts). On-the-go actions: raise an open shift for cover; nudge a pending self-assessment or overdue training (links to Performance).

UI states (both): loading skeletons, empty, error (retry), offline/cached ("last updated"), partial (one card failed while others load), success toasts, forced-update screen. Queued-action indicators; automatic sync on reconnect.

## 4. Forms
The spec does not define field-level schemas for domain forms (those live in owning modules). Forms implied:
- **Login**: credentials (username/password) → **OTP/MFA** code; or **SSO** via hospital IdP. Wrong OTP → rejected, no token, retry allowed; lockout handled.
- **Forgot password** (named, no fields given).
- **App lock setup** (mobile): PIN or device biometric; configurable auto-lock after inactivity.
- **Punch**: no user fields — sends location (+ optional selfie if enabled), captured timestamp, `client_punch_id` (idempotency key).
- **Apply leave**: proxied to Leave (`/app/leave/*`); fields per Leave spec. App displays days charged and status.
- **Regularisation request**: proxied to Attendance.
- **Swap request / open-shift pick-up**: proxied to Shifts.
- **Profile change request**: e.g. phone, address; core fields not self-editable.
- **Approval decision**: Approve/Reject + comment.
- **Notification preferences**: per `category`: `channels[]`, `quiet_hours`, `opt_out` (critical categories may be non-optional).
- **Document upload** (if in scope — open question): reject too large / unsupported type client-side before transfer.

## 5. Entities & fields
Server collections owned (MongoDB):
- `app_devices`: `device_id` (unique), `employee_id`, `platform`, `app_version`, `status`, `last_seen`
- `push_tokens`: `device_id`, `provider` (`fcm` | `apns`), `token`, `status`
- `app_sessions`: `employee_id`, `device_id`, `refresh_token_ref`, `issued_at`, `expires_at`, `revoked`
- `notification_prefs`: `employee_id`, `category`, `channels[]`, `quiet_hours`, `opt_out`
- `app_config`: `key`, `value`, `min_version`, `feature_flags`, `branding`

Client-side only: `offline_queue` (punch, drafts with idempotency keys, in secure local store until server acks); read cache (last-synced roster/balance/payslip with timestamp).

Read-through (not stored): attendance events, roster assignments, leave requests/balances, payslips, profile/documents, performance/credentials — fetched live by `employee_id`.

Status enums: none defined in this spec (device `status` values not enumerated). Punch result: "accepted / flagged" (or rejected) as returned by Attendance. Domain statuses (leave, swap, etc.) come from owning modules.

## 6. Workflows / scenarios
- **S1 Login + MFA**: credentials + OTP (or SSO) → tokens in secure store → device bound → home loads in one BFF call. Wrong OTP/lockout handled; SSO failure → password fallback. On login the app registers its push token.
- **S2 Punch**: tap punch-in → location sent to Attendance → geo-fence validated → accepted/flagged shown instantly. Offline → queued (S9); poor GPS → guided to retry. Outside fence → flagged/rejected with clear reason, never silently accepted.
- **S3 Roster swap**: My Roster → request swap → goes to Shifts → status tracked; rule-breaking swap rejected with reason.
- **S4 Apply leave**: check balance → apply → Leave records → show days charged & status; insufficient balance blocked with clear message.
- **S5 Download payslip**: Payslips → download latest via signed URL; own only; audited. Empty state if none.
- **S6 Profile update**: edit phone/address → change request to Core HR for HR approval.
- **S7 Credential-expiry push**: e.g. licence/training expires in 45 days → tap → deep link to credential/training screen (permission re-checked).
- **S8 Manager approves leave**: inbox → sees coverage impact → approve → Leave records → applicant notified. Only own team visible.
- **S9 Offline punch sync**: queued with idempotency key → syncs on reconnect → no duplicate; re-sent batch returns same result.
- **S10 Lost phone**: remote logout (token revoked) → cache wiped on next launch → re-registration requires re-auth.
- **S11 Low connectivity**: cached roster/balance/payslip with "last updated"; actions queue; stale data never used for binding decision.
- **S12 Forced update**: version < minimum → forced-update prompt, app blocks; critical security fix → hard block.
- **Sync**: on reconnect flush queue in order; each action has idempotency key; server acknowledges each before client clears it. Read data refreshes on open and on pull-to-refresh.
- **Token expiry mid-action**: silent refresh; if refresh fails, preserve the in-progress action and retry after re-login.

## 7. API endpoints (BFF, base `/api/v1/app`, JWT)
| Method & path | Purpose | Who |
|---|---|---|
| POST `/app/auth/login` · `/app/auth/mfa` · `/app/auth/refresh` · `/app/auth/logout` | Auth, MFA, token refresh, logout | All |
| POST `/app/devices` · DELETE `/app/devices/{id}` | Register / revoke a device | All (own devices) |
| PUT `/app/push-token` | Register/update push token | All |
| GET/PUT `/app/notification-prefs` | Notification preferences | All |
| GET `/app/config` | App config, feature flags, min version (forced-update signal) | All |
| GET `/app/home` | Aggregated home (shift, punch state, balances, approvals, notifications) | All (approvals card for managers) |
| GET `/app/approvals` | Aggregated manager approvals inbox across modules | Manager / HR by scope |
| POST `/app/punch` | Punch, proxies to Attendance; idempotent via `client_punch_id` | All (`attendance.punch.self`) |
| `* /app/leave/*` · `/app/roster/*` · `/app/payslips/*` · `/app/profile/*` | Proxies to owning modules | Per module RBAC |

Conventions: aggregation endpoints fail soft (failed module's card shows error, rest render); proxied errors pass through owning module codes; OpenAPI auto-generated by FastAPI. The spec headings "Sample — aggregated home dashboard" and "Sample — punch (proxied, idempotent)" have no body in the export (payload shapes not available).

## 8. Business rules & validations affecting the UI
- Never re-implement validation (balance, geo-fence, roster rules); display the owning module's result/error.
- Cached data is advisory: mark "last updated"; never use as basis for a binding decision; actions always hit live APIs.
- Punch: double-tap/retry must produce one punch (reuse same `client_punch_id`); disable/guard punch button while in flight.
- Deep links re-authorise; forbidden/deleted target → graceful "not available".
- Forced update: block entire app when below `min_version`.
- Sensitive views (payslip, documents): re-prompt app lock before opening (mobile); views/downloads audited by owning module.
- Profile: core fields not self-editable — render read-only; edits create a change request.
- Tokens only in secure store (mobile Keychain/Keystore); nothing sensitive in logs; no tokens, payslip figures or personal data in app logs.
- Location used only at punch time, never tracked continuously.
- Approval already actioned elsewhere → show current state, no duplicate action.
- Document upload: client-side size/type rejection before transfer.
- Accessibility: large tap targets (gloved/quick punching), screen-reader labels, dynamic type, high contrast, WCAG 2.1 AA, local languages, org timezone.

## 9. Integrations with other modules
| Module | App reads (shows) | App sends (routes) |
|---|---|---|
| Core HR | Profile, org, documents, lifecycle status | Profile-update and document requests |
| Attendance (M3) | Punch state, daily/monthly status, hours | Punch in/out (geo-fenced, offline-idempotent), regularisation |
| Attendance Devices & Kiosks (M4) | — | Shared-kiosk punch capture (fallback channel) |
| Flexible Shift & Roster (M5) | Published roster, upcoming shifts, open shifts, coverage | Swap requests, open-shift pick-up, raise open shift |
| Leave (M6) | Balances, history, holiday calendar, team calendar | Leave apply; manager approve/reject |
| Payroll (M2) | Payslips, YTD earnings/deductions (PDF), tax statements | — (view/download only) |
| Performance (M9) | Goals, ratings, pending tasks, training status | Self-assessment, task completion |
| Company Administration (M7) | Auth/SSO, RBAC, policies, templates, config, announcements | Device/push registration; policy acknowledgement; audit context |
| Reimbursement | Approvals inbox items | Approve/reject |

## 10. Notifications & events
Push triggers (owned by each module): Leave — request approved/rejected, approval awaiting action; Shifts — roster published, shift changed, swap request/approval, open shift offered; Attendance — missed-punch reminder, regularisation approved; Payroll — payslip available; Performance — appraisal task due, goal assigned; Core HR/Company Admin — document expiring, policy acknowledgement required, broadcast.
- Each carries a deep link to the exact screen (e.g. "leave approved" opens that leave request); re-check authorisation.
- In-app notification centre with read/unread history; badge counts reflect pending actions.
- One push per recipient/event; per-category opt-in + quiet hours; critical items (e.g. roster publish) may be non-optional.
- Multi-device: push to all active devices; logout/remote-wipe deregisters token. Fallback SMS/email via shared service.
- App never invents notification content; templates/localisation in Company Admin.
- BFF consumes `roster.published`, `leave.approved`, `payslip.generated`, `credential.expiring`; emits `app.device.registered`, `app.session.revoked`, `push.delivered`.

## 11. Reports / dashboards / widgets
Employee-facing (self only): My attendance (month calendar present/absent/leave/holiday, hours, late marks); My leave (balances per type, history, upcoming holidays); My payslips (current/historical, YTD, PDF); My roster; My performance (goals, ratings, pending tasks, training/certification status); My documents (personal + issued, expiry status).
Manager (if permitted): pending approvals count (leave, swaps, regularisations, appraisals); team-on-leave today / roster coverage glance.
Admin telemetry (active devices, version spread, login success, push delivery/opt-in, offline-sync failures, crash/ANR) is shown in the Reports/admin module, not in the app. No metric computed on device; exports generated by owning module.

## 12. Edge cases & error states
- Offline punch queued; app killed mid-queue → queue persisted, replay in order.
- Stale cache → "last updated" marker, silent refresh.
- Clock tampering → server uses its own time; GPS denied/inaccurate/spoof suspected → flagged, user told why.
- Timezone/DST travel → UTC stored, facility timezone applied by owning module.
- Token expired mid-action → silent refresh / preserve + retry after re-login.
- Role revoked → forbidden → remove screen, refresh menu.
- Lost device → tokens invalidated, cache cleared on next contact.
- Forced update / unsupported OS → block with update prompt.
- Approval already actioned → show current state.
- Deep link to deleted/forbidden record → "not available", no crash.
- Upload too large/unsupported → client-side rejection with message.
- Aggregation partial failure → card-level error with retry; never fabricate data.
- Unexpected server errors → plain-language message + safe next step; retry with backoff where safe.

## 13. Open questions / Confirm items
- Root/jailbreak detection: warn or restrict/block? (marked Confirm)
- Platforms, minimum OS versions; tablet layout required?
- MDM in use; enforce managed-device policies (e.g. no screenshots of payslips)?
- Exact list of manager actions on mobile vs web-only.
- Offline retention window for cached payslips/roster; is payslip viewing allowed offline at all?
- Which notification categories are mandatory by policy?
- In-app document upload (certificates) in scope at launch; size/type limits.
- UI languages/localisation.
- Limit on number of active devices is stated ("limited active devices") but no number given.

## 14. Inconsistencies noticed
- Biometrics: all mentions are compliant (device biometrics only to unlock the app; "no biometric attendance" repeated). However "optional selfie if enabled" on geo-fenced punch (Section 5) is a face-image capture at punch — confirm it is not used for face matching, to stay consistent with the no-biometrics rule.
- Credential/training expiry is attributed to Core HR (M1) and Performance (M9); Module 12 (Document & Compliance) is the credential authority but is never referenced here — My documents / credential screens should probably read from Module 12 (`/api/v1/compliance`), and e-sign/acknowledge is listed in Module 12 as an ESS feature but absent from this spec's screen map.
- Section 15 table includes "Attendance Devices and Kiosks" naming; Section 5 calls it "Capture (M4)".
- The two "Sample" payload blocks (home dashboard, punch) are empty in the export; Section 6 references an architecture description but no diagram content.
- Reimbursement appears in the approvals inbox but has no owning module listed in the integration table.
- Approvals inbox list (Section 7) omits appraisals, but the manager pending-approvals count (Section 19) includes appraisals.
- Header "As of · Prepared by" is blank.
