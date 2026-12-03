# Attendance & Geo-fencing (Module 3) — Backend Implementation Digest

Source: 03-attendance-geofencing.txt (22 sections, read in full). Stack: FastAPI + Pydantic + Motor/MongoDB (GeoJSON, 2dsphere), Celery jobs, outbox. REST under `/api/v1`, JWT auth. Clients: React Native mobile (punch) and React web (boards, admin).
Note: the spec's sample JSON (`attendance_events` document shape, and the inside-fence and out-of-fence punch samples) is absent from the source; only headings remain.

---

## 1. Purpose and boundaries

**Owns:**
- **Work modes and geo-fences.** Five per-employee work modes: `office`, `work-from-home`, `hybrid`, `field`, `anywhere`. Facility fences, home locations and field zones.
- **Punch capture and validation.** Mobile GPS, web, or shared kiosk. The outcome is `accepted`, `flagged` or `rejected`.
- **Attendance processing.** Daily status against the rostered shift; late, early-out, half-day, overtime and night hours; LOP; cut-off and lock.
- **Regularisation and corrections.** Missed or wrong punches, flagged-punch approval, HR bulk correction.
- **Real-time monitoring.** Live presence board, coverage vs required headcount, punch-location map, exceptions, alerts.

**Does NOT own:**
- Employee, department, facility and reporting manager → Core HR.
- Shift definitions, the roster and required headcount → Shifts.
- Leave types, balances and approvals → Leave (Attendance reads approved leave).
- Pay calculation → Payroll. Attendance supplies payable days, OT, night hours and LOP.
- **Biometric devices: explicitly NOT used.**

**Non-goals:**
- No tracking between punches and no continuous location storage. Location is captured only at punch time, plus an optional selfie.
- Attendance does not decide pay.

## 2. Roles and permission keys

Roles: Super Admin, HR Manager, Dept Head/Manager, Employee.

**Permission keys:** `attendance.punch.self`, `attendance.view.team`, `attendance.regularize.approve`, `attendance.correct`, `geofence.manage`, `workmode.assign`, `attendance.lock`, `attendance.monitor`.
- Roles bundle permissions and may be facility-scoped.
- Regularisation approval follows the reporting line from Core HR.

| Action | Super Admin | HR Mgr | Dept Head | Employee |
|---|---|---|---|---|
| Punch in/out | – | – | – | Y (self only) |
| View own attendance | Y | Y | Y | Y |
| View team attendance | All | All | Own dept | – |
| Live monitoring board | All | All | Own dept | – |
| Raise regularisation | – | On behalf | On behalf | Y (self) |
| Approve regularisation | Y | Y | Y (own dept) | – |
| HR bulk correction | Y | Y | – | – |
| Configure geo-fences | Y | Y | – | – |
| Assign work mode | Y | Y | Request | – |
| Configure shift/grace/OT rules | Y | Y | – | – |
| Lock attendance period | Y | Y | – | – |
| View reports | All | HR scope | Dept scope | Self |
| View audit log | Y | Y (HR scope) | – | – |

Note: the matrix shows Super Admin, HR and Dept Head without self-punch. They are employees too, so they presumably punch under their own Employee role.

**Data scope:**
- Managers see only their department and its live board.
- Employees see only their own punches.
- HR sees all within assigned facilities.
- **Raw coordinates** are visible only to permitted roles. List APIs expose only a coarse status (inside/outside fence, accepted/flagged).

## 3. Data model (MongoDB)

Locations are stored as **GeoJSON** with a **2dsphere** index. The API accepts lat/lng. Timestamps are stored in UTC and rendered in the org timezone. Raw events are immutable; the daily record is derived.

