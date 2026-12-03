/** Seed data for the admin module's mock collections. */
import type {
  CustomField,
  DirectorContact,
  FacilitySetup,
  HolidayCalendarRef,
  Integration,
  MasterAttributeDef,
  MasterValue,
  Policy,
  RetentionRule,
  SsoConfig,
  SystemSettings,
  Template,
  WorkflowDefinition,
  WorkflowStep,
  WorkflowVersion,
} from './types';
import { extractMergeFields } from './lib/templates';

const T0 = '2026-04-01T04:30:00Z';

/* ------------------------------------------------------------------ */
/* Master data                                                         */
/* ------------------------------------------------------------------ */
export const MASTER_TYPES: { type: string; label: string; description: string; owner_module: string; attributes: MasterAttributeDef[] }[] = [
  { type: 'employment_type', label: 'Employment types', description: 'Permanent, contract, locum, visiting consultant…', owner_module: 'Core HR', attributes: [{ key: 'probation_applicable', label: 'Probation applies', type: 'boolean' }] },
  { type: 'document_type', label: 'Document types', description: 'Employee document categories and expiry tracking.', owner_module: 'Documents', attributes: [{ key: 'requires_expiry', label: 'Has expiry', type: 'boolean' }, { key: 'mandatory', label: 'Mandatory at joining', type: 'boolean' }] },
  { type: 'bank', label: 'Banks', description: 'Banks accepted for salary credit.', owner_module: 'Payroll', attributes: [{ key: 'ifsc_prefix', label: 'IFSC prefix', type: 'text' }, { key: 'bank_file_format', label: 'Bank file format', type: 'text' }] },
  { type: 'leave_category', label: 'Leave categories', description: 'Groupings used on leave types and reports.', owner_module: 'Leave', attributes: [{ key: 'paid', label: 'Paid', type: 'boolean' }] },
  { type: 'cost_centre', label: 'Cost centres', description: 'Finance cost centres for payroll and claims.', owner_module: 'Payroll', attributes: [{ key: 'gl_code', label: 'GL code', type: 'text' }] },
  { type: 'work_location', label: 'Work locations', description: 'Blocks, floors and off-site locations within facilities.', owner_module: 'Core HR', attributes: [{ key: 'facility_code', label: 'Facility code', type: 'text' }] },
  { type: 'separation_reason', label: 'Separation reasons', description: 'Reason codes captured at exit.', owner_module: 'Separation', attributes: [{ key: 'voluntary', label: 'Voluntary', type: 'boolean' }] },
  { type: 'regularisation_reason', label: 'Regularisation reasons', description: 'Reasons offered when correcting attendance.', owner_module: 'Attendance', attributes: [{ key: 'requires_attachment', label: 'Attachment required', type: 'boolean' }] },
  { type: 'expense_category', label: 'Expense categories', description: 'Reimbursement / travel expense categories.', owner_module: 'Payroll', attributes: [{ key: 'receipt_above', label: 'Receipt required above (₹)', type: 'number' }] },
  { type: 'ticket_category', label: 'Helpdesk categories', description: 'IT / HR assistance categories.', owner_module: 'Helpdesk', attributes: [{ key: 'team', label: 'Routed to team', type: 'text' }] },
  { type: 'complaint_category', label: 'Complaint categories', description: 'Categories on the complaint board.', owner_module: 'Engagement', attributes: [{ key: 'confidential_default', label: 'Confidential by default', type: 'boolean' }] },
];

type MV = [code: string, label: string, attrs?: MasterValue['attributes'], inUse?: number, active?: boolean, description?: string];

