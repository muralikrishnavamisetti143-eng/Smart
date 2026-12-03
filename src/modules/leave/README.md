# Leave module — notes for the integrator

## Wished-for permission codes (spec names; currently mapped to existing codes)
| Spec code | Currently enforced with | Suggested roles |
|---|---|---|
| `leave.cancel` (cancel others' approved leave) | `leave.approve` / `leave.manage` + scope | HR Manager, HR Executive, Department Head |
| `encashment.approve` | `leave.manage` | HR Manager, HR Executive, Super Admin |
| `leave.apply.onbehalf` | `leave.manage` / `leave.approve` + scope | HR Manager, HR Executive, Department Head |
| `compoff.grant` | `leave.manage` / `leave.approve` + scope | HR Manager, HR Executive, Department Head |

## Mock collections (all `leave_` prefixed)
`leave_types`, `leave_policies`, `leave_ledger` (append-only; balances derived), `leave_requests`, `leave_holidays`,
`leave_weekly_offs`, `leave_comp_offs`, `leave_encashments`. Roster integration via `@/modules/roster/store`.

## Real backend (VITE_USE_MOCK_API=false)
All calls go through `leaveApi` in `api.ts` → `be.ts` (mappers to the frontend types). Differences from the mock:
- Policies are effective-dated versions: saving posts a new version (effective today unless a later date is chosen).
- Holidays are calendar documents per facility/year (+ group-wide); rows are flattened, add/edit/delete patch the calendar.
- Weekly-offs: `/holidays/weekly-offs` (backend added); the facility's `applies_to=all` pattern drives day counting.
- Comp-off: `/comp-offs`; "Grant" = on-behalf request (backend verifies attendance on a holiday/weekly-off) + approve
  when the user holds `compoff.approve` (otherwise it is recommended for HR). Redeem = apply the CO leave type.
- Encashment: `/leave/encashments`; rate/amount are computed by Payroll, so they show "—".
- Approve "raise open shifts" is not a backend option: the Shifts module turns released shifts into gaps.
- Wished-for frontend codes (integrator): `leave.encashment.approve` ← `encashment.approve`, `leave.compoff.approve` ←
  `compoff.approve` (today the pages use `leave.manage`, which a Department Head also gets via `leave.apply.onbehalf`).

## Assumptions
- Payroll lock simulated as end of the previous month (`PERIOD_LOCKED`).
- Concurrency limit per department/cadre: 2 nurses / 2 doctors / 2 technicians / 3 others (warn only).
- Confidential types (SL, ML, QRN): reason + attachment name masked for non-HR viewers other than the applicant.
- Holiday weekly-offs endpoints live under `/holidays/weekly-offs` (spec has none).
