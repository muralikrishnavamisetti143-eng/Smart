# Payroll Management — Frontend Digest (Module 2)

## 1. Purpose
Turns verified workforce data (Core HR identity/grade/bank refs, Attendance payable days/OT/LOP, Shifts night/on-call hours, Leave paid/unpaid days, loans, reimbursements, arrears) into accurate, compliant, auditable pay: configurable salary structures, a maker-checker payroll run (create → compute → review → approve → lock → outputs → disburse), statutory deductions (PF/ESI/PT/TDS/LWF), payslip PDFs & tax statements, bank files, loans/advances, reimbursement payouts, arrears and Full-and-Final settlement. Deterministic decimal maths; locked runs immutable; corrections are new runs.

## 2. Roles & permissions
Strict maker-checker: the person who computes a run cannot approve it (system blocks self-approval). Every action backend-authorised and audited.

| Action | Super Admin | Payroll Officer (Maker) | Finance Approver (Checker) | HR Manager | Employee |
|---|---|---|---|---|---|
| Define / edit salary structure & components | ✓ | ✓ | View | View | – |
| Assign salary to employee | ✓ | ✓ | View | ✓ | – |
| Configure statutory rules | ✓ | ✓ | View | – | – |
| Create / compute payroll run | ✓ | ✓ | – | – | – |
| Review exceptions | ✓ | ✓ | ✓ | View | – |
| Approve / lock run | ✓ | – (maker cannot approve own) | ✓ | – | – |
| Generate payslips & bank file | ✓ | ✓ (after approval) | ✓ | – | – |
| Mark disbursed / upload UTR | ✓ | – | ✓ | – | – |
| Manage loans / advances | ✓ | ✓ | Approve | – | Request |
| Approve reimbursement payout | ✓ | – | ✓ | – | – |
| View own payslip & tax statement | – | – | – | – | ✓ (self) |
| View payroll reports | All | Payroll scope | Payroll scope | Cost summary | – |
| View audit log | ✓ | – | ✓ | – | – |

**Permission codes:** `payroll.structure.manage`, `payroll.run.compute`, `payroll.run.approve`, `payroll.disburse`, `payroll.statutory.manage`, `payslip.view.self`, `loan.manage`. Roles bundle them, may be facility-scoped; Maker and Checker permissions are mutually exclusive on a single run.

**Data scope:** Payroll/Finance see payroll across assigned facilities; employees see only own payslips and tax statements; HR sees cost summaries, not individual sensitive breakdowns unless permitted. Bank account and others' salary breakup masked and never returned in list APIs. Statutory IDs (PAN/PF/ESI) access-restricted. Disburse is Finance-only.

## 3. Screens / pages (web)
Global UI states: loading (skeletons), empty, error (retry), **computing** (progress via job polling), **locked** (read-only badge), **masked** (sensitive fields for non-permitted viewers). Desktop-first; ESS payslip view mobile-friendly; WCAG 2.1 AA; localised currency/number formats.

**/payroll/components & /payroll/structures — Component & structure builder** (Super Admin, Payroll Officer edit; Finance, HR Manager view)
- Create components (method, formula, flags, order) and assemble ordered structures by grade/facility.
- Formula builder validates references only to earlier components (no cycles) with **live preview on a sample salary**.
- Shows effective_from / version per structure/component.

**/payroll/employees/:id/salary — Employee salary assignment** (Super Admin, Payroll Officer, HR Manager edit; Finance view)
- Assign structure, individual overrides, CTC, effective date.

**/payroll/statutory — Statutory config** (Super Admin, Payroll Officer edit; Finance view)
- Maintain PF/ESI/PT/TDS/LWF parameters, effective-dated, per jurisdiction.

**/payroll/runs — Payroll run dashboard**
- Period status, totals, stepper: create → compute → review → approve → lock → outputs (then disburse). Stepper reflects backend status; actions enable only at the right stage and for the right role. Computing shows progress (polling).

**/payroll/runs/:id/exceptions — Exception review**
- Blocking exceptions (missing bank, negative net, missing rates, missing OT/allowance rate) with fix links; each row deep-links to the fix (e.g. employee bank details in Core HR). Approve disabled until list is empty.

**/payroll/runs/:id/approve — Approval screen**
- Checker reviews totals and approves/rejects; maker sees approve disabled. Approve/lock/disburse require explicit confirmation and show who approved.

