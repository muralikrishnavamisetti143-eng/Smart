# Payroll Management (Module 2) — Backend Implementation Digest

Source: 02-payroll.txt (22 sections, read in full). Stack: FastAPI + Pydantic + Motor/MongoDB, Celery jobs, outbox. REST under `/api/v1`, JWT auth.
Note: the spec's sample JSON (payslip document shape, compute and approve request samples) is absent from the source; only headings remain.

---

## 1. Purpose and boundaries

**Owns:**
- **Salary components and structures**: configurable earnings and deductions, effective-dated. Includes hospital pay: night, on-call, shift differential, overtime, risk/duty allowance, and locum/visiting-consultant fees.
- **The payroll run**: a maker-checker state machine that runs create → compute → review → approve → lock → outputs → disburse.
- **Statutory deductions**: PF, ESI, Professional Tax, TDS/income tax, LWF. Parameterised per jurisdiction, with registers and return data.
- **Payslips and tax statements**: PDFs generated from locked runs; annual statement / Form 16.
- **Loans and advances** (EMI recovery), **reimbursement payout execution**, **arrears**, and **full-and-final (F&F) settlement**.
- **Bank disbursement files** and UTR tracking.

**Does NOT own (consumes):**
- Identity, grade/band, employment type and bank refs → Core HR.
- Payable days, overtime and LOP → Attendance.
- Night, on-call and shift-differential hours → Shifts.
- Paid/unpaid days and leave-encashment balance → Leave.
- Allowance-rule configuration, and reimbursement submission/approval → the Allowance and Reimbursement modules. Payroll only executes the payout.
- The general ledger → the external Accounting system. Payroll exports cost entries.

**Design rules:**
- Never re-key inputs; read them by `employee_id`.
- Nothing policy-dependent is hard-coded. Rates, components, proration and rounding are all configured.
- The engine is deterministic: Decimal maths, a fixed evaluation order, locked periods, and arrears by reversal.

## 2. Roles and permission keys

Roles: Super Admin, Payroll Officer (**Maker**), Finance Approver (**Checker**), HR Manager, Employee.

**Permission keys:** `payroll.structure.manage`, `payroll.run.compute`, `payroll.run.approve`, `payroll.disburse`, `payroll.statutory.manage`, `payslip.view.self`, `loan.manage`.
- Roles bundle permissions and may be facility-scoped.
- **Maker and Checker permissions are mutually exclusive on a single run.**

| Action | Super Admin | Maker | Checker | HR Mgr | Employee |
|---|---|---|---|---|---|
| Define/edit structure and components | Y | Y | View | View | – |
| Assign salary to employee | Y | Y | View | Y | – |
| Configure statutory rules | Y | Y | View | – | – |
| Create/compute run | Y | Y | – | – | – |
| Review exceptions | Y | Y | Y | View | – |
| Approve/lock run | Y | – (cannot approve own) | Y | – | – |
| Generate payslips and bank file | Y | Y (after approval) | Y | – | – |
| Mark disbursed / upload UTR | Y | – | Y | – | – |
| Manage loans/advances | Y | Y | Approve | – | Request |
| Approve reimbursement payout | Y | – | Y | – | – |
| View own payslip and tax statement | – | – | – | – | Y (self) |
| View payroll reports | All | Payroll scope | Payroll scope | Cost summary | – |
| View audit log | Y | – | Y | – | – |

**Data scope:**
- Payroll and Finance roles see their assigned facilities.
- Employees see only their own payslips and tax statements.
- HR sees cost summaries only, not individual breakdowns, unless permitted.
- Bank account and others' breakups are masked and never returned in list APIs.

## 3. Data model (MongoDB)

All money is stored as **Decimal128** (Python `Decimal` end to end), never float. The API sends and receives money as **decimal strings**. Runs, line items and payslips are **immutable once locked**.

| Collection | Key fields |
|---|---|
| salary_components | `code`, `name`, `type` (earning/deduction), `method`, `formula`, `flags`, `order`, `effective_from` |
| salary_structures | `name`, `scope` (grade/facility), `component_refs[]`, `effective_from`, `version` |
| employee_salary | `employee_id`, `structure_id`, `overrides[]`, `ctc`, `bank_ref`, `effective_from` |
| statutory_configs | `jurisdiction`, `type` (PF/ESI/PT/TDS/LWF), `params{}`, `effective_from` |
| payroll_runs | `period`, `facility_scope`, `status`, `maker_id`, `checker_id`, `totals{}`, `locked_at` (+ `run_type`, from the unique index) |
| payslips | `employee_id`, `run_id`, `period`, `gross`, `deductions_total`, `net`, `pdf_ref`, `status` |
| payroll_line_items | `run_id`, `employee_id`, `component_code`, `type`, `amount` (Decimal128), `basis` |
| loans | `employee_id`, `principal`, `emi`, `outstanding`, `schedule`, `status` |
| reimbursement_payouts | `claim_id` (→ Reimbursement module), `employee_id`, `approved_amount`, `run_id`, `status` |
| bank_files | `run_id`, `format`, `generated_at`, `storage_key`, `utr_ref`, `status` |

