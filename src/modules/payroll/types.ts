/** Types for the Payroll & Finance module. Money is ALWAYS a decimal string ("12345.00"). */
import type { EmployeeRef } from '@/api/lookups';

export type Money = string;

export interface UserStamp {
  id: string;
  name: string;
  at: string;
}

export interface HistoryEntry {
  id: string;
  action: string;
  by: string;
  by_name: string;
  at: string;
  comment?: string | null;
}

/* ---------------- Salary setup ---------------- */

export type ComponentType = 'earning' | 'deduction';
export type ComponentMethod = 'fixed' | 'percentage' | 'formula' | 'rate' | 'statutory' | 'system';
export type ComponentBasis = 'full' | 'prorated' | 'actuals';
export type ComponentCategory = 'standard' | 'hospital' | 'statutory' | 'system';

export interface SalaryComponent {
  id: string;
  code: string;
  name: string;
  type: ComponentType;
  method: ComponentMethod;
  category: ComponentCategory;
  amount?: Money | null; // fixed
  percentage?: string | null; // percentage
  base_component?: string | null; // percentage base (code of an earlier component or CTC_M)
  formula?: string | null; // formula
  rate?: Money | null; // rate × unit_input
  unit_input?: string | null; // e.g. NIGHT_SHIFTS
  basis: ComponentBasis;
  taxable: boolean;
  pf_applicable: boolean;
  esi_applicable: boolean;
  order: number;
  effective_from: string;
  version: number;
  status: 'active' | 'inactive';
  /** Rate/eligibility pending written HR/Finance confirmation. */
  needs_confirmation: boolean;
  description?: string | null;
  updated_at: string;
}

export interface FormulaInput {
  code: string;
  label: string;
}

export interface ComponentPreviewResult {
  ok: boolean;
  error?: string | null;
  references: string[];
  sample_ctc_annual: Money;
  lines: BreakupLine[];
  result?: Money | null;
}

export interface SalaryStructure {
  id: string;
  code: string;
  name: string;
  grade_ids: string[];
  facility_id: string | null;
  statutory_profile: 'employee' | 'professional' | 'stipend';
  component_codes: string[];
  effective_from: string;
  version: number;
  status: 'active' | 'inactive';
  employee_count: number;
  updated_at: string;
}

export interface BreakupLine {
  code: string;
  name: string;
  type: ComponentType | 'employer';
  amount: Money;
  basis?: ComponentBasis | string;
  note?: string | null;
}

export interface SalaryBreakup {
  ctc_annual: Money;
  ctc_monthly: Money;
  earnings: BreakupLine[];
  deductions: BreakupLine[];
  employer: BreakupLine[];
  variable: { code: string; name: string; note: string }[];
  gross_monthly: Money;
  deductions_monthly: Money;
  net_monthly: Money;
  employer_monthly: Money;
}

export interface EmployeeSalaryRow {
  id: string;
  employee: EmployeeRef & { grade_code?: string; employment_type?: string; status?: string };
  structure_id: string | null;
  structure_name: string | null;
  ctc_annual: Money | null;
  gross_monthly: Money | null;
  effective_from: string | null;
  bank_status: 'verified' | 'pending_verification' | 'missing';
}

export interface EmployeeSalaryDetail {
  employee: EmployeeRef & { grade_code?: string; employment_type?: string; status?: string; facility_id?: string };
  current: {
    id: string;
    structure_id: string;
    structure_name: string;
    ctc_annual: Money;
    effective_from: string;
    overrides: { code: string; amount: Money }[];
    updated_by_name?: string;
    updated_at: string;
  } | null;
  breakup: SalaryBreakup | null;
  history: { id: string; structure_name: string; ctc_annual: Money; effective_from: string; effective_to: string | null; updated_by_name: string }[];
  last_locked_period: string | null;
  min_effective_from: string | null;
}

/* ---------------- Statutory ---------------- */

export type StatutoryType = 'PF' | 'ESI' | 'PT' | 'TDS' | 'LWF';

export interface Slab {
  from: Money;
  to: Money | null;
  amount?: Money; // PT / LWF fixed amount
  rate?: string; // TDS %
}

export interface StatutoryConfig {
  id: string;
  type: StatutoryType;
  jurisdiction: string;
  params: Record<string, string | boolean | null | Slab[]>;
  effective_from: string;
  effective_to: string | null;
  version: number;
  status: 'active' | 'scheduled' | 'superseded';
  confirmed_by_finance: boolean;
  confirmed_by_name?: string | null;
  notes?: string | null;
  updated_by_name: string;
  updated_at: string;
}

