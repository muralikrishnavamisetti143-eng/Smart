/**
 * Real-backend integration helpers (VITE_USE_MOCK_API=false).
 *
 * The UI was built against frontend-shaped data. Where the FastAPI contract differs, each module's api.ts
 * uses `viaBackend(mockCall, backendCall)` so the demo mock keeps working and the real backend is
 * translated into the same frontend types. Screens never branch on the environment themselves.
 */
import { env } from '@/config/env';
import { ROLE_PERMISSIONS, ROLE_DEFAULT_SCOPE, type DataScope, type RoleCode } from '@/auth/rbac';

export const isBackend = !env.useMockApi;

/** Pick the mock or the backend implementation of one API call. */
export function viaBackend<T>(mockCall: () => Promise<T>, backendCall: () => Promise<T>): Promise<T> {
  return isBackend ? backendCall() : mockCall();
}

/** Backend paginated envelope is the same as the frontend's: { items, total, page, page_size }. */
export interface BePage<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export const mapPage = <A, B>(p: BePage<A>, fn: (a: A) => B): BePage<B> => ({ ...p, items: p.items.map(fn) });

/** Decimal values may arrive as numbers, strings or {"$numberDecimal": "..."}; the UI always wants a string. */
export function money(v: unknown): string {
  if (v === null || v === undefined || v === '') return '0.00';
  if (typeof v === 'object' && v && '$numberDecimal' in (v as Record<string, unknown>)) return String((v as Record<string, unknown>).$numberDecimal);
  return String(v);
}

