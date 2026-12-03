# ESS module — notes for the integrator

## Requested permission code
| Code | Purpose | Suggested roles |
|---|---|---|
| `announcements.manage` | Post hospital announcements (`POST /announcements`) | hr_manager, hr_executive (facility-scoped), super_admin |

Until it is added, the UI and mock fall back to `org.edit` (HR roles) for posting announcements.

## Dashboard widgets
- `BirthdaysWidget` — `src/modules/ess/components/BirthdaysWidget.tsx`
- `QuickActions` — `src/modules/ess/components/QuickActions.tsx`
