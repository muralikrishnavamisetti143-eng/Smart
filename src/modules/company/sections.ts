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

/** Company Settings: every screen where a company sets its own rules, in one place. */
export const SETTINGS_TABS: SettingsTab[] = [
  {
    key: 'company',
    label: 'Company',
    items: [
      { key: 'profile', label: 'Name, logo & colour', path: '/company/settings', permission: SETTINGS, page: lazy(() => import('./pages/ProfilePage')) },
      { key: 'locations', label: 'Work locations', path: '/admin/facilities', permission: 'admin.facilities.manage', page: lazy(() => import('../admin/pages/FacilitiesPage')) },
      { key: 'structure', label: 'Departments & designations', path: '/admin/org', permission: 'admin.master.manage', page: lazy(() => import('../admin/pages/OrgMastersPage')) },
      { key: 'system', label: 'Regional & security', path: '/admin/settings', permission: SETTINGS, page: lazy(() => import('../admin/pages/SettingsPage')) },
    ],
  },
  {
    key: 'leave',
    label: 'Leave & Holidays',
    items: [
      { key: 'policies', label: 'Leave types & policies', path: '/leave/admin/policies', permission: 'leave.policy.manage', page: lazy(() => import('../leave/pages/LeavePoliciesPage')) },
      { key: 'holidays', label: 'Holidays', path: '/leave/admin/holidays', permission: 'holiday.manage', page: lazy(() => import('../leave/pages/HolidaysPage')) },
    ],
  },
  {
    key: 'employee',
    label: 'Employee',
    items: [
      { key: 'fields', label: 'Custom fields', path: '/admin/custom-fields', permission: 'admin.customfields.manage', page: lazy(() => import('../admin/pages/CustomFieldsPage')) },
      { key: 'lists', label: 'Master lists', path: '/admin/master', permission: 'admin.master.manage', page: lazy(() => import('../admin/pages/MasterTypesPage')) },
      { key: 'policies', label: 'HR policies', path: '/admin/policies', permission: 'admin.policies.manage', page: lazy(() => import('../admin/pages/PoliciesPage')) },
      { key: 'approvals', label: 'Approval workflows', path: '/admin/workflows', permission: 'admin.workflows.manage', page: lazy(() => import('../admin/pages/WorkflowsPage')) },
    ],
  },
  {
    key: 'shifts',
    label: 'Shifts',
    items: [{ key: 'shifts', label: 'Shifts & roster rules', path: '/shift-rules', permission: ['shift.manage', 'roster.rules.manage'], page: lazy(() => import('../roster/pages/ShiftRulesPage').then((m) => ({ default: m.ShiftRulesPage }))) }],
  },
  {
    key: 'attendance',
    label: 'Attendance',
    items: [
      { key: 'modes', label: 'Work modes', path: '/attendance/work-modes', permission: ['attendance.edit', 'attendance.geofence.manage'], page: lazy(() => import('../attendance/pages/WorkModesPage')) },
      { key: 'geofences', label: 'Geo policies', path: '/attendance/geofences', permission: 'attendance.geofence.manage', page: lazy(() => import('../attendance/pages/GeofencesPage')) },
    ],
  },
  {
    key: 'letters',
    label: 'Letters & Notifications',
    items: [{ key: 'templates', label: 'Templates', path: '/admin/templates', permission: 'admin.templates.manage', page: lazy(() => import('../admin/pages/TemplatesPage')) }],
  },
  {
    key: 'payroll',
    label: 'Payroll',
    items: [
      { key: 'salary', label: 'Salary components', path: '/payroll/salary-setup', permission: 'payroll.structure.manage', page: lazy(() => import('../payroll/pages/SalarySetup')) },
      { key: 'statutory', label: 'PF, ESI, PT & TDS', path: '/payroll/statutory', permission: 'payroll.statutory.manage', page: lazy(() => import('../payroll/pages/StatutoryPage')) },
    ],
  },
];

export const SETTINGS_PERMISSIONS = [...new Set(SETTINGS_TABS.filter((t) => t.key === 'company' || t.key === 'employee').flatMap((t) => t.items.flatMap((i) => i.permission)))];
