/** Employee form: values, validation and the mapping from a stored employee. */
import { z } from 'zod';
import type { Resolver } from 'react-hook-form';
import type { EmployeeDetail, EmployeeFormValues } from '../types';
import { IFSC_RE, PAN_RE } from './constants';
import type { PayrollSettings } from './api';

type YesNo = 'yes' | 'no';

/** Everything on the page: the employee record plus the follow-up settings saved after it. */
export interface EmployeeForm extends EmployeeFormValues {
  /* policies */
  shift_mode: '' | 'fixed' | 'rotational';
  shift_code: string;
  rotation_id: string;
  prev_leave_type: string;
  prev_leave_days: string;
  prev_leave_period: 'monthly' | 'yearly';
  /* payroll */
  include_in_payroll: YesNo;
  hra_mode: '' | 'metro' | 'non_metro' | 'custom' | 'structure';
  hra_percent: string;
  batch_id: string;
  pt_enabled: YesNo;
  pt_amount: string;
  pf_enabled: YesNo;
  pf_rate_mode: '12' | 'custom';
  pf_rate: string;
  employee_pf: 'actual' | 'capped';
  employer_pf: 'actual' | 'capped';
  tds_enabled: YesNo;
  /* bank */
  bank_ifsc: string;
  bank_name: string;
  bank_branch: string;
  bank_holder: string;
  bank_account: string;
  bank_account_confirm: string;
}

export interface SchemaOptions {
  isEdit: boolean;
  /** Manual employee ID is required (company has auto generation off). */
  codeRequired: boolean;
  /** Shift must be chosen (shifts exist and the user can assign them). */
  shiftRequired: boolean;
  /** Payroll batch must be chosen (batches exist). */
  batchRequired: boolean;
  /** Selected department has sub-departments. */
  subDeptRequired: boolean;
  /** Payroll section is editable (false when the payroll settings could not be loaded on edit). */
  payrollEditable: boolean;
}

const s = () => z.string().optional().default('');
const digits = (v?: string) => (v ?? '').replace(/\D/g, '');
const email = (msg: string) => z.string().trim().min(1, msg).email('Enter a valid email');
const altPhone = /^\+?[0-9 ()-]{8,18}$/;

