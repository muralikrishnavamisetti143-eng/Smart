# Document & Compliance Management (module 12) + ISO & Compliance (§31.14)

Mock base path: `/compliance`, plus `/employees/:id/documents`, `/employees/:id/credentials`, `/documents/:id/verify`, `/credentials/:id/verify`.
`engine.ts` holds the derivation rules (credential status, compliance state, fitness-to-work blocks) and is also read by the Reports mock.

## Permission codes requested (integrator to add to rbac.ts)
| Code | Roles | Current fallback |
|---|---|---|
| `documents.sensitive.view` | hr_manager (explicit grant for health/disciplinary/identity contents) | role check `hr_manager` (+ `*`) |
| `credentials.verify` | hr_manager, hr_executive (credentialing officer) | `documents.verify` |
| `compliance.block.override` | hr_manager (restricted fitness-to-work override) | `compliance.manage` |
