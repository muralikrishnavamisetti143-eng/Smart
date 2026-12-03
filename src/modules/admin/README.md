# Module: admin (Company Administration)

Spec: `docs/specs/07-company-admin.md` + overview §15, §31.5 (Directors Contact Book), §31.11 (Custom Fields & Master Data).

## Routes
| Path | Screen | Permission |
|---|---|---|
| `/admin` | Admin console home (area cards + counts) | any admin.* or audit.view |
| `/admin/facilities` | Facilities: list, setup completeness, create/edit drawer (geo-fence map, timezone, holiday calendar, shift template), activate/deactivate with impact check | admin.facilities.manage |
| `/admin/org/:tab?` | Departments / designations / grades (calls Core HR `/org/*`) | admin.master.manage |
| `/admin/master`, `/admin/master/:type` | Master-data lists and value editor | admin.master.manage |
| `/admin/policies` | Policy engine by area, scope hierarchy, effective-dated versions, "Resolve for…" preview | admin.policies.manage |
| `/admin/workflows`, `/admin/workflows/:id` | Workflow catalogue + visual step editor, live validation, publish/version history | admin.workflows.manage |
| `/admin/templates`, `/admin/templates/:id` | Notification & document templates, merge-field picker, preview, activation | admin.templates.manage |
| `/admin/users` | Users: search, create for employee, roles + data/facility scope, lock/disable, reset link, MFA | admin.users.manage |
| `/admin/roles`, `/admin/roles/:id` | Roles list, role × module matrix, permission matrix editor, clone, deactivate/retire | admin.roles.manage |
| `/admin/settings?tab=` | General (branding, localisation, fiscal year, employee code), Security, SSO, Integrations, Data retention | admin.settings.manage / admin.integrations.manage |
| `/admin/custom-fields` | Custom fields per form + live rendered preview per role | admin.customfields.manage |
| `/admin/directors` | Directors contact book admin (entry + per-field visibility) | admin.directors.manage |
| `/admin/audit` | Audit viewer: date/entity/actor/action filters, before/after diff, CSV export with SHA-256 | audit.view (export: audit.export) |
| `/directory/directors` | Read-only directors directory (My Workspace) | directory.view |

## Mock endpoints (owned)
`/admin/summary`, `/admin/impact/:entity/:id`, `/admin/holiday-calendars`, `/admin/facilities/setup-status`, `/admin/facilities/:id/setup` (GET/PUT),
`/admin/masters[/:type[/:id]]` (alias `/admin/master/...`; GET/POST/PATCH/DELETE), `/admin/policies` (GET/POST), `/admin/policies/:id` (PATCH), `/admin/policies/meta`, `/admin/policies/resolve`,
`/admin/workflows` (GET/POST), `/admin/workflows/validate`, `/admin/workflows/:id` (GET/PATCH), `/:id/publish`, `/:id/restore`, `/:id/versions`,
`/admin/templates` (GET/POST), `/admin/templates/:id` (GET/PATCH), `/:id/activate`, `/:id/test-send`, `/admin/templates/merge-fields`,
`/admin/permissions`, `/admin/roles` (GET/POST), `/admin/roles/:id` (GET/PATCH/DELETE),
`/admin/users` (GET/POST), `/admin/users/eligible-employees`, `/admin/users/:id`, `PUT /admin/users/:id/roles`, `/:id/status`, `/:id/reset-password`, `/:id/mfa`,
`/admin/settings` (GET/PUT section), `/admin/sso` (GET/PUT), `/admin/sso/test`, `/admin/integrations` (GET), `/admin/integrations/:id` (PATCH), `/:id/test`, `/admin/retention` (GET), `/admin/retention/:id` (PATCH),
`/admin/custom-fields` (GET/POST), `/admin/custom-fields/:id` (PATCH), `/admin/custom-fields/entities`,
`/director-contacts` (GET/POST), `/director-contacts/:id` (GET/PATCH/DELETE), `POST /admin/audit/export`.

Consumed (not owned): `/org/facilities|departments|designations|grades` (Core HR), `/employees/options`, `GET /audit-log` (core).

All config writes accept `version` and return `409 VERSION_CONFLICT` when stale; the UI shows "Someone else changed this — reload".

## Real backend (VITE_USE_MOCK_API=false)
Mappers live in `be.ts`; `api.ts` switches with `viaBackend`. Differences from the mock:
- Facilities: `/admin/facilities` (address object ↔ text); geo-fences are read-only here and edited in Attendance → `/attendance/geofences` (`adminCaps.inlineGeofence`).
- Master data uses `/admin/master/{type}` in both modes (mock serves the alias); delete is a soft delete.
- Policies: catalogue comes from `/admin/policies/meta` (real policy keys from `policy.DEFAULTS`); scopes group / facility / grade; the most specific in-force version wins as a whole (preview shows the source level).
- Workflows: backend stores one document per version; the editor works on the key (`id` = key). One approver per step (parallel approvers are rejected by validation); drafts are edited, published, restored.
- Templates: `/admin/templates*` unified façade over notification + document templates.
- Roles: backend permission keys (app/core/permissions.py) are shown/edited; system roles use their code as id. Grantable roles come from `/admin/permissions.grantor_permissions`.
- Directors: tiers map to role lists (all = everyone, leadership = HR/payroll/department heads, admin = directory.manage only), per-contact `field_visibility` override.
- Audit: `/admin/audit` (actor name filter, `actor_name`), export recorded via `POST /admin/audit/export`.

## Permission codes requested from the integrator
- Grant to **hr_manager**: `admin.master.manage`, `admin.policies.manage`, `admin.workflows.manage`, `admin.templates.manage`, `admin.customfields.manage`, `admin.directors.manage`, `audit.export` (spec matrix: HR Admin manages master data, policies, workflows, templates and exports audit in HR scope).
- Optional new code `admin.facilities.propose` (HR Admin "propose" facility changes — maker-checker; not built).
- Spec names (`facility.manage`, `masterdata.manage`, `policy.configure`, `workflow.manage`, `template.manage`, `user.manage`, `role.manage`, `sso.configure`, `settings.manage`) are mapped to the existing `admin.*` codes; `sso.configure` is covered by `admin.settings.manage`.
