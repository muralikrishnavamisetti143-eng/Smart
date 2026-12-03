/**
 * Sidebar grouping. Modules contribute links under broad section labels; this file regroups them so each
 * module gets its own section (self-service by purpose; People / Time & Attendance by module).
 * Rules are matched by exact path or path prefix; the first matching rule wins. Unmatched links keep
 * the section label the module gave them.
 */
export interface NavGroup {
  label: string;
  order: number;
  /** Exact paths, or prefixes ending with '/*'. Listed order = display order. */
  paths: string[];
}

export const NAV_GROUPS: NavGroup[] = [
  // ---- self-service (contributed under "My Workspace") ----
  { label: 'My Work', order: 10, paths: ['/me/profile', '/me/attendance', '/me/roster', '/me/leave', '/approvals'] },
  { label: 'Pay & Benefits', order: 11, paths: ['/me/payslips', '/me/bank-details', '/me/reimbursements', '/me/travel'] },
  { label: 'Growth & Compliance', order: 12, paths: ['/me/goals', '/me/appraisal', '/me/training', '/me/feedback', '/me/documents', '/me/credentials', '/me/sign'] },
  { label: 'Help & Requests', order: 13, paths: ['/me/requests', '/helpdesk', '/feedback', '/me/resignation'] },
  { label: 'Hospital', order: 14, paths: ['/directory', '/directory/directors', '/announcements', '/notifications'] },
  // ---- workforce (contributed under "People") ----
  { label: 'Employees', order: 20, paths: ['/employees', '/org', '/change-requests', '/separations'] },
  { label: 'Recruitment', order: 21, paths: ['/recruitment', '/recruitment/*'] },
  { label: 'Performance', order: 22, paths: ['/performance', '/performance/*'] },
  { label: 'Service Desk', order: 23, paths: ['/helpdesk/queue', '/feedback/review'] },
  // ---- time (contributed under "Time & Attendance") ----
  { label: 'Attendance', order: 30, paths: ['/attendance/*', '/devices', '/devices/*', '/enrolment', '/capture/*'] },
  { label: 'Roster', order: 31, paths: ['/roster', '/roster/*', '/shift-rules'] },
  { label: 'Leave', order: 32, paths: ['/leave', '/leave/*', '/holidays'] },
];

/** Section labels whose links are regrouped by the rules above. */
export const REGROUPED_SECTIONS = new Set(['My Workspace', 'People', 'Time & Attendance']);

function matches(rule: string, path: string) {
  return rule.endsWith('/*') ? path.startsWith(rule.slice(0, -1)) : rule === path;
}

/** Group + position for a link path, or null to keep the module's own section. */
export function navGroupOf(path: string): { group: NavGroup; index: number } | null {
  // Exact matches first (e.g. '/helpdesk/queue' must not fall into a broader prefix elsewhere).
  for (const group of NAV_GROUPS) {
    const index = group.paths.indexOf(path);
    if (index >= 0) return { group, index };
  }
  for (const group of NAV_GROUPS) {
    const index = group.paths.findIndex((r) => matches(r, path));
    if (index >= 0) return { group, index };
  }
  return null;
}
