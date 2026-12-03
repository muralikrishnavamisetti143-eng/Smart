# Attendance & Geo-fencing — Frontend Digest (Module 3)

## 1. Purpose
Records when and where each employee works: punches from the mobile app (GPS), web, or shared kiosk are validated against the employee's **work mode** (office, work-from-home, hybrid, field, anywhere) and geo-fences, then processed against the rostered shift into daily status, overtime, payable days and LOP for Payroll, plus live presence/coverage boards for managers. No biometric hardware; location captured only at punch time (no continuous tracking).

## 2. Roles & permissions
| Action | Super Admin | HR Manager | Dept Head / Manager | Employee |
|---|---|---|---|---|
| Punch in/out (self) | – | – | – | ✓ (self only) |
| View own attendance | ✓ | ✓ | ✓ | ✓ (self) |
| View team attendance | All | All | Own dept | – |
| Live monitoring board | All | All | Own dept | – |
| Raise regularisation | – | On behalf | On behalf | ✓ (self) |
| Approve regularisation | ✓ | ✓ | ✓ (own dept) | – |
| HR bulk correction | ✓ | ✓ | – | – |
| Configure geo-fences | ✓ | ✓ | – | – |
| Assign work mode | ✓ | ✓ | Request | – |
| Configure shift/grace/OT rules | ✓ | ✓ | – | – |
| Lock attendance period | ✓ | ✓ | – | – |
| View reports | All | HR scope | Dept scope | Self |
| View audit log | ✓ | ✓ (HR scope) | – | – |

**Permission codes:** `attendance.punch.self`, `attendance.view.team`, `attendance.regularize.approve`, `attendance.correct`, `geofence.manage`, `workmode.assign`, `attendance.lock`, `attendance.monitor`. Roles bundle them, may be facility-scoped; regularisation approval follows the Core HR reporting line.

**Data scope:** Managers see only their department's staff (and its live board); employees only own punches/attendance; HR all within assigned facilities. Punch coordinates visible only to permitted roles and **never exposed in list APIs** beyond coarse status (inside/outside fence; accepted/flagged). Precise map is permissioned; non-permitted viewers see masked location.

## 3. Screens / pages
Common states: loading skeletons, empty, error (retry), offline indicator (mobile), masked location for non-permitted viewers. Web keyboard-navigable, WCAG 2.1 AA; dates/times localised in the **organisation timezone**.

### Web (React) — managers / HR
**/attendance/live — Live board** (Super Admin, HR all; Dept Head own dept; `attendance.monitor`)
- Per department/facility real-time list/grid of staff with status: present, absent, on-break, on-leave, not-yet-in, checked-out.
- Coverage: current headcount vs required headcount for the active shift (from Shifts roster), warning when below minimum; if no roster for the slot, coverage not asserted.
- Filters: department, designation, shift, work mode.
- Updates via polling/websocket.

**Exceptions dashboard** (part of monitoring) — live list: no-shows (rostered, not punched past grace), late arrivals, flagged punches awaiting approval, missing check-outs, out-of-fence attempts. Each links to an action: approve regularisation, contact employee, arrange cover.

**/attendance/team — Team attendance** — per-employee daily grid; drill into punches (scoped).

**/attendance/regularizations — Regularisation inbox** — approve/reject with original vs requested side-by-side; manager sees original punch data, location status (coarse) and requested change; includes flagged-punch approvals. Reject requires reason.

**/attendance/geofences — Geo-fence admin** (`geofence.manage`) — draw/edit facility fences (centre + radius or polygon; multiple fences per campus) and field zones (polygons) on a map; set radius; effective dating.

**/attendance/work-modes — Work-mode assignment** (`workmode.assign`) — assign mode, home location (+ optional radius), zones, hybrid schedule, effective date; defaults per designation/department.

**/attendance/map — Punch-location map** (permissioned) — today's punch points (inside/outside fence); never a movement trail.

**/attendance/reports — Reports** — registers, late/early, OT, absenteeism, work-mode summary, etc.