| Collection | Key fields |
|---|---|
| geo_fences | `type` (facility/home/zone), `shape` (point+radius, or GeoJSON polygon), `facility_id` / `employee_id`, `effective_from` |
| work_mode_policies | `mode`, `location_rule`, `allowed_sources[]`, `on_failure` (reject/flag), `accuracy_threshold` |
| employee_work_mode | `employee_id`, `mode`, `home_fence_id`, `zone_fence_ids[]`, `schedule`, `effective_from` |
| attendance_events | `employee_id`, `timestamp`, `direction` (in/out), `source`, `location` (GeoJSON), `accuracy`, `mock_flag`, `validation` (accepted/flagged/rejected), `fence_id` (+ `client_punch_id`) |
| attendance_daily | `employee_id`, `work_date`, `shift_id`, `first_in`, `last_out`, `hours`, `status`, `ot_hours`, `night_hours`, `lop` |
| regularizations | `employee_id`, `work_date`, `requested_in/out`, `reason`, `evidence_ref`, `status`, `approver_id` |
| attendance_periods | `period`, `facility_scope`, `status` (open/locked), `locked_at` |

**Enums:**
- **Work mode:** office, work-from-home, hybrid, field, anywhere.
- **Source:** mobile app (GPS), web, shared kiosk.
- **Direction:** in, out.
- **Validation:** accepted, flagged, rejected. A `rejected` punch creates **no** attendance event; log it in the audit log or a security log. Note the schema still lists `rejected` as a value.
- **Daily status:** present, late, early-out, half-day, absent, on-leave, holiday, weekly-off.
- **Live board status:** present, absent, on-break, on-leave, not-yet-in, checked-out.
- **Period status:** open, locked.
- **Regularisation status:** pending, approved, rejected (implied).
- **Fence type:** facility, home, zone.

**Per-mode policy (defaults from the spec):**

| Mode | Location rule | Allowed sources | On failure |
|---|---|---|---|
| office | inside the assigned facility fence | mobile GPS, kiosk, web (on-site) | reject (or flag; configurable) |
| work-from-home | at/near the registered home (optional radius) | mobile GPS, web | flag |
| hybrid | office fence on office days, home on home days (schedule or roster) | mobile GPS, kiosk, web | reject on office day, flag on home day |
| field | within an assigned zone polygon, or geo-tagged at a valid visit point | mobile GPS | flag with captured point |
| anywhere | no restriction; location still logged | mobile GPS, web | always accept |

**Fence details:**
- A facility can have multiple fences (multi-building campus), as centre+radius or polygon.
- Home location is registered per employee, with an optional radius.
- Zones are polygons.
- Accuracy and anti-spoof settings (minimum accuracy, mock rejection, optional selfie per mode/role) are configurable.
- Fences and work-mode assignments are **effective-dated**.

**Work-mode assignment:**
- A default work mode can be set per designation/department. The spec does not name a storage collection for these defaults.
- Individual assignment is stored in `employee_work_mode`.
- The hybrid `schedule` comes from the roster or from a simple day pattern.

**Indexes:**
- geo_fences: 2dsphere on `shape`.
- attendance_events:
  - (employee_id + timestamp);
  - dedupe guard on (employee_id + direction + rounded timestamp);
  - add a unique index on `client_punch_id` (per employee) for idempotency.
- attendance_daily: **unique (employee_id + work_date)**; (facility + work_date) for boards and reports.
- employee_work_mode: (employee_id + effective_from).

**Integrity:**
- A punch and its validation are written atomically.
- Daily derivation is idempotent (recomputed from events).
- A locked period makes its dailies immutable.

**Referencing:** `employee_id` → Core HR; `shift_id` → Shifts; `fence_id` → geo_fences.

**Implied but unnamed:** config for grace, break, half-day threshold, OT rule/multiplier and regularisation limits; OT approval records; selfie storage; audit log; outbox.

## 4. State machines and lifecycles

**Punch validation pipeline** (GeoValidationService; deterministic, all thresholds from config):
1. Resolve the work mode effective on the punch date/time (WorkModeResolver), and the relevant fences (facility/home/zone).
   - A mid-day transfer uses the fence effective at punch time.
   - Hybrid picks office or home by the day's schedule.
2. Check the source is in the mode's `allowed_sources`.
3. Anti-spoof:
   - `mock_flag` or device spoof signals → **reject** (`MOCK_LOCATION`), log the attempt, and alert HR on repeated attempts.
   - Accuracy worse than the threshold → reject or flag (`LOW_ACCURACY`).