const MV_RAW: Record<string, MV[]> = {
  employment_type: [
    ['PERM', 'Permanent', { probation_applicable: true }, 21],
    ['CONT', 'Contract', { probation_applicable: true }, 2],
    ['VC', 'Visiting consultant', { probation_applicable: false }, 1],
    ['LOC', 'Locum', { probation_applicable: false }, 1],
    ['INT', 'Intern', { probation_applicable: false }, 1],
    ['OUT', 'Outsourced', { probation_applicable: false }, 3],
    ['TRN', 'Trainee (legacy)', { probation_applicable: true }, 0, false, 'Replaced by Intern from Apr 2026.'],
  ],
  document_type: [
    ['ID', 'National ID', { requires_expiry: false, mandatory: true }, 30],
    ['PAN', 'PAN card', { requires_expiry: false, mandatory: true }, 28],
    ['NREG', 'Nursing council registration', { requires_expiry: true, mandatory: true }, 14],
    ['MREG', 'Medical council registration', { requires_expiry: true, mandatory: true }, 7],
    ['BLS', 'BLS certificate', { requires_expiry: true, mandatory: false }, 18],
    ['ACLS', 'ACLS certificate', { requires_expiry: true, mandatory: false }, 6],
    ['DEG', 'Degree certificate', { requires_expiry: false, mandatory: true }, 30],
    ['REL', 'Previous relieving letter', { requires_expiry: false, mandatory: false }, 12],
  ],
  bank: [
    ['HDFC', 'HDFC Bank', { ifsc_prefix: 'HDFC', bank_file_format: 'HDFC-ENET' }, 14],
    ['ICIC', 'ICICI Bank', { ifsc_prefix: 'ICIC', bank_file_format: 'ICICI-CIB' }, 8],
    ['SBIN', 'State Bank of India', { ifsc_prefix: 'SBIN', bank_file_format: 'SBI-CMP' }, 5],
    ['CNRB', 'Canara Bank', { ifsc_prefix: 'CNRB', bank_file_format: 'NEFT-GENERIC' }, 2],
    ['KKBK', 'Kotak Mahindra Bank', { ifsc_prefix: 'KKBK', bank_file_format: 'NEFT-GENERIC' }, 1],
  ],
  leave_category: [
    ['PAID', 'Paid leave', { paid: true }, 4],
    ['UNPAID', 'Unpaid leave', { paid: false }, 1],
    ['STAT', 'Statutory leave', { paid: true }, 2],
    ['SPEC', 'Special leave', { paid: true }, 1],
  ],
  cost_centre: [
    ['CC-CLIN-ICU', 'Clinical — ICU', { gl_code: '5101' }, 9],
    ['CC-CLIN-OT', 'Clinical — Operation Theatre', { gl_code: '5102' }, 4],
    ['CC-CLIN-GW', 'Clinical — Wards', { gl_code: '5103' }, 4],
    ['CC-DIAG', 'Diagnostics', { gl_code: '5201' }, 4],
    ['CC-ADMIN', 'Administration', { gl_code: '6101' }, 5],
    ['CC-SUPP', 'Support services', { gl_code: '6201' }, 4],
  ],
  work_location: [
    ['CGH-A-G', 'CGH Block A — Ground floor', { facility_code: 'CGH' }, 6],
    ['CGH-A-3', 'CGH Block A — 3rd floor (ICU)', { facility_code: 'CGH' }, 9],
    ['CGH-B-1', 'CGH Block B — 1st floor (OT)', { facility_code: 'CGH' }, 4],
    ['NWC-MAIN', 'Northside — Main building', { facility_code: 'NWC' }, 2],
    ['WFC-OPD', 'Whitefield — OPD', { facility_code: 'WFC' }, 1],
    ['HOME-VISIT', 'Home-care visits', { facility_code: '' }, 0],
  ],
  separation_reason: [
    ['RES-BETTER', 'Resignation — better opportunity', { voluntary: true }, 3],
    ['RES-HIGHER', 'Resignation — higher studies', { voluntary: true }, 1],
    ['RES-RELOC', 'Resignation — relocation', { voluntary: true }, 1],
    ['RET', 'Retirement', { voluntary: false }, 0],
    ['TERM', 'Termination', { voluntary: false }, 0],
    ['CONT-END', 'End of contract', { voluntary: false }, 1],
  ],
  regularisation_reason: [
    ['FORGOT', 'Forgot to punch', { requires_attachment: false }, 22],
    ['EMERG', 'Emergency case — stayed back', { requires_attachment: false }, 9],
    ['DEVICE', 'Kiosk / device not working', { requires_attachment: false }, 4],
    ['OFFSITE', 'Official duty off-site', { requires_attachment: true }, 3],
  ],
  expense_category: [
    ['TRAVEL', 'Local travel', { receipt_above: 200 }, 6],
    ['CME', 'CME / conference fee', { receipt_above: 0 }, 2],
    ['MEAL', 'Meals during extended duty', { receipt_above: 500 }, 4],
    ['UNIF', 'Uniform allowance', { receipt_above: 0 }, 0],
  ],
  ticket_category: [
    ['IT-HIS', 'HIS / EMR access', { team: 'IT' }, 5],
    ['IT-HW', 'Hardware / printer', { team: 'IT' }, 3],
    ['HR-PAY', 'Salary query', { team: 'HR' }, 4],
    ['HR-LEAVE', 'Leave balance query', { team: 'HR' }, 2],
  ],
  complaint_category: [
    ['WORKPLACE', 'Workplace conduct', { confidential_default: true }, 1],
    ['FACILITY', 'Facilities & amenities', { confidential_default: false }, 2],
    ['SAFETY', 'Patient / staff safety', { confidential_default: true }, 0],
  ],
};

