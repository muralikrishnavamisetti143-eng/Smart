# Attendance & Geo-fencing + Devices & Kiosks

Specs: `docs/specs/03-attendance-geofencing.md`, `docs/specs/04-devices-kiosks.md`.

## Requested permission codes (integrator to add to `src/auth/rbac.ts`)
Currently mapped onto existing codes; finer codes would let roles be split cleanly:

| Code | Roles | Currently uses |
|---|---|---|
| `attendance.workmode.assign` | HR Manager, HR Executive (Dept Head: request only) | `attendance.edit` |
| `attendance.location.view` (precise punch coordinates / map points) | HR Manager, Super Admin | `attendance.geofence.manage` |
| `attendance.correct` (HR bulk correction) | HR Manager | `attendance.edit` |
| `devices.monitor` (read-only health for HR) | HR, IT Device Admin | `devices.view` |
| `devices.enrol` / `cards.manage` (HR enrolment without device admin) | HR Manager, HR Executive, IT Device Admin | `devices.manage` |
| `capture.quarantine.resolve` | IT Device Admin, HR Manager | `devices.manage` |

An **IT / Device Admin** role (spec 04) does not exist yet; Super Admin covers it.

## Demo
- Kiosk: open `/kiosk` → "Demo: use ICU-ENTRY-01 kiosk" (token `KIOSK-DEMO-ICU01`). PIN = last 4 digits of the employee code (e.g. `CGH-0008` / `0008`).
- Web punch (mock mode) offers simulated locations: inside / outside fence / low accuracy / mock app.
