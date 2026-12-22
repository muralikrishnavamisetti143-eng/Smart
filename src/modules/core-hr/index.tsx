import { lazy } from 'react';
import { Banknote, Building2, ClipboardCheck, FileText, Gift, Inbox, Network, Upload, UserCircle2, UserPlus, Users } from 'lucide-react';
import type { AppModule } from '../types';

const EmployeeDirectoryPage = lazy(() => import('./pages/EmployeeDirectoryPage').then((m) => ({ default: m.EmployeeDirectoryPage })));
const EmployeeProfilePage = lazy(() => import('./pages/EmployeeProfilePage').then((m) => ({ default: m.EmployeeProfilePage })));
const EmployeeFormPage = lazy(() => import('./pages/EmployeeFormPage').then((m) => ({ default: m.EmployeeFormPage })));
const ImportWizardPage = lazy(() => import('./pages/ImportWizardPage').then((m) => ({ default: m.ImportWizardPage })));
const OrganisationPage = lazy(() => import('./pages/OrganisationPage').then((m) => ({ default: m.OrganisationPage })));
const ChangeRequestsPage = lazy(() => import('./pages/ChangeRequestsPage').then((m) => ({ default: m.ChangeRequestsPage })));
const MyProfilePage = lazy(() => import('./pages/MyProfilePage').then((m) => ({ default: m.MyProfilePage })));
const CompensationPage = lazy(() => import('./pages/CompensationPage'));
const BonusPage = lazy(() => import('./pages/BonusPage'));
const DepartmentsPage = lazy(() => import('./pages/DepartmentsPage'));
const OnboardingRequestsPage = lazy(() => import('./pages/OnboardingRequestsPage'));
const OnboardingRequestDetailPage = lazy(() => import('./pages/OnboardingRequestDetailPage'));
const PoliciesPage = lazy(() => import('./pages/PoliciesPage'));

/** Compensation: payroll structure managers edit; payroll viewers see the breakdown. */
const COMPENSATION = ['payroll.structure.manage', 'payroll.view'];
/** Bonus / incentive entries: payroll structure or run permission. */
const BONUS = ['payroll.structure.manage', 'payroll.run'];
const ORG = ['org.view', 'admin.facilities.manage'];
/** Policies are readable by every employee; managing them needs policy / template permission. */
const POLICIES = ['self.profile.view', 'employee.view', 'admin.policies.manage', 'admin.templates.manage'];

/** Module 1 — Core HR: employee master, lifecycle, org structure, change requests, compensation, onboarding, policies. */
export const coreHrModule: AppModule = {
  id: 'core-hr',
  nav: [
    { label: 'My Workspace', order: 10, items: [{ label: 'My Profile', path: '/me/profile', icon: UserCircle2, permission: 'self.profile.view' }] },
    {
      label: 'People',
      order: 20,
      items: [
        { label: 'New Employee', path: '/employees/new', icon: UserPlus, permission: 'employee.create' },
        { label: 'View Employee', path: '/employees', icon: Users, permission: 'employee.view' },
        { label: 'Compensation', path: '/hr/compensation', icon: Banknote, permission: COMPENSATION },
        { label: 'Bonus', path: '/hr/bonus', icon: Gift, permission: BONUS },
        { label: 'Employee Import', path: '/employees/import', icon: Upload, permission: 'employee.import' },
        { label: 'Departments', path: '/hr/departments', icon: Network, permission: ORG },
        { label: 'Organisation', path: '/org', icon: Building2, permission: ORG },
        { label: 'On Boarding', path: '/hr/onboarding', icon: ClipboardCheck, permission: 'employee.create' },
        { label: 'Change Requests', path: '/change-requests', icon: Inbox, permission: 'employee.changerequest.approve' },
        { label: 'Policies', path: '/hr/policies', icon: FileText, permission: POLICIES },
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
    { path: '/org', element: <OrganisationPage />, permission: ORG },
    { path: '/change-requests', element: <ChangeRequestsPage />, permission: 'employee.changerequest.approve' },
    { path: '/hr/compensation', element: <CompensationPage />, permission: COMPENSATION },
    { path: '/hr/bonus', element: <BonusPage />, permission: BONUS },
    { path: '/hr/departments', element: <DepartmentsPage />, permission: ORG },
    { path: '/hr/onboarding', element: <OnboardingRequestsPage />, permission: 'employee.create' },
    { path: '/hr/onboarding/:id', element: <OnboardingRequestDetailPage />, permission: 'employee.create' },
    { path: '/hr/policies', element: <PoliciesPage />, permission: POLICIES },
  ],
};
