/**
 * Payroll mock collections + seed data + run computation (shared by seed and handlers).
 * Collections are prefixed `payroll_`. Shared org collections are read-only here.
 */
import { db, newId } from '@/lib/mock/db';
import { conflict } from '@/lib/mock/adapter';
import { col, createApproval, empById, empRef } from '@/lib/mock/shared';
import { fromPaise, percentOf, toPaise } from './money';
import { buildSchedule, computePay, daysInMonth, periodLabel, seeded, type ExtraLine, type PayInputs } from './mockEngine';
import type {
  AllowanceRule,
  BreakupLine,
  ClaimStatus,
  FileMeta,
  FnfLine,
  HistoryEntry,
  LoanScheduleRow,
  RunException,
  RunStatus,
  RunTimelineEntry,
  RunTotals,
  RunType,
  SalaryComponent,
  SalaryStructure,
  StatutoryConfig,
  TravelExpense,
  TravelStatus,
} from './types';

/* ------------------------------------------------------------------ */
/* Internal document shapes                                            */
/* ------------------------------------------------------------------ */

export type StructureDoc = Omit<SalaryStructure, 'employee_count'>;

export interface SalaryDoc {
  id: string;
  employee_id: string;
  structure_id: string;
  ctc_annual: string;
  effective_from: string;
  effective_to: string | null;
  overrides: { code: string; amount: string }[];
  updated_by_name: string;
  updated_at: string;
}

export interface BankDoc {
  id: string; // = employee id
  employee_id: string;
  account_holder_name: string;
  bank_name: string;
  account_number_masked: string;
  account_token: string;
  ifsc: string;
  account_type: 'savings' | 'current' | 'salary';
  verification_status: 'verified' | 'pending_verification' | 'rejected';
  effective_from: string;
  verified_by_name: string | null;
  verified_at: string | null;
}

export interface BankReqDoc {
  id: string;
  request_no: string;
  employee_id: string;
  account_holder_name: string;
  bank_name: string;
  account_number_masked: string;
  account_token: string;
  ifsc: string;
  account_type: 'savings' | 'current' | 'salary';
  proof: FileMeta | null;
  status: 'pending_verification' | 'verified' | 'rejected';
  reason: string | null;
  requested_by_id: string;
  requested_by_name: string;
  requested_at: string;
  verified_by_name: string | null;
  verified_at: string | null;
}

export interface RunDoc {
  id: string;
  run_no: string;
  period: string;
  run_type: RunType;
  facility_scope: string;
  status: RunStatus;
  compute_started_at: string | null;
  maker_id: string;
  computed_by_id: string | null;
  checker_id: string | null;
  approved_at: string | null;
  locked_by_id: string | null;
  locked_at: string | null;
  disbursed_by_id: string | null;
  disbursed_at: string | null;
  payment_reference: string | null;
  payment_date: string | null;
  inputs_locked_at: string;
  inputs: Record<string, PayInputs>;
  employee_ids: string[];
  computed_at: string | null;
  totals: RunTotals | null;
  outputs: { payslips_generated_at: string | null; bank_file_generated_at: string | null; registers_generated_at: string | null; bank_excluded: number };
  corrects_run_id: string | null;
  correction_reason: string | null;
  adjustments: { employee_id: string; code: string; name: string; type: 'earning' | 'deduction'; amount: string; reason: string }[];
  compute_error: string | null;
  timeline: RunTimelineEntry[];
  created_at: string;
}

export interface LineDoc {
  id: string;
  run_id: string;
  employee_id: string;
  inputs: PayInputs;
  earnings: BreakupLine[];
  deductions: BreakupLine[];
  employer: BreakupLine[];
  gross: string;
  deductions_total: string;
  net: string;
  employer_total: string;
  previously_paid: string | null;
  net_delta: string | null;
  bank_status: 'verified' | 'pending_verification' | 'missing';
  held: boolean;
  hold_reason: string | null;
  loan_ids: string[];
  claim_ids: string[];
}

export type ExceptionDoc = Omit<RunException, 'employee'> & { employee_id: string | null; alt_link: string | null; alt_label: string | null };

export interface PayslipDoc {
  id: string;
  run_id: string;
  line_id: string;
  period: string;
  employee_id: string;
  gross: string;
  deductions_total: string;
  net: string;
  status: 'published' | 'superseded';
  revised: boolean;
  supersedes: string | null;
  superseded_by: string | null;
  generated_at: string;
}

export interface LoanDoc {
  id: string;
  loan_no: string;
  employee_id: string;
  kind: 'loan' | 'advance';
  purpose: string;
  principal: string;
  interest_rate: string;
  tenure_months: number;
  emi: string;
  start_period: string;
  status: 'requested' | 'active' | 'paused' | 'closed' | 'foreclosed' | 'rejected';
  schedule: LoanScheduleRow[];
  requested_by_id: string;
  approved_by_id: string | null;
  approved_at: string | null;
  history: HistoryEntry[];
  created_at: string;
}

export interface ClaimDoc {
  id: string;
  claim_no: string;
  employee_id: string;
  expense_date: string;
  category: string;
  purpose: string;
  amount: string;
  approved_amount: string | null;
  currency: string;
  cost_center: string;
  receipt: FileMeta | null;
  status: ClaimStatus;
  duplicate_of: string[];
  approval_id: string | null;
  manager_id: string | null;
  clarification_question: string | null;
  clarification_response: string | null;
  finance_note: string | null;
  payout_mode: 'separate' | 'payroll' | null;
  payout_run_id: string | null;
  payment: { payment_date: string; payment_reference: string; paid_by_name: string; paid_at: string } | null;
  history: HistoryEntry[];
  created_at: string;
}

export interface TravelDoc {
  id: string;
  travel_no: string;
  employee_id: string;
  purpose: string;
  origin: string;
  destination: string;
  departure_at: string;
  return_at: string;
  mode: string;
  estimated_cost: string;
  approved_amount: string | null;
  allowance_estimate: string | null;
  cost_center: string;
  status: TravelStatus;
  approval_id: string | null;
  approver_id: string | null;
  expenses: TravelExpense[];
  settlement: { amount: string; payment_reference: string; payment_date: string; settled_by_name: string; settled_at: string; note?: string | null } | null;
  history: HistoryEntry[];
  created_at: string;
}

export type AllowanceRuleDoc = AllowanceRule;

export interface AllowanceCalcDoc {
  id: string;
  period: string;
  employee_id: string;
  rule_id: string;
  rule_code: string;
  rule_name: string;
  rule_version: number;
  input_snapshot: Record<string, string>;
  calculated_amount: string;
  approved_amount: string | null;
  explanation: string;
  status: 'calculated' | 'approved' | 'locked';
}

export interface AllowancePeriodDoc {
  id: string; // = period
  period: string;
  status: 'open' | 'calculated' | 'approved' | 'locked';
  run_by_id: string | null;
  run_by_name: string | null;
  run_at: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  locked_by_name: string | null;
  locked_at: string | null;
}

