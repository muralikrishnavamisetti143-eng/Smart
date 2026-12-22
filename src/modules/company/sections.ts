import { lazy, type ComponentType } from 'react';

export interface SettingsItem {
  key: string;
  label: string;
  /** Route of the same screen; decides which subscription module it needs. */
  path: string;
  permission: string | string[];
  page: ComponentType;
}

export interface SettingsTab {
  key: string;
  label: string;
  items: SettingsItem[];
}

const SETTINGS = 'admin.settings.manage';
const s = (name: string) => lazy(() => import(`./settings/${name}.tsx`));

/** Company Settings: every screen where a company sets its own rules, in one place. */
export const SETTINGS_TABS: SettingsTab[] = [
  {
    key: 'company',
    label: 'Company',
    items: [
      { key: 'locations', label: 'Work Locations', path: '/admin/facilities', permission: 'admin.facilities.manage', page: lazy(() => import('../admin/pages/FacilitiesPage')) },
      { key: 'structure', label: 'Departments', path: '/admin/org', permission: 'admin.master.manage', page: lazy(() => import('../admin/pages/OrgMastersPage')) },
      { key: 'sub-departments', label: 'Sub Departments', path: '/admin/org', permission: 'org.edit', page: s('SubDepartmentsPage') },
      { key: 'profile', label: 'Company Logo', path: '/company/settings', permission: SETTINGS, page: lazy(() => import('./pages/ProfilePage')) },
      { key: 'feedback', label: 'Employee Feedback', path: '/admin/master', permission: 'admin.master.manage', page: s('FeedbackCategoriesPage') },
      { key: 'system', label: 'Regional & security', path: '/admin/settings', permission: SETTINGS, page: lazy(() => import('../admin/pages/SettingsPage')) },
    ],
  },
  {
    key: 'leave',
    label: 'Leave & Holidays Policies',
    items: [
      { key: 'policies', label: 'Leave Types & Policies', path: '/leave/admin/policies', permission: 'leave.policy.manage', page: lazy(() => import('../leave/pages/LeavePoliciesPage')) },
      { key: 'disable', label: 'Leave Disable', path: '/leave/admin/policies', permission: 'leave.policy.manage', page: s('LeaveDisablePage') },
      { key: 'holidays', label: 'Holiday Policies', path: '/leave/admin/holidays', permission: 'holiday.manage', page: lazy(() => import('../leave/pages/HolidaysPage')) },
    ],
  },
  {
    key: 'employee',
    label: 'Employee',
    items: [
      { key: 'types', label: 'Types', path: '/admin/master', permission: 'admin.master.manage', page: s('EmployeeTypesPage') },
      { key: 'emp-id', label: 'Emp ID Auto Generation', path: '/admin/settings', permission: SETTINGS, page: s('EmpIdPage') },
      { key: 'fields', label: 'Custom fields', path: '/admin/custom-fields', permission: 'admin.customfields.manage', page: lazy(() => import('../admin/pages/CustomFieldsPage')) },
      { key: 'lists', label: 'Master lists', path: '/admin/master', permission: 'admin.master.manage', page: lazy(() => import('../admin/pages/MasterTypesPage')) },
      { key: 'policies', label: 'HR policies', path: '/admin/policies', permission: 'admin.policies.manage', page: lazy(() => import('../admin/pages/PoliciesPage')) },
      { key: 'approvals', label: 'Approval workflows', path: '/admin/workflows', permission: 'admin.workflows.manage', page: lazy(() => import('../admin/pages/WorkflowsPage')) },
    ],
  },
  {
    key: 'shifts',
    label: 'Shifts',
    items: [
      { key: 'shifts', label: 'Shifts', path: '/shift-rules', permission: 'shift.manage', page: s('ShiftsPage') },
      { key: 'rotational', label: 'Rotational Shifts', path: '/shift-rules', permission: ['shift.manage', 'roster.rules.manage'], page: s('RotationalShiftsPage') },
      { key: 'employees', label: 'Employee Shifts', path: '/shift-rules', permission: 'shift.manage', page: s('EmployeeShiftsPage') },
      { key: 'rules', label: 'Coverage & fatigue rules', path: '/shift-rules', permission: ['shift.manage', 'roster.rules.manage'], page: lazy(() => import('../roster/pages/ShiftRulesPage').then((m) => ({ default: m.ShiftRulesPage }))) },
    ],
  },
  {
    key: 'schedule',
    label: 'Work Schedule',
    items: [{ key: 'schedule', label: 'Work Schedule Policies', path: '/leave/admin/holidays', permission: 'holiday.manage', page: s('WorkSchedulePage') }],
  },
  {
    key: 'issues',
    label: 'Issue Type',
    items: [{ key: 'issues', label: 'Issue Type List', path: '/admin/master', permission: 'admin.master.manage', page: s('IssueTypesPage') }],
  },
  {
    key: 'offer-letters',
    label: 'Offer Letter Templates',
    items: [{ key: 'templates', label: 'Templates', path: '/admin/templates', permission: 'admin.templates.manage', page: lazy(() => import('../admin/pages/TemplatesPage')) }],
  },
  {
    key: 'letters',
    label: 'HR Letters',
    items: [{ key: 'letters', label: 'HR Letters & Documents', path: '/admin/templates', permission: 'admin.templates.manage', page: s('HrLettersPage') }],
  },
  {
    key: 'payslips',
    label: 'Payslips',
    items: [{ key: 'templates', label: 'Payslip Templates', path: '/payroll/salary-setup', permission: SETTINGS, page: s('PayslipTemplatesPage') }],
  },
  {
    key: 'attendance',
    label: 'Attendance Timings',
    items: [
      { key: 'timings', label: 'Attendance Timings', path: '/attendance/work-modes', permission: ['admin.policies.manage', SETTINGS], page: s('AttendanceTimingsPage') },
      { key: 'modes', label: 'Work modes', path: '/attendance/work-modes', permission: ['attendance.edit', 'attendance.geofence.manage'], page: lazy(() => import('../attendance/pages/WorkModesPage')) },
      { key: 'geofences', label: 'Geo policies', path: '/attendance/geofences', permission: 'attendance.geofence.manage', page: lazy(() => import('../attendance/pages/GeofencesPage')) },
    ],
  },
  {
    key: 'branding',
    label: 'Branding',
    items: [{ key: 'branding', label: 'Branding', path: '/company/settings', permission: SETTINGS, page: s('BrandingPage') }],
  },
  {
    key: 'domain',
    label: 'Custom Domain',
    items: [{ key: 'domain', label: 'Custom Domain', path: '/company/settings', permission: SETTINGS, page: s('CustomDomainPage') }],
  },
  {
    key: 'support',
    label: 'Support Access',
    items: [{ key: 'support', label: 'Support Access', path: '/company/settings', permission: SETTINGS, page: s('SupportAccessPage') }],
  },
  {
    key: 'payroll',
    label: 'Payroll',
    items: [
      { key: 'batches', label: 'Payroll batches', path: '/payroll/batches', permission: 'payroll.structure.manage', page: lazy(() => import('../payroll/pages/BatchesPage')) },
      { key: 'salary', label: 'Salary components', path: '/payroll/salary-setup', permission: 'payroll.structure.manage', page: lazy(() => import('../payroll/pages/SalarySetup')) },
      { key: 'statutory', label: 'PF, ESI, PT & TDS', path: '/payroll/statutory', permission: 'payroll.statutory.manage', page: lazy(() => import('../payroll/pages/StatutoryPage')) },
    ],
  },
];

export const SETTINGS_PERMISSIONS = [...new Set(SETTINGS_TABS.filter((t) => t.key === 'company' || t.key === 'employee').flatMap((t) => t.items.flatMap((i) => i.permission)))];