**Component properties:**
- `type`: Earning | Deduction.
- `method`: Fixed amount | Percentage of another component (e.g. HRA = 40% of Basic) | Formula (an expression over earlier components and inputs).
- Basis: full-period | attendance-prorated (payable days).
- Flags: taxable, PF-applicable, ESI-applicable, and others.
- `order`: the evaluation sequence.
- Standard earnings: Basic, HRA, DA, conveyance, medical, special allowance.
- Standard deductions: PF, ESI, PT, TDS, loan EMI.
- Hospital components (inputs come from Attendance and Shifts): night-shift allowance, on-call/standby, shift differential, overtime, risk/duty allowance, locum/visiting-consultant fee (per session).

**Structures:**
- Assigned by grade/facility by default, or overridden per employee in `employee_salary`.
- Effective-dated. A new version never changes past runs.

**Statutory params** (configurable):
- PF: rate %, wage ceiling, applicability. Has employee and employer shares.
- ESI: rate %, wage threshold (applies only below the threshold). Has employee and employer shares.
- PT: slab table per state.
- TDS: slabs, exemptions, regime, declarations.
- LWF: amount, frequency, state.

**Statuses (implied by the spec; it gives no single enum list):**
- Run: created (inputs locked) → computing → computed (draft) / "compute failed" → approved → locked → disbursed. Exceptions send the run back to compute.
- Payslip: draft-less (exists only for locked runs), active, **superseded**.
- Loan: active, paused, foreclosed/closed.
- Bank file: generated → disbursed (UTR attached).
- Reimbursement payout: paid / pending.
- `run_type`: regular, F&F, correction (inferred).

**Indexes and uniqueness:**
- payroll_runs: **unique (period + facility_scope + run_type)** to block duplicates; index on status.
- payslips: **unique (employee_id + run_id)**; index on (employee_id + period) for self-service.
- payroll_line_items: (run_id + employee_id).
- loans: (employee_id + status).
- statutory_configs: (jurisdiction + type + effective_from).

**Integrity:** compute and lock write the run, line items and payslips in one transaction. Rounding follows a single configured policy.

**Referencing:** `employee_salary.employee_id` → Core HR employees. Line items and payslips → `run_id` + `employee_id`. `claim_id` → Reimbursement module.

**Implied collections** (not named in the spec): input snapshot store (attendance/leave figures frozen at run create), arrears records (with source change and affected periods), F&F settlements, tax statements / Form 16, tax declarations, audit_log, outbox.

## 4. State machines and lifecycles

### Payroll run
| Stage | Action | Control |
|---|---|---|
| Create | Lock the attendance/leave input snapshot for the period | maker; one run per period/scope/type |
| Compute | Evaluate components, statutory, loans and arrears into line items and draft payslip data | maker; background job; progress pollable |
| Review | Resolve blocking exceptions (missing bank, negative net, missing rates) | maker; cannot proceed until clear |
| Approve | Checker reviews totals and approves (or rejects) | checker ≠ maker |
| Lock | Run becomes immutable | system |
| Outputs | Payslips, bank file, statutory registers | from the locked run only |
| Disburse | Pay; attach UTR/reference; mark disbursed | finance (checker / super admin) |

- Exceptions send the run back to fix-and-recompute.
- A failed compute rolls back and the run stays in "compute failed"; re-running is idempotent.
- After lock, corrections create a **new correction run** that computes the delta (arrears or recovery). The original stays locked, and its payslip is marked **superseded**.

### Loan
Created (principal, EMI, interest, start period, schedule) → active. Each run deducts the EMI and reduces `outstanding`. A loan can pause and resume, take a revised schedule, or be foreclosed (one-time settlement). It closes when outstanding reaches 0. Every change is audited. Employees can request a loan; the Checker approves.

### F&F
Triggered by `employee.separated`. A special run for one employee under maker-checker, producing a settlement statement and payment, then emits `fnf.settled`.