export interface FnfDoc {
  id: string;
  employee_id: string;
  last_working_day: string;
  status: 'computed' | 'approved' | 'paid';
  lines: FnfLine[];
  total_dues: string;
  total_recoveries: string;
  net_payable: string;
  recovery_capped: boolean;
  computed_by_id: string | null;
  computed_at: string | null;
  approved_by_id: string | null;
  approved_at: string | null;
  paid_reference: string | null;
  paid_at: string | null;
  notes: string[];
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export const hist = (action: string, byId: string, at: string, comment?: string | null): HistoryEntry => ({
  id: newId('h'),
  action,
  by: byId,
  by_name: empById(byId)?.full_name ?? 'System',
  at,
  comment: comment ?? null,
});

export const empName = (id?: string | null) => (id ? empById(id)?.full_name ?? id : '');

export const maskAccount = (acct: string) => `XXXX XXXX ${acct.slice(-4)}`;

const today = '2026-12-01';

/* ------------------------------------------------------------------ */
/* Salary components / structures                                      */
/* ------------------------------------------------------------------ */

function comp(
  code: string,
  name: string,
  type: 'earning' | 'deduction',
  order: number,
  method: SalaryComponent['method'],
  extra: Partial<SalaryComponent> = {},
): SalaryComponent {
  return {
    id: `cmp_${code.toLowerCase()}`,
    code,
    name,
    type,
    method,
    category: 'standard',
    amount: null,
    percentage: null,
    base_component: null,
    formula: null,
    rate: null,
    unit_input: null,
    basis: 'prorated',
    taxable: type === 'earning',
    pf_applicable: false,
    esi_applicable: type === 'earning',
    order,
    effective_from: '2026-04-01',
    version: 1,
    status: 'active',
    needs_confirmation: false,
    description: null,
    updated_at: '2026-03-20T06:00:00Z',
    ...extra,
  };
}

function seedComponents(): SalaryComponent[] {
  const hosp = { category: 'hospital' as const, basis: 'actuals' as const, needs_confirmation: true };
  return [
    comp('BASIC', 'Basic Salary', 'earning', 10, 'percentage', { percentage: '40', base_component: 'CTC_M', pf_applicable: true, description: '40% of monthly CTC' }),
    comp('DA', 'Dearness Allowance', 'earning', 20, 'percentage', { percentage: '10', base_component: 'BASIC', pf_applicable: true }),
    comp('HRA', 'House Rent Allowance', 'earning', 30, 'percentage', { percentage: '40', base_component: 'BASIC' }),
    comp('CONV', 'Conveyance Allowance', 'earning', 40, 'fixed', { amount: '1600.00' }),
    comp('MED', 'Medical Allowance', 'earning', 50, 'fixed', { amount: '1250.00' }),
    comp('SPL', 'Special Allowance', 'earning', 60, 'formula', {
      formula: 'max(0, CTC_M - BASIC - DA - HRA - CONV - MED - min(BASIC + DA, 15000) * 0.12)',
      description: 'Balancing figure: CTC less other earnings and employer PF',
    }),
    comp('STIPEND', 'Stipend', 'earning', 65, 'formula', { formula: 'CTC_M', esi_applicable: false }),
    comp('NIGHT_ALW', 'Night Shift Allowance', 'earning', 70, 'rate', { ...hosp, rate: '450.00', unit_input: 'NIGHT_SHIFTS', description: 'Per night shift worked (from roster + punches)' }),
    comp('SHIFT_DIFF', 'Shift Differential', 'earning', 72, 'rate', { ...hosp, rate: '150.00', unit_input: 'EVENING_SHIFTS' }),
    comp('ONCALL', 'On-call / Standby Allowance', 'earning', 74, 'rate', { ...hosp, rate: '1000.00', unit_input: 'ONCALL_COUNT' }),
    comp('OT', 'Overtime', 'earning', 76, 'formula', { ...hosp, formula: '(BASIC + DA) / 208 * 2 * OT_HOURS', description: '2× ordinary hourly rate (208 hrs/month)' }),
    comp('RISK', 'Duty / Risk Allowance', 'earning', 78, 'formula', { ...hosp, formula: '2000 * RISK_ELIGIBLE', description: 'ICU / ER / OT postings' }),
    comp('VISIT_FEE', 'Visiting Consultant Fee', 'earning', 80, 'rate', { ...hosp, rate: '3500.00', unit_input: 'VISITS', esi_applicable: false }),
    comp('LOCUM_FEE', 'Locum Fee', 'earning', 82, 'rate', {
      ...hosp,
      rate: null,
      unit_input: 'LOCUM_SHIFTS',
      esi_applicable: false,
      description: 'Rate card expired 31-Oct-2026 — revised rate awaiting Finance approval',
    }),
    comp('PF', 'Provident Fund', 'deduction', 100, 'statutory', { category: 'statutory', basis: 'full' }),
    comp('ESI', 'Employee State Insurance', 'deduction', 105, 'statutory', { category: 'statutory', basis: 'full' }),
    comp('PT', 'Professional Tax', 'deduction', 110, 'statutory', { category: 'statutory', basis: 'full' }),
    comp('LWF', 'Labour Welfare Fund', 'deduction', 115, 'statutory', { category: 'statutory', basis: 'full' }),
    comp('TDS', 'Income Tax (TDS)', 'deduction', 120, 'statutory', { category: 'statutory', basis: 'full' }),
    comp('LOAN_EMI', 'Loan / Advance EMI', 'deduction', 130, 'system', { category: 'system', basis: 'full' }),
  ];
}

const STAT = ['PF', 'ESI', 'PT', 'LWF', 'TDS', 'LOAN_EMI'];

function seedStructures(): StructureDoc[] {
  const s = (id: string, code: string, name: string, grade_ids: string[], codes: string[], profile: StructureDoc['statutory_profile'] = 'employee'): StructureDoc => ({
    id,
    code,
    name,
    grade_ids,
    facility_id: null,
    statutory_profile: profile,
    component_codes: codes,
    effective_from: '2026-04-01',
    version: 2,
    status: 'active',
    updated_at: '2026-03-25T06:00:00Z',
  });
  return [
    s('str_med', 'STR-MED', 'Medical Staff', ['grd_m1', 'grd_m2'], ['BASIC', 'HRA', 'CONV', 'MED', 'SPL', 'NIGHT_ALW', 'ONCALL', 'RISK', ...STAT]),
    s('str_nur', 'STR-NUR', 'Nursing Staff', ['grd_n1', 'grd_n2'], ['BASIC', 'HRA', 'CONV', 'MED', 'SPL', 'NIGHT_ALW', 'SHIFT_DIFF', 'OT', 'RISK', ...STAT]),
    s('str_tec', 'STR-TEC', 'Technical & Pharmacy', ['grd_t1'], ['BASIC', 'HRA', 'CONV', 'MED', 'SPL', 'NIGHT_ALW', 'ONCALL', 'OT', ...STAT]),
    s('str_adm', 'STR-ADM', 'Administrative', ['grd_a1', 'grd_a2'], ['BASIC', 'HRA', 'CONV', 'MED', 'SPL', ...STAT]),
    s('str_sup', 'STR-SUP', 'Support Services', ['grd_s1'], ['BASIC', 'DA', 'HRA', 'CONV', 'SPL', 'NIGHT_ALW', 'OT', ...STAT]),
    s('str_vis', 'STR-VIS', 'Visiting Consultant (fee-based)', [], ['VISIT_FEE', 'TDS'], 'professional'),
    s('str_loc', 'STR-LOC', 'Locum (fee-based)', [], ['LOCUM_FEE', 'TDS'], 'professional'),
    s('str_int', 'STR-INT', 'Intern Stipend', [], ['STIPEND'], 'stipend'),
  ];
}

const SALARY_SEED: [string, string, string][] = [
  ['emp_001', 'str_adm', '1440000'],
  ['emp_002', 'str_med', '4200000'],
  ['emp_003', 'str_med', '3000000'],
  ['emp_004', 'str_nur', '1080000'],
  ['emp_005', 'str_nur', '840000'],
  ['emp_006', 'str_adm', '960000'],
  ['emp_007', 'str_adm', '1320000'],
  ['emp_008', 'str_nur', '480000'],
  ['emp_009', 'str_med', '1320000'],
  ['emp_010', 'str_adm', '540000'],
  ['emp_011', 'str_nur', '432000'],
  ['emp_012', 'str_tec', '600000'],
  ['emp_013', 'str_tec', '564000'],
  ['emp_014', 'str_sup', '216000'],
  ['emp_015', 'str_nur', '360000'],
  ['emp_016', 'str_sup', '228000'],
  ['emp_017', 'str_nur', '456000'],
  ['emp_018', 'str_vis', '504000'],
  ['emp_019', 'str_tec', '480000'],
  ['emp_020', 'str_nur', '960000'],
  ['emp_021', 'str_nur', '420000'],
  ['emp_022', 'str_nur', '468000'],
  ['emp_023', 'str_nur', '384000'],
  ['emp_024', 'str_loc', '900000'],
  ['emp_025', 'str_int', '240000'],
  ['emp_026', 'str_med', '2640000'],
  ['emp_027', 'str_tec', '396000'],
  ['emp_028', 'str_sup', '204000'],
  ['emp_029', 'str_nur', '492000'],
  ['emp_030', 'str_med', '1200000'],
];

function seedSalaries(): SalaryDoc[] {
  const out: SalaryDoc[] = [];
  SALARY_SEED.forEach(([emp, str, ctc]) => {
    const e = empById(emp);
    const doj = e?.date_of_joining ?? '2024-04-01';
    // A previous revision for long-tenured staff (annual increment effective April).
    if (doj < '2025-04-01' && str !== 'str_vis' && str !== 'str_loc') {
      out.push({
        id: `sal_${emp}_v1`,
        employee_id: emp,
        structure_id: str,
        ctc_annual: fromPaise(Math.round(toPaise(ctc) / 108) * 100),
        effective_from: doj > '2025-04-01' ? doj : '2025-04-01',
        effective_to: '2026-03-31',
        overrides: [],
        updated_by_name: 'Rahul Kapoor',
        updated_at: '2025-03-28T09:00:00Z',
      });
    }
    out.push({
      id: `sal_${emp}_v2`,
      employee_id: emp,
      structure_id: str,
      ctc_annual: fromPaise(toPaise(ctc)),
      effective_from: doj > '2026-04-01' ? doj : '2026-04-01',
      effective_to: null,
      overrides: emp === 'emp_002' ? [{ code: 'CONV', amount: '3200.00' }] : [],
      updated_by_name: 'Rahul Kapoor',
      updated_at: '2026-03-28T09:00:00Z',
    });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Statutory                                                           */
/* ------------------------------------------------------------------ */

function seedStatutory(): StatutoryConfig[] {
  const base = { effective_to: null, version: 1, status: 'active' as const, confirmed_by_finance: true, confirmed_by_name: 'Sanjay Gupta', updated_by_name: 'Rahul Kapoor', updated_at: '2026-03-30T08:00:00Z' };
  return [
    {
      ...base,
      id: 'stat_pf_v1',
      type: 'PF',
      jurisdiction: 'India (EPFO)',
      params: { employee_rate: '12', employer_rate: '12', wage_ceiling: '15000.00', cap_at_ceiling: true, applicability: 'All permanent & contract staff on employee profile' },
      effective_from: '2025-04-01',
      effective_to: '2026-03-31',
      status: 'superseded',
    },
    {
      ...base,
      id: 'stat_pf_v2',
      type: 'PF',
      jurisdiction: 'India (EPFO)',
      version: 2,
      params: { employee_rate: '12', employer_rate: '12', wage_ceiling: '15000.00', cap_at_ceiling: true, applicability: 'All permanent & contract staff on employee profile' },
      effective_from: '2026-04-01',
    },
    {
      ...base,
      id: 'stat_esi_v1',
      type: 'ESI',
      jurisdiction: 'India (ESIC)',
      params: { employee_rate: '0.75', employer_rate: '3.25', wage_threshold: '21000.00' },
      effective_from: '2026-04-01',
    },
    {
      ...base,
      id: 'stat_pt_ka',
      type: 'PT',
      jurisdiction: 'Karnataka',
      params: {
        slabs: [
          { from: '0.00', to: '24999.99', amount: '0.00' },
          { from: '25000.00', to: null, amount: '200.00' },
        ],
      },
      effective_from: '2026-04-01',
    },
    {
      ...base,
      id: 'stat_tds_fy27',
      type: 'TDS',
      jurisdiction: 'India (Income Tax) — FY 2026-27',
      params: {
        regime: 'new',
        standard_deduction: '75000.00',
        rebate_limit: '1200000.00',
        cess_rate: '4',
        professional_fee_rate: '10',
        slabs: [
          { from: '0.00', to: '400000.00', rate: '0' },
          { from: '400000.00', to: '800000.00', rate: '5' },
          { from: '800000.00', to: '1200000.00', rate: '10' },
          { from: '1200000.00', to: '1600000.00', rate: '15' },
          { from: '1600000.00', to: '2000000.00', rate: '20' },
          { from: '2000000.00', to: '2400000.00', rate: '25' },
          { from: '2400000.00', to: null, rate: '30' },
        ],
      },
      effective_from: '2026-04-01',
    },
    {
      ...base,
      id: 'stat_lwf_ka',
      type: 'LWF',
      jurisdiction: 'Karnataka',
      params: { employee_amount: '50.00', employer_amount: '100.00', frequency: 'annual', deduction_months: '12' },
      effective_from: '2026-01-01',
      confirmed_by_finance: false,
      confirmed_by_name: null,
      notes: 'Contribution amounts pending written confirmation from Finance.',
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Bank details                                                        */
/* ------------------------------------------------------------------ */

const BANKS: [string, string][] = [
  ['HDFC Bank', 'HDFC0001234'],
  ['State Bank of India', 'SBIN0040123'],
  ['ICICI Bank', 'ICIC0000456'],
  ['Canara Bank', 'CNRB0001789'],
  ['Axis Bank', 'UTIB0000321'],
];

function seedBank(): BankDoc[] {
  return col
    .employees()
    .filter((e) => e.id !== 'emp_027')
    .map((e, i) => {
      const [bank, ifsc] = BANKS[i % BANKS.length]!;
      const acct = String(50100000000 + i * 7919337).slice(-11);
      return {
        id: e.id,
        employee_id: e.id,
        account_holder_name: e.full_name.toUpperCase(),
        bank_name: bank,
        account_number_masked: maskAccount(acct),
        account_token: `tok_${e.id}`,
        ifsc,
        account_type: 'salary' as const,
        verification_status: 'verified' as const,
        effective_from: e.date_of_joining,
        verified_by_name: 'Rahul Kapoor',
        verified_at: `${e.date_of_joining}T10:00:00Z`,
      };
    });
}

function seedBankRequests(): BankReqDoc[] {
  return [
    {
      id: 'bcr_001',
      request_no: 'BCR-0041',
      employee_id: 'emp_027',
      account_holder_name: 'FATIMA SHEIKH',
      bank_name: 'Canara Bank',
      account_number_masked: 'XXXX XXXX 6630',
      account_token: 'tok_req_027',
      ifsc: 'CNRB0002211',
      account_type: 'savings',
      proof: { name: 'cancelled-cheque-fatima.pdf', size: 184320, type: 'application/pdf' },
      status: 'pending_verification',
      reason: null,
      requested_by_id: 'emp_010',
      requested_by_name: 'Kavya Sharma',
      requested_at: '2026-11-24T06:10:00Z',
      verified_by_name: null,
      verified_at: null,
    },
    {
      id: 'bcr_002',
      request_no: 'BCR-0038',
      employee_id: 'emp_008',
      account_holder_name: 'PRIYA NAIR',
      bank_name: 'HDFC Bank',
      account_number_masked: 'XXXX XXXX 2290',
      account_token: 'tok_req_008',
      ifsc: 'HDFC0001234',
      account_type: 'salary',
      proof: { name: 'passbook-front.jpg', size: 96210, type: 'image/jpeg' },
      status: 'verified',
      reason: null,
      requested_by_id: 'emp_008',
      requested_by_name: 'Priya Nair',
      requested_at: '2026-06-02T05:00:00Z',
      verified_by_name: 'Rahul Kapoor',
      verified_at: '2026-06-03T09:30:00Z',
    },
    {
      id: 'bcr_003',
      request_no: 'BCR-0040',
      employee_id: 'emp_014',
      account_holder_name: 'RAVI S',
      bank_name: 'State Bank of India',
      account_number_masked: 'XXXX XXXX 7781',
      account_token: 'tok_req_014',
      ifsc: 'SBIN0040123',
      account_type: 'savings',
      proof: { name: 'bank-letter.png', size: 120330, type: 'image/png' },
      status: 'rejected',
      reason: 'Account holder name on proof does not match employee record (Ravi Shankar).',
      requested_by_id: 'emp_014',
      requested_by_name: 'Ravi Shankar',
      requested_at: '2026-11-10T07:20:00Z',
      verified_by_name: 'Rahul Kapoor',
      verified_at: '2026-11-11T11:00:00Z',
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Loans                                                               */
/* ------------------------------------------------------------------ */

function mkLoan(
  id: string,
  no: string,
  emp: string,
  kind: 'loan' | 'advance',
  purpose: string,
  principal: string,
  rate: string,
  n: number,
  start: string,
  status: LoanDoc['status'],
  approvedBy: string | null,
  createdAt: string,
): LoanDoc {
  const { emi, rows } = buildSchedule(principal, rate, n, start);
  const schedule: LoanScheduleRow[] = rows.map((r) => ({
    ...r,
    status: status === 'requested' ? 'due' : r.period < '2026-11' ? 'recovered' : 'due',
    run_no: status !== 'requested' && r.period < '2026-11' ? `PR-${r.period}-01` : null,
  }));
  return {
    id,
    loan_no: no,
    employee_id: emp,
    kind,
    purpose,
    principal,
    interest_rate: rate,
    tenure_months: n,
    emi,
    start_period: start,
    status,
    schedule,
    requested_by_id: 'emp_006',
    approved_by_id: approvedBy,
    approved_at: approvedBy ? createdAt : null,
    history: [hist('requested', 'emp_006', createdAt), ...(approvedBy ? [hist('approved', approvedBy, createdAt)] : [])],
    created_at: createdAt,
  };
}

function seedLoans(): LoanDoc[] {
  return [
    mkLoan('loan_001', 'LN-0001', 'emp_011', 'loan', 'Family medical emergency', '60000.00', '0', 12, '2026-06', 'active', 'emp_007', '2026-05-25T09:00:00Z'),
    mkLoan('loan_002', 'LN-0002', 'emp_014', 'advance', 'Salary advance — school fees', '10000.00', '0', 5, '2026-09', 'active', 'emp_007', '2026-08-28T09:00:00Z'),
    mkLoan('loan_003', 'LN-0003', 'emp_009', 'loan', 'Two-wheeler purchase', '200000.00', '8', 24, '2026-11', 'active', 'emp_007', '2026-10-20T09:00:00Z'),
    mkLoan('loan_004', 'LN-0004', 'emp_017', 'advance', 'Festival advance', '15000.00', '0', 3, '2027-01', 'requested', null, '2026-11-27T09:00:00Z'),
    mkLoan('loan_005', 'LN-0005', 'emp_022', 'loan', 'House repair', '50000.00', '0', 10, '2026-04', 'active', 'emp_007', '2026-03-25T09:00:00Z'),
  ];
}

/* ------------------------------------------------------------------ */
/* Claims & travel                                                     */
/* ------------------------------------------------------------------ */

const receipt = (name: string, size = 145000): FileMeta => ({ name, size, type: name.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg' });

function mkClaim(
  id: string,
  no: string,
  emp: string,
  date: string,
  category: string,
  purpose: string,
  amount: string,
  status: ClaimStatus,
  extra: Partial<ClaimDoc> = {},
): ClaimDoc {
  const created = `${date}T12:00:00Z`;
  return {
    id,
    claim_no: no,
    employee_id: emp,
    expense_date: date,
    category,
    purpose,
    amount,
    approved_amount: null,
    currency: 'INR',
    cost_center: empById(emp)?.department_id?.replace('dep_', 'CC-').toUpperCase() ?? 'CC-GEN',
    receipt: receipt(`${no.toLowerCase()}-receipt.pdf`),
    status,
    duplicate_of: [],
    approval_id: null,
    manager_id: null,
    clarification_question: null,
    clarification_response: null,
    finance_note: null,
    payout_mode: null,
    payout_run_id: null,
    payment: null,
    history: [hist('submitted', emp, created)],
    created_at: created,
    ...extra,
  };
}

function seedClaims(): ClaimDoc[] {
  const list: ClaimDoc[] = [
    mkClaim('clm_1001', 'RMB-1001', 'emp_008', '2026-11-22', 'medical', 'Hepatitis-B booster dose (occupational)', '2450.00', 'submitted', { manager_id: 'emp_004' }),
    mkClaim('clm_1002', 'RMB-1002', 'emp_008', '2026-10-14', 'travel', 'Cab to Northside centre for NICU cover duty', '1180.00', 'paid', {
      manager_id: 'emp_004',
      approved_amount: '1180.00',
      payout_mode: 'separate',
      payment: { payment_date: '2026-10-25', payment_reference: 'NEFT-HDFC-88231', paid_by_name: 'Rahul Kapoor', paid_at: '2026-10-25T10:00:00Z' },
      history: [hist('submitted', 'emp_008', '2026-10-14T12:00:00Z'), hist('manager_approved', 'emp_004', '2026-10-15T05:00:00Z'), hist('approved', 'emp_006', '2026-10-18T05:00:00Z'), hist('paid', 'emp_006', '2026-10-25T10:00:00Z', 'NEFT-HDFC-88231')],
    }),
    mkClaim('clm_1003', 'RMB-1003', 'emp_011', '2026-11-08', 'conference', 'Critical care nursing CME — registration fee', '8500.00', 'manager_approved', {
      manager_id: 'emp_004',
      history: [hist('submitted', 'emp_011', '2026-11-08T12:00:00Z'), hist('manager_approved', 'emp_004', '2026-11-09T06:00:00Z', 'Approved — relevant to ICU upskilling')],
    }),
    mkClaim('clm_1004', 'RMB-1004', 'emp_009', '2026-11-01', 'mobile', 'On-call mobile bill — November', '999.00', 'approved', {
      manager_id: 'emp_003',
      approved_amount: '999.00',
      history: [hist('submitted', 'emp_009', '2026-11-01T12:00:00Z'), hist('manager_approved', 'emp_003', '2026-11-02T06:00:00Z'), hist('approved', 'emp_006', '2026-11-04T06:00:00Z')],
    }),
    mkClaim('clm_1005', 'RMB-1005', 'emp_013', '2026-10-30', 'books', 'Clinical laboratory reference text', '3200.00', 'partially_approved', {
      manager_id: 'emp_002',
      approved_amount: '2500.00',
      finance_note: 'Capped at annual books limit of ₹2,500 (placeholder — confirm with Finance).',
      history: [hist('submitted', 'emp_013', '2026-10-30T12:00:00Z'), hist('manager_approved', 'emp_002', '2026-10-31T06:00:00Z'), hist('partially_approved', 'emp_006', '2026-11-03T06:00:00Z', 'Capped at annual books limit')],
    }),
    mkClaim('clm_1008', 'RMB-1008', 'emp_017', '2026-11-12', 'travel', 'Auto fare — inter-facility patient transfer escort', '640.00', 'paid', {
      manager_id: 'emp_005',
      approved_amount: '640.00',
      payout_mode: 'separate',
      payment: { payment_date: '2026-11-20', payment_reference: 'NEFT-HDFC-90112', paid_by_name: 'Rahul Kapoor', paid_at: '2026-11-20T10:00:00Z' },
      history: [hist('submitted', 'emp_017', '2026-11-12T12:00:00Z'), hist('manager_approved', 'emp_005', '2026-11-13T06:00:00Z'), hist('approved', 'emp_006', '2026-11-14T06:00:00Z'), hist('paid', 'emp_006', '2026-11-20T10:00:00Z')],
    }),
    mkClaim('clm_1007', 'RMB-1007', 'emp_017', '2026-11-12', 'travel', 'Auto fare — patient transfer escort', '640.00', 'manager_approved', {
      manager_id: 'emp_005',
      duplicate_of: ['RMB-1008'],
      history: [hist('submitted', 'emp_017', '2026-11-25T12:00:00Z'), hist('manager_approved', 'emp_005', '2026-11-26T06:00:00Z')],
      created_at: '2026-11-25T12:00:00Z',
    }),
    mkClaim('clm_1009', 'RMB-1009', 'emp_012', '2026-11-05', 'uniform', 'Lead apron cover & radiation badge holder', '1500.00', 'clarification', {
      manager_id: 'emp_002',
      clarification_question: 'Receipt is unreadable — please upload a clearer copy or the vendor invoice.',
      history: [hist('submitted', 'emp_012', '2026-11-05T12:00:00Z'), hist('manager_approved', 'emp_002', '2026-11-06T06:00:00Z'), hist('clarification_requested', 'emp_006', '2026-11-08T06:00:00Z', 'Receipt is unreadable')],
    }),
    mkClaim('clm_1010', 'RMB-1010', 'emp_006', '2026-11-18', 'internet', 'Home broadband — payroll close support (Nov)', '1200.00', 'manager_approved', {
      manager_id: null,
      history: [hist('submitted', 'emp_006', '2026-11-18T12:00:00Z'), hist('routed_to_finance', 'emp_006', '2026-11-18T12:00:00Z', 'No reporting manager — routed directly to Finance')],
    }),
    mkClaim('clm_1011', 'RMB-1011', 'emp_003', '2026-10-20', 'conference', 'International emergency medicine congress — airfare', '42000.00', 'rejected', {
      manager_id: 'emp_002',
      history: [hist('submitted', 'emp_003', '2026-10-20T12:00:00Z'), hist('rejected', 'emp_002', '2026-10-21T06:00:00Z', 'Requires CME committee pre-approval; resubmit via travel request')],
    }),
    mkClaim('clm_1012', 'RMB-1012', 'emp_022', '2026-11-15', 'medical', 'Annual health check (staff scheme)', '1850.00', 'approved', {
      manager_id: 'emp_005',
      approved_amount: '1850.00',
      history: [hist('submitted', 'emp_022', '2026-11-15T12:00:00Z'), hist('manager_approved', 'emp_005', '2026-11-16T06:00:00Z'), hist('approved', 'emp_006', '2026-11-18T06:00:00Z')],
    }),
  ];
  return list;
}

function mkTravel(id: string, no: string, emp: string, t: Partial<TravelDoc>): TravelDoc {
  return {
    id,
    travel_no: no,
    employee_id: emp,
    purpose: '',
    origin: 'Bengaluru',
    destination: '',
    departure_at: '',
    return_at: '',
    mode: 'train',
    estimated_cost: '0.00',
    approved_amount: null,
    allowance_estimate: null,
    cost_center: empById(emp)?.department_id?.replace('dep_', 'CC-').toUpperCase() ?? 'CC-GEN',
    status: 'submitted',
    approval_id: null,
    approver_id: null,
    expenses: [],
    settlement: null,
    history: [],
    created_at: '2026-11-20T08:00:00Z',
    ...t,
  };
}

function seedTravel(): TravelDoc[] {
  return [
    mkTravel('trv_2001', 'TRV-2001', 'emp_011', {
      purpose: 'Advanced ICU ventilator workshop — CMC Vellore',
      destination: 'Vellore',
      departure_at: '2026-12-15',
      return_at: '2026-12-17',
      mode: 'train',
      estimated_cost: '9500.00',
      allowance_estimate: '4500.00',
      approver_id: 'emp_004',
      history: [hist('submitted', 'emp_011', '2026-11-28T08:00:00Z')],
      created_at: '2026-11-28T08:00:00Z',
    }),
    mkTravel('trv_2002', 'TRV-2002', 'emp_008', {
      purpose: 'Infection-control trainer certification',
      destination: 'Mysuru',
      departure_at: '2026-11-18',
      return_at: '2026-11-19',
      mode: 'bus',
      estimated_cost: '4200.00',
      approved_amount: '4000.00',
      allowance_estimate: '3000.00',
      status: 'approved',
      approver_id: 'emp_004',
      history: [hist('submitted', 'emp_008', '2026-11-10T08:00:00Z'), hist('approved', 'emp_004', '2026-11-11T05:00:00Z', 'Approved up to ₹4,000')],
      created_at: '2026-11-10T08:00:00Z',
    }),
    mkTravel('trv_2003', 'TRV-2003', 'emp_003', {
      purpose: 'Emergency Medicine Society annual conference — speaker',
      destination: 'Mumbai',
      departure_at: '2026-11-05',
      return_at: '2026-11-07',
      mode: 'flight',
      estimated_cost: '28000.00',
      approved_amount: '28000.00',
      allowance_estimate: '7500.00',
      status: 'expenses_submitted',
      approver_id: 'emp_002',
      expenses: [
        { id: 'exp_1', expense_type: 'airfare', amount: '14820.00', currency: 'INR', expense_date: '2026-11-05', description: 'BLR–BOM–BLR economy', receipt: receipt('air-ticket.pdf') },
        { id: 'exp_2', expense_type: 'lodging', amount: '9600.00', currency: 'INR', expense_date: '2026-11-07', description: '2 nights, conference hotel', receipt: receipt('hotel-invoice.pdf') },
        { id: 'exp_3', expense_type: 'local_conveyance', amount: '1920.00', currency: 'INR', expense_date: '2026-11-06', description: 'Airport & venue cabs', receipt: receipt('cab-receipts.pdf') },
      ],
      history: [hist('submitted', 'emp_003', '2026-10-25T08:00:00Z'), hist('approved', 'emp_002', '2026-10-26T05:00:00Z'), hist('expenses_submitted', 'emp_003', '2026-11-10T08:00:00Z')],
      created_at: '2026-10-25T08:00:00Z',
    }),
    mkTravel('trv_2004', 'TRV-2004', 'emp_013', {
      purpose: 'NABL internal auditor training',
      destination: 'Hyderabad',
      departure_at: '2026-10-08',
      return_at: '2026-10-10',
      mode: 'train',
      estimated_cost: '11000.00',
      approved_amount: '11000.00',
      allowance_estimate: '4500.00',
      status: 'settled',
      approver_id: 'emp_002',
      expenses: [
        { id: 'exp_4', expense_type: 'rail_fare', amount: '2840.00', currency: 'INR', expense_date: '2026-10-08', description: '3AC return', receipt: receipt('irctc.pdf') },
        { id: 'exp_5', expense_type: 'lodging', amount: '5400.00', currency: 'INR', expense_date: '2026-10-10', description: '2 nights', receipt: receipt('lodge.pdf') },
      ],
      settlement: { amount: '8240.00', payment_reference: 'NEFT-HDFC-87110', payment_date: '2026-10-20', settled_by_name: 'Rahul Kapoor', settled_at: '2026-10-20T09:00:00Z', note: 'Actuals within approved amount' },
      history: [hist('submitted', 'emp_013', '2026-09-28T08:00:00Z'), hist('approved', 'emp_002', '2026-09-29T05:00:00Z'), hist('expenses_submitted', 'emp_013', '2026-10-12T08:00:00Z'), hist('settled', 'emp_006', '2026-10-20T09:00:00Z')],
      created_at: '2026-09-28T08:00:00Z',
    }),
    mkTravel('trv_2005', 'TRV-2005', 'emp_009', {
      purpose: 'Trauma life support refresher (private provider)',
      destination: 'Pune',
      departure_at: '2026-11-25',
      return_at: '2026-11-27',
      mode: 'flight',
      estimated_cost: '23500.00',
      status: 'rejected',
      approver_id: 'emp_003',
      history: [hist('submitted', 'emp_009', '2026-11-12T08:00:00Z'), hist('rejected', 'emp_003', '2026-11-13T05:00:00Z', 'Roster cannot spare ER RMO that week')],
      created_at: '2026-11-12T08:00:00Z',
    }),
  ];
}

/* ------------------------------------------------------------------ */
/* Allowance rules                                                     */
/* ------------------------------------------------------------------ */

function seedAllowanceRules(): AllowanceRuleDoc[] {
  const r = (x: Partial<AllowanceRuleDoc> & Pick<AllowanceRuleDoc, 'id' | 'rule_code' | 'name' | 'allowance_type'>): AllowanceRuleDoc => ({
    eligibility: { grade_ids: [], department_types: [], facility_ids: [], employment_types: [] },
    calculation_method: 'per_unit',
    unit_input: null,
    rate: '0.00',
    cap: null,
    frequency: 'monthly',
    effective_from: '2026-04-01',
    effective_to: null,
    version: 1,
    status: 'active',
    placeholder: true,
    created_by_name: 'Rahul Kapoor',
    created_at: '2026-03-28T08:00:00Z',
    ...x,
  });
  return [
    r({ id: 'alr_night_v1', rule_code: 'ALW-NIGHT', name: 'Night shift allowance', allowance_type: 'night_shift', eligibility: { grade_ids: ['grd_n1', 'grd_n2', 'grd_t1', 'grd_s1'], department_types: [], facility_ids: [], employment_types: [] }, unit_input: 'NIGHT_SHIFTS', rate: '400.00', effective_from: '2025-04-01', effective_to: '2026-03-31', status: 'superseded', created_at: '2025-03-20T08:00:00Z' }),
    r({ id: 'alr_night_v2', rule_code: 'ALW-NIGHT', name: 'Night shift allowance', allowance_type: 'night_shift', eligibility: { grade_ids: ['grd_n1', 'grd_n2', 'grd_t1', 'grd_s1'], department_types: [], facility_ids: [], employment_types: [] }, unit_input: 'NIGHT_SHIFTS', rate: '450.00', version: 2 }),
    r({ id: 'alr_oncall_v1', rule_code: 'ALW-ONCALL', name: 'On-call allowance', allowance_type: 'on_call', eligibility: { grade_ids: ['grd_m1', 'grd_m2', 'grd_t1'], department_types: [], facility_ids: [], employment_types: [] }, unit_input: 'ONCALL_COUNT', rate: '1000.00', cap: '6000.00' }),
    r({ id: 'alr_risk_v1', rule_code: 'ALW-RISK', name: 'Duty / risk allowance', allowance_type: 'risk_duty', eligibility: { grade_ids: [], department_types: ['ICU', 'emergency', 'OT'], facility_ids: [], employment_types: [] }, calculation_method: 'fixed', rate: '2000.00' }),
    r({ id: 'alr_perdiem_v1', rule_code: 'ALW-PERDIEM', name: 'Travel per diem (non-medical)', allowance_type: 'travel_per_diem', eligibility: { grade_ids: ['grd_n1', 'grd_n2', 'grd_t1', 'grd_a1', 'grd_a2', 'grd_s1'], department_types: [], facility_ids: [], employment_types: [] }, unit_input: 'TRAVEL_DAYS', rate: '1500.00', frequency: 'per_event' }),
    r({ id: 'alr_perdiem_m_v1', rule_code: 'ALW-PERDIEM-M', name: 'Travel per diem (medical grades)', allowance_type: 'travel_per_diem', eligibility: { grade_ids: ['grd_m1', 'grd_m2'], department_types: [], facility_ids: [], employment_types: [] }, unit_input: 'TRAVEL_DAYS', rate: '2500.00', frequency: 'per_event' }),
    r({ id: 'alr_uniform_v1', rule_code: 'ALW-UNIFORM', name: 'Uniform & washing allowance', allowance_type: 'uniform', eligibility: { grade_ids: ['grd_n1', 'grd_n2', 'grd_s1'], department_types: [], facility_ids: [], employment_types: [] }, calculation_method: 'fixed', rate: '500.00', status: 'draft', effective_from: '2027-01-01', created_at: '2026-11-25T08:00:00Z' }),
  ];
}

/* ------------------------------------------------------------------ */
/* Inputs (attendance / roster snapshot — simulated)                   */
/* ------------------------------------------------------------------ */

export function inputsFor(empId: string, period: string): PayInputs {
  const e = empById(empId);
  const rnd = seeded(`${empId}|${period}`);
  const dim = daysInMonth(period);
  const dep = col.departments().find((d: any) => d.id === e?.department_id) as any;
  const cadre = e?.cadre ?? 'admin';
  const lop = rnd(0, 5) === 0 ? rnd(1, 2) : 0;
  const i: PayInputs = { days_in_month: dim, payable_days: dim - lop, lop_days: lop, night_shifts: 0, evening_shifts: 0, ot_hours: 0, oncall_count: 0, visits: 0, locum_shifts: 0, risk_eligible: 0 };
  if (e?.employment_type === 'visiting_consultant') return { ...i, payable_days: dim, lop_days: 0, visits: rnd(10, 14) };
  if (e?.employment_type === 'locum') return { ...i, payable_days: dim, lop_days: 0, locum_shifts: rnd(12, 16) };
  if (['ICU', 'emergency', 'OT'].includes(dep?.type)) i.risk_eligible = 1;
  if (cadre === 'nurse') Object.assign(i, { night_shifts: rnd(4, 8), evening_shifts: rnd(3, 6), ot_hours: rnd(0, 10) });
  else if (cadre === 'doctor') Object.assign(i, { night_shifts: rnd(0, 4), oncall_count: rnd(2, 5) });
  else if (cadre === 'technician') Object.assign(i, { night_shifts: rnd(2, 4), oncall_count: rnd(1, 3), ot_hours: rnd(0, 8) });
  else if (cadre === 'support') Object.assign(i, { night_shifts: rnd(4, 6), ot_hours: rnd(4, 12) });
  return i;
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

let seeding = false;

export const P = {
  components: () => db.collection<SalaryComponent>('payroll_components', seedComponents),
  structures: () => db.collection<StructureDoc>('payroll_structures', seedStructures),
  salaries: () => db.collection<SalaryDoc>('payroll_salaries', seedSalaries),
  statutory: () => db.collection<StatutoryConfig>('payroll_statutory', seedStatutory),
  bank: () => db.collection<BankDoc>('payroll_bank_details', seedBank),
  bankRequests: () => db.collection<BankReqDoc>('payroll_bank_requests', seedBankRequests),
  loans: () => db.collection<LoanDoc>('payroll_loans', seedLoans),
  claims: () => db.collection<ClaimDoc>('payroll_claims', seedClaims),
  travel: () => db.collection<TravelDoc>('payroll_travel', seedTravel),
  allowanceRules: () => db.collection<AllowanceRuleDoc>('payroll_allowance_rules', seedAllowanceRules),
  allowanceCalcs: () => {
    ensureRuns();
    return db.collection<AllowanceCalcDoc>('payroll_allowance_calcs', () => []);
  },
  allowancePeriods: () => {
    ensureRuns();
    return db.collection<AllowancePeriodDoc>('payroll_allowance_periods', () => []);
  },
  runs: () => {
    ensureRuns();
    return db.collection<RunDoc>('payroll_runs', () => []);
  },
  lines: () => {
    ensureRuns();
    return db.collection<LineDoc>('payroll_lines', () => []);
  },
  exceptions: () => {
    ensureRuns();
    return db.collection<ExceptionDoc>('payroll_exceptions', () => []);
  },
  payslips: () => {
    ensureRuns();
    return db.collection<PayslipDoc>('payroll_payslips', () => []);
  },
  ytdOpening: () => {
    ensureRuns();
    return db.collection<{ id: string; gross: string; deductions: string; net: string; tds: string; pf: string }>('payroll_ytd_opening', () => []);
  },
  history: () => {
    ensureRuns();
    return db.collection<{ id: string; period: string; gross: string; net: string; headcount: number }>('payroll_history', () => []);
  },
  fnf: () => {
    ensureRuns();
    return db.collection<FnfDoc>('payroll_fnf', () => []);
  },
};

/* ------------------------------------------------------------------ */
/* Salary / bank lookups                                               */
/* ------------------------------------------------------------------ */

export function activeSalary(empId: string, onDate: string) {
  return P.salaries()
    .filter((s) => s.employee_id === empId && s.effective_from <= onDate && (!s.effective_to || s.effective_to >= onDate))
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
}

export function bankStatus(empId: string): LineDoc['bank_status'] {
  const b = P.bank().find((x) => x.employee_id === empId);
  if (!b) return 'missing';
  return b.verification_status === 'verified' ? 'verified' : 'pending_verification';
}

export function activeStatutory(onDate: string) {
  return P.statutory().filter((s) => s.effective_from <= onDate && (!s.effective_to || s.effective_to >= onDate) && s.status !== 'superseded');
}

export function periodEnd(period: string) {
  return `${period}-${String(daysInMonth(period)).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* Run computation                                                     */
/* ------------------------------------------------------------------ */

export function runEmployees(facilityScope: string) {
  return col
    .employees()
    .filter((e) => ['active', 'probation', 'notice'].includes(e.status))
    .filter((e) => facilityScope === 'all' || e.facility_id === facilityScope)
    .map((e) => e.id);
}

function exceptionFor(run: RunDoc, empId: string, code: ExceptionDoc['code'], message: string, component?: string): ExceptionDoc {
  const base: ExceptionDoc = {
    id: newId('pex'),
    run_id: run.id,
    employee_id: empId,
    code,
    severity: code === 'EMI_DEFERRED' ? 'warning' : 'blocking',
    message,
    fix_link: null,
    fix_label: null,
    alt_link: null,
    alt_label: null,
    status: 'open',
    resolution: null,
    resolved_by_name: null,
    resolved_at: null,
  };
  if (code === 'MISSING_BANK' || code === 'BANK_UNVERIFIED') {
    base.fix_link = `/employees/${empId}`;
    base.fix_label = 'Fix bank details on employee';
    base.alt_link = `/payroll/bank-verification?employee=${empId}`;
    base.alt_label = 'Bank verification queue';
  } else if (code === 'MISSING_RATE') {
    base.fix_link = `/payroll/salary-setup?tab=components&edit=${component ?? ''}`;
    base.fix_label = `Set rate for ${component}`;
  } else if (code === 'MISSING_SALARY') {
    base.fix_link = `/payroll/employees/${empId}/salary`;
    base.fix_label = 'Assign salary';
  } else if (code === 'NEGATIVE_NET' || code === 'EMI_DEFERRED') {
    base.fix_link = `/payroll/loans?employee=${empId}`;
    base.fix_label = 'Review recoveries';
  }
  return base;
}

export interface ComputeOptions {
  components?: SalaryComponent[];
  assumeBankVerified?: boolean;
  onlyEmployee?: string;
}

/** Compute one employee's line for a run. Returns line + exceptions (not persisted). */
export function computeLine(run: RunDoc, empId: string, opts: ComputeOptions = {}): { line: LineDoc | null; exceptions: ExceptionDoc[] } {
  const exceptions: ExceptionDoc[] = [];
  const end = periodEnd(run.period);
  const sal = activeSalary(empId, end);
  if (!sal) {
    exceptions.push(exceptionFor(run, empId, 'MISSING_SALARY', 'No salary assignment effective for this period.'));
    return { line: null, exceptions };
  }
  const structure = P.structures().find((s) => s.id === sal.structure_id);
  if (!structure) {
    exceptions.push(exceptionFor(run, empId, 'MISSING_SALARY', 'Assigned salary structure not found.'));
    return { line: null, exceptions };
  }
  const inputs = run.inputs[empId] ?? inputsFor(empId, run.period);
  const loanIds: string[] = [];
  const claimIds: string[] = [];
  const recoveries: ExtraLine[] = [];
  const extras: ExtraLine[] = [];
  if (run.run_type === 'regular') {
    P.loans()
      .filter((l) => l.employee_id === empId && l.status === 'active')
      .forEach((l) => {
        const row = l.schedule.find((r) => r.period === run.period && (r.status === 'due' || r.run_no === run.run_no));
        if (row) {
          loanIds.push(l.id);
          recoveries.push({ code: 'LOAN_EMI', name: `${l.kind === 'advance' ? 'Advance' : 'Loan'} EMI (${l.loan_no})`, type: 'deduction', amountP: toPaise(row.emi), note: `Instalment ${row.no}/${l.schedule.length}` });
        }
      });
    P.claims()
      .filter((c) => c.employee_id === empId && c.payout_mode === 'payroll' && ['approved', 'partially_approved'].includes(c.status) && (!c.payout_run_id || c.payout_run_id === run.id))
      .forEach((c) => {
        claimIds.push(c.id);
        extras.push({ code: 'REIMB', name: `Reimbursement (${c.claim_no})`, type: 'earning', amountP: toPaise(c.approved_amount ?? '0'), note: 'Non-taxable payout of approved amount', taxable: false });
      });
  }
  run.adjustments
    .filter((a) => a.employee_id === empId)
    .forEach((a) => extras.push({ code: a.code, name: a.name, type: a.type, amountP: toPaise(a.amount), note: a.reason, taxable: a.type === 'earning' }));

  const res = computePay({
    mode: 'payroll',
    components: opts.components ?? P.components(),
    // Off-cycle runs pay only the adjustment lines; arrears/regular recompute the full structure.
    structure: run.run_type === 'off_cycle' ? { ...structure, component_codes: [] } : structure,
    ctcAnnual: sal.ctc_annual,
    overrides: sal.overrides,
    inputs,
    statutory: activeStatutory(end),
    recoveries,
    extras,
    month: Number(run.period.slice(5, 7)),
  });
  const missingStat = res.issues.find((i) => i.code === 'MISSING_STATUTORY_CONFIG');
  if (missingStat) conflict('MISSING_STATUTORY_CONFIG', `${missingStat.message} Configure it under Statutory before computing.`);
  res.issues.forEach((i) => {
    const code = i.code === 'FORMULA_ERROR' ? 'MISSING_RATE' : (i.code as ExceptionDoc['code']);
    exceptions.push(exceptionFor(run, empId, code, i.message, i.component));
  });
  const bs = opts.assumeBankVerified ? 'verified' : bankStatus(empId);
  if (bs !== 'verified') exceptions.push(exceptionFor(run, empId, 'MISSING_BANK', bs === 'missing' ? 'No bank account on file — salary cannot be credited.' : 'Bank account change pending verification — no verified account to credit.'));

  let previously: string | null = null;
  let delta: string | null = null;
  if (run.corrects_run_id && run.run_type === 'arrears') {
    const orig = P.lines().find((l) => l.run_id === run.corrects_run_id && l.employee_id === empId);
    previously = orig?.net ?? '0.00';
    delta = fromPaise(res.netP - toPaise(previously));
  }
  const emiDeferred = res.issues.filter((i) => i.code === 'EMI_DEFERRED').length;
  return {
    line: {
      id: `pl_${run.id}_${empId}`,
      run_id: run.id,
      employee_id: empId,
      inputs,
      earnings: res.earnings,
      deductions: res.deductions,
      employer: res.employer,
      gross: fromPaise(res.grossP),
      deductions_total: fromPaise(res.deductionsP),
      net: fromPaise(res.netP),
      employer_total: fromPaise(res.employerP),
      previously_paid: previously,
      net_delta: delta,
      bank_status: bs,
      held: false,
      hold_reason: null,
      loan_ids: emiDeferred ? [] : loanIds,
      claim_ids: claimIds,
    },
    exceptions,
  };
}

export function totalsFor(lines: LineDoc[]): RunTotals {
  const sum = (f: (l: LineDoc) => string | null | undefined) => fromPaise(lines.reduce((s, l) => s + toPaise(f(l) ?? '0'), 0));
  const ded = (code: string, kind: 'deductions' | 'employer' = 'deductions') => fromPaise(lines.reduce((s, l) => s + l[kind].filter((d) => d.code === code).reduce((a, d) => a + toPaise(d.amount), 0), 0));
  const hasCorrection = lines.some((l) => l.net_delta !== null);
  return {
    headcount: lines.length,
    gross: sum((l) => l.gross),
    deductions: sum((l) => l.deductions_total),
    net: sum((l) => l.net),
    employer_cost: fromPaise(lines.reduce((s, l) => s + toPaise(l.gross) + toPaise(l.employer_total), 0)),
    pf_employee: ded('PF'),
    pf_employer: ded('PF_ER', 'employer'),
    esi_employee: ded('ESI'),
    esi_employer: ded('ESI_ER', 'employer'),
    pt: ded('PT'),
    tds: ded('TDS'),
    held_count: lines.filter((l) => l.held).length,
    ...(hasCorrection ? { net_payable_delta: sum((l) => l.net_delta) } : {}),
  };
}

/** Full compute for a run: replaces its lines + exceptions; returns totals. */
export function computeRun(run: RunDoc, opts: ComputeOptions = {}) {
  const lines = db.collection<LineDoc>('payroll_lines', () => []);
  const exs = db.collection<ExceptionDoc>('payroll_exceptions', () => []);
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.run_id === run.id) lines.splice(i, 1);
  for (let i = exs.length - 1; i >= 0; i--) if (exs[i]!.run_id === run.id) exs.splice(i, 1);
  const newLines: LineDoc[] = [];
  run.employee_ids.forEach((empId) => {
    const r = computeLine(run, empId, opts);
    if (r.line) newLines.push(r.line);
    exs.push(...r.exceptions);
  });
  lines.push(...newLines);
  run.totals = totalsFor(newLines);
  return run.totals;
}

/* ------------------------------------------------------------------ */
/* Run seed (Oct locked + disbursed, Nov in review)                    */
/* ------------------------------------------------------------------ */

function blankRun(id: string, no: string, period: string, maker: string, created: string): RunDoc {
  return {
    id,
    run_no: no,
    period,
    run_type: 'regular',
    facility_scope: 'all',
    status: 'draft',
    compute_started_at: null,
    maker_id: maker,
    computed_by_id: null,
    checker_id: null,
    approved_at: null,
    locked_by_id: null,
    locked_at: null,
    disbursed_by_id: null,
    disbursed_at: null,
    payment_reference: null,
    payment_date: null,
    inputs_locked_at: created,
    inputs: {},
    employee_ids: [],
    computed_at: null,
    totals: null,
    outputs: { payslips_generated_at: null, bank_file_generated_at: null, registers_generated_at: null, bank_excluded: 0 },
    corrects_run_id: null,
    correction_reason: null,
    adjustments: [],
    compute_error: null,
    timeline: [],
    created_at: created,
  };
}

const tl = (action: string, byId: string, at: string, comment?: string): RunTimelineEntry => ({ id: newId('tl'), action, by_name: empName(byId), at, comment: comment ?? null });

export function generatePayslipsForRun(run: RunDoc, at: string) {
  const slips = db.collection<PayslipDoc>('payroll_payslips', () => []);
  const lines = db.collection<LineDoc>('payroll_lines', () => []).filter((l) => l.run_id === run.id && !l.held);
  lines.forEach((l) => {
    if (slips.some((s) => s.line_id === l.id)) return;
    const prev = run.run_type === 'arrears' ? slips.find((s) => s.employee_id === l.employee_id && s.period === run.period && s.status === 'published') : undefined;
    const slip: PayslipDoc = {
      id: `ps_${run.id}_${l.employee_id}`,
      run_id: run.id,
      line_id: l.id,
      period: run.period,
      employee_id: l.employee_id,
      gross: l.gross,
      deductions_total: l.deductions_total,
      net: l.net,
      status: 'published',
      revised: !!prev,
      supersedes: prev?.id ?? null,
      superseded_by: null,
      generated_at: at,
    };
    if (prev) {
      prev.status = 'superseded';
      prev.superseded_by = slip.id;
    }
    slips.unshift(slip);
  });
  run.outputs.payslips_generated_at = at;
}

function ensureRuns() {
  if (seeding) return;
  const existing = db.collection<RunDoc>('payroll_runs', () => []);
  if (existing.length) return;
  seeding = true;
  try {
    seedRunsAndDerived(existing);
  } finally {
    seeding = false;
  }
}

function seedRunsAndDerived(runs: RunDoc[]) {
  // October — computed with the then-valid locum rate card, fully closed.
  const octComponents = P.components().map((c) => (c.code === 'LOCUM_FEE' ? { ...c, rate: '4500.00' } : c));
  const oct = blankRun('run_2026_10', 'PR-2026-10-01', '2026-10', 'emp_006', '2026-10-26T05:30:00Z');
  oct.employee_ids = runEmployees('all');
  oct.employee_ids.forEach((id) => (oct.inputs[id] = inputsFor(id, oct.period)));
  runs.push(oct);
  computeRun(oct, { components: octComponents, assumeBankVerified: true });
  Object.assign(oct, {
    status: 'disbursed',
    computed_by_id: 'emp_006',
    computed_at: '2026-10-26T06:10:00Z',
    checker_id: 'emp_007',
    approved_at: '2026-10-28T09:00:00Z',
    locked_by_id: 'emp_007',
    locked_at: '2026-10-28T09:05:00Z',
    disbursed_by_id: 'emp_007',
    disbursed_at: '2026-10-31T06:00:00Z',
    payment_reference: 'HDFCN26304512398',
    payment_date: '2026-10-31',
  });
  oct.outputs = { payslips_generated_at: '2026-10-28T09:20:00Z', bank_file_generated_at: '2026-10-28T09:25:00Z', registers_generated_at: '2026-10-29T05:00:00Z', bank_excluded: 0 };
  oct.timeline = [
    tl('Run created — attendance & leave inputs locked', 'emp_006', '2026-10-26T05:30:00Z'),
    tl('Computed', 'emp_006', '2026-10-26T06:10:00Z'),
    tl('Approved', 'emp_007', '2026-10-28T09:00:00Z'),
    tl('Locked', 'emp_007', '2026-10-28T09:05:00Z'),
    tl('Payslips generated', 'emp_006', '2026-10-28T09:20:00Z'),
    tl('Bank file generated', 'emp_006', '2026-10-28T09:25:00Z'),
    tl('Disbursed', 'emp_007', '2026-10-31T06:00:00Z', 'UTR HDFCN26304512398'),
  ];
  db.collection<ExceptionDoc>('payroll_exceptions', () => []).length = 0;
  generatePayslipsForRun(oct, '2026-10-28T09:20:00Z');

  // YTD opening (Apr–Sep) ≈ six months at October values for staff employed before April.
  const opening = db.collection<{ id: string; gross: string; deductions: string; net: string; tds: string; pf: string }>('payroll_ytd_opening', () => []);
  db.collection<LineDoc>('payroll_lines', () => [])
    .filter((l) => l.run_id === oct.id)
    .forEach((l) => {
      const e = empById(l.employee_id);
      const months = e && e.date_of_joining < '2026-04-01' ? 6 : e && e.date_of_joining < '2026-10-01' ? 10 - Number(e.date_of_joining.slice(5, 7)) : 0;
      const m = (v: string) => fromPaise(toPaise(v) * Math.max(0, months));
      const d = (code: string) => l.deductions.filter((x) => x.code === code).reduce((s, x) => s + toPaise(x.amount), 0);
      opening.push({ id: l.employee_id, gross: m(l.gross), deductions: m(l.deductions_total), net: m(l.net), tds: m(fromPaise(d('TDS'))), pf: m(fromPaise(d('PF'))) });
    });

  // Loans: mark October instalments as recovered against the October run.
  P.loans().forEach((loan) =>
    loan.schedule.forEach((r) => {
      if (r.period === '2026-10' && r.status === 'recovered') r.run_no = oct.run_no;
    }),
  );

  // Trend history (Jun–Sep) from October totals with small, deterministic variation.
  const histCol = db.collection<{ id: string; period: string; gross: string; net: string; headcount: number }>('payroll_history', () => []);
  ['2026-06', '2026-07', '2026-08', '2026-09'].forEach((p, i) => {
    const pct = String(95 + i);
    histCol.push({ id: p, period: p, gross: fromPaise(percentOf(toPaise(oct.totals!.gross), pct)), net: fromPaise(percentOf(toPaise(oct.totals!.net), pct)), headcount: oct.totals!.headcount - (3 - i) });
  });

  // November — computed by another maker; in review with exceptions (locum rate missing, bank unverified).
  const nov = blankRun('run_2026_11', 'PR-2026-11-01', '2026-11', 'emp_001', '2026-11-26T05:00:00Z');
  nov.employee_ids = runEmployees('all');
  nov.employee_ids.forEach((id) => (nov.inputs[id] = inputsFor(id, nov.period)));
  runs.unshift(nov);
  computeRun(nov);
  Object.assign(nov, { status: 'review', computed_by_id: 'emp_001', computed_at: '2026-11-27T04:40:00Z' });
  nov.timeline = [
    tl('Run created — attendance & leave inputs locked', 'emp_001', '2026-11-26T05:00:00Z', 'Backup maker while payroll officer on leave'),
    tl('Computed', 'emp_001', '2026-11-27T04:40:00Z'),
    tl('Exceptions raised', 'emp_001', '2026-11-27T04:40:00Z', 'Blocking exceptions must be resolved before approval'),
  ];
  // EMIs for November are deducted in the open run; mark them linked to the run.
  P.loans().forEach((loan) =>
    loan.schedule.forEach((r) => {
      if (r.period === '2026-11' && loan.status === 'active') r.run_no = nov.run_no;
    }),
  );

  seedAllowances();
  seedFnf();
  seedApprovals();
}

/* ------------------------------------------------------------------ */
/* Allowance calculations                                              */
/* ------------------------------------------------------------------ */

export function ruleEligible(rule: AllowanceRuleDoc, empId: string) {
  const e = empById(empId);
  if (!e) return false;
  const dep = col.departments().find((d: any) => d.id === e.department_id) as any;
  const el = rule.eligibility;
  if (el.grade_ids.length && !el.grade_ids.includes(e.grade_id)) return false;
  if (el.department_types.length && !el.department_types.includes(dep?.type)) return false;
  if (el.facility_ids.length && !el.facility_ids.includes(e.facility_id)) return false;
  if (el.employment_types.length && !el.employment_types.includes(e.employment_type)) return false;
  return true;
}

export function activeRuleFor(code: string, onDate: string) {
  return P.allowanceRules().find((r) => r.rule_code === code && r.status !== 'draft' && r.effective_from <= onDate && (!r.effective_to || r.effective_to >= onDate));
}

export function travelDaysFor(empId: string, period: string) {
  return P.travel()
    .filter((t) => t.employee_id === empId && ['approved', 'expenses_submitted', 'settled'].includes(t.status) && t.departure_at.startsWith(period))
    .reduce((s, t) => s + tripDays(t.departure_at, t.return_at), 0);
}

export function tripDays(from: string, to: string) {
  const a = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)));
  const b = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}

export function calcAllowance(rule: AllowanceRuleDoc, empId: string, period: string, overrideUnits?: number) {
  const e = empById(empId)!;
  const inputs = inputsFor(empId, period);
  const unitKey = rule.unit_input ?? '';
  const units =
    overrideUnits ??
    (unitKey === 'TRAVEL_DAYS'
      ? travelDaysFor(empId, period)
      : (({ NIGHT_SHIFTS: inputs.night_shifts, ONCALL_COUNT: inputs.oncall_count, OT_HOURS: inputs.ot_hours, EVENING_SHIFTS: inputs.evening_shifts } as Record<string, number>)[unitKey] ?? 0));
  const dep = col.departments().find((d: any) => d.id === e.department_id) as any;
  const snapshot: Record<string, string> = {
    grade: e.grade_code,
    department: dep?.name ?? '',
    department_type: dep?.type ?? '',
    facility: e.facility_id,
    employment_type: e.employment_type,
    period,
  };
  let amountP = 0;
  let explanation = '';
  if (rule.calculation_method === 'fixed') {
    amountP = toPaise(String(rule.rate));
    explanation = `Fixed ₹${rule.rate} per month`;
  } else if (rule.calculation_method === 'per_unit') {
    snapshot[unitKey.toLowerCase() || 'units'] = String(units);
    amountP = toPaise(String(rule.rate)) * units;
    explanation = `${units} × ₹${rule.rate}`;
  } else {
    const sal = activeSalary(empId, periodEnd(period));
    const basicP = sal ? percentOf(Math.round(toPaise(sal.ctc_annual) / 12), '40') : 0;
    snapshot.basic = fromPaise(basicP);
    amountP = percentOf(basicP, String(rule.rate));
    explanation = `${rule.rate}% of Basic ₹${fromPaise(basicP)}`;
  }
  snapshot.rate = String(rule.rate);
  if (rule.cap && amountP > toPaise(rule.cap)) {
    explanation += ` = ₹${fromPaise(amountP)}, capped at ₹${rule.cap}`;
    amountP = toPaise(rule.cap);
    snapshot.cap = rule.cap;
  } else explanation += ` = ₹${fromPaise(amountP)}`;
  return { amount: fromPaise(amountP), snapshot, explanation, units };
}

export function runAllowancePeriod(period: string) {
  const calcs = db.collection<AllowanceCalcDoc>('payroll_allowance_calcs', () => []);
  for (let i = calcs.length - 1; i >= 0; i--) if (calcs[i]!.period === period) calcs.splice(i, 1);
  const onDate = periodEnd(period);
  const codes = Array.from(new Set(P.allowanceRules().map((r) => r.rule_code)));
  const emps = col.employees().filter((e) => ['active', 'probation', 'notice'].includes(e.status));
  codes.forEach((code) => {
    const rule = activeRuleFor(code, onDate);
    if (!rule) return;
    emps.forEach((e) => {
      if (!ruleEligible(rule, e.id)) return;
      const r = calcAllowance(rule, e.id, period);
      if (toPaise(r.amount) === 0) return;
      calcs.push({
        id: newId('alc'),
        period,
        employee_id: e.id,
        rule_id: rule.id,
        rule_code: rule.rule_code,
        rule_name: rule.name,
        rule_version: rule.version,
        input_snapshot: r.snapshot,
        calculated_amount: r.amount,
        approved_amount: null,
        explanation: r.explanation,
        status: 'calculated',
      });
    });
  });
}

function seedAllowances() {
  const periods = db.collection<AllowancePeriodDoc>('payroll_allowance_periods', () => []);
  runAllowancePeriod('2026-10');
  db.collection<AllowanceCalcDoc>('payroll_allowance_calcs', () => [])
    .filter((c) => c.period === '2026-10')
    .forEach((c) => {
      c.status = 'locked';
      c.approved_amount = c.calculated_amount;
    });
  periods.push({ id: '2026-10', period: '2026-10', status: 'locked', run_by_id: 'emp_006', run_by_name: 'Rahul Kapoor', run_at: '2026-10-24T06:00:00Z', approved_by_name: 'Sanjay Gupta', approved_at: '2026-10-25T06:00:00Z', locked_by_name: 'Sanjay Gupta', locked_at: '2026-10-25T06:05:00Z' });
  runAllowancePeriod('2026-11');
  periods.unshift({ id: '2026-11', period: '2026-11', status: 'calculated', run_by_id: 'emp_006', run_by_name: 'Rahul Kapoor', run_at: '2026-11-25T06:00:00Z', approved_by_name: null, approved_at: null, locked_by_name: null, locked_at: null });
}

/* ------------------------------------------------------------------ */
/* Full & final                                                        */
/* ------------------------------------------------------------------ */

export function computeFnf(empId: string, lwd: string, byId: string | null, at: string): FnfDoc {
  const e = empById(empId)!;
  const sal = activeSalary(empId, lwd) ?? P.salaries().find((s) => s.employee_id === empId);
  const ctcMP = sal ? Math.round(toPaise(sal.ctc_annual) / 12) : 0;
  const basicP = percentOf(ctcMP, '40');
  const period = lwd.slice(0, 7);
  const dim = daysInMonth(period);
  const workedDays = Number(lwd.slice(8, 10));
  const lines: FnfLine[] = [];
  const notes: string[] = [];
  const grossApproxP = Math.round((ctcMP * 9) / 10);
  lines.push({ code: 'SALARY', label: `Salary for ${workedDays} days of ${periodLabel(period)}`, type: 'earning', amount: fromPaise(Math.round((grossApproxP * workedDays) / dim)), basis: `Monthly gross ₹${fromPaise(grossApproxP)} × ${workedDays}/${dim}` });
  const elBalance = 12 + (Number(empId.slice(-2)) % 9);
  const perDayP = Math.round(basicP / 26);
  lines.push({ code: 'LEAVE_ENC', label: `Leave encashment (${elBalance} days EL)`, type: 'earning', amount: fromPaise(perDayP * elBalance), basis: `Basic ₹${fromPaise(basicP)} ÷ 26 × ${elBalance} days — rate placeholder, confirm with HR/Finance` });
  const doj = e.date_of_joining;
  const months = (Number(lwd.slice(0, 4)) - Number(doj.slice(0, 4))) * 12 + (Number(lwd.slice(5, 7)) - Number(doj.slice(5, 7)));
  const years = Math.floor(months / 12) + (months % 12 >= 6 ? 1 : 0);
  if (Math.floor(months / 12) >= 5) {
    lines.push({ code: 'GRATUITY', label: `Gratuity (${years} years)`, type: 'earning', amount: fromPaise(Math.round((basicP * 15 * years) / 26)), basis: `15/26 × Basic ₹${fromPaise(basicP)} × ${years} yrs` });
  } else notes.push('Gratuity not payable — less than 5 years of continuous service.');
  const claims = P.claims().filter((c) => c.employee_id === empId && ['approved', 'partially_approved'].includes(c.status));
  claims.forEach((c) => lines.push({ code: 'REIMB', label: `Pending reimbursement ${c.claim_no}`, type: 'earning', amount: c.approved_amount ?? '0.00', basis: 'Approved amount (claimed amount excluded)' }));
  P.loans()
    .filter((l) => l.employee_id === empId && ['active', 'paused'].includes(l.status))
    .forEach((l) => {
      const out = l.schedule.filter((r) => r.status !== 'recovered').reduce((s, r) => s + toPaise(r.principal), 0);
      if (out > 0) lines.push({ code: 'LOAN_REC', label: `Loan recovery ${l.loan_no}`, type: 'recovery', amount: fromPaise(out), basis: 'Outstanding principal' });
    });
  lines.push({ code: 'NOTICE_REC', label: 'Notice period shortfall', type: 'recovery', amount: '0.00', basis: 'Notice served in full' });
  lines.push({ code: 'ASSET_REC', label: 'Asset / ID card recovery', type: 'recovery', amount: '0.00', basis: 'All assets returned (clearance)' });
  lines.push({ code: 'PT', label: 'Professional Tax', type: 'recovery', amount: '200.00', basis: 'Karnataka slab' });
  const duesP = lines.filter((l) => l.type === 'earning').reduce((s, l) => s + toPaise(l.amount), 0);
  let recP = lines.filter((l) => l.type === 'recovery').reduce((s, l) => s + toPaise(l.amount), 0);
  let capped = false;
  if (recP > duesP) {
    capped = true;
    notes.push('Recoveries capped at total dues; balance to be recovered per policy.');
    recP = duesP;
  }
  notes.push('Values computed by payroll engine; leave balance from Leave module snapshot.');
  return {
    id: `fnf_${empId}`,
    employee_id: empId,
    last_working_day: lwd,
    status: 'computed',
    lines,
    total_dues: fromPaise(duesP),
    total_recoveries: fromPaise(recP),
    net_payable: fromPaise(duesP - recP),
    recovery_capped: capped,
    computed_by_id: byId,
    computed_at: at,
    approved_by_id: null,
    approved_at: null,
    paid_reference: null,
    paid_at: null,
    notes,
  };
}

function seedFnf() {
  db.collection<FnfDoc>('payroll_fnf', () => []).push(computeFnf('emp_022', '2026-12-15', 'emp_006', '2026-11-28T07:00:00Z'));
}

/* ------------------------------------------------------------------ */
/* Shared approvals for seeded pending items                           */
/* ------------------------------------------------------------------ */

function seedApprovals() {
  const c = P.claims().find((x) => x.id === 'clm_1001');
  if (c && !c.approval_id) {
    const a = createApproval({
      entity_type: 'reimbursement',
      entity_id: c.id,
      module: 'payroll',
      title: `Reimbursement ${c.claim_no} — ₹${c.amount}`,
      summary: `${empName(c.employee_id)} · ${c.category} · ${c.purpose}`,
      link: '/payroll/reimbursements',
      requester_id: c.employee_id,
      approver_id: c.manager_id,
    });
    c.approval_id = a.id;
  }
  const t = P.travel().find((x) => x.id === 'trv_2001');
  if (t && !t.approval_id) {
    const a = createApproval({
      entity_type: 'travel',
      entity_id: t.id,
      module: 'payroll',
      title: `Travel ${t.travel_no} — ${t.origin} → ${t.destination}`,
      summary: `${empName(t.employee_id)} · ${t.departure_at} to ${t.return_at} · est. ₹${t.estimated_cost}`,
      link: '/payroll/travel',
      requester_id: t.employee_id,
      approver_id: t.approver_id,
    });
    t.approval_id = a.id;
  }
}

export { today as MOCK_TODAY, empRef };