4. Location test:
   - Polygon fences: point-in-polygon via `$geoWithin`.
   - Point+radius fences: haversine distance ≤ radius (`$near` / `$geoWithin` `$centerSphere`).
5. Apply the mode's `on_failure`. The outcome is accepted, flagged (routed to the manager) or rejected (`OUTSIDE_GEOFENCE`).
6. Persist the event with its validation and matched `fence_id`. Emit `attendance.punched` and/or `attendance.exception`. Incrementally update `attendance_daily`.

**Flagged punch:** flagged → manager approves (counts as attendance) or rejects (time treated as not worked).

**Regularisation:**
- Raised by the employee (or HR/manager on behalf) with corrected in/out times, reason and optional evidence → pending.
- The reporting manager sees the original punch data, location status and the requested change, then approves or rejects with a reason.
- On approval the daily record is recomputed, the original punches are kept as overlay, and `attendance.regularized` is emitted.
- Self-approval is forbidden.
- On a locked period, the correction becomes an adjustment in the next open period.

**Attendance period:** open → (cut-off, then manager/HR review) → **locked** (`attendance.period.locked`). There is no unlock; later changes are adjustments in the next open period.

**Overtime:** candidate (hours beyond shift end, or on a weekly-off/holiday) → approved per the configured rule and multiplier → passed to payroll. Unapproved extra time is not paid as OT.

**Daily status derivation:**
- first-in/last-out form the session; intermediate punches collapse.
- Status is judged against the rostered shift and configured grace:
  - late = in after grace;
  - early-out = out before grace;
  - half-day = hours below threshold;
  - absent = no valid punch and no leave/holiday/weekly-off;
  - on-leave comes from Leave.
- Hours = in to out, minus unpaid breaks.
- Night hours are tagged.
- A shift crossing midnight forms **one session on the shift's business date**.

## 5. API endpoints (all under `/api/v1`)
| Method & path | Purpose | Permission |
|---|---|---|
| POST /attendance/punch | Submit check-in/out with location; returns the validation result; idempotent via `client_punch_id` (a duplicate returns the same event) | attendance.punch.self |
| GET /attendance/me | My attendance (period) | self |
| GET /attendance/team | Team attendance (manager scope) | attendance.view.team |
| GET /attendance/live | Live presence board (dept/facility) | attendance.monitor |
| POST /attendance/regularizations | Raise regularisation (self or on behalf) | self / HR / manager |
| POST /attendance/regularizations/{id}/approve | Approve or reject | attendance.regularize.approve |
| POST /attendance/correct | HR bulk correction (open periods only) | attendance.correct |
| POST /attendance/periods/{period}/lock | Lock an attendance period | attendance.lock |
| GET/POST/PATCH /attendance/geofences | Manage geo-fences | geofence.manage |
| GET/POST /attendance/work-modes | Manage work-mode policies | workmode.assign / admin |
| PUT /employees/{id}/work-mode | Assign an employee's work mode (home, zones, schedule, effective date) | workmode.assign |
| GET /attendance/reports/{key} | Registers, late/early, OT, coverage, work-mode summary | scoped |

**Punch request fields:** timestamp (client-captured), direction, source, lat/lng, accuracy, `client_punch_id`, mock flag / device signals, and an optional selfie.

**Error codes:** `OUTSIDE_GEOFENCE`, `MOCK_LOCATION`, `LOW_ACCURACY`, `NO_SHIFT`, `PERIOD_LOCKED`, `FORBIDDEN`.

**Missing from the list but required by the features:**
- Flagged-punch approve/reject.
- OT approval.
- Punch-location map data (permissioned).
- Exceptions dashboard.
- Regularisation list/inbox.
- Shift/grace/OT rules config.
- Work-mode change requests from Dept Heads.