/* ------------------------------------------------------------------------------------------------ */
/* Permissions: backend keys (app/core/permissions.py) → frontend codes (src/auth/rbac.ts)          */
/* A frontend code is granted when the user holds ANY of the listed backend keys.                     */
/* Frontend codes not listed here fall back to the role bundle for the user's backend role codes.     */
/* ------------------------------------------------------------------------------------------------ */
export const PERMISSION_MAP: Record<string, string[]> = {
  // Self-service
  'dashboard.view': ['report.view'],
  'self.profile.view': ['employee.view'],
  'self.profile.update': ['employee.edit.personal'],
  'self.attendance.punch': ['attendance.punch.self'],
  'self.attendance.view': ['attendance.view'],
  'self.regularization.create': ['attendance.punch.self'],
  'self.roster.view': ['roster.view'],
  'self.swap.request': ['swap.request'],
  'self.openshift.volunteer': ['swap.request'],
  'self.leave.view': ['leave.view'],
  'self.leave.apply': ['leave.apply.self'],
  'self.payslip.view': ['payslip.view'],
  'self.documents.view': ['document.upload', 'compliance.view'],
  'self.documents.upload': ['document.upload'],
  'self.credentials.view': ['credential.manage', 'compliance.view'],
  'self.performance.view': ['performance.view'],
  'self.training.view': ['performance.view'],
  'self.requests.view': ['ticket.create', 'case.submit'],
  'self.requests.create': ['ticket.create'],
  'self.reimbursement.create': ['reimbursement.submit'],
  'self.travel.create': ['travel.request'],
  'self.separation.create': ['separation.initiate'],
  'self.policy.acknowledge': ['compliance.view'],
  'directory.view': ['employee.view'],
  'announcements.view': ['employee.view'],
  'announcements.manage': ['announcement.manage'],
  'notifications.view': ['employee.view'],
  // Approvals inbox: anyone who approves anything
  'approvals.view': [
    'leave.approve', 'attendance.regularize.approve', 'swap.approve', 'travel.approve', 'reimbursement.approve',
    'requisition.approve', 'changerequest.approve', 'separation.manage', 'employee.lifecycle.approve', 'payroll.run.approve',
  ],
  'approvals.decide': [
    'leave.approve', 'attendance.regularize.approve', 'swap.approve', 'travel.approve', 'reimbursement.approve',
    'requisition.approve', 'changerequest.approve', 'separation.manage', 'employee.lifecycle.approve', 'payroll.run.approve',
  ],
  // Core HR
  // employee.view itself only counts when not self-scoped (see SELF_SCOPE_KEYS below).
  'employee.view': ['employee.view', 'employee.lifecycle.initiate', 'employee.create', 'employee.edit.core'],
  'employee.create': ['employee.create'],
  'employee.edit': ['employee.edit.personal', 'employee.edit.core'],
  'employee.lifecycle': ['employee.lifecycle.initiate', 'employee.lifecycle.approve'],
  'employee.import': ['employee.import'],
  'employee.export': ['employee.import', 'report.export'],
  // POST /employees/{id}/activate requires employee.lifecycle.approve; onboarding activation uses employee.activate.
  'employee.activate': ['employee.activate', 'employee.lifecycle.approve'],
  'employee.changerequest.approve': ['changerequest.approve'],
  'employee.view_sensitive': ['employee.view.sensitive'],
  'org.view': ['org.manage', 'employee.create', 'facility.manage'],
  'org.edit': ['org.manage'],
  'master.view': ['masterdata.manage', 'org.manage'],
  // Attendance & devices
  'attendance.view': ['attendance.monitor', 'attendance.correct', 'attendance.regularize.approve'],
  'attendance.live': ['attendance.monitor'],
  'attendance.edit': ['attendance.correct'],
  'attendance.correct': ['attendance.correct'],
  'attendance.geofence.manage': ['geofence.manage'],
  'attendance.workmode.assign': ['workmode.assign'],
  'attendance.lock': ['attendance.lock'],
  'attendance.regularization.approve': ['attendance.regularize.approve'],
  'devices.view': ['device.monitor', 'device.manage'],
  'devices.manage': ['device.manage', 'kiosk.configure', 'channel.enrol', 'card.manage'],
  // Roster
  'roster.view': ['roster.edit', 'swap.approve'],
  'roster.edit': ['roster.edit'],
  'roster.publish': ['roster.publish'],
  'roster.override': ['roster.override'],
  'roster.swap.approve': ['swap.approve'],
  'roster.openshift.manage': ['openshift.manage'],
  'shift.manage': ['shift.configure'],
  'roster.rules.manage': ['coverage.configure', 'shift.configure'],
  // Leave
  'leave.view': ['leave.approve', 'leave.policy.configure', 'balance.adjust'],
  'leave.approve': ['leave.approve'],
  'leave.manage': ['leave.policy.configure', 'balance.adjust', 'leave.apply.onbehalf'],
  'leave.policy.manage': ['leave.policy.configure'],
  'leave.adjust': ['balance.adjust'],
  'leave.calendar.view': ['leave.approve', 'leave.policy.configure'],
  'holiday.manage': ['holiday.configure'],
  'leave.compoff.approve': ['compoff.approve'],
  'leave.encashment.approve': ['encashment.approve'],
  'roster.oncall.manage': ['oncall.manage'],
  // Payroll & finance
  'payroll.view': ['payroll.view'],
  'payroll.run': ['payroll.run.compute'],
  'payroll.approve': ['payroll.run.approve'],
  'payroll.lock': ['payroll.run.approve'],
  'payroll.disburse': ['payroll.disburse'],
  'payroll.structure.manage': ['payroll.structure.manage'],
  'payroll.salary.assign': ['payroll.structure.manage'],
  'payroll.statutory.manage': ['payroll.statutory.manage'],
  'payroll.loans.manage': ['loan.manage'],
  'payroll.bank.view': ['bankdetail.verify'],
  'payroll.bank.verify': ['bankdetail.verify'],
  'payroll.fnf': ['payroll.run.compute', 'payroll.run.approve'],
  'reimbursement.review': ['reimbursement.approve'],
  'reimbursement.pay': ['reimbursement.pay'],
  'travel.settle': ['travel.settle'],
  'allowance.manage': ['allowance.configure', 'allowance.run'],
  'allowance.configure': ['allowance.configure'],
  // Recruitment
  'recruitment.requisition.create': ['requisition.create'],
  'recruitment.approve_requisition': ['requisition.approve'],
  'recruitment.view': ['candidate.view'],
  'recruitment.manage': ['pipeline.move', 'job.publish'],
  'recruitment.jobs.publish': ['job.publish'],
  'recruitment.offer.manage': ['offer.manage'],
  // Any panel member may open My Interviews (backend restricts the list to interviews they're assigned to).
  'recruitment.interview.feedback': ['interview.schedule', 'feedback.give'],
  'onboarding.manage': ['onboarding.manage'],
  'onboarding.verify_credentials': ['credential.verify'],
  // Performance
  'performance.view': ['appraisal.review', 'cycle.configure', 'calibration.run'],
  'performance.manage': ['cycle.configure'],
  'performance.goals.manage': ['goal.set'],
  'performance.review.manager': ['appraisal.review'],
  'performance.calibrate': ['calibration.run'],
  'training.manage': ['training.assign'],
  // Compliance & documents
  'compliance.view': ['compliance.credential.verify', 'compliance.document.manage', 'compliance.items.manage', 'credential.verify'],
  'compliance.manage': ['compliance.document.manage', 'compliance.items.manage', 'compliance.fitness.override', 'esign.manage'],
  'compliance.esign': ['esign.manage'],
  'compliance.audit_pack': ['compliance.auditpack'],
  'compliance.items.manage': ['compliance.items.manage'],
  'documents.view': ['document.verify', 'compliance.document.manage'],
  'documents.manage': ['compliance.document.manage', 'document.verify'],
  'documents.verify': ['document.verify', 'compliance.credential.verify'],
  'documents.sensitive.view': ['employee.view.sensitive'],
  // Services
  'separation.manage': ['separation.manage'],
  'helpdesk.agent': ['ticket.agent'],
  'complaints.review': ['case.review'],
  // Reports
  'reports.view': ['report.view'],
  'reports.build': ['report.build'],
  'reports.export': ['report.export'],
  'reports.schedule': ['report.schedule'],
  // Admin
  'admin.facilities.manage': ['facility.manage'],
  'admin.master.manage': ['masterdata.manage'],
  'admin.policies.manage': ['policy.configure'],
  'admin.workflows.manage': ['workflow.manage'],
  'admin.templates.manage': ['template.manage'],
  'admin.users.manage': ['user.manage'],
  'admin.roles.manage': ['role.manage'],
  'admin.settings.manage': ['settings.manage'],
  'admin.integrations.manage': ['sso.configure'],
  'admin.customfields.manage': ['masterdata.manage'],
  'admin.directors.manage': ['directory.manage'],
  'audit.view': ['audit.view'],
  'audit.export': ['audit.export'],
};

