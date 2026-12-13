export type RoleVideo = 'superadmin' | 'companyadmin' | 'hr' | 'payroll' | 'head' | 'employee';

const BY_ROLE: Partial<Record<string, RoleVideo>> = {
  super_admin: 'companyadmin',
  system_admin: 'companyadmin',
  hr_manager: 'hr',
  hr_executive: 'hr',
  compliance_officer: 'hr',
  payroll_officer: 'payroll',
  finance_approver: 'payroll',
  department_head: 'head',
};

/** The guide video that fits a signed-in person. */
export const forRole = (u: { platform?: boolean; active_role: string }): RoleVideo => (u.platform ? 'superadmin' : BY_ROLE[u.active_role] ?? 'employee');