**HR bulk correction** and **Period lock** screens implied (HR: `attendance.correct`, `attendance.lock`). **Config** for shift/grace/OT rules, accuracy/anti-spoof settings implied (Super Admin/HR).

**My attendance (web):** "View own attendance" is allowed for all roles and the web punch source exists, but no dedicated web self-service screen is named (see §14).

### Mobile-only (React Native) — employee
- **Punch:** big check-in/out button, live GPS status (accuracy), map pin, work-mode banner; optional selfie if enabled. Result feedback: accepted ✓, flagged (needs approval) ⚠, rejected ✗ with reason.
- **My Attendance:** calendar of daily status; open a day to see punches and raise regularisation.
- **Regularisation:** corrected times, reason, evidence; track status.
- **Shift & coverage (self):** today's shift and punch window.
- GPS permission request, accuracy display, block/guide if poor, mock-location detection, offline queue with `client_punch_id`, large tap targets, low-end devices/poor networks.

## 4. Forms
**Punch (POST /attendance/punch)** — timestamp, direction (`in` / `out`), source (mobile GPS / web / kiosk), location (lat/lng + accuracy), `client_punch_id`, mock flag (device signal), optional selfie.

**Regularisation** — work_date, requested_in / requested_out (corrected times), reason (required), evidence (optional, `evidence_ref`). Raised by employee, or on behalf by HR Manager / Dept Head. Use cases: missed check-in/out, flagged punch needing confirmation, wrong time (device/connectivity), approved off-site exception. Monthly limit configurable (Confirm).

**Regularisation decision** — approve | reject (with reason).

**Geo-fence** — type (`facility` / `home` / `zone`), shape (point + radius, or GeoJSON polygon drawn on map), facility_id or employee_id, effective_from.

**Work-mode policy** — mode, location_rule, allowed_sources[], on_failure (`reject` / `flag`), accuracy_threshold; plus mock-location rejection and optional selfie per mode/role.

**Employee work-mode assignment (PUT /employees/{id}/work-mode)** — mode (`office` / `work-from-home` / `hybrid` / `field` / `anywhere`), home_fence_id, zone_fence_ids[], schedule (hybrid: office vs home days, from roster or simple pattern), effective_from.

**HR bulk correction** — open (unlocked) periods only; documented reason (system outage, mass off-site event); audited.

**Period lock** — period, facility_scope.

**Shift/grace/OT rules config** — grace minutes, half-day threshold, break deductions, OT rule/multiplier & approval (all configurable; values to Confirm).

## 5. Entities & fields
- **geo_fences:** type (facility/home/zone), shape (point+radius or GeoJSON polygon), facility_id/employee_id, effective_from
- **work_mode_policies:** mode, location_rule, allowed_sources[], on_failure (reject/flag), accuracy_threshold
- **employee_work_mode:** employee_id, mode, home_fence_id, zone_fence_ids[], schedule, effective_from
- **attendance_events** (raw, immutable): employee_id, timestamp, direction (in/out), source, location (GeoJSON), accuracy, mock_flag, validation (accepted/flagged/rejected), fence_id
- **attendance_daily** (derived): employee_id, work_date, shift_id, first_in, last_out, hours, status, ot_hours, night_hours, lop
- **regularizations:** employee_id, work_date, requested_in/out, reason, evidence_ref, status, approver_id
- **attendance_periods:** period, facility_scope, status (open/locked), locked_at

**Enums**
- Work modes: office, work-from-home, hybrid, field, anywhere.
- Source: mobile app (GPS), web, shared kiosk.
- Validation result: `accepted`, `flagged` (recorded, needs approval), `rejected` (no event created).
- Daily status: present, late, early-out, half-day, absent, on-leave, holiday, weekly-off. Monthly grid codes: P/A/L/H/WO.
- Live board status: present, absent, on-break, on-leave, not-yet-in, checked-out.
- Period status: open → locked.
- Regularisation status: approve/reject outcomes (pending implied); exact strings not given.