**/payroll/runs/:id/payslips — Payslip view**
- Per-employee breakup; batch generate/download (restricted, logged).

**/payroll/loans — Loans & advances** — create, schedule, foreclose; outstanding balances; pause/resume; revised schedules.

**/payroll/reimbursements — Reimbursement payout** — approved claims ready to pay (claimed vs approved amounts kept distinct).

**/payroll/reports — Reports** — salary register, statutory registers, variance, cost by department, bank file, etc.

**Disbursement** (within run): generate bank file, upload UTR/reference, mark disbursed; list of employees excluded for missing/invalid bank details.

**F&F settlement** for a leaver (special run, maker-checker) producing settlement statement — UI implied.

**/payslips — My payslips (ESS)** — employee self-service list + download (signed URL) + tax statements (Form 16 / annual). Mobile-friendly; also delivered in ESS/mobile app.

Role rendering: Maker sees compute/generate; Checker sees approve/disburse; employees see only their payslips.

## 4. Forms
Money fields: decimal input with currency formatting; **no floating-point rounding in UI**; money sent/returned as decimal strings.

**Salary component**
- `code`, `name`
- `type`: Earning | Deduction
- `method`: Fixed amount | Percentage of another component (e.g. HRA = 40% of Basic) | Formula (expression over earlier components/inputs)
- `formula` / percentage + base component (only earlier components; no cycles)
- Basis: Full-period | Attendance-prorated (payable days)
- Flags: Taxable, PF-applicable, ESI-applicable, etc. (PF-applicable must be an Earning)
- `order` (evaluation sequence)
- `effective_from`
- Standard examples: earnings Basic, HRA, DA, conveyance, medical, special allowance; deductions PF, ESI, Professional Tax, TDS, loan EMI. Hospital pay: night-shift allowance, on-call/standby allowance, shift differential, overtime, risk/duty allowance, locum/visiting-consultant fee.

**Salary structure** — name, scope (grade/facility), component_refs[] (ordered), effective_from, version. Mandatory components (e.g. Basic) must exist.

**Employee salary assignment** — structure_id, overrides[], ctc, bank_ref, effective_from. Effective-from cannot predate an already-locked run for that employee.

**Statutory config** — jurisdiction, type (PF / ESI / PT / TDS / LWF), params{}, effective_from. Params: PF rate %, wage ceiling, applicability; ESI rate %, wage threshold; PT slab table per state; TDS slabs, exemptions, regime, declarations; LWF amount, frequency, state.

**Create payroll run** — period, facility_scope (run type implied by unique index); idempotency key.

**Disburse** — UTR / reference; idempotency key.

**Loan / advance** — employee, principal, EMI (instalments), interest (if any), start period, schedule; actions foreclose, pause/resume, revise schedule.

**Reimbursement payout** — against claim_id; approved amount only; payslip earning line or separate payment per policy.

## 5. Entities & fields
- **salary_components:** code, name, type (earning/deduction), method, formula, flags, order, effective_from
- **salary_structures:** name, scope (grade/facility), component_refs[], effective_from, version
- **employee_salary:** employee_id, structure_id, overrides[], ctc, bank_ref, effective_from
- **statutory_configs:** jurisdiction, type (PF/ESI/PT/TDS/LWF), params{}, effective_from
- **payroll_runs:** period, facility_scope, status, maker_id, checker_id, totals{}, locked_at (unique on period + facility_scope + run_type)
- **payslips:** employee_id, run_id, period, gross, deductions_total, net, pdf_ref, status (superseded payslips retained)
- **payroll_line_items:** run_id, employee_id, component_code, type, amount (Decimal128), basis
- **loans:** employee_id, principal, emi, outstanding, schedule, status
- **reimbursement_payouts:** claim_id, employee_id, approved_amount, run_id, status
- **bank_files:** run_id, format, generated_at, storage_key, utr_ref, status

**Payslip content (render):** Header — hospital/facility, employee name & code, designation, department, period, PAN/PF/ESI ids, bank account (masked), payable/LOP days. Earnings — each component + gross total. Deductions — PF, ESI, PT, TDS, loan EMI each + total deductions. Net pay in figures **and words**. Optional/configurable employer contributions and YTD. Loans, reimbursements, arrears appear as explicit line items.

