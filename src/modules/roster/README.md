# Roster module (Module 5) — notes for the integrator

## Wished-for permission codes (not yet in rbac.ts)
| Code | Roles | Currently approximated by |
|---|---|---|
| `roster.override` | super_admin, hr_manager, hr_executive, department_head | `roster.publish` + department scope |
| `oncall.manage` | super_admin, hr_manager, hr_executive, department_head | `roster.edit` |

## API path deviations (to stay inside owned mock prefixes)
- `DELETE /assignments/{id}` → `DELETE /rosters/{rosterId}/assignments/{id}`
- `GET/POST /oncall` → `GET/POST/PATCH /on-call`
- Added (spec gaps): `GET /rosters/{id}/validate`, `POST /rosters/{id}/generate/{jobId}/commit|discard`,
  `GET /swaps`, `POST /swaps/{id}/decline|cancel|reject`, `GET /open-shifts`, `POST /open-shifts/{id}/withdraw|escalate|cancel`,
  `GET/PUT /fatigue-rules`, `PATCH/DELETE /rotation-patterns/{id}`, `DELETE /coverage-rules/{id}`.

## Rule errors
422 `{ error: { code, message, field_errors: { override: 'allowed' | 'not_allowed', codes } } }` — the UI offers
"override with reason" only when `override === 'allowed'`. Hard limits (BLOCKED, ON_LEAVE, DOUBLE_BOOKED, legal hour cap) are never overridable.

## Real backend (VITE_USE_MOCK_API=false) — `be.ts` + `viaBackend` in `api.ts`
- Mock paths that differ are translated in api.ts: `/rosters/{id}/assignments/{aid}` DELETE → `DELETE /assignments/{aid}?change_reason=`,
  `/on-call` → `/oncall` (ISO start/end ↔ business `date` + local `window_start/end`), swap `decline` → `accept {accept:false}`,
  swap `reject` → `approve {accept:false}`, generate → `generate {proposal:true}` (dry-run diff, then `/generate/{job}/commit|discard`).
- Backend rule errors carry `details.overridable: true` (accepted by `ruleErrorInfo` alongside the mock's `field_errors.override`).
- Backend permission keys used: `roster.view/edit/publish/override`, `shift.configure` (shifts, fatigue PUT), `coverage.configure`
  (coverage rules + rotation patterns), `swap.request` (swaps + open-shift volunteer), `swap.approve`, `openshift.manage`, `oncall.manage`.
- PERMISSION_MAP gaps (integrator): the UI gates on-call create/patch with `roster.edit` but the backend needs `oncall.manage`
  (same roles today); `roster.override` is mapped from `roster.publish` too, but the backend only lets holders of `roster.override`
  override — the builder/publish dialog use the backend's `can_override`, so this only affects visibility.