**Work-mode rule table**
| Mode | Location rule | Allowed sources | On failure |
|---|---|---|---|
| Office | Inside assigned facility geo-fence | Mobile GPS, kiosk, web (on-site) | Reject (or flag, configurable) |
| Work-from-home | At/near registered home (optional radius) | Mobile GPS, web | Flag for approval |
| Hybrid | Office fence on office days, home on home days | Mobile GPS, kiosk, web | Reject on office day, flag on home day |
| Field | Within assigned field zone (polygon) or geo-tagged valid visit point | Mobile GPS | Flag with captured location for review |
| Anywhere | No restriction (location captured) | Mobile GPS, web | Always accepted; location logged |

Formula: `payable_days = present + paid_leave + holidays + weekly_off − LOP`.

## 6. Workflows / scenarios
- **Punch validation pipeline:** anti-spoof (mock → reject; accuracy worse than threshold → reject/flag) → resolve work mode effective on punch date + relevant fence(s) → location test (point-in-polygon / distance ≤ radius) → apply on-failure policy → persist with result & matched fence → `attendance.punched` / `attendance.exception`.
- **S1 Office inside fence:** accepted, shift matched, present. Low accuracy → prompt retry or use kiosk.
- **S2 Office out-of-fence:** rejected or flagged per policy; just outside radius → flagged for manager if configured.
- **S3 WFH:** accepted at registered home; flagged if home not registered / outside radius; travelling → regularisation.
- **S4 Hybrid:** correct fence by date; missing schedule → configured default (Confirm).
- **S5 Field visit:** accepted in zone; else flagged with captured point; manager can approve.
- **S6 Anywhere:** always accepted, logged; matched to shift if rostered.
- **S7 Missed punch + regularisation:** employee opens day in My Attendance → raises request → routes to reporting manager ("Regularisation pending") → approve/reject with reason ("Regularisation decided") → on approval daily record recomputed, original punches retained, audited. Over monthly limit → blocked (Confirm).
- **Flagged-punch approval:** appears in manager queue ("Punch flagged" to employee + manager); approve = attendance accepted; reject = time treated as not worked.
- **S8 Offline punch then sync:** queued with time + location + `client_punch_id`; synced on reconnect; idempotent; device clock tampering → server flags time mismatch.
- **S9 Overtime:** extra hours = candidate OT; paid to payroll only once approved per rule/multiplier.
- **S10 Night shift across midnight:** e.g. 20:00–06:00 = one session on shift's business date; night hours tagged; missing check-out → regularisation.
- **S11 Multi-facility rotation:** validates against current assignment's fence; mid-day transfer uses fence effective at punch time.
- **S12 Mock location:** rejected and logged; repeated → flagged to HR.
- **S13 Live coverage:** superintendent opens ICU board at shift change; present vs required with below-minimum warning; no-show alerts; no roster → coverage not asserted.
- **HR bulk correction:** open periods only, audited.
- **Cut-off & lock:** after manager/HR review, HR locks period → immutable payroll input → `attendance.period.locked` → "Attendance period locked" to HR/payroll. Later changes → adjustment in next open period.

## 7. API endpoints (REST `/api/v1`, JWT, role + data scope)
| Method & path | Purpose | Roles |
|---|---|---|
| POST /attendance/punch | Submit check-in/out with location; returns validation result; idempotent via `client_punch_id` (duplicate returns same event) | Employee (self) |
| GET /attendance/me | My attendance (period) | all (self) |
| GET /attendance/team | Team attendance (manager scope) | Dept Head (own dept), HR, Super Admin |
| GET /attendance/live | Live presence board (dept/facility) | same |
| POST /attendance/regularizations | Raise regularisation | Employee; HR/Manager on behalf |
| POST /attendance/regularizations/{id}/approve | Approve / reject | Manager (own dept), HR, Super Admin |
| POST /attendance/correct | HR bulk correction (open periods) | HR Mgr, Super Admin |
| POST /attendance/periods/{period}/lock | Lock attendance period | HR Mgr, Super Admin |
| GET/POST/PATCH /attendance/geofences | Manage geo-fences | HR Mgr, Super Admin |
| GET/POST /attendance/work-modes · PUT /employees/{id}/work-mode | Manage/assign work modes | HR Mgr, Super Admin |
| GET /attendance/reports/{key} | Registers, late/early, OT, coverage, work-mode summary | scoped |

