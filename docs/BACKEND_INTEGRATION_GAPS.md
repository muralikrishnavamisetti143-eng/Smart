# Backend integration status (2026-12-01)

**Status: integrated.** With `VITE_USE_MOCK_API=false` every module calls the FastAPI backend.

How it was verified:
- Every backend call in the frontend adapters (`src/modules/*/be.ts`, `src/api/beShapes.ts`, `src/api/lookups.ts`,
  `src/auth/api.ts`) was checked against the backend OpenAPI (`/api/v1/openapi.json`, 796 operations): all served.
  (The remaining "unmatched" paths in `api.ts` files are the demo-mock branches, used only when the mock is on.)
- Backend test suite: 190 passed (`.\.venv\Scripts\python -m pytest -q` with its own `MONGO_DB_TEST`).
- Browser sweep against the live backend + seeded MongoDB, signed in as all 10 demo logins
  (admin, hr, hrexec, payroll, finance, head, doctor, nurse, tech, staff): every sidebar page loads with no error state.
- End-to-end write check: department head approved a nurse's sick leave from the shared Approvals inbox → stored as
  approved in MongoDB, requester notified, inbox updated.

Known, intentional differences / follow-ups:
- `finance` (Finance Approver) has no employee record, so it has no self-service pages; employee pickers on a few of
  its screens return 403 (it lacks `employee.view`) — the screens still work.
- HR Executive lacks `esign.manage`, so the acknowledgement-campaign tab on E-Sign shows no data for that role.
- Policy-dependent values (statutory rates, allowances, penalties) are placeholders until HR/Finance confirm them.
- The original path-level gap report (frontend mock paths vs backend) is superseded by this file; per-module notes are
  in each module's README and in the backend module code.