**Run stages / state machine:**
| Stage | Action | Control |
|---|---|---|
| Create | Lock attendance/leave input snapshot | maker; one run per period/scope |
| Compute | Components, statutory, loans, arrears → line items + draft payslips | maker; background job |
| Review | Resolve blocking exceptions | maker; cannot proceed until clear |
| Approve | Checker reviews totals, approves | checker ≠ maker |
| Lock | Immutable | system |
| Outputs | Payslips, bank file, statutory registers | from locked run |
| Disburse | Pay, attach UTR, mark disbursed | finance |
Exceptions send run back to fix-and-recompute. Failed compute → status "compute failed" (safe re-run). After lock: no edits (`RUN_LOCKED`); corrections = new run. Exact `status` enum string values are not listed in spec.

Key concepts: gross = sum of earnings; net = gross − deductions; payable days = present + paid leave + holidays − LOP; CTC ≠ take-home.

## 6. Workflows / scenarios
- **S1 Standard monthly run:** Maker creates run (locks inputs) → compute (progress) → review exceptions → "Run awaiting approval" to Finance → Checker approves (confirm dialog) → lock → generate payslips, bank file, registers → disburse with UTR. Exceptions block approval.
- **S2 New joiner mid-month:** prorate by payable days from DOJ; statutory on actual wages; method config-driven.
- **S3 Leaver / F&F:** on `employee.separated`, F&F run: final payable days, leave encashment, pending reimbursements, loan recovery, notice shortfall, statutory → settlement statement & payment, maker-checker. Recovery capped to legally recoverable; negative settlement per policy.
- **S4 LOP from attendance:** unpaid absences reduce payable days; LOP line; late regularisation after lock → arrears next run.
- **S5 Overtime & night allowance:** hours × configured rates; missing rate → exception (not assumed).
- **S6 Retro promotion arrears:** arrears = new − old for past periods, separate earning line in current open run; past locked run untouched; source stored.
- **S7 Loan recovery:** EMI auto-deducted each run; outstanding reduces; if net would go negative, deduction reduced/skipped per policy and flagged.
- **S8 Reimbursement payout:** approved claim paid via payroll, recorded against claim; only approved amount; duplicates blocked.
- **S9 Correction / re-run:** after lock, correction run computes delta/arrears/recovery; original payslip marked superseded; disbursed amounts reconciled, not double-paid.
- **S10 Bank file & disbursement (Finance):** generate bank-format file; upload UTR; mark disbursed; employees with missing/invalid bank excluded and listed for fix.
- **S11 Statutory filing (Finance):** export PF/ESI/PT/TDS registers and return data from locked run.
- **S12 Employee views payslip:** downloads current payslip and annual tax statement via signed URL; access audited; cannot see others'.
- **Payslip generation:** on lock, background job renders private PDF per employee → "Payslip available" (push + email + in-app) → download via short-lived signed URL.

## 7. API endpoints (REST `/api/v1`, JWT; money as decimal strings; run & disburse idempotent)
| Method & path | Purpose | Roles |
|---|---|---|
| GET/POST/PATCH /payroll/components | Manage salary components | Super Admin, Payroll Officer (view: Finance, HR Mgr) |
| GET/POST/PATCH /payroll/structures | Manage salary structures | same |
| PUT /employees/{id}/salary | Assign/update employee salary & overrides | Super Admin, Payroll Officer, HR Mgr |
| GET/POST/PATCH /payroll/statutory-configs | Manage statutory rules | Super Admin, Payroll Officer |
| POST /payroll/runs | Create run for period/scope (locks inputs); idempotency key | Maker |
| POST /payroll/runs/{id}/compute | Compute line items & draft payslips (background; pollable); idempotency key | Maker |
| GET /payroll/runs/{id}/exceptions | List blocking exceptions | Maker, Checker, (HR view) |
| POST /payroll/runs/{id}/approve | Checker approves (maker cannot) | Checker |
| POST /payroll/runs/{id}/lock | Lock approved run | Checker/system |
| POST /payroll/runs/{id}/payslips | Generate payslip PDFs | Maker (after approval), Checker |
| POST /payroll/runs/{id}/bank-file | Generate bank disbursement file | Maker (after approval), Checker |
| POST /payroll/runs/{id}/disburse | Mark disbursed / attach UTR; idempotency key | Finance |
| GET /payslips/me · GET /payslips/{id}/download | Employee self-service (signed URL) | Employee |
| GET/POST /payroll/loans · POST /loans/{id}/foreclose | Loans & advances | Super Admin, Payroll Officer |
| POST /payroll/reimbursements/{claimId}/pay | Execute reimbursement payout | Super Admin, Finance |
| GET /payroll/reports/{key} | Registers, salary register, variance, cost by dept | scoped |
| POST /payroll/runs/{id}/fnf | Produce F&F settlement for a leaver | Maker (+ checker approval) |