## 6. Business rules and validations
1. **Work mode governs location.** Every punch is validated against the work mode active for that employee on that date, using the correct fence.
2. **Three outcomes only.** Nothing outside the rules is silently accepted. "Reject" means no event is created; "flag" means an event is created and routed for approval.
3. **Anti-spoof.** A mock location is rejected and logged. Below the accuracy threshold, the punch is rejected or flagged per config.
4. **Anywhere captures but never blocks.**
5. **One session per day.** First-in/last-out. Duplicate or rapid punches are de-duplicated within a short window; the window size is not specified, so make it configurable.
6. **Idempotent punches.** A repeated `client_punch_id` returns the existing event.
7. **Shift-based judgement.** Late, early, half-day and OT are judged against the rostered shift plus grace. No shift → flagged for setup (`NO_SHIFT`), never guessed.
8. **Night across midnight** is one session on the business date.
9. **LOP.** No valid punch and no approved leave/holiday/weekly-off means absent (LOP), subject to regularisation.
10. **OT needs approval.**
11. **Cut-off lock.** Locked dailies are immutable. A punch or edit into a locked period returns `PERIOD_LOCKED`.
12. **Regularisation is audited.** Originals are retained, corrections are overlays, and self-approval is not allowed. A monthly cap is configurable; exceeding it blocks the request (Confirm).
13. **No continuous tracking.**
14. **Data scope and masking.** Coordinates are excluded from list APIs.
15. **Effective dating.** Work-mode and fence changes never alter past attendance.

**Further rules:**
- **payable_days = present + paid_leave + holidays + weekly_off − LOP.** These figures, plus OT and night hours, are what Payroll reads.
- Grace, break, half-day threshold and OT rules are configuration, not hard-coded.
- **GPS unavailable or permission denied.** The GPS punch is blocked. Offer kiosk or web where allowed. A location-less office punch is never valid.
- **Offline sync.** The server validates using the captured client timestamp, checks it against server time, and flags large skew (possible tampering).
- **HR bulk correction** only applies to open periods, for documented situations (outage, mass off-site event), and is always audited.
- **Coverage** uses required headcount from the roster. With no roster for a slot, coverage is not asserted.
- **A missing check-out** leaves the session open and flagged, prompts the employee, and is resolved by regularisation.
- **A missing hybrid schedule** falls back to the configured default mode (Confirm).

## 7. Events and integrations

**Emitted** (via the outbox):

| Event | When | Consumers |
|---|---|---|
| attendance.punched | Valid punch recorded | Monitoring, Audit |
| attendance.exception | Out-of-fence / mock / no-show / missing punch | Monitoring, manager alerts |
| attendance.regularized | Regularisation approved | Payroll (recompute input), Audit |
| attendance.daily.updated | A daily record changes | Reports/Dashboards |
| attendance.period.locked | Period locked | Payroll (pulls payable days/OT/night/LOP) |

**Consumed / read:**
- **Core HR:** reads employee, department, facility (for the geo-fence) and reporting manager. Reacts to `employee.activated`, `employee.transferred` (new facility fence), `employee.suspended` and `employee.separated`. The Core HR spec lists activated/transferred/suspended; this spec says transfer/suspend/separate.
- **Shifts:** reads the rostered shift per employee/day and the required headcount. It may also supply the hybrid office/home schedule. Shifts also blocks rostering for expired credentials, which indirectly affects attendance. No Shifts event names are given.
- **Leave:** reads approved leave, so leave days are not counted absent.

**Outputs:**
- Payroll: payable days, OT, night hours and LOP, on period lock.
- Reports/Dashboards: daily status, coverage, exceptions, work-mode summary.

**User notifications** are async, with a dedupe key and retries. No-show and coverage alerts are time-sensitive.

| Notification | Recipients | Channels |
|---|---|---|
| Punch flagged | Employee and manager | Push, in-app |
| Missed check-out / forgot to punch | Employee | Push |
| No-show | Manager | Push, in-app |
| Coverage below minimum | Manager / superintendent | In-app, email |
| Regularisation pending | Manager | In-app, email |
| Regularisation decided | Employee | Push, in-app |
| Period locked | HR / payroll | In-app |

## 8. Background jobs
1. **Daily derivation job.** Recomputes `attendance_daily` from events + roster + approved leave. Idempotent. Also runs incrementally on each punch.
2. **No-show / exception detector.** Rostered but not punched past grace; missing check-outs; late arrivals. Raises `attendance.exception` and alerts. Must be near-real-time.
3. **Coverage monitor.** Compares present vs required headcount per active shift and alerts when below minimum.
4. **Location retention minimisation.** After the configured period, drop precise coordinates and keep only inside/outside status.
5. **Repeated-spoof detector** → alert HR.
6. **Report exports and scheduled emails.**
7. **Notification dispatch** and the **outbox relay**.
8. **Live board updates** via polling or websocket.

