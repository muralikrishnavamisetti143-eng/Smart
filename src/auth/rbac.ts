/**
 * Role-based access control model (Overview §6).
 * - A permission is `<module>.<action>` (e.g. payroll.run, leave.approve).
 * - A role is a bundle of permissions. Users may hold several roles.
 * - Data scope narrows which records a role sees. The BACKEND enforces both on
 *   every call — the UI uses them only to show/hide menus, routes and buttons.
 */

export type RoleCode =
  | 'super_admin'
  | 'hr_manager'
  | 'hr_executive'
  | 'payroll_officer'
  | 'department_head'
  | 'doctor'
  | 'nurse'
  | 'technician'
  | 'employee'
  // Additional system roles shipped by the backend (app/core/permissions.py SYSTEM_ROLES)
  | 'system_admin'
  | 'finance_approver'
  | 'compliance_officer'
  | 'it_agent'
  | 'auditor';

export type DataScope = 'all' | 'facility' | 'department' | 'team' | 'self';

export const ROLE_LABELS: Record<RoleCode, string> = {
  super_admin: 'Company Admin',
  hr_manager: 'HR Manager',
  hr_executive: 'HR Executive',
  payroll_officer: 'Payroll / Finance Officer',
  department_head: 'Department Head',
  doctor: 'Doctor',
  nurse: 'Nurse',
  technician: 'Technician',
  employee: 'General Employee',
  system_admin: 'System Admin (IT)',
  finance_approver: 'Finance Approver',
  compliance_officer: 'Compliance Officer',
  it_agent: 'IT Help-desk Agent',
  auditor: 'Auditor (read-only)',
};

/** Self-service permissions every staff member gets. */
const SELF = [
  'dashboard.view',
  'self.profile.view',
  'self.profile.update',
  'self.attendance.punch',
  'self.attendance.view',
  'self.regularization.create',
  'self.roster.view',
  'self.swap.request',
  'self.openshift.volunteer',
  'self.leave.view',
  'self.leave.apply',
  'self.payslip.view',
  'self.documents.view',
  'self.documents.upload',
  'self.credentials.view',
  'self.performance.view',
  'self.training.view',
  'self.requests.view',
  'self.requests.create',
  'self.reimbursement.create',
  'self.travel.create',
  'self.separation.create',
  'self.policy.acknowledge',
  'directory.view',
  'announcements.view',
  'notifications.view',
] as const;

const MANAGER = [
  'approvals.view',
  'approvals.decide',
  'employee.view',
  'attendance.view',
  'attendance.live',
  'attendance.regularization.approve',
  'roster.view',
  'roster.edit',
  'roster.publish',
  'roster.swap.approve',
  'roster.openshift.manage',
  'roster.oncall.manage',
  'leave.view',
  'leave.approve',
  'leave.calendar.view',
  'recruitment.requisition.create',
  'recruitment.interview.feedback',
  'performance.view',
  'performance.goals.manage',
  'performance.review.manager',
  'compliance.view',
  'reports.view',
] as const;

const HR = [
  ...MANAGER,
  'employee.create',
  'employee.edit',
  'employee.lifecycle',
  'employee.changerequest.approve',
  'employee.import',
  'employee.export',
  'org.view',
  'org.edit',
  'attendance.edit',
  'attendance.geofence.manage',
  'attendance.lock',
  'devices.view',
  'devices.manage',
  'shift.manage',
  'roster.rules.manage',
  'leave.manage',
  'leave.policy.manage',
  'leave.adjust',
  'leave.compoff.approve',
  'leave.encashment.approve',
  'holiday.manage',
  'recruitment.view',
  'recruitment.manage',
  'recruitment.jobs.publish',
  'recruitment.offer.manage',
  'onboarding.manage',
  'onboarding.verify_credentials',
  'performance.manage',
  'performance.calibrate',
  'training.manage',
  'documents.view',
  'documents.manage',
  'documents.verify',
  'compliance.manage',
  'compliance.esign',
  'compliance.audit_pack',
  'compliance.items.manage',
  'attendance.correct',
  'separation.manage',
  'helpdesk.agent',
  'complaints.review',
  'reports.build',
  'reports.schedule',
  'audit.view',
  'payroll.view',
  'master.view',
] as const;