/* ---------------- Runs ---------------- */

export type RunStatus = 'draft' | 'computing' | 'compute_failed' | 'review' | 'approved' | 'locked' | 'disbursed' | 'cancelled';
export type RunType = 'regular' | 'arrears' | 'off_cycle';

export interface RunTotals {
  headcount: number;
  gross: Money;
  deductions: Money;
  net: Money;
  employer_cost: Money;
  pf_employee: Money;
  pf_employer: Money;
  esi_employee: Money;
  esi_employer: Money;
  pt: Money;
  tds: Money;
  held_count: number;
  /** For correction runs: amount payable after reconciliation with already-paid net. */
  net_payable_delta?: Money;
}

export interface PayrollRun {
  id: string;
  run_no: string;
  period: string; // YYYY-MM
  period_label: string;
  run_type: RunType;
  facility_scope: string; // 'all' | facility id
  facility_scope_name: string;
  status: RunStatus;
  progress: number;
  maker: EmployeeRef | null;
  computed_by: EmployeeRef | null;
  checker: EmployeeRef | null;
  approved_at: string | null;
  locked_by: EmployeeRef | null;
  locked_at: string | null;
  disbursed_by: EmployeeRef | null;
  disbursed_at: string | null;
  payment_reference: string | null;
  payment_date: string | null;
  inputs_locked_at: string;
  computed_at: string | null;
  totals: RunTotals | null;
  exceptions_open: number;
  exceptions_blocking_open: number;
  outputs: {
    payslips_generated_at: string | null;
    bank_file_generated_at: string | null;
    registers_generated_at: string | null;
    bank_excluded: number;
  };
  corrects_run_id: string | null;
  corrects_run_no: string | null;
  correction_reason: string | null;
  compute_error: string | null;
  /** Permission-aware hints from the server. */
  can_approve: boolean;
  approve_block_reason: string | null;
  is_maker: boolean;
  created_at: string;
}

export interface RunTimelineEntry {
  id: string;
  action: string;
  by_name: string;
  at: string;
  comment?: string | null;
}

export interface RegisterRow {
  id: string;
  employee: EmployeeRef;
  payable_days: string;
  lop_days: string;
  gross: Money;
  deductions: Money;
  net: Money;
  previously_paid?: Money | null;
  net_delta?: Money | null;
  bank_status: 'verified' | 'pending_verification' | 'missing';
  held: boolean;
  hold_reason?: string | null;
  has_exception: boolean;
}

export interface RunLineDetail {
  id: string;
  employee: EmployeeRef;
  inputs: Record<string, string>;
  earnings: BreakupLine[];
  deductions: BreakupLine[];
  employer: BreakupLine[];
  gross: Money;
  deductions_total: Money;
  net: Money;
  previously_paid?: Money | null;
  net_delta?: Money | null;
  held: boolean;
  hold_reason?: string | null;
}

export type ExceptionCode = 'MISSING_BANK' | 'NEGATIVE_NET' | 'MISSING_RATE' | 'MISSING_SALARY' | 'EMI_DEFERRED' | 'BANK_UNVERIFIED';

export interface RunException {
  id: string;
  run_id: string;
  employee: EmployeeRef | null;
  code: ExceptionCode;
  severity: 'blocking' | 'warning';
  message: string;
  fix_link: string | null;
  fix_label: string | null;
  status: 'open' | 'resolved' | 'held';
  resolution?: string | null;
  resolved_by_name?: string | null;
  resolved_at?: string | null;
}

export interface BankFileResult {
  filename: string;
  content: string;
  mime: string;
  included: number;
  excluded: { employee: EmployeeRef; reason: string }[];
  total: Money;
}

export interface DownloadPayload {
  filename: string;
  content: string;
  mime: string;
}

export interface TableReport {
  key: string;
  title: string;
  subtitle?: string;
  columns: { key: string; label: string; money?: boolean }[];
  rows: Record<string, string | number | null>[];
  totals?: Record<string, string | number | null>;
}

/* ---------------- Payslips ---------------- */

export interface PayslipSummary {
  id: string;
  run_id: string;
  run_type: RunType;
  period: string;
  period_label: string;
  employee: EmployeeRef;
  gross: Money;
  deductions_total: Money;
  net: Money;
  status: 'published' | 'superseded';
  revised: boolean;
  generated_at: string;
}

