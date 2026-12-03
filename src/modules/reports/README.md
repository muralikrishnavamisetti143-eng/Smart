# Reports, Analytics & Dashboards (module 11)

Mock base path: `/reporting`. Owns the app landing page `/` (role dashboard).

## Permission codes requested (integrator to add to rbac.ts)
| Code | Roles | Current fallback |
|---|---|---|
| `reports.export` | super_admin, hr_manager, hr_executive, payroll_officer | `reports.build` |
| `reports.certify` | payroll_officer (statutory), hr_manager (compliance) | `payroll.approve` or `compliance.manage` |

Dashboards are chosen by the active role: super_admin → leadership; hr_* → hr; payroll_officer → payroll; department_head → department; others → employee.
