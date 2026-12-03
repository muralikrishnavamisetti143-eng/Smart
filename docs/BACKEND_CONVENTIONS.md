# Backend conventions (Hospital HRMS)

Every module follows these rules. Read the reference modules before writing a new one:
`app/modules/core_hr/` (service + router + jobs), `app/modules/shifts/`, `app/modules/attendance/`.

## Stack
- FastAPI + Pydantic v2, PyMongo **async** (`AsyncMongoClient`). Python 3.13. Run with `.venv\Scripts\python`.
- MongoDB standalone (no replica set): `transaction()` from `app.core.database` yields `None` — still wrap
  multi-document writes in `async with transaction() as s:` and pass `session=s`, so they become atomic on a replica set.
- **PyMongo async gotcha:** `await (await coll.aggregate(pipeline)).to_list(None)` — `aggregate()` is a coroutine.
  `find()` is not: `await coll.find(q).to_list(None)`.
- Background jobs: `@job("module.name", minutes=10)` or `@job("x", cron="15 1 * * *")` from `app.core.scheduler`, in `jobs.py`.

## Module layout & registration (auto-discovered — do NOT edit app/routers.py)
```
app/modules/<name>/__init__.py   (empty)
app/modules/<name>/api.py        routers = [router, ...]
app/modules/<name>/router.py     APIRouter(...)  (split into several files if large)
app/modules/<name>/service.py    domain logic other modules may import
app/modules/<name>/jobs.py       optional background jobs
```
Routes are mounted under `/api/v1`.

## Data conventions
- `_id` is a string: `new_id()` from `app.core.utils`. API returns `id` (use `out()` / `outs()`).
- Calendar dates: ISO strings `"YYYY-MM-DD"`. Timestamps: tz-aware UTC (`utcnow()`). Org timezone via `org_tz()`.
- **Money: `Decimal` only (never float)**, stored as Decimal128 automatically; round with `money()` from `app.core.utils`.
  Pydantic money fields: `Decimal`.
- Register indexes at import: `register_indexes("collection", [IndexModel(...)])`.
- Create docs with `stamp_new(doc, user_id)`; update config docs with `update_versioned(...)` (optimistic concurrency).
- Never hard-delete business records; deactivate / soft-delete.
- Sensitive values (bank account, IDs): `encrypt()` / `decrypt()` / `mask()` from `app.core.security`; never in list APIs or logs.

## Security
- Every route: `Depends(require("perm.key"))` or `Depends(get_principal)` (`app.core.deps`).
- Permission keys live in `app/core/permissions.py` (already contains keys for every module — use them; if one is truly
  missing, report it, don't edit the file).
- Data scope: `p.filter(perm, emp="employee_id", dept="department_id", fac="facility_id")` for list queries;
  `p.ensure_access(perm, employee_id=..., department_id=..., facility_id=...)` for single records.
  Self-service: compare `p.employee_id`.
- No self-approval: requester can never approve their own item.
- Errors: raise `BusinessRuleError(msg, code="SPEC_ERROR_CODE", details=...)`, `NotFound`, `Forbidden`, `Conflict`
  from `app.core.errors` (envelope `{"error": {"code", "message", "details"}}`). Use the spec's error codes.

## Shared services (`app/shared/`)
- `audit(action, entity_type, entity_id, actor_id=, before=, after=, ip=)` — audit every create/update/approve/export.
- `publish(event, payload, session=None)` / `@subscribe("event.name")` — outbox events; consumers must be idempotent.
- `notify(event, user_ids=, employee_ids=, channels=("in_app","email","push"), title=, body=, data=, dedupe_key=, system=False)`.
- Approvals: `wf.start(key, record_id=, requester_user_id=, requester_employee_id=, context={...}, summary=, default_steps=[...])`
  and `@wf.on_decision(key) async def handler(inst, status, actor)` (status `approved|rejected`). Approvers decide through
  the generic `/approvals/{id}/approve|reject` or a module endpoint calling `wf.decide(...)`.
  Approver types: `reporting_manager | department_head | role (role_code) | user (user_id) | hr`.
- `policy.value(key, employee=emp, facility_id=, on_date=)` — effective-dated config. Add module defaults with
  `policy.DEFAULTS.setdefault("leave.x", {...})` inside your module (placeholders pending HR confirmation).
- `files.save_upload(upload, owner_type=, owner_id=, uploaded_by=)`, `files.signed_url(file_id)`, `files.save_bytes(...)`.
- `calendar.holiday_on / holidays_between / is_weekly_off / approved_leave_on`, `fitness.active_block`.
- Core HR helpers: `app.modules.core_hr.service.get_employee, employee_brief, full_name, apply_transition`.
- Attendance: `app.modules.attendance.service.record_punch(...)`, `period_summary(period, employee_ids, facility_id)`.
- Period locks: insert `{"module": "...", "period": "YYYY-MM", "period_end": "YYYY-MM-DD"}` into `period_locks`.

## Cross-module contracts (already relied on by built modules)
- `leave_requests`: `employee_id, leave_type_code, from_date, to_date, half_day (bool), unpaid (bool), days, status`
  (`approved` counts). Events `leave.approved` / `leave.cancelled` payload:
  `{leave_request_id, employee_id, from_date, to_date, half_day, unpaid, days}`.
- `holiday_calendars`: `{facility_id (None = group-wide), year, name, holidays: [{date, name, type, optional}], active}`.
- `fitness_blocks`: `{employee_id, status: active|cleared, reason, credential_id, raised_at, cleared_at}`.
- `employee_credentials` (shared Core HR / Compliance): `type, name, number, issue_date, expiry_date, verification_status
  (pending|verified|rejected), status (captured|active|expiring|expired|restricted|rejected), mandatory, blocking, superseded`.
- Core HR events: `employee.activated|updated|transferred|promoted|confirmed|suspended|resigned|separated`,
  payload has `employee_id`, `effective_date`.

## Tests
- pytest, in-process (`tests/conftest.py` fixtures `client`, `admin`; helpers in `tests/helpers.py`:
  `make_org`, `make_active_employee`, `login_as`, `head_of`, `ok`).
- Name your file `tests/test_NN_<module>.py`. Run ONLY your file with your own database so parallel runs don't collide:
  PowerShell: `$env:MONGO_DB_TEST="hospital_hrms_<module>_test"; .\.venv\Scripts\python -m pytest tests/test_NN_<module>.py -q`
- Do not modify `tests/conftest.py` or `tests/helpers.py` (other modules are built in parallel); put any extra
  helpers inside your own test file.