## 5. API endpoints (all under `/api/v1`)
| Method & path | Purpose | Permission |
|---|---|---|
| GET/POST/PATCH /payroll/components | Manage salary components | payroll.structure.manage |
| GET/POST/PATCH /payroll/structures | Manage salary structures | payroll.structure.manage |
| PUT /employees/{id}/salary | Assign/update an employee's salary and overrides | Maker / HR Mgr / Super Admin |
| GET/POST/PATCH /payroll/statutory-configs | Manage statutory rules | payroll.statutory.manage |
| POST /payroll/runs | Create a run for a period/scope; locks inputs; idempotent | payroll.run.compute |
| POST /payroll/runs/{id}/compute | Compute line items and payslips (draft); background job; idempotent | payroll.run.compute |
| GET /payroll/runs/{id}/exceptions | List blocking exceptions | review |
| POST /payroll/runs/{id}/approve | Checker approves (maker cannot) | payroll.run.approve |
| POST /payroll/runs/{id}/lock | Lock the approved run | approve/system |
| POST /payroll/runs/{id}/payslips | Generate payslip PDFs | after approval |
| POST /payroll/runs/{id}/bank-file | Generate bank disbursement file | after approval |
| POST /payroll/runs/{id}/disburse | Mark disbursed / attach UTR; idempotent | payroll.disburse |
| GET /payslips/me | Employee's own payslips | payslip.view.self |
| GET /payslips/{id}/download | Signed-URL download | self / scoped |
| GET/POST /payroll/loans | List/create loans | loan.manage |
| POST /loans/{id}/foreclose | Foreclose a loan (note: path has no /payroll prefix) | loan.manage |
| POST /payroll/reimbursements/{claimId}/pay | Execute a reimbursement payout | Checker / Super Admin |
| GET /payroll/reports/{key} | Registers, salary register, variance, cost by dept | scoped |
| POST /payroll/runs/{id}/fnf | Produce F&F settlement for a leaver | maker (then checker) |

**Conventions:**
- Error codes: `VALIDATION_ERROR`, `DUPLICATE_RUN`, `RUN_LOCKED`, `SELF_APPROVAL_FORBIDDEN`, `NEGATIVE_NET`, `MISSING_STATUTORY_CONFIG`, `FORBIDDEN`.
- Idempotency keys on create, compute and disburse.
- Decimal strings for all money.

**Missing from the list:** tax statement / Form 16 endpoints, run reject (checker), loan pause/resume/revise and approve, and tax declarations. Expect to add them.

**Report keys** (from the reports section): salary register, payslip batch (restricted), bank transfer file, PF register, ESI register, PT register, TDS register, variance (this cycle vs last), cost by department/facility/grade, loan and advance, reimbursement (claimed vs approved vs paid), disbursement register.

## 6. Business rules and validations
1. **Decimal money.** Decimal128 in storage; one configured rounding policy everywhere.
2. **Net identity.** `net = gross − total_deductions` holds exactly after rounding, for every payslip and the run. Any residual is handled by a configured rule.
3. **Component order.**
   - Evaluate in `order`. Percentage and formula components may reference only *earlier* components. Saving a forward reference is rejected (no cycles).
   - Mandatory components (e.g. Basic) must exist in each structure.
   - A PF-applicable component must be an earning.
4. **No assumed statutory.** Rates and thresholds come only from the `statutory_config` active for the period. If none exists, the run blocks with `MISSING_STATUTORY_CONFIG`. Finance must confirm the config before a period runs.
5. **Input snapshot.** Run create freezes the attendance/leave inputs. Later changes, such as late regularisation, become arrears in the next run.
6. **Maker-checker.** The maker cannot approve their own run (`SELF_APPROVAL_FORBIDDEN`). Lock and disburse both need the Checker's approval.
7. **Locked = immutable.** Edits after lock return `RUN_LOCKED`.
8. **Arrears by reversal.**
   - Arrears = what should have been paid − what was paid, for the affected past periods.
   - They appear as a separate earning line (or a recovery line) in the next open run.
   - The source (which change, which periods) is stored.
   - Retro promotions come from Core HR `employee.promoted` with a past effective date.
