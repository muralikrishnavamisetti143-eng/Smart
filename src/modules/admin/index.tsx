import { lazy } from 'react';
import {
  BookUser,
  Building2,
  Database,
  FileText,
  FormInput,
  GitBranch,
  KeyRound,
  LayoutGrid,
  Network,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import type { AppModule } from '../types';

const AdminHome = lazy(() => import('./pages/AdminHome'));
const FacilitiesPage = lazy(() => import('./pages/FacilitiesPage'));
const OrgMastersPage = lazy(() => import('./pages/OrgMastersPage'));
const MasterTypesPage = lazy(() => import('./pages/MasterTypesPage'));
const MasterDataPage = lazy(() => import('./pages/MasterDataPage'));
const PoliciesPage = lazy(() => import('./pages/PoliciesPage'));
const WorkflowsPage = lazy(() => import('./pages/WorkflowsPage'));
const WorkflowEditorPage = lazy(() => import('./pages/WorkflowEditorPage'));
const TemplatesPage = lazy(() => import('./pages/TemplatesPage'));
const TemplateEditorPage = lazy(() => import('./pages/TemplateEditorPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const RolesPage = lazy(() => import('./pages/RolesPage'));
const RoleEditorPage = lazy(() => import('./pages/RoleEditorPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const CustomFieldsPage = lazy(() => import('./pages/CustomFieldsPage'));
const DirectorsAdminPage = lazy(() => import('./pages/DirectorsAdminPage'));
const DirectorsDirectoryPage = lazy(() => import('./pages/DirectorsDirectoryPage'));
const AuditLogPage = lazy(() => import('./pages/AuditLogPage'));

/** Any admin capability — gates the console home. */
export const ANY_ADMIN = [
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
];

const SETTINGS = ['admin.settings.manage', 'admin.integrations.manage'];

export const adminModule: AppModule = {
  id: 'admin',
  nav: [
    {
      label: 'My Workspace',
      order: 10,
      items: [{ label: 'Directors directory', path: '/directory/directors', icon: BookUser, permission: ['directory.view', 'admin.directors.manage'] }],
    },
    {
      label: 'Administration',
      order: 70,
      items: [
        { label: 'Admin console', path: '/admin', icon: LayoutGrid, permission: ANY_ADMIN, matchPrefix: false },
        { label: 'Facilities', path: '/admin/facilities', icon: Building2, permission: 'admin.facilities.manage' },
        { label: 'Org structure', path: '/admin/org', icon: Network, permission: 'admin.master.manage' },
        { label: 'Master data', path: '/admin/master', icon: Database, permission: 'admin.master.manage' },
        { label: 'Policies', path: '/admin/policies', icon: SlidersHorizontal, permission: 'admin.policies.manage' },
        { label: 'Workflows', path: '/admin/workflows', icon: GitBranch, permission: 'admin.workflows.manage' },
        { label: 'Templates', path: '/admin/templates', icon: FileText, permission: 'admin.templates.manage' },
        { label: 'Users', path: '/admin/users', icon: Users, permission: 'admin.users.manage' },
        { label: 'Roles & permissions', path: '/admin/roles', icon: KeyRound, permission: 'admin.roles.manage' },
        { label: 'Custom fields', path: '/admin/custom-fields', icon: FormInput, permission: 'admin.customfields.manage' },
        { label: 'Directors contacts', path: '/admin/directors', icon: BookUser, permission: 'admin.directors.manage' },
        { label: 'Settings & integrations', path: '/admin/settings', icon: Settings, permission: SETTINGS },
        { label: 'Audit log', path: '/admin/audit', icon: ScrollText, permission: 'audit.view' },
      ],
    },
  ],
  routes: [
    { path: '/admin', element: <AdminHome />, permission: ANY_ADMIN },
    { path: '/admin/facilities', element: <FacilitiesPage />, permission: 'admin.facilities.manage' },
    { path: '/admin/org', element: <OrgMastersPage />, permission: 'admin.master.manage' },
    { path: '/admin/org/:tab', element: <OrgMastersPage />, permission: 'admin.master.manage' },
    { path: '/admin/master', element: <MasterTypesPage />, permission: 'admin.master.manage' },
    { path: '/admin/master/:type', element: <MasterDataPage />, permission: 'admin.master.manage' },
    { path: '/admin/policies', element: <PoliciesPage />, permission: 'admin.policies.manage' },
    { path: '/admin/workflows', element: <WorkflowsPage />, permission: 'admin.workflows.manage' },
    { path: '/admin/workflows/:id', element: <WorkflowEditorPage />, permission: 'admin.workflows.manage' },
    { path: '/admin/templates', element: <TemplatesPage />, permission: 'admin.templates.manage' },
    { path: '/admin/templates/:id', element: <TemplateEditorPage />, permission: 'admin.templates.manage' },
    { path: '/admin/users', element: <UsersPage />, permission: 'admin.users.manage' },
    { path: '/admin/roles', element: <RolesPage />, permission: 'admin.roles.manage' },
    { path: '/admin/roles/:id', element: <RoleEditorPage />, permission: 'admin.roles.manage' },
    { path: '/admin/settings', element: <SettingsPage />, permission: SETTINGS },
    { path: '/admin/custom-fields', element: <CustomFieldsPage />, permission: 'admin.customfields.manage' },
    { path: '/admin/directors', element: <DirectorsAdminPage />, permission: 'admin.directors.manage' },
    { path: '/admin/audit', element: <AuditLogPage />, permission: 'audit.view' },
    { path: '/directory/directors', element: <DirectorsDirectoryPage />, permission: ['directory.view', 'admin.directors.manage'] },
  ],
};