/** Self-service codes are only meaningful for staff with an employee record. */
const SELF_SCOPE_KEYS = new Set(['report.view', 'employee.view', 'attendance.view', 'roster.view', 'leave.view', 'payslip.view', 'performance.view', 'compliance.view']);

export function translatePermissions(grants: Record<string, string>, roleCodes: string[], hasEmployee = true): { perms: string[]; scope: DataScope } {
  if (grants['*']) return { perms: ['*'], scope: 'all' };
  const result = translateGrants(grants, roleCodes);
  // Accounts without an employee record (e.g. a standalone Finance Approver) have no self-service data.
  if (!hasEmployee) result.perms = result.perms.filter((p) => !p.startsWith('self.'));
  return result;
}

function translateGrants(grants: Record<string, string>, roleCodes: string[]): { perms: string[]; scope: DataScope } {
  const has = (k: string) => k in grants;
  const out = new Set<string>();
  for (const [fe, keys] of Object.entries(PERMISSION_MAP)) {
    // Manager/HR codes need a non-self scope on the backend key (self-scoped employee.view must not unlock the directory of all staff).
    const managerial = !fe.startsWith('self.') && !['dashboard.view', 'directory.view', 'announcements.view', 'notifications.view'].includes(fe);
    if (keys.some((k) => has(k) && (!managerial || !SELF_SCOPE_KEYS.has(k) || grants[k] !== 'self'))) out.add(fe);
  }
  // Codes the map doesn't cover: take them from the matching frontend role bundles.
  const mapped = new Set(Object.keys(PERMISSION_MAP));
  roleCodes.forEach((r) => (ROLE_PERMISSIONS[r as RoleCode] ?? []).forEach((p) => !mapped.has(p) && out.add(p)));
  const rank: DataScope[] = ['self', 'team', 'department', 'facility', 'all'];
  const widest = Object.values(grants).reduce<DataScope>((w, s) => (rank.indexOf(s as DataScope) > rank.indexOf(w) ? (s as DataScope) : w), 'self');
  return { perms: [...out], scope: widest };
}

/** Map backend role codes to frontend roles (backend has extra system roles). */
/** Most specific / privileged first, so the first role decides the landing dashboard (employee is everyone's base role). */
const ROLE_PRECEDENCE: RoleCode[] = [
  'super_admin', 'system_admin', 'hr_manager', 'hr_executive', 'payroll_officer', 'finance_approver', 'compliance_officer',
  'department_head', 'auditor', 'it_agent', 'doctor', 'nurse', 'technician', 'employee',
];

export function toRoleCodes(codes: string[]): RoleCode[] {
  const known = codes.filter((c): c is RoleCode => c in ROLE_DEFAULT_SCOPE);
  known.sort((a, b) => ROLE_PRECEDENCE.indexOf(a) - ROLE_PRECEDENCE.indexOf(b));
  return known.length ? known : ['employee'];
}
