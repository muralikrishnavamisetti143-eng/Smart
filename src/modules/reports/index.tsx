import { lazy } from 'react';
import { BarChart3, CalendarClock, FileBarChart2, FolderOpen, LayoutDashboard } from 'lucide-react';
import type { AppModule } from '../types';

const p = <K extends string>(loader: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => loader().then((m) => ({ default: m[name] })));

const HomeDashboardPage = p(() => import('./pages/HomeDashboard'), 'HomeDashboardPage');
const ReportCatalogPage = p(() => import('./pages/Catalog'), 'ReportCatalogPage');
const ReportViewerPage = p(() => import('./pages/Viewer'), 'ReportViewerPage');
const ReportBuilderPage = p(() => import('./pages/Builder'), 'ReportBuilderPage');
const SchedulesPage = p(() => import('./pages/Schedules'), 'SchedulesPage');
const MyReportsPage = p(() => import('./pages/MyReports'), 'MyReportsPage');

/** Module: Reports, Analytics & Dashboards (spec 11). Owns the app landing page `/`. */
export const reportsModule: AppModule = {
  id: 'reports',
  nav: [
    { label: 'Overview', order: 0, items: [{ label: 'Dashboard', path: '/', icon: LayoutDashboard, permission: 'dashboard.view', matchPrefix: false }] },
    {
      label: 'Insights',
      order: 60,
      items: [
        { label: 'Reports', path: '/reports', icon: FileBarChart2, permission: 'reports.view', matchPrefix: false },
        { label: 'Report Builder', path: '/reports/builder', icon: BarChart3, permission: 'reports.build' },
        { label: 'Schedules', path: '/reports/schedules', icon: CalendarClock, permission: 'reports.schedule' },
        { label: 'My Reports', path: '/reports/my-reports', icon: FolderOpen, permission: 'reports.view' },
      ],
    },
  ],
  routes: [
    { path: '/', element: <HomeDashboardPage />, permission: 'dashboard.view' },
    { path: '/reports', element: <ReportCatalogPage />, permission: 'reports.view' },
    { path: '/reports/catalog', element: <ReportCatalogPage />, permission: 'reports.view' },
    { path: '/reports/dashboard', element: <HomeDashboardPage />, permission: 'dashboard.view' },
    { path: '/reports/builder', element: <ReportBuilderPage />, permission: 'reports.build' },
    { path: '/reports/schedules', element: <SchedulesPage />, permission: 'reports.schedule' },
    { path: '/reports/my-reports', element: <MyReportsPage />, permission: 'reports.view' },
    { path: '/reports/:key', element: <ReportViewerPage />, permission: 'reports.view' },
  ],
};