export function makeSchema(o: SchemaOptions) {
  return z
    .object({
      title: s(),
      first_name: z.string().trim().min(1, 'First name is required').max(60),
      middle_name: s(),
      last_name: z.string().trim().min(1, 'Last name is required').max(60),
      gender: z.string().min(1, 'Gender is required'),
      dob: z.string().min(1, 'Date of birth is required'),
      employee_code: s(),
      phone: z.string().refine((v) => /^[6-9]\d{9}$/.test(digits(v).slice(-10)) && digits(v).length >= 10 && digits(v).length <= 12, 'Enter a 10-digit mobile number'),
      work_email: email('Company email is required'),
      personal_email: email('Email is required'),
      category: z.string().min(1, 'Employee category is required'),
      blood_group: s(),
      nationality: s(),
      marital_status: s(),
      father_name: s(),
      mother_name: s(),
      national_id: s(),
      pan: s(),
      uan: s(),
      pf_no: s(),
      esi_no: s(),
      official_phone: s(),
      // job
      date_of_joining: z.string().min(1, 'Start date is required'),
      facility_id: z.string().min(1, 'Work location is required'),
      employment_type: z.string().min(1, 'Employee type is required'),
      department_id: z.string().min(1, 'Department is required'),
      sub_department_id: s(),
      designation_id: z.string().min(1, 'Designation is required'),
      grade_id: z.string().min(1, 'Grade is required'),
      reporting_manager_id: s(),
      work_preference: z.string().min(1, 'Work preference is required'),
      job_title: z.string().trim().min(1, 'Job title is required').max(120),
      reports_view: z.boolean().optional(),
      job_description: z.string().max(2000, 'Up to 2000 characters').optional().default(''),
      asset_description: z.string().max(2000, 'Up to 2000 characters').optional().default(''),
      probation_months: s(),
      notice_period_days: s(),
      registration_no: s(),
      council: s(),
      specialisation: s(),
      qualifications: s(),
      // address
      present_line1: s(),
      present_line2: s(),
      present_city: s(),
      present_state: s(),
      present_postal_code: s(),
      present_notes: z.string().max(500).optional().default(''),
      permanent_same: z.boolean().optional(),
      permanent_line1: s(),
      permanent_line2: s(),
      permanent_city: s(),
      permanent_state: s(),
      permanent_postal_code: s(),
      present_address: s(),
      permanent_address: s(),
      // emergency
      emergency_name: s(),
      emergency_relation: s(),
      emergency_phone: s(),
      // policies
      shift_mode: z.string().optional().default(''),
      shift_code: s(),
      rotation_id: s(),
      prev_leave_type: s(),
      prev_leave_days: s(),
      prev_leave_period: z.string().optional().default('yearly'),
      // payroll
      include_in_payroll: z.string().optional().default('yes'),
      hra_mode: z.string().optional().default(''),
      hra_percent: s(),
      batch_id: s(),
      pt_enabled: z.string().optional().default('yes'),
      pt_amount: s(),
      pf_enabled: z.string().optional().default('yes'),
      pf_rate_mode: z.string().optional().default('12'),
      pf_rate: s(),
      employee_pf: z.string().optional().default('actual'),
      employer_pf: z.string().optional().default('actual'),
      tds_enabled: z.string().optional().default('yes'),
      // bank
      bank_ifsc: s(),
      bank_name: s(),
      bank_branch: s(),
      bank_holder: s(),
      bank_account: s(),
      bank_account_confirm: s(),
    })
    .passthrough()
    .superRefine((v, ctx) => {
      const err = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
      if (!o.isEdit && o.codeRequired && !v.employee_code.trim()) err('employee_code', 'Employee ID is required (auto generation is off)');
      if (!o.isEdit && v.employee_code && !/^[A-Za-z0-9/_-]{2,30}$/.test(v.employee_code.trim())) err('employee_code', 'Use 2–30 letters, digits, - / _');
      if (o.subDeptRequired && !v.sub_department_id) err('sub_department_id', 'Sub department is required');
      if (v.official_phone && !altPhone.test(v.official_phone)) err('official_phone', 'Enter a valid phone number');
      // statutory
      if (v.pan && !PAN_RE.test(v.pan.trim().toUpperCase())) err('pan', 'PAN looks like ABCDE1234F');
      if (v.national_id && !/^\d{12}$/.test(v.national_id.replace(/\s+/g, ''))) err('national_id', 'Aadhaar is 12 digits');
      if (v.uan && !/^\d{12}$/.test(v.uan.replace(/\s+/g, ''))) err('uan', 'UAN is 12 digits');
      if (v.esi_no && !/^\d{10,17}$/.test(v.esi_no.replace(/\s+/g, ''))) err('esi_no', 'ESI number is 10–17 digits');
      // address
      if (v.present_postal_code && !/^\d{6}$/.test(v.present_postal_code.trim())) err('present_postal_code', 'Pin code is 6 digits');
      if (!v.permanent_same && v.permanent_postal_code && !/^\d{6}$/.test(v.permanent_postal_code.trim())) err('permanent_postal_code', 'Pin code is 6 digits');
      // emergency: both or neither
      if (v.emergency_name.trim() && !altPhone.test(v.emergency_phone)) err('emergency_phone', 'Enter a valid phone number');
      if (!v.emergency_name.trim() && v.emergency_phone.trim()) err('emergency_name', 'Name is required');
      // policies
      if (!o.isEdit && o.shiftRequired) {
        if (!v.shift_mode) err('shift_code', 'Choose a shift');
        else if (v.shift_mode === 'fixed' && !v.shift_code) err('shift_code', 'Choose a shift');
      }
      if (v.shift_mode === 'rotational' && !v.rotation_id) err('rotation_id', 'Choose a rotation');
      if (v.prev_leave_days.trim() || v.prev_leave_type) {
        const n = Number(v.prev_leave_days);
        if (!v.prev_leave_type) err('prev_leave_type', 'Choose the leave type');
        if (!v.prev_leave_days.trim() || Number.isNaN(n) || n <= 0 || n > 365) err('prev_leave_days', 'Enter days (0.5 – 365)');
      }
      // payroll
      if (o.payrollEditable && v.include_in_payroll === 'yes') {
        if (!v.hra_mode) err('hra_mode', 'Choose the HRA rule');
        if (v.hra_mode === 'custom') {
          const p = Number(v.hra_percent);
          if (!v.hra_percent.trim() || Number.isNaN(p) || p < 0 || p > 100) err('hra_percent', 'Enter 0–100');
        }
        if (o.batchRequired && !v.batch_id) err('batch_id', 'Choose a payroll batch');
        if (v.pt_enabled === 'yes' && v.pt_amount.trim()) {
          const a = Number(v.pt_amount);
          if (Number.isNaN(a) || a < 0 || a > 2500) err('pt_amount', 'Enter ₹0 – ₹2,500');
        }
        if (v.pf_enabled === 'yes' && v.pf_rate_mode === 'custom') {
          const r = Number(v.pf_rate);
          if (!v.pf_rate.trim() || Number.isNaN(r) || r <= 0 || r > 100) err('pf_rate', 'Enter a rate between 0 and 100');
        }
      }
      // bank: all or nothing
      const bankParts = [v.bank_ifsc, v.bank_name, v.bank_holder, v.bank_account, v.bank_account_confirm].map((x) => x.trim());
      if (bankParts.some(Boolean)) {
        if (!IFSC_RE.test(v.bank_ifsc.trim().toUpperCase())) err('bank_ifsc', 'IFSC looks like HDFC0001234');
        if (v.bank_name.trim().length < 2) err('bank_name', 'Bank name is required');
        if (v.bank_holder.trim().length < 2) err('bank_holder', 'Name on account is required');
        const acct = v.bank_account.replace(/[\s-]/g, '');
        if (!/^\d{6,20}$/.test(acct)) err('bank_account', 'Account number is 6–20 digits');
        else if (acct !== v.bank_account_confirm.replace(/[\s-]/g, '')) err('bank_account_confirm', 'Account numbers do not match');
      }
    });
}