const PAYROLL = [
  'approvals.view',
  'approvals.decide',
  'employee.view',
  'attendance.view',
  'roster.view',
  'leave.view',
  'payroll.view',
  'payroll.run',
  'payroll.approve',
  'payroll.lock',
  'payroll.disburse',
  'payroll.structure.manage',
  'payroll.statutory.manage',
  'payroll.loans.manage',
  'payroll.bank.view',
  'payroll.bank.verify',
  'payroll.fnf',
  'reimbursement.review',
  'reimbursement.pay',
  'travel.settle',
  'allowance.manage',
  'allowance.configure',
  'compliance.view',
  'reports.view',
  'reports.build',
] as const;

/** Company-administration permissions (held by super_admin via '*'; grant to custom admin roles). */
export const ADMIN_PERMISSIONS = [
  'admin.facilities.manage',
  'admin.master.manage',
  'admin.policies.manage',
  'admin.workflows.manage',
  'admin.templates.manage',
  'admin.users.manage',
  'admin.roles.manage',
  'admin.settings.manage',
  'admin.integrations.manage',
  'admin.customfields.manage',
  'admin.directors.manage',
  'audit.view',
  'audit.export',
] as const;

const uniq = (arr: readonly string[]) => Array.from(new Set(arr));

export const ROLE_PERMISSIONS: Record<RoleCode, string[]> = {
  super_admin: ['*'],
  hr_manager: uniq([
    ...SELF,
    ...HR,
    'performance.calibrate',
    'recruitment.approve_requisition',
    'announcements.manage',
    'employee.activate',
    'admin.master.manage',
    'admin.policies.manage',
    'admin.workflows.manage',
    'admin.templates.manage',
    'admin.customfields.manage',
    'admin.directors.manage',
    'audit.export',
  ]),
  hr_executive: uniq([...SELF, ...HR.filter((p) => !['performance.calibrate', 'audit.view', 'recruitment.jobs.publish', 'compliance.esign'].includes(p)), 'announcements.manage', 'employee.activate']),
  payroll_officer: uniq([...SELF, ...PAYROLL]),
  department_head: uniq([...SELF, ...MANAGER]),
  // Clinical staff can sit on interview panels (they only see candidates assigned to them).
  doctor: uniq([...SELF, 'recruitment.interview.feedback']),
  nurse: uniq([...SELF, 'recruitment.interview.feedback']),
  technician: uniq([...SELF, 'recruitment.interview.feedback']),
  employee: uniq([...SELF]),
  system_admin: uniq([...ADMIN_PERMISSIONS.filter((p) => !['admin.master.manage', 'admin.policies.manage', 'admin.workflows.manage', 'admin.customfields.manage', 'admin.directors.manage'].includes(p)), 'devices.view', 'devices.manage', 'reports.view', 'dashboard.view', 'notifications.view']),
  finance_approver: uniq(['dashboard.view', 'payroll.view', 'payroll.approve', 'payroll.lock', 'reports.view', 'allowance.manage', 'approvals.view', 'approvals.decide', 'notifications.view']),
  compliance_officer: uniq(['dashboard.view', 'employee.view', 'compliance.view', 'compliance.manage', 'compliance.esign', 'compliance.audit_pack', 'documents.view', 'documents.manage', 'documents.verify', 'onboarding.verify_credentials', 'reports.view', 'audit.view', 'roster.view', 'notifications.view']),
  it_agent: uniq(['dashboard.view', 'self.requests.view', 'self.requests.create', 'helpdesk.agent', 'devices.view', 'notifications.view']),
  auditor: uniq(['dashboard.view', 'employee.view', 'compliance.view', 'reports.view', 'audit.view', 'roster.view', 'attendance.view', 'leave.view', 'payroll.view', 'notifications.view']),
};

export const ROLE_DEFAULT_SCOPE: Record<RoleCode, DataScope> = {
  super_admin: 'all',
  hr_manager: 'all',
  hr_executive: 'facility',
  payroll_officer: 'all',
  department_head: 'department',
  doctor: 'self',
  nurse: 'self',
  technician: 'self',
  employee: 'self',
  system_admin: 'all',
  finance_approver: 'all',
  compliance_officer: 'all',
  it_agent: 'all',
  auditor: 'all',
};

export function permissionsFor(roles: RoleCode[]): Set<string> {
  const set = new Set<string>();
  roles.forEach((r) => ROLE_PERMISSIONS[r]?.forEach((p) => set.add(p)));
  return set;
}

export function can(perms: Set<string>, required?: string | string[]) {
  if (!required) return true;
  if (perms.has('*')) return true;
  const list = Array.isArray(required) ? required : [required];
  return list.some((p) => perms.has(p));
}
