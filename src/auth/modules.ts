/**
 * Which subscription module a screen belongs to. Mirrors Backend/app/core/saas_modules.py — the server refuses the
 * API calls either way; this only keeps menus and pages of unavailable modules out of sight.
 */
const RULES: [RegExp, string][] = [
  [/^\/me\/(payslips|bank-details)\b/, 'payroll'],
  [/^\/(me\/(reimbursements|travel)|payroll\/(reimbursements|travel))\b/, 'expenses'],
  [/^\/(payroll|hr\/(compensation|bonus))\b/, 'payroll'],
  [/^\/(attendance\/devices|devices|enrolment|capture)\b/, 'devices'],
  [/^\/(attendance|me\/attendance)\b/, 'attendance'],
  [/^\/(roster|shift-rules|me\/roster)\b/, 'roster'],
  [/^\/(leave|me\/leave)\b/, 'leave'],
  [/^\/(recruitment|careers)\b/, 'recruitment'],
  [/^\/(performance|me\/(goals|appraisal|training|feedback))\b/, 'performance'],
  [/^\/(compliance|me\/(credentials|sign))\b/, 'compliance'],
  [/^\/reports\b/, 'reports'],
  [/^\/(helpdesk|feedback|me\/requests)\b/, 'helpdesk'],
  [/^\/(separations|me\/resignation)\b/, 'separation'],
  [/^\/(announcements|directory\/directors|admin\/(directors|announcements))\b/, 'engagement'],
];

export function moduleOfPath(path: string): string | null {
  return RULES.find(([rx]) => rx.test(path))?.[1] ?? null;
}

/** `modules` undefined = no subscription information (demo mode): everything is available. */
export function pathAvailable(path: string, modules: string[] | undefined) {
  const m = moduleOfPath(path);
  return !m || !modules || modules.includes(m);
}
