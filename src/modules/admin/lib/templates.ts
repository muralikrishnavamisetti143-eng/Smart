/** Merge-field catalogue + rendering helpers shared by the template editor and the mock. */
import type { MergeField, TemplateEvent } from '../types';

export const MERGE_FIELDS: MergeField[] = [
  { key: 'employee.name', label: 'Employee full name', sample: 'Priya Nair', group: 'Employee' },
  { key: 'employee.first_name', label: 'First name', sample: 'Priya', group: 'Employee' },
  { key: 'employee.code', label: 'Employee code', sample: 'CGH-0008', group: 'Employee' },
  { key: 'employee.designation', label: 'Designation', sample: 'Staff Nurse', group: 'Employee' },
  { key: 'employee.department', label: 'Department', sample: 'Intensive Care Unit', group: 'Employee' },
  { key: 'employee.facility', label: 'Facility', sample: 'City General Hospital', group: 'Employee' },
  { key: 'employee.date_of_joining', label: 'Date of joining', sample: '17 Aug 2020', group: 'Employee' },
  { key: 'manager.name', label: 'Manager name', sample: 'Meera Iyer', group: 'Employee' },
  { key: 'leave.type', label: 'Leave type', sample: 'Sick leave', group: 'Leave' },
  { key: 'leave.from', label: 'Leave from', sample: '04 Dec 2026', group: 'Leave' },
  { key: 'leave.to', label: 'Leave to', sample: '05 Dec 2026', group: 'Leave' },
  { key: 'leave.days', label: 'Leave days', sample: '2', group: 'Leave' },
  { key: 'approval.status', label: 'Decision', sample: 'approved', group: 'Approval' },
  { key: 'approval.approver', label: 'Approver name', sample: 'Meera Iyer', group: 'Approval' },
  { key: 'approval.comment', label: 'Approver comment', sample: 'Get well soon.', group: 'Approval' },
  { key: 'approval.link', label: 'Link to request', sample: 'https://hrms.cityhospital.example/approvals', group: 'Approval' },
  { key: 'payslip.month', label: 'Payslip month', sample: 'November 2026', group: 'Payroll' },
  { key: 'payslip.net_pay', label: 'Net pay', sample: '₹48,250.00', group: 'Payroll' },
  { key: 'payslip.link', label: 'Payslip link', sample: 'https://hrms.cityhospital.example/me/payslips', group: 'Payroll' },
  { key: 'shift.date', label: 'Shift date', sample: '07 Dec 2026', group: 'Roster' },
  { key: 'shift.name', label: 'Shift name', sample: 'Night (20:00–08:00)', group: 'Roster' },
  { key: 'credential.name', label: 'Credential', sample: 'Nursing Council Registration', group: 'Compliance' },
  { key: 'credential.expiry_date', label: 'Credential expiry date', sample: '31 Dec 2026', group: 'Compliance' },
  { key: 'offer.position', label: 'Offered position', sample: 'Staff Nurse — ICU', group: 'Recruitment' },
  { key: 'offer.ctc', label: 'Offered CTC', sample: '₹6,00,000 per annum', group: 'Recruitment' },
  { key: 'offer.joining_date', label: 'Joining date', sample: '02 Jan 2027', group: 'Recruitment' },
  { key: 'offer.expiry_date', label: 'Offer valid until', sample: '15 Dec 2026', group: 'Recruitment' },
  { key: 'candidate.name', label: 'Candidate name', sample: 'Anjali Menon', group: 'Recruitment' },
  { key: 'separation.last_working_day', label: 'Last working day', sample: '31 Jan 2027', group: 'Separation' },
  { key: 'org.name', label: 'Organisation name', sample: 'City General Hospital Group', group: 'Organisation' },
  { key: 'org.hr_email', label: 'HR email', sample: 'hr@cityhospital.example', group: 'Organisation' },
  { key: 'today', label: "Today's date", sample: '01 Dec 2026', group: 'Organisation' },
];

export const TEMPLATE_EVENTS: TemplateEvent[] = [
  { event: 'leave.submitted', label: 'Leave request submitted', module: 'Leave' },
  { event: 'leave.decided', label: 'Leave request decided', module: 'Leave' },
  { event: 'payslip.ready', label: 'Payslip ready', module: 'Payroll' },
  { event: 'roster.published', label: 'Roster published', module: 'Roster' },
  { event: 'shift.swap.decided', label: 'Shift swap decided', module: 'Roster' },
  { event: 'credential.expiring', label: 'Credential expiring', module: 'Compliance' },
  { event: 'approval.pending', label: 'Approval pending (generic)', module: 'Approvals' },
  { event: 'approval.escalated', label: 'Approval escalated', module: 'Approvals' },
  { event: 'birthday.today', label: 'Birthday greeting', module: 'Engagement' },
  { event: 'separation.approved', label: 'Separation approved', module: 'Separation' },
  { event: 'user.password_reset', label: 'Password reset link', module: 'Security' },
  { event: 'user.invited', label: 'New user invitation', module: 'Security' },
];

export const LOCALES = [
  { value: 'en-IN', label: 'English (India)' },
  { value: 'hi-IN', label: 'Hindi' },
  { value: 'kn-IN', label: 'Kannada' },
  { value: 'ta-IN', label: 'Tamil' },
  { value: 'ml-IN', label: 'Malayalam' },
];

const TOKEN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

export function extractMergeFields(...texts: (string | null | undefined)[]) {
  const set = new Set<string>();
  texts.forEach((t) => {
    if (!t) return;
    for (const m of t.matchAll(TOKEN)) set.add(m[1]!);
  });
  return Array.from(set);
}

export function unresolvedFields(...texts: (string | null | undefined)[]) {
  const known = new Set(MERGE_FIELDS.map((f) => f.key));
  return extractMergeFields(...texts).filter((k) => !known.has(k));
}

export function renderSample(text: string | null | undefined, overrides: Record<string, string> = {}) {
  if (!text) return '';
  const map = Object.fromEntries(MERGE_FIELDS.map((f) => [f.key, f.sample]));
  return text.replace(TOKEN, (_, k: string) => overrides[k] ?? map[k] ?? `[[missing: ${k}]]`);
}