Errors: `VALIDATION_ERROR`, `DUPLICATE_RUN`, `RUN_LOCKED`, `SELF_APPROVAL_FORBIDDEN`, `NEGATIVE_NET`, `MISSING_STATUTORY_CONFIG`, `FORBIDDEN`. Samples ("compute a run", "approve (maker-checker)") and payslip document shape are referenced but missing from the export.

## 8. Business rules & validations affecting the UI
1. Decimal money everywhere; single rounding policy; never float (use decimal library in UI; display configured currency/rounding).
2. Net identity: net = gross − total_deductions exactly; UI must display backend values, not recompute with floats.
3. Component order: percentage/formula may reference only earlier components → formula builder restricts choices / rejects cycles.
4. No assumed statutory rates; all from active statutory_config, confirmed by Finance.
5. Input snapshot locked at run create; later input changes become arrears.
6. Maker-checker: maker's Approve disabled; backend `SELF_APPROVAL_FORBIDDEN`.
7. Locked = immutable: read-only badge, no edit actions; corrections via new run.
8. Arrears by reversal: explicit arrears/recovery line items in an open run.
9. Proration by payable days (configured method); joiners from DOJ, leavers to LWD.
10. Negative net guard: exception; reduce/defer recoverable deductions; never disburse negative.
11. One run per period + facility scope + type (`DUPLICATE_RUN`) → disable/handle create for existing period.
12. Reconciliation: payslips, registers, bank file all from same locked run.
13. Approved-only reimbursement payouts; duplicates blocked.
14. Audit everything (config, structure, assignment, run actions, payout, loan change, payslip download/export).
15. Employees see only own payslips; bank and others' breakdowns masked/excluded from lists.
- Statutory flag consistency (PF-applicable must be earning); mandatory components in structure; effective-from cannot predate a locked run.
- Payslip exists only for a locked run — drafts have no payslip (no download before lock).
- Approve disabled while exceptions exist; approve/lock/disburse need explicit confirmation and show approver.
- Payslip/salary-credit notifications only after lock/disburse.
- One currency/jurisdiction per run.
- Recoveries in F&F capped by policy; leave encashment = Leave balance × configured rate.

## 9. Integrations with other modules
- **Inputs:** Core HR (employee, grade/band, employment type, bank ref; reacts to activated/promoted/confirmed/separated); Attendance (payable days, overtime, LOP — on `attendance.period.locked`); Shifts (night / on-call / shift-differential hours); Leave (paid/unpaid days, leave-encashment balance); Reimbursement module (approved claims; submission/approval owned there); Allowance module (allowance-rule configuration).
- **Outputs:** ESS / Mobile (payslips, tax statements via `payslip.generated`); Bank (disbursement file, disbursed status + UTR); Compliance (statutory registers & returns data); Accounting (cost postings on lock); Core HR (`fnf.settled` closes separation).
- Exception rows deep-link to Core HR (e.g. bank details). Clinical allowance eligibility reads credential status from Core HR.
- Templates/channel preferences and statutory/policy configs in Company Administration; leadership dashboards owned by Reports module.

## 10. Notifications & events
User notifications: Run awaiting approval (Finance approver; in-app, email); Run approved / locked (Payroll officer; in-app); Payslip available (Employee; push, email, in-app); Salary credited (Employee; push, in-app); Loan EMI deducted / loan closed (Employee; in-app); Reimbursement paid (Employee; push, in-app); Exception needs fixing (Payroll officer and HR for data fixes; in-app, email). Async, deduped.
Domain events: payroll.run.created, payroll.run.computed, payroll.run.approved, payroll.run.locked, payslip.generated, bankfile.generated, payroll.disbursed, loan.recovered, reimbursement.paid, fnf.settled, statutory.registers.ready.