export function seedMasterValues(): MasterValue[] {
  const out: MasterValue[] = [];
  Object.entries(MV_RAW).forEach(([type, rows]) =>
    rows.forEach(([code, label, attrs, inUse, active, description], i) =>
      out.push({
        id: `mv_${type}_${code.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        type,
        code,
        label,
        description: description ?? null,
        active: active ?? true,
        sort_order: (i + 1) * 10,
        effective_from: '2026-04-01',
        effective_to: active === false ? '2026-03-31' : null,
        attributes: attrs ?? {},
        in_use_count: inUse ?? 0,
        created_at: T0,
        version: 1,
        updated_at: T0,
      }),
    ),
  );
  return out;
}

/* ------------------------------------------------------------------ */
/* Facility setup                                                      */
/* ------------------------------------------------------------------ */
export const HOLIDAY_CALENDARS: HolidayCalendarRef[] = [
  { id: 'cal_ka_2027', name: 'Karnataka — Hospital holidays 2027', year: 2027, holidays: 14 },
  { id: 'cal_ka_2026', name: 'Karnataka — Hospital holidays 2026', year: 2026, holidays: 13 },
  { id: 'cal_clinic_2026', name: 'Clinics — Restricted holidays 2026', year: 2026, holidays: 8 },
];

export const seedFacilitySetup = (): (FacilitySetup & { id: string })[] => [
  { id: 'fac_main', facility_id: 'fac_main', calendar_ref: 'cal_ka_2026', default_shift_template: 'Clinical 3-shift (M/E/N)', working_hours: '24×7', version: 1 },
  { id: 'fac_north', facility_id: 'fac_north', calendar_ref: 'cal_ka_2026', default_shift_template: 'Clinical 3-shift (M/E/N)', working_hours: '24×7', version: 1 },
  { id: 'fac_clinic', facility_id: 'fac_clinic', calendar_ref: null, default_shift_template: 'OPD day (09:00–17:00)', working_hours: 'Mon–Sat 08:00–20:00', version: 1 },
];

/* ------------------------------------------------------------------ */
/* Policies                                                            */
/* ------------------------------------------------------------------ */
function pol(id: string, key: string, area: Policy['area'], scope: Policy['scope'], scope_ref: string | null, scope_label: string, effective_from: string, value: Policy['value'], version = 1, notes?: string): Policy {
  return { id, key, area, scope, scope_ref, scope_label, effective_from, value, version, status: 'active', notes: notes ?? null, created_at: `${effective_from}T04:30:00Z`, created_by_name: 'Ananya Rao', updated_at: `${effective_from}T04:30:00Z` };
}

export const seedPolicies = (): Policy[] => [
  pol('pol_att_grp', 'attendance.rules', 'attendance', 'group', null, 'Group default', '2026-04-01', { grace_minutes: 10, late_marks_per_deduction: 3, half_day_after_minutes: 120, min_hours_full_day: '8', geofence_required: true, allow_mobile_punch: true, auto_checkout: true }),
  pol('pol_att_icu', 'attendance.rules', 'attendance', 'department', 'dep_icu', 'Department · Intensive Care Unit', '2026-04-01', { grace_minutes: 5, allow_mobile_punch: false }, 1, 'ICU staff punch at unit kiosk only.'),
  pol('pol_att_wfc', 'attendance.rules', 'attendance', 'facility', 'fac_clinic', 'Facility · Whitefield Clinic', '2026-06-01', { grace_minutes: 15, min_hours_full_day: '7.5' }),
  pol('pol_ot_grp', 'overtime.rules', 'overtime', 'group', null, 'Group default', '2026-04-01', { eligible: true, daily_threshold_hours: '9', weekly_threshold_hours: '48', multiplier: '1.5', holiday_multiplier: '2', monthly_cap_hours: 50, preapproval_required: true }),
  pol('pol_ot_m1', 'overtime.rules', 'overtime', 'grade', 'grd_m1', 'Grade · M1 Medical Senior', '2026-04-01', { eligible: false }, 1, 'Senior doctors are on-call allowance, not OT.'),
  pol('pol_ot_nwc', 'overtime.rules', 'overtime', 'facility', 'fac_north', 'Facility · Northside Women & Child Centre', '2026-04-01', { monthly_cap_hours: 60 }),
  pol('pol_el_grp_v1', 'leave.earned', 'leave', 'group', null, 'Group default', '2026-04-01', { accrual_per_month: '1.25', accrual_starts_after_months: 0, carry_forward_max: 30, encashable: true, min_days_per_request: '0.5' }),
  pol('pol_el_grp_v2', 'leave.earned', 'leave', 'group', null, 'Group default', '2027-01-01', { accrual_per_month: '1.5', accrual_starts_after_months: 0, carry_forward_max: 30, encashable: true, min_days_per_request: '0.5' }, 2, 'Board-approved accrual increase effective Q4 FY26-27.'),
  pol('pol_sl_grp', 'leave.sick', 'leave', 'group', null, 'Group default', '2026-04-01', { annual_quota: 12, certificate_after_days: 2, carry_forward: false }),
  pol('pol_prob_grp', 'probation.rules', 'probation_notice', 'group', null, 'Group default', '2026-04-01', { probation_months: 6, max_extension_months: 3, review_days_before_end: 15, notice_days_during_probation: 15 }),
  pol('pol_notice_grp', 'notice.rules', 'probation_notice', 'group', null, 'Group default', '2026-04-01', { notice_days: 30, buyout_allowed: true, leave_adjustable: false }),
  pol('pol_notice_m1', 'notice.rules', 'probation_notice', 'grade', 'grd_m1', 'Grade · M1 Medical Senior', '2026-04-01', { notice_days: 90, buyout_allowed: false }),
  pol('pol_notice_n1', 'notice.rules', 'probation_notice', 'grade', 'grd_n1', 'Grade · N1 Nursing Senior', '2026-04-01', { notice_days: 60 }),
  pol('pol_pay_grp', 'payroll.cutoffs', 'payroll', 'group', null, 'Group default', '2026-04-01', { attendance_cutoff_day: 25, inputs_cutoff_day: 26, pay_day: 1, arrears_window_months: 3, payslip_release: 'on_lock' }),
];

/** Payroll is locked through this date — policy changes cannot take effect earlier. */
export const LOCKED_THROUGH = '2026-10-31';

/* ------------------------------------------------------------------ */
/* Workflows                                                           */
/* ------------------------------------------------------------------ */
const st = (id: string, name: string, approvers: WorkflowStep['approvers'], next: string, extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id,
  name,
  approvers,
  mode: 'any',
  condition: null,
  escalation: null,
  next,
  action: 'none',
  ...extra,
});

const AMOUNT = [{ field: 'amount', label: 'Claim amount (₹)' }];
const DAYS = [{ field: 'days', label: 'Number of days' }];

interface WfSeed {
  id: string;
  key: string;
  name: string;
  applies_to: string;
  description: string;
  condition_fields: { field: string; label: string }[];
  steps: WorkflowStep[];
  published: boolean;
  in_flight: number;
}

const WF: WfSeed[] = [
  {
    id: 'wf_leave', key: 'leave.approval', name: 'Leave approval', applies_to: 'leave_request', description: 'Manager approves; long leave also goes to HR.', condition_fields: DAYS, published: true, in_flight: 4,
    steps: [
      st('s1', 'Reporting manager', [{ type: 'manager' }], 's2', { escalation: { after_hours: 24, to_role: 'department_head' } }),
      st('s2', 'HR review (long leave)', [{ type: 'role', role: 'hr_manager' }, { type: 'role', role: 'hr_executive' }], 'END', { condition: { field: 'days', op: 'gt', value: '5' } }),
    ],
  },
  {
    id: 'wf_reg', key: 'attendance.regularisation', name: 'Attendance regularisation', applies_to: 'regularization', description: 'Single-step manager approval.', condition_fields: [], published: true, in_flight: 7,
    steps: [st('s1', 'Reporting manager', [{ type: 'manager' }], 'END', { escalation: { after_hours: 48, to_role: 'hr_executive' } })],
  },
  {
    id: 'wf_reimb', key: 'reimbursement.approval', name: 'Reimbursement approval', applies_to: 'reimbursement', description: 'Manager → Finance → payout; HR Manager for claims above ₹10,000.', condition_fields: AMOUNT, published: true, in_flight: 3,
    steps: [
      st('s1', 'Reporting manager', [{ type: 'manager' }], 's2', { escalation: { after_hours: 48, to_role: 'hr_manager' } }),
      st('s2', 'HR Manager (high value)', [{ type: 'role', role: 'hr_manager' }], 's3', { condition: { field: 'amount', op: 'gt', value: '10000' } }),
      st('s3', 'Finance verification & payout', [{ type: 'role', role: 'finance' }], 'END', { action: 'payout', escalation: { after_hours: 72, to_role: 'payroll_officer' } }),
    ],
  },
  {
    id: 'wf_req', key: 'recruitment.requisition', name: 'Recruitment requisition', applies_to: 'requisition', description: 'Department head raises; HR and Medical Director approve in parallel.', condition_fields: [{ field: 'positions', label: 'Positions' }], published: true, in_flight: 1,
    steps: [
      st('s1', 'Department head', [{ type: 'department_head' }], 's2'),
      st('s2', 'HR + Medical Director (parallel)', [{ type: 'role', role: 'hr_manager' }, { type: 'role', role: 'medical_director' }], 'END', { mode: 'all' }),
    ],
  },
  {
    id: 'wf_swap', key: 'roster.shift_swap', name: 'Shift swap', applies_to: 'shift_swap', description: 'Department head approves after colleague accepts.', condition_fields: [], published: true, in_flight: 2,
    steps: [st('s1', 'Department head / charge nurse', [{ type: 'department_head' }], 'END', { escalation: { after_hours: 12, to_role: 'nursing_superintendent' } })],
  },
  {
    id: 'wf_exit', key: 'separation.approval', name: 'Exit / separation', applies_to: 'separation', description: 'Manager confirms LWD, HR approves, IT notified for access revocation.', condition_fields: [], published: true, in_flight: 1,
    steps: [
      st('s1', 'Reporting manager', [{ type: 'manager' }], 's2'),
      st('s2', 'HR Manager', [{ type: 'role', role: 'hr_manager' }], 's3'),
      st('s3', 'IT access revocation', [{ type: 'role', role: 'it_admin' }], 'END', { action: 'notify_hr' }),
    ],
  },
  {
    id: 'wf_travel', key: 'travel.approval', name: 'Travel request', applies_to: 'travel', description: 'Draft — finance step for estimates over ₹25,000.', condition_fields: [{ field: 'estimated_cost', label: 'Estimated cost (₹)' }], published: false, in_flight: 0,
    steps: [
      st('s1', 'Reporting manager', [{ type: 'manager' }], 's2'),
      st('s2', 'Finance (high cost)', [{ type: 'role', role: 'finance' }], 'END', { condition: { field: 'estimated_cost', op: 'gt', value: '25000' } }),
    ],
  },
];

export function seedWorkflows(): WorkflowDefinition[] {
  return WF.map((w) => ({
    id: w.id,
    key: w.key,
    name: w.name,
    applies_to: w.applies_to,
    description: w.description,
    condition_fields: w.condition_fields,
    steps: w.steps,
    published_version: w.published ? (w.id === 'wf_reimb' ? 2 : 1) : null,
    published_at: w.published ? '2026-06-15T06:00:00Z' : null,
    has_unpublished_changes: !w.published,
    active: true,
    in_flight: w.in_flight,
    version: 1,
    updated_at: '2026-06-15T06:00:00Z',
  }));
}

export function seedWorkflowVersions(): WorkflowVersion[] {
  const out: WorkflowVersion[] = [];
  WF.filter((w) => w.published).forEach((w) => {
    if (w.id === 'wf_reimb') {
      out.push({ id: 'wfv_reimb_1', workflow_id: w.id, version: 1, steps: [w.steps[0]!, { ...w.steps[2]! }].map((s, i, arr) => ({ ...s, next: i === arr.length - 1 ? 'END' : arr[i + 1]!.id })), notes: 'Initial two-step route.', published_at: '2026-04-10T06:00:00Z', published_by_name: 'Ananya Rao' });
      out.push({ id: 'wfv_reimb_2', workflow_id: w.id, version: 2, steps: w.steps, notes: 'Added HR Manager step for claims above ₹10,000.', published_at: '2026-06-15T06:00:00Z', published_by_name: 'Ananya Rao' });
    } else {
      out.push({ id: `wfv_${w.id}_1`, workflow_id: w.id, version: 1, steps: w.steps, notes: 'Initial version.', published_at: '2026-06-15T06:00:00Z', published_by_name: 'Sanjay Gupta' });
    }
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */
function tpl(t: Omit<Template, 'merge_fields' | 'version' | 'updated_at'>): Template {
  return { ...t, merge_fields: extractMergeFields(t.subject, t.body), version: 1, updated_at: '2026-09-01T06:00:00Z' };
}

export const seedTemplates = (): Template[] => [
  tpl({ id: 'tpl_payslip_email_en', kind: 'notification', name: 'Payslip ready — email', event: 'payslip.ready', channel: 'email', locale: 'en-IN', subject: 'Your payslip for {{payslip.month}} is ready', body: 'Dear {{employee.first_name}},\n\nYour payslip for {{payslip.month}} is now available. Net pay credited: {{payslip.net_pay}}.\n\nView it here: {{payslip.link}}\n\nRegards,\nPayroll Team, {{org.name}}', status: 'active' }),
  tpl({ id: 'tpl_payslip_email_kn', kind: 'notification', name: 'Payslip ready — email (Kannada)', event: 'payslip.ready', channel: 'email', locale: 'kn-IN', subject: '{{payslip.month}} ವೇತನ ಚೀಟಿ ಲಭ್ಯವಿದೆ', body: 'ಆತ್ಮೀಯ {{employee.first_name}},\n\n{{payslip.month}} ತಿಂಗಳ ನಿಮ್ಮ ವೇತನ ಚೀಟಿ ಲಭ್ಯವಿದೆ: {{payslip.link}}\n\n{{org.name}}', status: 'draft' }),
  tpl({ id: 'tpl_payslip_sms', kind: 'notification', name: 'Payslip ready — SMS', event: 'payslip.ready', channel: 'sms', locale: 'en-IN', subject: null, body: '{{org.name}}: Payslip for {{payslip.month}} is ready. Net pay {{payslip.net_pay}}. View in the HRMS app.', status: 'active' }),
  tpl({ id: 'tpl_leave_dec_push', kind: 'notification', name: 'Leave decided — push', event: 'leave.decided', channel: 'push', locale: 'en-IN', subject: 'Leave {{approval.status}}', body: 'Your {{leave.type}} from {{leave.from}} to {{leave.to}} was {{approval.status}} by {{approval.approver}}.', status: 'active' }),
  tpl({ id: 'tpl_leave_sub_inapp', kind: 'notification', name: 'Leave submitted — in-app (to approver)', event: 'leave.submitted', channel: 'in_app', locale: 'en-IN', subject: 'Leave request awaiting approval', body: '{{employee.name}} — {{leave.type}}, {{leave.days}} day(s) from {{leave.from}}. {{approval.link}}', status: 'active' }),
  tpl({ id: 'tpl_roster_pub', kind: 'notification', name: 'Roster published — push', event: 'roster.published', channel: 'push', locale: 'en-IN', subject: 'Roster published', body: 'Your roster for {{employee.department}} is live. Next shift: {{shift.name}} on {{shift.date}}.', status: 'active' }),
  tpl({ id: 'tpl_cred_exp', kind: 'notification', name: 'Credential expiring — email', event: 'credential.expiring', channel: 'email', locale: 'en-IN', subject: 'Action needed: {{credential.name}} expires on {{credential.expiry_date}}', body: 'Dear {{employee.name}},\n\nYour {{credential.name}} expires on {{credential.expiry_date}}. Clinical rostering is blocked after expiry. Please upload the renewed document.\n\nHR, {{org.name}}', status: 'active' }),
  tpl({ id: 'tpl_escalated_wa', kind: 'notification', name: 'Approval escalated — WhatsApp', event: 'approval.escalated', channel: 'whatsapp', locale: 'en-IN', subject: null, body: 'Reminder: a request from {{employee.name}} has been waiting more than SLA and was escalated to you. Open: {{approval.link}} — {{approval.sla_hours}}h overdue', status: 'draft' }),
  tpl({ id: 'tpl_reset', kind: 'notification', name: 'Password reset — email', event: 'user.password_reset', channel: 'email', locale: 'en-IN', subject: 'Reset your HRMS password', body: 'Hello {{employee.first_name}},\n\nUse the secure link sent with this email to set a new password. The link expires in 30 minutes. If you did not request this, contact {{org.hr_email}}.', status: 'active' }),
  tpl({ id: 'tpl_offer', kind: 'document', name: 'Offer letter — clinical', doc_type: 'offer', locale: 'en-IN', subject: 'Offer of employment — {{offer.position}}', body: '{{today}}\n\nDear {{candidate.name}},\n\nWe are pleased to offer you the position of {{offer.position}} at {{org.name}}, with an annual CTC of {{offer.ctc}}.\n\nYour expected date of joining is {{offer.joining_date}}. This offer is valid until {{offer.expiry_date}} and is subject to verification of your professional registration and credentials.\n\nYours sincerely,\nHuman Resources\n{{org.name}}', status: 'active' }),
  tpl({ id: 'tpl_appt', kind: 'document', name: 'Appointment letter', doc_type: 'appointment', locale: 'en-IN', subject: 'Letter of appointment', body: '{{today}}\n\n{{employee.name}} ({{employee.code}})\n\nYou are appointed as {{employee.designation}} in {{employee.department}}, {{employee.facility}}, with effect from {{employee.date_of_joining}}. You will report to {{manager.name}}.\n\nHuman Resources, {{org.name}}', status: 'active' }),
  tpl({ id: 'tpl_exp', kind: 'document', name: 'Experience certificate', doc_type: 'experience', locale: 'en-IN', subject: 'To whom it may concern', body: 'This is to certify that {{employee.name}} ({{employee.code}}) worked with {{org.name}} as {{employee.designation}} from {{employee.date_of_joining}} to {{separation.last_working_day}}.\n\nWe wish them success.\n\nHuman Resources', status: 'active' }),
  tpl({ id: 'tpl_relieving', kind: 'document', name: 'Relieving letter', doc_type: 'relieving', locale: 'en-IN', subject: 'Relieving letter', body: 'Dear {{employee.name}},\n\nFurther to your resignation, you are relieved from your duties as {{employee.designation}} at the close of business on {{separation.last_working_day}}.\n\n{{org.name}}', status: 'draft' }),
];

/* ------------------------------------------------------------------ */
/* Custom roles + user meta                                            */
/* ------------------------------------------------------------------ */
export interface CustomRoleDoc {
  id: string;
  name: string;
  description: string;
  permissions: string[];
  data_scope: 'all' | 'facility' | 'department' | 'self';
  facility_scope: string[];
  active: boolean;
  cloned_from: string | null;
  version: number;
  updated_at: string;
}

export const seedCustomRoles = (): CustomRoleDoc[] => [
  {
    id: 'role_sysadmin', name: 'System Admin (IT)', description: 'Users, SSO, integrations and templates — no HR policy.', data_scope: 'all', facility_scope: [], active: true, cloned_from: null, version: 1, updated_at: T0,
    permissions: ['dashboard.view', 'admin.users.manage', 'admin.roles.manage', 'admin.settings.manage', 'admin.integrations.manage', 'admin.templates.manage', 'audit.view', 'audit.export', 'devices.view', 'devices.manage'],
  },
  {
    id: 'role_facadmin_nwc', name: 'Facility Admin — Northside', description: 'Own-facility setup and overrides for Northside Women & Child Centre.', data_scope: 'facility', facility_scope: ['fac_north'], active: true, cloned_from: null, version: 1, updated_at: T0,
    permissions: ['dashboard.view', 'admin.facilities.manage', 'admin.master.manage', 'admin.policies.manage', 'employee.view', 'org.view', 'audit.view', 'holiday.manage'],
  },
  {
    id: 'role_hre_nopay', name: 'HR Executive — no payroll (CGH)', description: 'Cloned from HR Executive; payroll access removed; scoped to City General Hospital.', data_scope: 'facility', facility_scope: ['fac_main'], active: true, cloned_from: 'hr_executive', version: 1, updated_at: T0,
    permissions: ['dashboard.view', 'employee.view', 'employee.create', 'employee.edit', 'org.view', 'attendance.view', 'leave.view', 'leave.manage', 'documents.view', 'documents.manage', 'onboarding.manage', 'recruitment.view'],
  },
  {
    id: 'role_auditor', name: 'Compliance Auditor (read-only)', description: 'Read-only audit log and compliance views for NABH audits.', data_scope: 'all', facility_scope: [], active: false, cloned_from: null, version: 2, updated_at: '2026-08-01T06:00:00Z',
    permissions: ['dashboard.view', 'audit.view', 'audit.export', 'compliance.view', 'reports.view'],
  },
];

export interface UserMetaDoc {
  id: string; // = user id
  custom_role_ids: string[];
  data_scope: 'all' | 'facility' | 'department' | 'self' | null;
  facility_scope: string[];
  password_reset_sent_at: string | null;
  created_at: string | null;
  last_login_at: string | null;
  version: number;
}

export const seedUserMeta = (): UserMetaDoc[] => [
  { id: 'usr_admin', custom_role_ids: [], data_scope: 'all', facility_scope: [], password_reset_sent_at: null, created_at: '2025-01-05T05:00:00Z', last_login_at: '2026-11-30T03:12:00Z', version: 1 },
  { id: 'usr_hr', custom_role_ids: [], data_scope: 'all', facility_scope: [], password_reset_sent_at: null, created_at: '2025-01-05T05:00:00Z', last_login_at: '2026-11-30T04:40:00Z', version: 1 },
  { id: 'usr_hre', custom_role_ids: ['role_hre_nopay'], data_scope: 'facility', facility_scope: ['fac_main'], password_reset_sent_at: null, created_at: '2025-02-10T05:00:00Z', last_login_at: '2026-11-29T09:05:00Z', version: 1 },
  { id: 'usr_pay', custom_role_ids: [], data_scope: 'all', facility_scope: [], password_reset_sent_at: null, created_at: '2025-01-05T05:00:00Z', last_login_at: '2026-11-28T11:30:00Z', version: 1 },
  { id: 'usr_head', custom_role_ids: [], data_scope: 'department', facility_scope: ['fac_main'], password_reset_sent_at: null, created_at: '2025-03-01T05:00:00Z', last_login_at: '2026-11-30T01:55:00Z', version: 1 },
  { id: 'usr_doc', custom_role_ids: [], data_scope: 'self', facility_scope: [], password_reset_sent_at: null, created_at: '2025-03-01T05:00:00Z', last_login_at: '2026-11-27T16:20:00Z', version: 1 },
  { id: 'usr_nurse', custom_role_ids: [], data_scope: 'self', facility_scope: [], password_reset_sent_at: '2026-10-02T08:00:00Z', created_at: '2025-03-01T05:00:00Z', last_login_at: '2026-11-30T02:10:00Z', version: 1 },
  { id: 'usr_tech', custom_role_ids: [], data_scope: 'self', facility_scope: [], password_reset_sent_at: null, created_at: '2025-04-01T05:00:00Z', last_login_at: null, version: 1 },
  { id: 'usr_emp', custom_role_ids: [], data_scope: 'self', facility_scope: [], password_reset_sent_at: null, created_at: '2025-04-01T05:00:00Z', last_login_at: '2026-11-15T07:45:00Z', version: 1 },
];

/* ------------------------------------------------------------------ */
/* Settings / SSO / integrations / retention                           */
/* ------------------------------------------------------------------ */
export const seedSettings = (): (SystemSettings & { id: string })[] => [
  {
    id: 'settings',
    version: 1,
    updated_at: T0,
    branding: { org_name: 'City General Hospital Group', short_name: 'CGH Group', primary_color: '#2563eb', logo_data_url: null, tagline: 'Care, every hour.' },
    localisation: { language: 'en-IN', date_format: 'DD MMM YYYY', time_format: '12h', currency: 'INR', timezone: 'Asia/Kolkata', week_start: 'monday' },
    fiscal_year: { start_month: 4, current_label: 'FY 2026-27' },
    employee_code: { pattern: '{FACILITY}-{SEQ}', padding: 4, next_seq: 31 },
    security: {
      session_timeout_min: 30,
      concurrent_sessions: 2,
      password: { min_length: 10, require_upper: true, require_number: true, require_symbol: true, expiry_days: 90, history: 5, lockout_attempts: 5, lockout_minutes: 30 },
      mfa: { policy: 'required_admins', methods: ['sms', 'authenticator'] },
      jwt: { access_ttl_min: 15, refresh_ttl_days: 7 },
    },
  },
];

export const seedSso = (): (SsoConfig & { id: string })[] => [
  {
    id: 'sso',
    version: 1,
    updated_at: T0,
    enabled: false,
    protocol: 'saml',
    idp_name: 'Azure AD (Entra ID)',
    saml: { entity_id: 'https://hrms.cityhospital.example/saml/metadata', sso_url: 'https://login.microsoftonline.com/0000-tenant/saml2', slo_url: '', certificate_set: true, name_id_format: 'emailAddress' },
    oauth: { issuer: '', client_id: '', authorize_url: '', token_url: '', scopes: 'openid profile email', client_secret_set: false },
    attribute_mapping: { email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress', employee_code: 'employeeId' },
    fallback_password_login: true,
    last_test: null,
  },
];

export const seedIntegrations = (): Integration[] => [
  { id: 'int_sms', type: 'sms', name: 'SMS gateway', provider: 'MSG91', enabled: true, status: 'degraded', config: { sender_id: 'CGHHRM', route: 'transactional', dlt_entity_id: '1201160000000000000' }, secret_set: true, last_checked_at: '2026-12-01T03:20:00Z', last_error: '3 of last 20 sends timed out (HTTP 504). Retrying with back-off.', queued: 14, version: 1 },
  { id: 'int_email', type: 'email', name: 'Transactional email', provider: 'Amazon SES', enabled: true, status: 'healthy', config: { from_address: 'no-reply@cityhospital.example', region: 'ap-south-1', reply_to: 'hr@cityhospital.example' }, secret_set: true, last_checked_at: '2026-12-01T03:20:00Z', last_error: null, queued: 0, version: 1 },
  { id: 'int_wa', type: 'whatsapp', name: 'WhatsApp Business', provider: 'Gupshup', enabled: false, status: 'disabled', config: { business_number: '+91 80 4000 1234', template_namespace: '' }, secret_set: false, last_checked_at: null, last_error: null, queued: 0, version: 1 },
  { id: 'int_push', type: 'push', name: 'Mobile push', provider: 'Firebase Cloud Messaging', enabled: true, status: 'healthy', config: { project_id: 'cgh-hrms-prod' }, secret_set: true, last_checked_at: '2026-12-01T03:20:00Z', last_error: null, queued: 0, version: 1 },
  { id: 'int_bank', type: 'bank', name: 'Salary bank file (H2H)', provider: 'HDFC ENet', enabled: true, status: 'healthy', config: { corporate_id: 'CGH001', file_format: 'HDFC-ENET', sftp_host: 'sftp.hdfcbank.example' }, secret_set: true, last_checked_at: '2026-11-30T18:00:00Z', last_error: null, queued: 0, version: 1 },
  { id: 'int_acct', type: 'accounting', name: 'Accounting journal export', provider: 'Tally Prime', enabled: true, status: 'failing', config: { company: 'CGH Group FY26-27', voucher_type: 'Journal', endpoint: 'https://tally-gw.cityhospital.example' }, secret_set: true, last_checked_at: '2026-12-01T02:00:00Z', last_error: 'Connection refused by Tally gateway (ECONNREFUSED).', queued: 2, version: 1 },
  { id: 'int_dev', type: 'device_connector', name: 'Attendance kiosk connector', provider: 'HRMS Kiosk Agent (PIN / QR / card)', enabled: true, status: 'healthy', config: { agent_version: '2.4.1', heartbeat_seconds: '60' }, secret_set: true, last_checked_at: '2026-12-01T03:25:00Z', last_error: null, queued: 0, version: 1 },
];

export const seedRetention = (): RetentionRule[] => [
  { id: 'ret_emp', record_type: 'employee_master', label: 'Employee master & service record', retention_years: 10, trigger: 'after_exit', action: 'archive', legal_basis: 'Shops & Establishments Act / internal policy', active: true, min_years: 8, version: 1 },
  { id: 'ret_pay', record_type: 'payroll', label: 'Payroll registers & payslips', retention_years: 8, trigger: 'after_creation', action: 'archive', legal_basis: 'Income Tax Act / Payment of Wages Act', active: true, min_years: 8, version: 1 },
  { id: 'ret_att', record_type: 'attendance', label: 'Attendance punches & timesheets', retention_years: 3, trigger: 'after_creation', action: 'archive', legal_basis: 'Factories / labour inspections', active: true, min_years: 3, version: 1 },
  { id: 'ret_cand', record_type: 'candidate', label: 'Unsuccessful candidate data', retention_years: 1, trigger: 'after_closure', action: 'anonymise', legal_basis: 'DPDP Act 2023 — consent', active: true, min_years: 0, version: 1 },
  { id: 'ret_audit', record_type: 'audit_log', label: 'Audit log', retention_years: 8, trigger: 'after_creation', action: 'archive', legal_basis: 'NABH / statutory audit', active: true, min_years: 7, version: 1 },
  { id: 'ret_cases', record_type: 'complaint', label: 'Complaint & grievance cases', retention_years: 5, trigger: 'after_closure', action: 'archive', legal_basis: 'POSH Act', active: true, min_years: 3, version: 1 },
  { id: 'ret_docs', record_type: 'employee_document', label: 'Employee documents & credentials', retention_years: 10, trigger: 'after_exit', action: 'archive', legal_basis: 'Clinical credentialing (NABH)', active: true, min_years: 8, version: 1 },
];

/* ------------------------------------------------------------------ */
/* Custom fields                                                       */
/* ------------------------------------------------------------------ */
const cf = (f: Omit<CustomField, 'version' | 'updated_at'>): CustomField => ({ ...f, version: 1, updated_at: T0 });

export const CUSTOM_FIELD_ENTITIES = [
  { value: 'employee', label: 'Employee profile' },
  { value: 'leave_request', label: 'Leave request' },
  { value: 'reimbursement', label: 'Reimbursement claim' },
  { value: 'travel_request', label: 'Travel request' },
  { value: 'candidate', label: 'Candidate application' },
  { value: 'assistance_request', label: 'IT / HR assistance request' },
];

export const seedCustomFields = (): CustomField[] => [
  cf({ id: 'cf_emp_locker', entity_type: 'employee', field_key: 'locker_number', label: 'Locker number', data_type: 'text', required: false, options: [], validation: { max_length: 10, regex: '^[A-Z]-[0-9]{1,4}$' }, help_text: 'Format: block letter, dash, number (e.g. B-112).', section: 'Facilities', visible_roles: ['hr_manager', 'hr_executive', 'department_head'], editable_roles: ['hr_manager', 'hr_executive'], sort_order: 10, active: true }),
  cf({ id: 'cf_emp_scrub', entity_type: 'employee', field_key: 'scrub_size', label: 'Scrub / uniform size', data_type: 'select', required: false, options: [{ value: 'S', label: 'Small' }, { value: 'M', label: 'Medium' }, { value: 'L', label: 'Large' }, { value: 'XL', label: 'Extra large' }], validation: {}, help_text: null, section: 'Facilities', visible_roles: ['hr_manager', 'hr_executive', 'employee', 'nurse', 'doctor', 'technician'], editable_roles: ['hr_manager', 'hr_executive', 'employee', 'nurse', 'doctor', 'technician'], sort_order: 20, active: true }),
  cf({ id: 'cf_emp_vacc', entity_type: 'employee', field_key: 'hep_b_vaccinated', label: 'Hepatitis B vaccinated', data_type: 'boolean', required: true, options: [], validation: {}, help_text: 'Required for all clinical staff (infection control).', section: 'Occupational health', visible_roles: ['hr_manager', 'hr_executive'], editable_roles: ['hr_manager'], sort_order: 30, active: true }),
  cf({ id: 'cf_emp_langs', entity_type: 'employee', field_key: 'languages_spoken', label: 'Languages spoken', data_type: 'multiselect', required: false, options: [{ value: 'en', label: 'English' }, { value: 'kn', label: 'Kannada' }, { value: 'hi', label: 'Hindi' }, { value: 'ta', label: 'Tamil' }, { value: 'ml', label: 'Malayalam' }], validation: {}, help_text: 'Used for patient-language matching on rosters.', section: 'Skills', visible_roles: [], editable_roles: ['hr_manager', 'hr_executive'], sort_order: 40, active: true }),
  cf({ id: 'cf_leave_cover', entity_type: 'leave_request', field_key: 'covering_colleague', label: 'Covering colleague (name)', data_type: 'text', required: false, options: [], validation: { max_length: 80 }, help_text: 'Who will cover your duties?', section: null, visible_roles: [], editable_roles: [], sort_order: 10, active: true }),
  cf({ id: 'cf_reimb_patient', entity_type: 'reimbursement', field_key: 'cme_hours', label: 'CME credit hours', data_type: 'number', required: false, options: [], validation: { min: 0, max: 50 }, help_text: 'Only for CME / conference claims.', section: null, visible_roles: [], editable_roles: [], sort_order: 10, active: true }),
  cf({ id: 'cf_cand_reg', entity_type: 'candidate', field_key: 'council_registration_no', label: 'Council registration number', data_type: 'text', required: true, options: [], validation: { max_length: 30 }, help_text: null, section: null, visible_roles: ['hr_manager', 'hr_executive'], editable_roles: [], sort_order: 10, active: false }),
];

/* ------------------------------------------------------------------ */
/* Directors contact book                                              */
/* ------------------------------------------------------------------ */
const FV_DEFAULT: DirectorContact['field_visibility'] = { official_email: 'all', official_phone: 'all', mobile: 'admin', office_location: 'all', assistant: 'leadership', notes: 'admin' };

export const seedDirectors = (): DirectorContact[] => [
  { id: 'dir_01', name: 'Dr. Ramesh Chandra', designation: 'Chairman & Managing Director', company: 'City General Hospital Group', department: 'Board', official_email: 'cmd@cityhospital.example', official_phone: '+91 80 4000 1001', mobile: '+91 98450 10001', office_location: 'CGH Admin Block, 5th floor', assistant: 'Shobha K (+91 80 4000 1002)', notes: 'Prefers email; board meetings first Monday of the month.', visibility: 'all', field_visibility: { ...FV_DEFAULT }, active: true, sort_order: 10, version: 1, updated_at: T0 },
  { id: 'dir_02', name: 'Dr. Vikram Menon', designation: 'Chief Medical Officer & Director — Clinical', company: 'City General Hospital Group', department: 'Medical Administration', official_email: 'cmo@cityhospital.example', official_phone: '+91 80 4000 1010', mobile: '+91 98450 10010', office_location: 'CGH Block B, 2nd floor', assistant: 'Nisha R (+91 80 4000 1011)', notes: null, visibility: 'all', field_visibility: { ...FV_DEFAULT }, active: true, sort_order: 20, version: 1, updated_at: T0 },
  { id: 'dir_03', name: 'Ms. Lalitha Narayan', designation: 'Director — Finance', company: 'City General Hospital Group', department: 'Finance', official_email: 'finance.director@cityhospital.example', official_phone: '+91 80 4000 1020', mobile: '+91 98450 10020', office_location: 'CGH Admin Block, 4th floor', assistant: null, notes: 'Approves payroll above ₹1 Cr.', visibility: 'leadership', field_visibility: { ...FV_DEFAULT, official_phone: 'leadership' }, active: true, sort_order: 30, version: 1, updated_at: T0 },
  { id: 'dir_04', name: 'Dr. Kamala Prasad', designation: 'Director — Northside Women & Child Centre', company: 'Northside Women & Child Centre', department: 'Facility Administration', official_email: 'director.nwc@cityhospital.example', official_phone: '+91 80 4100 2000', mobile: '+91 98450 20000', office_location: 'NWC Main building, 3rd floor', assistant: 'Deepak S (+91 80 4100 2001)', notes: null, visibility: 'all', field_visibility: { ...FV_DEFAULT }, active: true, sort_order: 40, version: 1, updated_at: T0 },
  { id: 'dir_05', name: 'Mr. Arvind Sethi', designation: 'Independent Director', company: 'City General Hospital Group', department: 'Board', official_email: 'a.sethi@board.cityhospital.example', official_phone: null, mobile: '+91 99000 30000', office_location: null, assistant: null, notes: 'Contact via Company Secretary.', visibility: 'admin', field_visibility: { ...FV_DEFAULT, official_email: 'leadership' }, active: true, sort_order: 50, version: 1, updated_at: T0 },
  { id: 'dir_06', name: 'Dr. S. Bhaskar', designation: 'Director — Quality & Accreditation (former)', company: 'City General Hospital Group', department: 'Quality', official_email: 'quality@cityhospital.example', official_phone: '+91 80 4000 1030', mobile: null, office_location: 'CGH Block A, 1st floor', assistant: null, notes: 'Retired Sep 2026.', visibility: 'all', field_visibility: { ...FV_DEFAULT }, active: false, sort_order: 60, version: 2, updated_at: '2026-09-30T06:00:00Z' },
];