export interface Payslip extends PayslipSummary {
  facility_name: string;
  designation?: string;
  department?: string;
  pan_masked: string;
  uan_masked: string;
  esi_masked: string | null;
  bank_masked: string | null;
  bank_name: string | null;
  payable_days: string;
  lop_days: string;
  days_in_month: string;
  earnings: BreakupLine[];
  deductions: BreakupLine[];
  employer: BreakupLine[];
  net_in_words: string;
  ytd: { gross: Money; deductions: Money; net: Money; tds: Money; pf: Money };
  previously_paid?: Money | null;
  net_delta?: Money | null;
  superseded_by?: string | null;
  supersedes?: string | null;
}

export interface TaxStatement {
  id: string;
  financial_year: string;
  kind: 'form16' | 'projection';
  status: 'available' | 'projected';
  gross_salary: Money;
  exemptions: Money;
  standard_deduction: Money;
  taxable_income: Money;
  tax_payable: Money;
  tds_deducted: Money;
  regime: string;
  generated_at: string | null;
}

/* ---------------- Loans / F&F ---------------- */

export interface LoanScheduleRow {
  no: number;
  period: string;
  emi: Money;
  principal: Money;
  interest: Money;
  balance: Money;
  status: 'recovered' | 'due' | 'skipped' | 'paused' | 'waived';
  run_no?: string | null;
}

export interface Loan {
  id: string;
  loan_no: string;
  employee: EmployeeRef;
  kind: 'loan' | 'advance';
  purpose: string;
  principal: Money;
  interest_rate: string;
  tenure_months: number;
  emi: Money;
  outstanding: Money;
  recovered: Money;
  start_period: string;
  status: 'requested' | 'active' | 'paused' | 'closed' | 'foreclosed' | 'rejected';
  schedule: LoanScheduleRow[];
  requested_by: EmployeeRef | null;
  approved_by: EmployeeRef | null;
  approved_at: string | null;
  history: HistoryEntry[];
  created_at: string;
}

export interface FnfLine {
  code: string;
  label: string;
  type: 'earning' | 'recovery';
  amount: Money;
  basis: string;
}

export interface FnfSettlement {
  id: string;
  employee: EmployeeRef & { date_of_joining?: string; status?: string };
  last_working_day: string;
  status: 'not_started' | 'computed' | 'approved' | 'paid';
  lines: FnfLine[];
  total_dues: Money;
  total_recoveries: Money;
  net_payable: Money;
  recovery_capped: boolean;
  computed_by: EmployeeRef | null;
  computed_at: string | null;
  approved_by: EmployeeRef | null;
  approved_at: string | null;
  paid_reference: string | null;
  paid_at: string | null;
  notes: string[];
}

/* ---------------- Reimbursements ---------------- */

export type ClaimStatus =
  | 'draft'
  | 'submitted'
  | 'manager_approved'
  | 'clarification'
  | 'approved'
  | 'partially_approved'
  | 'rejected'
  | 'paid'
  | 'cancelled';

export interface FileMeta {
  name: string;
  size: number;
  type?: string;
  /** The picked file itself (real backend uploads it as multipart before the JSON call; never serialised). */
  file?: File;
}

export interface Claim {
  id: string;
  claim_no: string;
  employee: EmployeeRef;
  expense_date: string;
  category: string;
  purpose: string;
  amount: Money;
  approved_amount: Money | null;
  currency: string;
  cost_center: string;
  receipt: FileMeta | null;
  status: ClaimStatus;
  duplicate_of: string[];
  manager: EmployeeRef | null;
  approval_id: string | null;
  clarification_question: string | null;
  clarification_response: string | null;
  finance_note: string | null;
  payout_mode: 'separate' | 'payroll' | null;
  payout_run_no: string | null;
  payment: { payment_date: string; payment_reference: string; paid_by_name: string; paid_at: string } | null;
  history: HistoryEntry[];
  created_at: string;
  can_decide_manager?: boolean;
}

export interface DuplicateCheck {
  duplicates: { id: string; claim_no: string; expense_date: string; amount: Money; category: string; status: ClaimStatus }[];
}

/* ---------------- Travel ---------------- */

export type TravelStatus = 'submitted' | 'approved' | 'rejected' | 'expenses_submitted' | 'settled' | 'cancelled';