9. **Proration.** Attendance-linked components prorate by payable days using the configured method (calendar vs working days). Joiners prorate from DOJ, leavers to LWD. Statutory applies on actual wages.
10. **Negative net guard.** A negative net raises an exception. Policy reduces or defers recoverable deductions (e.g. EMI). A negative amount is never disbursed. Total EMI cannot push net below zero.
11. **One run per period/scope/type**, else `DUPLICATE_RUN`.
12. **Reconciliation.** Payslips, registers, bank file and accounting postings all come from the same locked run and match its totals exactly.
13. **Approved-only payouts.** Reimbursements pay only the approved amount against a valid claim. Claimed and approved are stored separately. Duplicate payouts are blocked, and the payout is marked against the claim.
14. **Audit everything.** Config, structure, salary assignment, create/compute/approve/lock/generate/disburse, payout, loan change, and payslip download/export. Each entry records actor, timestamp, IP and before/after.
15. **Access and masking.** Employees see only their own payslips.

**Further rules from the feature sections:**
- `effective_from` of a structure or salary cannot predate an already-locked run for that employee.
- Statutory config changes are effective-dated and never alter a locked period.
- Applicability and thresholds are re-evaluated per employee per period (e.g. ESI below threshold).
- **TDS** uses YTD taxable earnings, declared investments and the chosen regime. It is projected annually and deducted monthly.
- Employer PF/ESI shares are computed for cost and registers but are not deducted from the employee.
- A payslip exists only for a locked run. Superseded payslips are never deleted.
- Missing OT or allowance rates raise an exception; a rate is never guessed.
- Missing bank details exclude the employee from the bank file, list them for a fix in Core HR, and block disbursement for that employee.
- Each run has one currency/jurisdiction. Mixed scopes need separate runs; multi-currency is on the roadmap.
- **F&F** covers final salary for payable days, pending reimbursements, leave encashment (Leave balance × configured rate), recoveries (loans/advances, notice shortfall) and statutory.
  - Recoveries are capped at the legally recoverable amount (policy-configured).
  - A negative settlement is handled per policy.
- Corrections reconcile already-disbursed amounts and never double-pay.
- **Clinical allowances** depend on a valid clinical credential, read from Core HR.

**Calculation engine order** (pure and deterministic: no wall-clock, no randomness):
1. Gather inputs: the effective structure, payable days/LOP, OT/night/on-call hours, leave, loans, approved reimbursements, arrears.
2. Evaluate components in order, with proration.
3. Resolve statutory deductions.
4. gross = Σ earnings; then sum deductions; net = gross − deductions; then round.
5. Write one line item per component, plus the payslip record.

**Payslip content:**
- Header: facility, name and code, designation, department, period, PAN/PF/ESI ids, masked bank account, payable/LOP days.
- Each earning with gross; each deduction with total.
- Net pay in figures and words.
- Optional employer contributions and YTD figures.
- Rendered as a private PDF from a configured template.

## 7. Events and integrations

**Emitted** (via the outbox):

| Event | When | Consumers |
|---|---|---|
| payroll.run.created | Run created | (audit) |
| payroll.run.computed | Compute done | (notify checker) |
| payroll.run.approved | Checker approved | (notify maker) |
| payroll.run.locked | Approved and locked | Accounting (cost post), Audit |
| payslip.generated | PDFs ready | ESS / Mobile |
| bankfile.generated | Bank file produced | Finance |
| payroll.disbursed | UTR attached | ESS, Accounting |
| loan.recovered | EMI deducted | Loan ledger, Employee |
| reimbursement.paid | Claim paid | Reimbursement module |
| fnf.settled | Exit settlement done | Core HR (separation close), Accounting |
| statutory.registers.ready | Registers generated | Compliance |

Note: `statutory.registers.ready` is in the events table but not in the backend's emitted list. Treat it as emitted.

**Consumed:**
- **Core HR:** `employee.activated`, `employee.promoted`, `employee.confirmed`, `employee.separated` (triggers F&F). Also `credential.expired` / `credential.verified` for clinical-allowance eligibility. Reads employee, grade/band, employment type, bank ref, PAN/PF/ESI ids.
- **Attendance:** `attendance.period.locked` → payable days, OT, night hours, LOP. `attendance.regularized` → recompute input; after lock this becomes arrears.
- **Shifts:** night, on-call and shift-differential hours. No event name given.
- **Leave:** paid/unpaid days and encashment balance.
- **Reimbursement:** approved claims.

**Outputs:**
- ESS: payslips and tax statements.
- Bank: the file, then UTR.
- Compliance: registers and returns.
- Accounting: cost postings on lock.

**User notifications** are async, with a dedupe key and retries. Payslip and salary-credit messages fire only after lock/disburse.

