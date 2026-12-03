# Frontend ↔ Backend integration rules

Frontend: `frontend/` (React, see `docs/CONVENTIONS.md`). Backend: `Backend/` (FastAPI + MongoDB, see
`Backend/README.md` and `Backend/docs/BACKEND_CONVENTIONS.md`). Backend dev server: http://localhost:8000
(`/api/v1`, Swagger at `/docs`, OpenAPI at `/api/v1/openapi.json`). Path-level gap report: `docs/BACKEND_INTEGRATION_GAPS.md`.

## Goal
Every screen works against the real backend when `VITE_USE_MOCK_API=false`, while the demo mock keeps working when `true`.

## How the frontend switches
- `src/lib/backend.ts`: `isBackend`, `viaBackend(mockCall, backendCall)`, `mapPage`, `money()`, permission translation.
- In each module's `api.ts`, every function that the backend serves differently becomes
  `viaBackend(() => <existing mock call>, async () => <backend call mapped to the SAME frontend type>)`.
  Pages/components must not branch on the environment and should not change unless a backend capability truly differs
  (e.g. an extra required field) — then change the UI so it works in both modes.
- Put backend record types + mappers in the module (`be.ts` or inside `api.ts`). Shared mappers:
  `src/api/beShapes.ts` (facility/department/designation/grade, `BeEmployee`, `beFullName`, `orgDictionaries()`
  for id→name lookups, `toEmployeeRefs()`).
- If a page calls `http` directly (not via api.ts), move that call into api.ts first.
- Money: backend sends Decimal (number/string) → always pass through `money()` to keep strings.
- Dates: backend calendar dates are `YYYY-MM-DD`; timestamps are UTC ISO — same as the frontend expects.
- Errors: backend envelope `{error:{code,message,details}}`. `apiErrorMessage` already reads `message`; codes may differ
  from the mock's — where the UI branches on a code, accept both.

## How the backend changes
- Missing capability the UI needs → add the endpoint in the owning backend module following BACKEND_CONVENTIONS
  (Depends(require(...)), data scope via `p.filter`/`p.ensure_access`, audit, no self-approval, Decimal money, soft delete).
- Prefer adding to the backend over faking in the frontend. Prefer adapting the frontend when the backend already has
  the capability under a different path/shape (don't duplicate endpoints).
- Do NOT edit `app/core/permissions.py`, `app/core/*`, `app/shared/*`, `app/main.py`, `app/routers.py`, `tests/conftest.py`,
  `tests/helpers.py` — report needed changes to the integrator instead. Use existing permission keys.
- Keep the module's existing tests green: `$env:MONGO_DB_TEST="hospital_hrms_<module>_test"; .\.venv\Scripts\python -m pytest tests/test_NN_<module>.py -q`
  and add tests for new endpoints in the same file.

## Demo data
`Backend/app/seed_demo.py` runs plug-ins `app/modules/<name>/demo.py` (`ORDER: int`, `async def seed_demo(ctx)`).
`ctx` provides an in-process authenticated client, `login_as(username)`, and `ids` (frontend seed id → backend id,
e.g. `ids['emp_008']`). Core org + 30 employees + 9 demo logins (password `Demo@123`) are seeded by `core_hr/demo.py`.
Each module adds its own demo data so its screens are populated (mirror the frontend mock seed where sensible).

## Verify
1. `npx tsc --noEmit -p .` (frontend) — clean for your files.
2. Backend tests for your module pass.
3. Live check: run the real calls your api.ts makes against http://localhost:8000/api/v1 with demo logins
   (PowerShell `Invoke-RestMethod`, or a small node script) and confirm the mapped data matches the frontend types.

Permission translation (backend key → frontend code) lives in `src/lib/backend.ts` `PERMISSION_MAP` — owned by the integrator.
