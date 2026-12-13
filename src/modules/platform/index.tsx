import { lazy } from 'react';
import type { AppModule } from '../types';

const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const CompaniesPage = lazy(() => import('./pages/CompaniesPage'));
const CompanyDetailPage = lazy(() => import('./pages/CompanyDetailPage'));
const PlansPage = lazy(() => import('./pages/PlansPage'));
const PaymentsPage = lazy(() => import('./pages/PaymentsPage'));
const RequestsPage = lazy(() => import('./pages/RequestsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const AdminsPage = lazy(() => import('./pages/AdminsPage'));
const AuditPage = lazy(() => import('./pages/AuditPage'));

/** Super Admin area. RequireAuth lets only platform sessions in; the menu is in ./nav.ts. */
export const platformModule: AppModule = {
  id: 'platform',
  nav: [],
  routes: [
    { path: '/platform', element: <DashboardPage /> },
    { path: '/platform/companies', element: <CompaniesPage /> },
    { path: '/platform/companies/:id', element: <CompanyDetailPage /> },
    { path: '/platform/plans', element: <PlansPage /> },
    { path: '/platform/payments', element: <PaymentsPage /> },
    { path: '/platform/requests', element: <RequestsPage /> },
    { path: '/platform/settings', element: <SettingsPage /> },
    { path: '/platform/admins', element: <AdminsPage /> },
    { path: '/platform/audit', element: <AuditPage /> },
  ],
};