export interface TravelExpense {
  id: string;
  expense_type: string;
  amount: Money;
  currency: string;
  expense_date: string;
  description: string;
  receipt: FileMeta | null;
}

export interface TravelRequest {
  id: string;
  travel_no: string;
  employee: EmployeeRef;
  purpose: string;
  origin: string;
  destination: string;
  departure_at: string;
  return_at: string;
  mode: string;
  estimated_cost: Money;
  approved_amount: Money | null;
  actual_total: Money;
  allowance_estimate: Money | null;
  settled_amount: Money | null;
  cost_center: string;
  status: TravelStatus;
  approval_id: string | null;
  approver: EmployeeRef | null;
  expenses: TravelExpense[];
  settlement: { amount: Money; payment_reference: string; payment_date: string; settled_by_name: string; settled_at: string; note?: string | null } | null;
  history: HistoryEntry[];
  created_at: string;
  can_decide?: boolean;
}

export interface TravelAllowanceEstimate {
  days: number;
  per_diem: Money;
  per_diem_total: Money;
  rule_code: string | null;
  rule_version: number | null;
  placeholder: boolean;
  note: string;
}

/* ---------------- Allowances ---------------- */

export interface AllowanceRule {
  id: string;
  rule_code: string;
  name: string;
  allowance_type: string;
  eligibility: { grade_ids: string[]; department_types: string[]; facility_ids: string[]; employment_types: string[] };
  calculation_method: 'fixed' | 'per_unit' | 'percent_of_basic';
  unit_input: string | null;
  rate: Money | string;
  cap: Money | null;
  frequency: 'monthly' | 'per_event';
  effective_from: string;
  effective_to: string | null;
  version: number;
  status: 'draft' | 'active' | 'superseded';
  placeholder: boolean;
  created_by_name: string;
  created_at: string;
}

export interface AllowanceCalculation {
  id: string;
  period: string;
  employee: EmployeeRef;
  rule_id: string;
  rule_code: string;
  rule_name: string;
  rule_version: number;
  input_snapshot: Record<string, string>;
  calculated_amount: Money;
  approved_amount: Money | null;
  explanation: string;
  status: 'calculated' | 'approved' | 'locked';
}

export interface AllowancePeriod {
  period: string;
  status: 'open' | 'calculated' | 'approved' | 'locked';
  run_by_name: string | null;
  run_by_id: string | null;
  run_at: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  locked_by_name: string | null;
  locked_at: string | null;
  total: Money;
  count: number;
}

export interface AllowancePreview {
  employee: EmployeeRef;
  rule_code: string;
  rule_version: number;
  input_snapshot: Record<string, string>;
  calculated_amount: Money;
  explanation: string;
  eligible: boolean;
}

/* ---------------- Bank ---------------- */

export interface BankDetails {
  account_holder_name: string;
  bank_name: string;
  account_number_masked: string;
  ifsc: string;
  account_type: 'savings' | 'current' | 'salary';
  verification_status: 'verified' | 'pending_verification' | 'rejected';
  effective_from: string;
  verified_by_name: string | null;
  verified_at: string | null;
}

export interface BankChangeRequest {
  id: string;
  request_no: string;
  employee: EmployeeRef;
  account_holder_name: string;
  bank_name: string;
  account_number_masked: string;
  ifsc: string;
  account_type: BankDetails['account_type'];
  proof: FileMeta | null;
  current_masked: string | null;
  status: 'pending_verification' | 'verified' | 'rejected';
  reason: string | null;
  requested_by_name: string;
  requested_by_id: string;
  requested_at: string;
  verified_by_name: string | null;
  verified_at: string | null;
  name_match: boolean;
}

/* ---------------- Dashboard ---------------- */

export interface PayrollDashboard {
  current_run: PayrollRun | null;
  previous_run: { id: string; run_no: string; period_label: string; totals: RunTotals | null } | null;
  variance: { gross_delta: Money; gross_pct: string; net_delta: Money; net_pct: string; headcount_delta: number } | null;
  pending: {
    exceptions: number;
    reimbursements_review: number;
    reimbursements_payable: number;
    reimbursements_payable_amount: Money;
    travel_settlement: number;
    bank_verifications: number;
    loan_requests: number;
    fnf_pending: number;
  };
  cost_by_department: { department: string; gross: Money; employer_cost: Money; headcount: number }[];
  trend: { period_label: string; gross: Money; net: Money }[];
  statutory_unconfirmed: number;
}