## 11. Reports / dashboards / widgets
All from locked runs; data-scoped; Excel/PDF/CSV + bank-specific formats; large exports in background; audited; drill-down to employee/component line item; schedulable email.
| Report | Content | Filters |
|---|---|---|
| Salary register | Per-employee earnings, deductions, gross, net | period, facility, department |
| Payslip batch | All payslips for a run (bulk PDF, restricted) | run / period |
| Bank transfer file | Net pay per employee in bank format | run, bank |
| PF register | PF wages, employee + employer contribution | period, facility |
| ESI register | ESI wages & contributions | period, facility |
| Professional Tax register | PT by state slab | period, state |
| TDS register | Tax deducted per employee; returns & Form 16 data | period, employee |
| Variance report | This cycle vs last: headcount, gross, net, by component | period vs period |
| Cost by department | Cost by department/facility/grade | period, facility |
| Loan & advance report | Outstanding, recovered, closed | status, employee |
| Reimbursement report | Claimed vs approved vs paid | period, category |
| Disbursement register | Net paid, UTR/reference, status | run |
Widgets: run dashboard (period status, totals, stepper); headcount cost and variance feed leadership dashboards (Reports module). HR Manager sees cost summary only.

## 12. Edge cases & error states
- New joiner / leaver mid-period → prorated; leaver routed to F&F, future deductions stopped.
- Negative net → exception; never disburse negative.
- Missing bank details → excluded from bank file, listed for fix in Core HR, disburse blocked for that employee.
- Missing statutory config → run blocked `MISSING_STATUTORY_CONFIG`.
- Missing OT/allowance rate → exception, no guessed rate.
- Duplicate run → `DUPLICATE_RUN`.
- Retro change to locked period / late regularisation → arrears in next open run.
- Compute job fails midway → rollback, status "compute failed", re-run safe (idempotent) — show retry.
- Rounding residual handled by configured rule.
- Maker approving own run → `SELF_APPROVAL_FORBIDDEN`.
- Edit after approval → `RUN_LOCKED`; offer correction run.
- Mixed currency/jurisdiction scopes → separate runs (multi-currency is roadmap).
- Employee viewing another's payslip → `FORBIDDEN`, no leakage.
- Already-disbursed amounts in correction run → reconciled, not double-paid.
- Superseded payslips retained and marked superseded.

## 13. Open questions / Confirm items
- Calculation ownership: full HRMS calculation vs import approved figures from external payroll.
- Statutory jurisdiction & rates (PF/ESI/PT/TDS/LWF rates, ceilings, slabs, tax regime).
- Exact component list, methods, inter-dependencies (e.g. HRA basis).
- Hospital pay rules: night, on-call, shift-differential, overtime, risk-allowance rates and derivation.
- Payroll calendar & cut-off: pay period, attendance cut-off, pay date.
- Proration method: calendar vs working days (S2).
- Rounding policy: per-component vs net, direction, precision.
- Overtime & allowance multipliers and eligibility.
- Loans: interest, foreclosure, max EMI vs net floor.
- Reimbursements: via payroll or separately; taxability.
- F&F: leave encashment rate, notice recovery, recoverable limits.
- Bank file format(s) and multi-bank support.
- Arrears & corrections approval path and payslip presentation.

## 14. Inconsistencies noticed
- Section 2 run flow "Lock → compute → review → approve → lock → outputs → disburse" vs Section 6 starting with "Create" (which locks inputs).
- `payroll_runs` status enum values not enumerated; only "compute failed", "locked", draft are implied. `run_type` appears in the unique index but not in key fields.
- Lock is described as a "system" stage, yet there is an explicit `POST /payroll/runs/{id}/lock`; who calls it (Checker vs automatic after approve) is unclear.
- Approval screen says Checker "approves/rejects", but there is no reject endpoint or rejected status.
- HR Manager can "Assign salary to employee" (✓) while data scope says HR sees cost summaries, not individual sensitive breakdowns.
- Loans: Employee "Request" and Finance "Approve" in roles table, but no loan request/approval endpoint, status values or ESS loan-request screen are specified.
- Reimbursement payout approval: Payroll Officer "–" in roles table, but S8 actor is Payroll and the screen is for payroll.
- F&F endpoint `POST /payroll/runs/{id}/fnf` needs a run id though F&F is described as a special per-employee run.
- `PUT /employees/{id}/salary` sits under `/employees`, not `/payroll`.
- Payable-days definition here (present + paid leave + holidays − LOP) omits weekly-off, which Attendance includes.
- Acceptance tests cite "Rule 8" for statutory config changes; rule 8 is arrears by reversal.
- Samples (compute, approve) and payslip document shape missing in export.
- Biometrics: no biometric/fingerprint/face mentions in this module.
