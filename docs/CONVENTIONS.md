# Frontend conventions — Hospital HRMS

Read this before adding or changing a module. The specs for each module are in `docs/specs/NN-*.md`
(frontend digests of the module specification documents).

## Stack
React 18 + TypeScript (strict) + Vite · React Router 6 · TanStack Query 5 · Zustand (auth) · axios ·
Tailwind CSS 3 · react-hook-form + zod · lucide-react icons · recharts (charts) · react-leaflet (maps) · sonner (toasts) · dayjs.
Path alias: `@/` → `src/`.

## Environment
All config comes from `.env` via `src/config/env.ts` (`env.apiBaseUrl`, `env.useMockApi`, `env.timezone`, `env.currency` …).
Never read `import.meta.env` directly elsewhere. Never put secrets in `.env` (it ships to the browser).

## Folder layout
```
src/
  api/lookups.ts           shared reference-data hooks (facilities, departments, designations, grades, employee picker)
  auth/                    rbac.ts (roles → permissions), store.ts (session, usePermissions), guards.tsx (<Can>, RequirePermission)
  components/ui/           shared UI kit — ALWAYS use these (Button, Input, Select, Field, FormGrid, Card, CardHeader, PageHeader,
                           Badge, StatusBadge, Avatar, DataTable, Tabs, Stepper, Modal, Drawer, ConfirmDialog, FileUpload,
                           SearchInput, FilterBar, EmptyState, ErrorState, Alert, Masked, StatCard, DescriptionList, Timeline, ProgressBar, Skeleton)
  lib/http.ts              axios instance (`http`), apiErrorMessage, apiErrorCode, idempotencyKey
  lib/query.ts             useApiMutation (toast + invalidate)
  lib/utils.ts             cn, formatMoney, formatDate, formatDateTime, formatTime, fromNow, daysUntil, mask, titleCase, toCsv, downloadText
  lib/mock/                in-browser mock backend (adapter, db, shared services)
  modules/<id>/            ONE FOLDER PER MODULE (owned by that module)
    index.tsx              exports `<camel>Module: AppModule` — nav sections + routes
    mock.ts                exports `registerMock()` — mock endpoints for this module
    api.ts                 typed API functions + React Query hooks
    types.ts               TS types for this module's entities
    pages/*.tsx            screens
    components/*.tsx       module-local components
```

## Module contract (`src/modules/types.ts`)
```ts
export const leaveModule: AppModule = {
  id: 'leave',
  nav: [{ label: 'Time & Attendance', order: 30, items: [{ label: 'Leave', path: '/leave', icon: CalendarDays, permission: 'leave.view' }] }],
  routes: [{ path: '/leave', element: <LeaveHome />, permission: 'leave.view' }],
};
```
Nav sections with the same `label` merge across modules. Section labels/orders in use:
| order | label |
|---|---|
| 0  | Overview (dashboard `/`) |
| 10 | My Workspace (self-service: `/me/*`, approvals, requests) |
| 20 | People (employees, org, recruitment, performance) |
| 30 | Time & Attendance (attendance, devices, roster, leave) |
| 40 | Payroll & Finance |
| 50 | Compliance |
| 60 | Insights (reports) |
| 70 | Administration |

The sidebar then regroups links from "My Workspace", "People" and "Time & Attendance" into per-purpose / per-module
sections (My Work, Pay & Benefits, Growth & Compliance, Help & Requests, Hospital, Employees, Recruitment, Performance,
Service Desk, Attendance, Roster, Leave) using the path rules in `src/layouts/navGroups.ts` — add new paths there.

Self-service screens for a domain live in THAT domain's module but use paths under `/me/...`
(e.g. Leave module owns `/me/leave`, Payroll owns `/me/payslips`) and go in the "My Workspace" section.

## RBAC
- Permission codes are `<area>.<action>`; the current bundle per role is in `src/auth/rbac.ts`. Super Admin = `'*'`.
- UI: `const { can, user } = usePermissions();` · `<Can permission="leave.approve">…</Can>` · route `permission` guard.
- Hiding in the UI is convenience only — the backend (and mock) re-check every call.
- Prefer the existing codes in rbac.ts. If a module truly needs a new code, list it (with which roles get it) in the module's
  `README.md`; the integrator adds it to rbac.ts. Do not edit shared files outside your module folder.
- Data scope (`user.data_scope`: all | facility | department | team | self) is applied server-side.

## API & data rules
- Base URL already includes `/api/v1`; call `http.get('/leave/requests')`.
- Lists: `?page=&page_size=&q=&sort=` → `Paginated<T>` `{ items, total, page, page_size }`.
- Errors: `{ error: { code, message, field_errors? } }` → show `apiErrorMessage(err)`; branch on `apiErrorCode(err)` for known codes from the spec.
- Money = decimal **strings** from the API. Never do float arithmetic for display totals; show the server's totals. Format with `formatMoney`.
- Timestamps are UTC ISO strings; display with `formatDate*` (org timezone). Business dates (`YYYY-MM-DD`) can be shown with `formatDate`.
- Send `Idempotency-Key: idempotencyKey()` header on punch, payroll, payment and bulk-import writes.
- Sensitive values (bank account, national ID, PAN) come pre-masked; render with `<Masked value=… />`.
- Status chips: `<StatusBadge status="pending" />` (colour + icon + text — never colour alone).
- Every data view handles loading (skeleton), empty (EmptyState with CTA), error (ErrorState with retry), and forbidden.
- Consequential actions (approve, lock, disburse, decommission, revoke, reject) go through `ConfirmDialog`; rejects require a reason.
- Never self-approve: hide/disable approve when the requester is the current user (server also blocks).

## Mock backend
- Register endpoints in your module's `mock.ts` with `mock.get/post/patch/put/delete(path, handler)` from `@/lib/mock/adapter`.
- Paths are the REAL API paths from the spec (without `/api/v1`). Use `:param` placeholders.
- Use `ctx(req)` from `@/lib/mock/shared` for the current user/role/employee and `c.require('perm')`.
- Use `inScope(c, employee)` to apply data scope; `empRef(id)` to embed an employee reference.
- Collections: `db.collection<T>('name', seedFn)` — prefix collection names with your module id where ambiguous.
  Shared collections (read-only for other modules): facilities, departments, designations, grades, employees, users, approvals, notifications, audit_log.
- Shared services: `audit(c, action, entity, id, before, after)`, `notify(employeeId, title, body, link)`,
  `createApproval({...})` + `onApprovalDecision(entity_type, handler)` (the shared Approvals inbox at `/approvals` shows them all),
  `approverFor(employeeId)` (manager or dept head), `provisionLogin(employee)` (self-service login on activation),
  `setEmployeeLifecycle(c, employeeId, 'on_notice' | 'separated', date, reason)` (another module changing employment state —
  Core HR history + login disable are handled for you).
- Throw `badRequest()`, `notFound()`, `conflict(code, msg)`, `forbidden()` or `new MockError(status, CODE, msg)` with the spec's error codes.
- Seed realistic hospital data referencing seeded employee ids `emp_001`…`emp_030` and departments `dep_icu`, `dep_ot`, `dep_ward`, `dep_er`, … (see `src/lib/mock/seed/org.ts`).

## Demo logins (mock mode, password `Demo@123`)
admin (Super Admin) · hr (HR Manager) · hrexec (HR Executive) · payroll · head (ICU Dept Head + Nurse) · doctor · nurse · tech · staff.

## No biometrics
No fingerprint/face capture or storage anywhere. Kiosk identification = PIN / QR / card. Device biometrics may only unlock the mobile app.