| Notification | Recipients | Channels |
|---|---|---|
| Run awaiting approval | Finance approver | In-app, email |
| Run approved/locked | Payroll officer | In-app |
| Payslip available | Employee | Push, email, in-app |
| Salary credited | Employee | Push, in-app |
| Loan EMI deducted / loan closed | Employee | In-app |
| Reimbursement paid | Employee | Push, in-app |
| Exception needs fixing | Payroll officer, and HR for data fixes | In-app, email |

## 8. Background jobs
1. **Run compute** (Celery) for large populations. Writes transactionally; progress is pollable; idempotent re-run.
2. **Payslip PDF rendering** on run lock. Stored in private object storage; then notify the employee.
3. **Bank file generation**, and **statutory register generation** from the locked run.
4. **Annual tax statement / Form 16** generation from the year's locked runs.
5. **Large report/export jobs** (audited) and scheduled report emails.
6. **Notification dispatch**, plus the **outbox relay**.
7. **F&F run** triggered by the `employee.separated` consumer.

## 9. Edge cases, security and privacy, non-functional points
- **Fail closed on money.** Block rather than guess. Never disburse an unapproved or negative amount.
- **Bank accounts** are encrypted/tokenised (shared with Core HR) and masked everywhere except the permitted single-record view.
- **Statutory IDs** (PAN/PF/ESI) are access-restricted.
- **Logs** must never contain full bank numbers, PANs, salary figures tied to an identity, or secrets.
- **Bulk exports** (registers, bank file, payslip batch) are restricted and logged. Every payslip view/download is audited.
- **Signed URLs.** Short-lived, for payslip and tax-statement downloads.
- **Edge cases:**
  - A joiner or leaver mid-period is prorated; a leaver is also routed to F&F and future deductions stop.
  - A late regularisation becomes arrears.
  - A compute failure rolls back.
  - Rounding residuals follow the configured rule.
  - Viewing another employee's payslip returns `FORBIDDEN`.
  - Event failure is handled by the outbox; consumers are idempotent.
- **Retention.** Payslips, registers and tax statements are kept for the legal period.
- **QA priorities.** Decimal and rounding accuracy, proration, maker-checker, lock immutability, idempotent re-runs, statutory correctness, and reconciliation. A parallel run against the legacy payroll before go-live.
- **Desktop-first UI.** The ESS payslip view is mobile. The live compute view needs job-status polling.

## 10. Open questions / Confirm items, and inconsistencies
Confirm list from the spec:
1. **Calculation ownership.** Does the HRMS compute payroll in full, or import approved figures from an external system? This is a major architecture fork.
2. Statutory jurisdiction and rates (PF/ESI/PT/TDS/LWF rates, ceilings, slabs, tax regime).
3. Exact components, formulas and dependencies (e.g. the HRA basis).
4. Hospital pay rules: night, on-call, shift differential, OT and risk-allowance rates, and how they derive from attendance and shifts.
5. Payroll calendar: period, attendance cut-off, pay date.
6. Proration method: calendar vs working days.
7. Rounding: per-component vs net, direction, precision.
8. OT and allowance multipliers and eligibility.
9. Loans: interest, foreclosure, maximum EMI vs net floor.
10. Reimbursements: via payroll or separate, and taxability.
11. F&F: encashment rate, notice recovery, recoverable limits.
12. Bank file layout(s) and multi-bank support.
13. Approval path for arrears and corrections, and how they appear on the payslip.

**Inconsistencies and gaps:**
- **Run stages.** The scope table says "Lock → compute → review → approve → lock". The first "lock" is the input-snapshot lock at create, not the run lock.
- **Payable-days formula differs from Attendance.** Payroll's glossary: present + paid leave + holidays − LOP. Attendance's: + weekly_off too. Align the two.
- **"Generate payslips and bank file"** is allowed to the Maker "after approval". But generation happens from the *locked* run, and the PDF job is triggered automatically on lock. Decide whether the endpoint is a manual trigger or a re-trigger.
- **Who calls lock.** The lock endpoint exists, but the stage table says lock is done by "system". Decide whether approve auto-locks.
- **Unnamed status enums.** No explicit enum lists for run, payslip, loan or bank-file statuses.
- **Path prefixes.** `POST /loans/{id}/foreclose` lacks the `/payroll` prefix used elsewhere.
- **Missing sample JSON** for the payslip document, compute and approve.

**Biometric:** not mentioned in this module. There is no conflict with "no biometric attendance". Payroll consumes payable days, OT and LOP from the (geo-fenced) Attendance module.
