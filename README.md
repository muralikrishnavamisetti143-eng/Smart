# Hospital HRMS — Backend (FastAPI + MongoDB)

REST API for the hospital HRMS portal: the React web app, React Native mobile app, attendance kiosks and
third-party systems all use this one backend and one permission model.

## Quick start (Windows / PowerShell)

```powershell
cd Backend
python -m pip install virtualenv          # this Python build has no built-in venv module
python -m virtualenv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
copy .env.example .env                    # then fill in secrets (see below)
.\.venv\Scripts\python -m app.seed        # system roles + first Super Admin
.\.venv\Scripts\python -m uvicorn app.main:app --reload --port 8000
```

- API docs (Swagger): http://localhost:8000/docs
- Health: http://localhost:8000/health
- First login: `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from `.env`

Requirements: Python 3.13, MongoDB 6+ on `MONGO_URI`. Redis/Celery are optional; background jobs run in-process
(APScheduler) when `SCHEDULER_ENABLED=true`.

> Some package versions are pinned on purpose (pydantic 2.14.3, pydantic_core 2.50.4, reportlab 5.1.0): Windows Smart
> App Control blocks freshly-released native wheels on this machine.

## Configuration (`.env`)

| Key | Purpose |
|---|---|
| `MONGO_URI`, `MONGO_DB` | Database connection |
| `MONGO_TRANSACTIONS` | `true` only on a replica set / Atlas (enables multi-document transactions) |
| `JWT_SECRET`, `ACCESS_TOKEN_MINUTES`, `REFRESH_TOKEN_DAYS` | Auth tokens (refresh tokens rotate; reuse revokes the family) |
| `FIELD_ENCRYPTION_KEY` | Fernet key for bank accounts / national IDs / PAN |
| `SIGNING_SECRET` | HMAC for signed file URLs, MFA tokens, national-ID hashing |
| `MAX_FAILED_LOGINS`, `LOCKOUT_MINUTES`, `PASSWORD_MIN_LENGTH`, `OTP_TTL_MINUTES` | Login security |
| `STORAGE_*`, `MAX_UPLOAD_MB`, `ALLOWED_UPLOAD_TYPES` | File storage (local disk in dev; S3-compatible planned) |
| `SMTP_*`, `SMS_*`, `PUSH_PROVIDER_KEY` | Notification gateways (empty = logged to console) |
| `ORG_TIMEZONE`, `DEFAULT_CURRENCY` | Organisation defaults |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | First Super Admin created by `app.seed` |

Generate secrets:
```powershell
python -c "import secrets;print(secrets.token_urlsafe(48))"
python -c "import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
```

## Companies (SaaS)

- One installation serves many companies. Each company has its own MongoDB database (`<MONGO_DB>__<company id>`); the
  existing hospital stays in `MONGO_DB` as the default company. Plans, companies, payments and requests live in `<MONGO_DB>_platform`.
- **Super Admin** (`/platform/*`): first login `SEED_PLATFORM_EMAIL` / `SEED_PLATFORM_PASSWORD` (empty = `SEED_ADMIN_PASSWORD`).
  Creates companies, sets plan, modules and employee limit, records payments, suspends companies. Cannot read staff data.
- **Company Admin** (role `super_admin`): Company Settings and Access Rules (`/company/*`). What a person can open =
  plan modules − modules switched off − modules blocked for the role; employee actions and sign-in (status, hours, network)
  can be restricted too. The API enforces all of it (`app/core/tenancy.py`, `app/core/saas_modules.py`).
- Background jobs run once per company. Payments are recorded by hand; there is no online payment gateway.

## Demo data

```powershell
.\.venv\Scripts\python -m app.seed_demo            # idempotent; adds whatever is missing
.\.venv\Scripts\python -m app.seed_demo --reset    # DROPS the whole MONGO_DB database, then app.seed + demo
.\.venv\Scripts\python -m app.seed_demo --only core_hr
```
Mirrors the React mock (`frontend/src/lib/mock/seed/org.ts`): 3 facilities with geo-fences (CGH, NWC, WFC), 15
departments, 15 designations, 8 grades, 30 employees (26 confirmed, emp_015/emp_025 probation, emp_022 on notice,
emp_030 suspended). Demo logins use the password set in `.env` as `DEMO_PASSWORD` (the dev `.env` uses `Demo@123`;
the seeder refuses to run without it) for all: `admin` (also `admin@hospital.local`), `hr`, `hrexec`,
`payroll`, `head` (ICU head), `doctor`, `nurse`, `tech`, `staff` — `POST /auth/login {"email": "nurse", ...}` works
because login accepts email or username. SaaS demo: `superadmin`, and Sunrise Clinic with `sunriseadmin`, `sunrisehr`, `sunrisestaff`, `sunriseramesh`. Note: the seeder sets the Super Admin's password to `Demo@123`.

Frontend seed ids (`fac_main`, `dep_icu`, `emp_008`, `usr_nurse`, ...) map to backend ids in the Mongo collection
`demo_seed_map` (`{_id: <frontend id>, backend_id, kind, plugin}`).

**Adding demo data for a module:** create `app/modules/<name>/demo.py` with `ORDER = <int>` (lower runs first; core_hr
is 10) and `async def seed_demo(ctx) -> None`. `ctx.client` is an in-process httpx client on `/api/v1` authenticated as
Super Admin; `await ctx.login_as("nurse")` returns auth headers for any demo user; `ctx.id("emp_008")` / `ctx.ids`
resolve frontend ids; `await ctx.remember(key, backend_id, kind=...)` stores new mappings; `ctx.ok(resp, 201)` checks
status and returns JSON. Create data through the API and keep it idempotent (check `ctx.ids` first). Full contract in
the `app/seed_demo.py` docstring; `app/modules/core_hr/demo.py` is the reference plug-in.

## Tests

```powershell
.\.venv\Scripts\python -m pytest -q
```
Tests run in-process against a throwaway database (`hospital_hrms_test`, dropped at start).

## Code quality (SonarQube)

```powershell
.\.venv\Scripts\python -m pip install -r requirements-dev.txt
.\.venv\Scripts\ruff check app                                   # Sonar-mapped rules (ruff.toml) - must pass
.\.venv\Scripts\python scripts\sonar_check.py                    # S3776 cognitive complexity, S1192, debt ratio
.\.venv\Scripts\python -m pytest --cov=app --cov-report=xml:coverage.xml   # coverage for the quality gate
.\.venv\Scripts\ruff check app --output-format json -o ruff-report.json --exit-zero
sonar-scanner -Dsonar.host.url=<server> -Dsonar.token=<token>     # settings in sonar-project.properties
```
`ruff.toml` lists which SonarQube rule each ruff rule stands for. Deliberate exceptions: FastAPI's `Depends(...)` defaults
(B008) and logged `except Exception` handlers (allowed by Sonar S5754).

## Architecture

```
app/
  core/        config, database (PyMongo async), security (JWT, bcrypt, Fernet), RBAC, errors, pagination, scheduler
  shared/      audit (hash-chained), events (outbox), notifications, files, policy resolver, workflow engine,
               calendar (holidays/weekly-offs/leave), fitness-to-work gate, sequences, idempotency
  modules/     one package per module, auto-discovered (api.py -> routers, jobs.py -> background jobs)
    auth/        login, MFA (OTP), refresh rotation, password policy, forgot/reset
    admin/       Company Administration (M7): group, facilities, master data, policies, workflows, templates,
                 roles & users, settings, integrations, audit log, approvals inbox, notifications
    core_hr/     Core HR (M1): org structure, employee master, lifecycle, change requests, documents, credentials
    shifts/      Shifts & Roster (M5): shifts, coverage, rotation/auto-schedule, publish, swaps, open shifts, on-call
    attendance/  Attendance & Geo-fencing (M3): work modes, fences, punch validation, daily derivation, regularisation
    ...          leave, payroll, devices, compliance, recruitment, performance, ess, reports, extended modules
docs/
  BACKEND_CONVENTIONS.md   rules every module follows
  specs/                   the module specifications and backend digests
```

Key rules enforced on the server:
- Role-based access with data scope (self / department / facility / all) on every call — never just hidden in the UI.
- No self-approval anywhere; maker-checker on payroll; append-only, tamper-evident audit log.
- No biometric data: attendance is geo-fenced mobile, web, kiosk (PIN/QR) or access card.
- Policy-dependent values (grace, OT, leave, statutory rates, ...) are configuration with placeholder defaults
  (`GET /api/v1/admin/policies/defaults`) until HR/Finance confirm them in writing.
