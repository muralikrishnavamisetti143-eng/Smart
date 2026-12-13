# Hospital HRMS — Web Frontend

React 18 + TypeScript + Vite web portal for the Hospital HRMS (Core HR, Payroll, Geo-fenced Attendance,
Kiosks, Shifts & Roster, Leave, Company Administration, Recruitment & Onboarding, Performance,
Employee Self-Service, Reports & Dashboards, Document & Compliance, plus the Section 31 modules).

## Quick start

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

The app runs **without a backend** by default: `VITE_USE_MOCK_API=true` in `.env` serves realistic demo data
from an in-browser mock API that uses the real REST paths (`/api/v1/...`). Demo data persists in localStorage.

### Demo logins (password `Demo@123`)
| Username | Role |
|---|---|
| admin | Super Admin |
| hr | HR Manager |
| hrexec | HR Executive |
| payroll | Payroll / Finance Officer |
| head | Department Head (ICU) — also Nurse (switch role in the top bar) |
| doctor | Doctor |
| nurse | Nurse |
| tech | Technician |
| staff | General Employee |

Public pages (no login): `/careers` (job portal) and `/kiosk` (attendance kiosk).

## Environment (`.env`)
| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | FastAPI base URL including `/api/v1` |
| `VITE_USE_MOCK_API` | `true` = built-in mock API, `false` = real backend |
| `VITE_API_TIMEOUT_MS` | Request timeout |
| `VITE_DEFAULT_TIMEZONE` / `VITE_DEFAULT_CURRENCY` / `VITE_DEFAULT_LOCALE` | Display formatting (backend stores UTC + decimal strings) |
| `VITE_SESSION_IDLE_TIMEOUT_MIN` | Auto sign-out after inactivity |
| `VITE_MAP_TILE_URL` / `VITE_MAP_ATTRIBUTION` | Map tiles for geo-fence editor and punch map |
| `VITE_MAX_UPLOAD_MB` / `VITE_ALLOWED_UPLOAD_TYPES` | Client-side upload checks (backend re-validates) |

Copy `.env.example` to `.env`. Only `VITE_*` variables reach the browser — never put secrets there.

## Running against the real backend (current default in `.env`)
`.env` now has `VITE_USE_MOCK_API=false`, so the app talks to the FastAPI backend in `../Backend`:
```powershell
cd ..\Backend
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000 --reload    # MongoDB must be running on localhost:27017
.\.venv\Scripts\python -m app.seed_demo                                 # once: demo hospital + logins (idempotent)
```
Demo logins on the backend: admin, hr, hrexec, payroll, **finance** (Finance Approver — approves payroll runs),
head, doctor, nurse, tech, staff, plus superadmin (platform) and sunriseadmin / sunrisehr / sunrisestaff (second company) — password `Demo@123`. Integration status: [docs/BACKEND_INTEGRATION_GAPS.md](docs/BACKEND_INTEGRATION_GAPS.md).
Set `VITE_USE_MOCK_API=true` to run without a backend (in-browser demo data). Restart `npm run dev` after changing `.env`.

## Connecting the FastAPI backend
1. Set `VITE_USE_MOCK_API=false` and `VITE_API_BASE_URL=http://<host>:8000/api/v1`.
2. The backend must implement the endpoints used in each module's `api.ts` (same paths as its `mock.ts`).
3. Auth contract: `POST /auth/login` → `{ access_token, refresh_token, user }` (or `{ mfa_required, mfa_token }`),
   `POST /auth/refresh`, `POST /auth/mfa/verify`. The UI sends `Authorization: Bearer <token>` and `X-Active-Role`.
4. Errors use the envelope `{ "error": { "code", "message", "field_errors" } }`; lists return `{ items, total, page, page_size }`.

## Guide videos

`/guide` (open without a login) plays the narrated how-to videos: from **Watch how to use** on the sign-in page, **Help** in the header, and a banner on the home page until it is closed. Files are in `public/videos/*.webm`; titles, chapter times and written steps are in `src/modules/guide/guide.json`. They were recorded with demo data only.

## Structure
See [docs/CONVENTIONS.md](docs/CONVENTIONS.md) for the module contract, RBAC, data rules and mock backend.
Module specs (frontend digests) are in [docs/specs/](docs/specs/).

## Notes
- `package.json` overrides `rollup` with `@rollup/wasm-node`. This machine's Windows Application Control policy blocks
  Rollup's native `.node` binary; the WebAssembly build is functionally identical. Remove the override on machines without that policy if you want the (slightly faster) native build.
- Demo data lives in the browser's localStorage (`hrms.mockdb.v1`). Clear site data to reseed from scratch.

## Scripts
- `npm run dev` — dev server
- `npm run build` — typecheck + production build to `dist/`
- `npm run typecheck` — TypeScript only