/** Resolver that reads the latest schema options (they change as lookups load). */
export function dynamicResolver(get: () => SchemaOptions): Resolver<EmployeeForm> {
  return async (values) => {
    const r = makeSchema(get()).safeParse(values);
    if (r.success) return { values: values as EmployeeForm, errors: {} };
    const errors: Record<string, { type: string; message: string }> = {};
    r.error.issues.forEach((i) => {
      const k = i.path.join('.');
      if (!errors[k]) errors[k] = { type: i.code, message: i.message };
    });
    return { values: {}, errors: errors as never };
  };
}

/** Every text field starts as '' so validation shows the field's own message (not zod's "Required"). */
const EMPTY = Object.fromEntries(
  [
    'first_name', 'middle_name', 'last_name', 'gender', 'dob', 'employee_code', 'phone', 'work_email', 'personal_email', 'category',
    'father_name', 'mother_name', 'marital_status', 'national_id', 'pan', 'uan', 'pf_no', 'esi_no',
    'date_of_joining', 'employment_type', 'department_id', 'sub_department_id', 'designation_id', 'grade_id', 'reporting_manager_id', 'job_title',
    'job_description', 'asset_description', 'notice_period_days',
    'present_line1', 'present_line2', 'present_city', 'present_state', 'present_postal_code', 'present_notes',
    'permanent_line1', 'permanent_line2', 'permanent_city', 'permanent_state', 'permanent_postal_code',
    'emergency_name', 'emergency_relation', 'emergency_phone',
    'shift_code', 'rotation_id', 'prev_leave_type', 'prev_leave_days', 'hra_percent', 'batch_id', 'pt_amount', 'pf_rate',
    'bank_ifsc', 'bank_name', 'bank_branch', 'bank_holder', 'bank_account', 'bank_account_confirm',
  ].map((k) => [k, '']),
) as Partial<EmployeeForm>;

export const DEFAULTS: Partial<EmployeeForm> = {
  ...EMPTY,
  nationality: 'Indian',
  probation_months: '6',
  reports_view: false,
  work_preference: 'office',
  permanent_same: true,
  shift_mode: '',
  prev_leave_period: 'yearly',
  include_in_payroll: 'yes',
  hra_mode: '',
  pt_enabled: 'yes',
  pf_enabled: 'yes',
  pf_rate_mode: '12',
  employee_pf: 'actual',
  employer_pf: 'actual',
  tds_enabled: 'yes',
};

const tenDigits = (p?: string | null) => {
  const d = digits(p ?? '');
  return d.length > 10 ? d.slice(-10) : d;
};