Coordinates accepted as lat/lng (stored GeoJSON). Errors: `OUTSIDE_GEOFENCE`, `MOCK_LOCATION`, `LOW_ACCURACY`, `NO_SHIFT`, `PERIOD_LOCKED`, `FORBIDDEN`. Samples ("punch office inside fence", "punch out of fence") and attendance_events document shape are referenced but missing from the export.

## 8. Business rules & validations affecting the UI
1. Work mode active on that date governs location; correct fence used.
2. Three outcomes only: accepted / flagged / rejected — show distinct result UI; nothing silently accepted.
3. Mock-location rejected and logged; below accuracy threshold rejected or flagged per config.
4. Anywhere mode never blocks.
5. One session per day: first-in/last-out; intermediate punches collapsed; rapid duplicates de-duplicated.
6. Repeated `client_punch_id` returns existing event.
7. Late/early/half-day/OT judged against rostered shift + grace; no shift → flagged for setup, not guessed.
8. Midnight-crossing shift = one session on business date (display under shift's date).
9. No valid punch + no leave/holiday/weekly-off → absent (LOP).
10. OT only when approved.
11. Locked period dailies immutable → disable edits/regularisation for locked periods (adjustment in next open period).
12. Regularisation audited; originals retained; no self-approval (hide approve on own requests).
13. No continuous tracking; map shows punch points only.
14. Data scope & masking; raw coordinates only to permitted roles, never in list APIs.
15. Effective-dated work mode/fence changes never alter past attendance.
- Office location-less punch never valid; GPS unavailable → block with guidance, offer kiosk/web where allowed.
- Store UTC, render org timezone, judge against shift local time.
- Grace, break, half-day threshold, OT, radii, retention all configured — never hard-code.

## 9. Integrations with other modules
- **Core HR (input):** employee, department, facility (for fence), reporting manager (approval routing); reacts to transfer/suspend/separate (and activated).
- **Shifts (input):** rostered shift per employee/day; required headcount for coverage; hybrid schedule may come from roster.
- **Leave (input):** approved leave so leave days aren't absent.
- **Payroll (output):** payable days, overtime, night hours, LOP on period lock (`attendance.period.locked`); `attendance.regularized` triggers recompute input; post-lock changes become arrears in Payroll.
- **Reports / Dashboards (output):** daily status, coverage, exceptions, work-mode summary (Reports module owns leadership/ops dashboards).
- Company Administration: notification templates/channel preferences.

## 10. Notifications & events
User notifications: Punch flagged (employee + manager; push, in-app); Missed check-out / forgot to punch (employee; push); No-show (manager; push, in-app); Coverage below minimum (manager / superintendent; in-app, email); Regularisation pending (manager; in-app, email); Regularisation decided (employee; push, in-app); Attendance period locked (HR / payroll; in-app). No-show and coverage alerts time-sensitive. Repeated spoof attempts flagged to HR. Async, deduped.
Domain events: attendance.punched, attendance.exception (out-of-fence / mock / no-show / missing punch), attendance.regularized, attendance.daily.updated, attendance.period.locked.

## 11. Reports / dashboards / widgets
Data-scoped; background export for large; audited; drill-down to punch; schedulable; Excel/PDF/CSV. Precise coordinates only in the permissioned location export.
| Report | Content | Filters |
|---|---|---|
| Daily register / muster | Per-employee daily status | date, facility, department |
| Late / early | Late-ins, early-outs vs grace | period, department |
| Absenteeism | Absent days / LOP per employee | period, facility |
| Overtime | Approved OT hours per employee | period, department |
| Work-mode summary | Punches/days by mode | period, mode |
| Geo-fence exceptions | Out-of-fence / flagged / mock attempts | period, facility |
| Coverage report | Present vs required by shift/department | date, department |
| Monthly attendance | Per-employee month grid (P/A/L/H/WO) | month, employee |
| Regularisation report | Raised, approved, rejected | period, approver |
| Punch-location export | Permissioned punch points (inside/outside) | date, facility |
Widgets: live presence board, coverage gauge vs required, exceptions list, punch-location map.

## 12. Edge cases & error states
- GPS unavailable/permission denied → block GPS punch with guidance; offer kiosk/web where allowed.
- Low accuracy → reject/flag; prompt retry in the open (`LOW_ACCURACY`).
- Office out-of-fence → reject or flag; show reason (`OUTSIDE_GEOFENCE`).
- Mock location → reject, log; repeated → HR alert (`MOCK_LOCATION`).
- Offline then sync → idempotent; show queued/synced state.
- Duplicate/rapid punches → de-duplicated.
- Night shift across midnight → one day.
- Device clock tampered → large skew flagged for review.
- Missing shift/roster → flag for setup (`NO_SHIFT`); coverage not asserted.
- Timezones → UTC stored, org timezone rendered.
- Transfer mid-day → fence/work mode effective at punch time.
- No check-out → open session flagged; employee prompted; regularisation resolves.
- Hybrid schedule missing → configured default (Confirm).
- Punch after period lock → `PERIOD_LOCKED`.
- Viewing another's punches → `FORBIDDEN`, no coordinates leaked.
- Regularisation on locked period → not allowed; adjustment in next open period.
- Principle: when uncertain, flag for a human rather than silently accept/reject.

## 13. Open questions / Confirm items
- Work-mode policies: rule per mode, default mode assignment, office out-of-fence reject vs flag.
- Default geo-fence radius per facility; minimum GPS accuracy threshold.
- WFH home registration and whether radius applies.
- Field zone definition; out-of-zone flagged or blocked.
- Hybrid schedule source (roster vs pattern) and fallback.
- Mock-location: reject only or reject + escalate; GPS-drift tolerance.
- Selfie/photo capture on/off and for which modes/roles (default off).
- Grace minutes, half-day threshold, break deductions, OT multiplier & approval.
- Attendance cut-off & lock boundaries aligned to payroll.
- Regularisation monthly cap and approver.
- Location retention before minimisation.
- Kiosk usage and how staff identify themselves at kiosks.

## 14. Inconsistencies noticed
- **Biometrics:** spec explicitly states no biometric hardware. Remaining related items to watch: optional **selfie** at punch (photo capture; must not become face recognition/verification) and the open **kiosk identification** question (must be resolved without fingerprint/face).
- Live-board status **on-break** has no source: punches have only `in`/`out` directions and intermediate punches are collapsed; on-break, not-yet-in, checked-out are not in the daily status enum.
- `NO_SHIFT` is an error code, but rule 7 says "no shift → flagged for setup, not guessed" (flag vs error).
- Low accuracy: §6 says rejected; §16/§20 say reject or flag per config.
- Mock punch "rejected (no event created)" yet "attempt logged" — where it is visible (geo-fence exceptions report) is not defined as an entity.
- "Punch after period lock → PERIOD_LOCKED" — odd for real-time punches; mainly relevant to offline sync/regularisation.
- Super Admin / HR / Manager have "–" for punching self, although they are employees too.
- HR Executive role (present in Core HR) is absent from this module's role table.
- Approval "follows the reporting line" vs table "Dept Head (own dept)".
- "On behalf" regularisation, manager work-mode "Request", and OT approval have no endpoints, statuses or screens.
- Regularisation status values not enumerated.
- No web "My Attendance" screen listed though web punch source and "view own attendance" exist for all roles.
- Payable-days formula includes weekly_off; Payroll's definition omits it.
- Typo "A punch flagged flagged".
- Sample payloads and attendance_events shape missing in export.