## 9. Edge cases, security and privacy, non-functional points
- **Location is sensitive personal data:**
  - captured at punch time only (never in the background);
  - purpose-limited to punch validation;
  - consent and transparency in the app (OS permission);
  - minimised exposure: precise coordinates only in the permissioned map and permissioned location export.
- **Encryption** in transit (TLS) and at rest. Selfies, if enabled, are stored privately.
- **Logs** never contain raw coordinates or secrets.
- **Audit** every punch (including its validation result), regularisation request and decision (before/after), fence and work-mode change, and export. Each entry records actor, timestamp and IP. The log is immutable and exportable.
- **Timezones.** Store UTC, render in the org timezone, judge against the shift's local time.
- **Map** shows punch points only; never a movement trail.
- **Viewing another employee's punches** returns `FORBIDDEN`, with no coordinate leakage.
- **Compliance:** GDPR / DPDP / DISHA principles.
- **Performance.** The mobile app must work on low-end devices and poor networks. Never lose a punch; the offline queue syncs on reconnect.
- **QA scope.** All five modes, polygon vs radius, accuracy, mock rejection, offline idempotency, night shifts, OT accuracy, lock immutability, location privacy. Field-test real GPS on devices before go-live.
- **Reports:**
  - daily register/muster;
  - late/early;
  - absenteeism;
  - OT;
  - work-mode summary;
  - geo-fence exceptions;
  - coverage;
  - monthly grid (P/A/L/H/WO);
  - regularisation;
  - punch-location export (permissioned; the only report with precise coordinates).

## 10. Open questions / Confirm items, and biometric / inconsistency notes
Confirm list from the spec:
1. Work-mode policies: the rule per mode, default assignment, and office out-of-fence reject vs flag.
2. Default radius per facility and the minimum GPS accuracy threshold.
3. WFH home registration, and whether a radius applies.
4. Field zones: how they are defined, and whether out-of-zone is flagged or blocked.
5. Hybrid schedule source (roster vs pattern) and the fallback when missing.
6. Mock-location handling (reject only, or reject + escalate) and GPS-drift tolerance.
7. Selfie capture on or off (default **off**), and for which modes/roles.
8. Grace minutes, half-day threshold, break deductions, OT multiplier and approval.
9. Cut-off and lock boundaries, aligned to payroll.
10. Monthly regularisation cap, and who approves.
11. Location retention period before minimisation.
12. **Kiosk usage:** whether shared kiosks are deployed and **how staff identify themselves there**.

**Biometric / "no biometric attendance" check:**
- The spec explicitly states **"no biometric hardware is used"** and lists "Biometric devices — not used" as out of scope. This is consistent with the requirement.
- **Potential conflict 1: optional selfie at punch.** A selfie is a facial image. If it is ever used for face matching or recognition, it becomes biometric processing. Keep the selfie as a stored photo for manual review only, default off, and confirm with the client.
- **Potential conflict 2: kiosk identification is unspecified.** Kiosk login must not use a fingerprint or face scan. Use badge, QR, PIN or employee-code login, and confirm.
- "Device signals spoofing" means OS mock-location flags, not biometrics.

**Other inconsistencies:**
- **Rejected punches.** The validation enum includes `rejected`, but rejected punches create no event. Decide where rejected attempts are logged; "logged" is needed for spoof detection.
- **Payable-days formula.** This module includes weekly_off. Payroll's glossary omits it. Align them.
- **Core HR event list mismatch.** Core HR says Attendance reacts to activated/transferred/suspended; this spec says transfer/suspend/separate. Subscribe to all four.
- **Who punches.** The roles matrix gives only Employee the punch action. Managers and HR also punch as employees.
- **Missing endpoints.** OT approval, flagged-punch approval and the map/exception endpoints are described but not listed.
- **Missing sample JSON** for the punch and attendance_events shapes.