/** Stored employee → form values (edit). */
export function fromEmployee(e: EmployeeDetail): Partial<EmployeeForm> {
  const pa = e.presentAddress;
  const pm = e.permanentAddress;
  const sameAddr = !pm || (!!pa && pa.line1 === pm.line1 && pa.line2 === pm.line2 && pa.city === pm.city && pa.state === pm.state && pa.postalCode === pm.postalCode);
  return {
    ...DEFAULTS,
    title: e.title ?? '',
    first_name: e.first_name,
    middle_name: e.middle_name ?? '',
    last_name: e.last_name,
    dob: e.dob ?? '',
    gender: e.gender,
    blood_group: e.blood_group ?? '',
    nationality: e.nationality ?? '',
    marital_status: e.marital_status === 'single' ? 'unmarried' : e.marital_status ?? '',
    personal_email: e.personal_email ?? '',
    work_email: e.work_email ?? '',
    phone: tenDigits(e.phone),
    official_phone: e.official_phone ?? '',
    father_name: e.fatherName ?? '',
    mother_name: e.motherName ?? '',
    category: e.category ?? '',
    employee_code: e.employeeCode ?? e.employee_code ?? '',
    emergency_name: e.emergency_contact?.name ?? '',
    emergency_relation: e.emergency_contact?.relation ?? '',
    emergency_phone: e.emergency_contact?.phone ?? '',
    facility_id: e.facility_id,
    department_id: e.department_id,
    sub_department_id: e.subDepartmentId ?? '',
    designation_id: e.designation_id,
    grade_id: e.grade_id,
    employment_type: e.employment_type,
    date_of_joining: e.date_of_joining,
    reporting_manager_id: e.reporting_manager_id ?? '',
    notice_period_days: e.notice_period_days ? String(e.notice_period_days) : '',
    work_preference: e.workPreference ?? 'office',
    job_title: e.jobTitle ?? '',
    job_description: e.jobDescription ?? '',
    asset_description: e.assetDescription ?? '',
    reports_view: !!e.reportsView,
    registration_no: e.clinical?.registration_no ?? '',
    council: e.clinical?.council ?? '',
    specialisation: e.clinical?.specialisation ?? '',
    qualifications: e.clinical?.qualifications ?? '',
    present_line1: pa?.line1 ?? '',
    present_line2: pa?.line2 ?? '',
    present_city: pa?.city ?? '',
    present_state: pa?.state ?? '',
    present_postal_code: pa?.postalCode ?? '',
    present_notes: pa?.notes ?? '',
    permanent_same: sameAddr,
    permanent_line1: pm?.line1 ?? '',
    permanent_line2: pm?.line2 ?? '',
    permanent_city: pm?.city ?? '',
    permanent_state: pm?.state ?? '',
    permanent_postal_code: pm?.postalCode ?? '',
    // PAN / Aadhaar come back masked: leave blank (= keep), show the mask as placeholder.
    pan: '',
    national_id: '',
    uan: e.statutory?.uan ?? '',
    pf_no: e.statutory?.pfNo ?? '',
    esi_no: e.statutory?.esiNo ?? '',
  };
}

/** Stored payroll settings → form values. */
export function fromPayrollSettings(p: PayrollSettings): Partial<EmployeeForm> {
  const yn = (b: boolean): YesNo => (b ? 'yes' : 'no');
  return {
    include_in_payroll: yn(p.include_in_payroll),
    hra_mode: p.hra_mode,
    hra_percent: p.hra_percent != null ? String(p.hra_percent) : '',
    batch_id: p.batch_id ?? '',
    pt_enabled: yn(p.pt_enabled),
    pt_amount: p.pt_amount != null ? String(p.pt_amount) : '',
    pf_enabled: yn(p.pf_enabled),
    pf_rate_mode: Number(p.pf_rate) === 12 || p.pf_rate == null ? '12' : 'custom',
    pf_rate: p.pf_rate != null && Number(p.pf_rate) !== 12 ? String(p.pf_rate) : '',
    employee_pf: p.employee_pf,
    employer_pf: p.employer_pf,
    tds_enabled: yn(p.tds_enabled),
  };
}

/** Form → PUT /employees/{id}/payroll-settings body. */
export function toPayrollSettings(v: EmployeeForm): Omit<PayrollSettings, 'batch_name' | 'updated_at'> {
  const num = (x: string) => (x.trim() === '' ? null : Number(x));
  return {
    include_in_payroll: v.include_in_payroll === 'yes',
    hra_mode: (v.hra_mode || 'structure') as PayrollSettings['hra_mode'],
    hra_percent: v.hra_mode === 'custom' ? num(v.hra_percent) : v.hra_mode === 'metro' ? 50 : v.hra_mode === 'non_metro' ? 40 : null,
    pt_enabled: v.pt_enabled === 'yes',
    pt_amount: v.pt_enabled === 'yes' ? num(v.pt_amount) : null,
    pf_enabled: v.pf_enabled === 'yes',
    pf_rate: v.pf_rate_mode === 'custom' ? Number(v.pf_rate) || 12 : 12,
    employee_pf: v.employee_pf,
    employer_pf: v.employer_pf,
    tds_enabled: v.tds_enabled === 'yes',
    batch_id: v.batch_id || null,
  };
}
