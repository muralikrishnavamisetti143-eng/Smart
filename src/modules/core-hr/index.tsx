import { lazy } from 'react';
import { Building2, Inbox, Upload, UserCircle2, UserPlus, Users } from 'lucide-react';
import type { AppModule } from '../types';

const EmployeeDirectoryPage = lazy(() => import('./pages/EmployeeDirectoryPage').then((m) => ({ default: m.EmployeeDirectoryPage })));
const EmployeeProfilePage = lazy(() => import('./pages/EmployeeProfilePage').then((m) => ({ default: m.EmployeeProfilePage })));
const EmployeeFormPage = lazy(() => import('./pages/EmployeeFormPage').then((m) => ({ default: m.EmployeeFormPage })));
const ImportWizardPage = lazy(() => import('./pages/ImportWizardPage').then((m) => ({ default: m.ImportWizardPage })));
const OrganisationPage = lazy(() => import('./pages/OrganisationPage').then((m) => ({ default: m.OrganisationPage })));
const ChangeRequestsPage = lazy(() => import('./pages/ChangeRequestsPage').then((m) => ({ default: m.ChangeRequestsPage })));
const MyProfilePage = lazy(() => import('./pages/MyProfilePage').then((m) => ({ default: m.MyProfilePage })));

/** Module 1 — Core HR: employee master, lifecycle, org structure, change requests. */
export const coreHrModule: AppModule = {
  id: 'core-hr',
  nav: [
    { label: 'My Workspace', order: 10, items: [{ label: 'My Profile', path: '/me/profile', icon: UserCircle2, permission: 'self.profile.view' }] },
    {
      label: 'People',
      order: 20,
      items: [
        { label: 'New Employee', path: '/employees/new', icon: UserPlus, permission: 'employee.create' },
        { label: 'View Employees', path: '/employees', icon: Users, permission: 'employee.view' },
        { label: 'Employee Import', path: '/employees/import', icon: Upload, permission: 'employee.import' },
        { label: 'Organisation', path: '/org', icon: Building2, permission: ['org.view', 'admin.facilities.manage'] },
        { label: 'Change Requests', path: '/change-requests', icon: Inbox, permission: 'employee.changerequest.approve' },
      ],
    },
  ],
  routes: [
    { path: '/me/profile', element: <MyProfilePage />, permission: 'self.profile.view' },
    { path: '/employees', element: <EmployeeDirectoryPage />, permission: 'employee.view' },
    { path: '/employees/new', element: <EmployeeFormPage />, permission: 'employee.create' },
    { path: '/employees/import', element: <ImportWizardPage />, permission: 'employee.import' },
    { path: '/employees/:id', element: <EmployeeProfilePage />, permission: 'employee.view' },
    { path: '/employees/:id/edit', element: <EmployeeFormPage />, permission: 'employee.edit' },
    { path: '/org', element: <OrganisationPage />, permission: ['org.view', 'admin.facilities.manage'] },
    { path: '/change-requests', element: <ChangeRequestsPage />, permission: 'employee.changerequest.approve' },
  ],
};

