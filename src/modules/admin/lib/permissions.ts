/** Permission catalogue derived (read-only) from src/auth/rbac.ts. */
import { ADMIN_PERMISSIONS, ROLE_PERMISSIONS } from '@/auth/rbac';
import { titleCase } from '@/lib/utils';
import type { PermissionDef } from '../types';

/** Codes considered sensitive for segregation-of-duties review. */
const SENSITIVE = /^(admin\.|audit\.export|payroll\.(run|approve|lock|disburse|bank)|reimbursement\.pay|employee\.lifecycle|attendance\.lock)/;

/** Extra codes used by other modules that may not be in any shipped bundle yet. */
const EXTRA: string[] = ['employee.view_sensitive', 'payroll.export', 'reports.export'];

export function allPermissionCodes(): string[] {
  const set = new Set<string>();
  Object.values(ROLE_PERMISSIONS).forEach((list) => list.forEach((p) => p !== '*' && set.add(p)));
  ADMIN_PERMISSIONS.forEach((p) => set.add(p));
  EXTRA.forEach((p) => set.add(p));
  return Array.from(set).sort();
}

export function moduleOf(code: string) {
  return code.split('.')[0]!;
}

export const MODULE_LABELS: Record<string, string> = {
  self: 'Self-service',
  admin: 'Administration',
  audit: 'Audit',
  org: 'Organisation',
  master: 'Master data',
  employee: 'Employees',
  attendance: 'Attendance',
  devices: 'Devices',
  roster: 'Roster',
  shift: 'Shifts',
  leave: 'Leave',
  holiday: 'Holidays',
  payroll: 'Payroll',
  reimbursement: 'Reimbursement',
  travel: 'Travel',
  allowance: 'Allowances',
  recruitment: 'Recruitment',
  onboarding: 'Onboarding',
  performance: 'Performance',
  training: 'Training',
  documents: 'Documents',
  compliance: 'Compliance',
  separation: 'Separation',
  helpdesk: 'Helpdesk',
  complaints: 'Complaints',
  reports: 'Reports',
  approvals: 'Approvals',
  dashboard: 'Dashboard',
  directory: 'Directory',
  announcements: 'Announcements',
  notifications: 'Notifications',
};

export function permissionCatalogue(): { module: string; label: string; permissions: PermissionDef[] }[] {
  const groups = new Map<string, PermissionDef[]>();
  allPermissionCodes().forEach((code) => {
    const m = moduleOf(code);
    const def: PermissionDef = { code, module: m, action: code.slice(m.length + 1), sensitive: SENSITIVE.test(code) };
    groups.set(m, [...(groups.get(m) ?? []), def]);
  });
  return Array.from(groups.entries())
    .map(([module, permissions]) => ({ module, label: MODULE_LABELS[module] ?? titleCase(module), permissions }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Does the grantor's permission set cover `code`? */
export function grantorHolds(grantor: Set<string> | string[], code: string) {
  const s = Array.isArray(grantor) ? new Set(grantor) : grantor;
  return s.has('*') || s.has(code);
}
