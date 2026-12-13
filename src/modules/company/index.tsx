import { lazy } from 'react';
import { Building2, IdCard, ShieldCheck } from 'lucide-react';
import { env } from '@/config/env';
import type { AppModule } from '../types';
import { SETTINGS_PERMISSIONS } from './sections';

const AccountPage = lazy(() => import('./pages/AccountPage'));
const AccessRulesPage = lazy(() => import('./pages/AccessRulesPage'));
const CompanySettingsPage = lazy(() => import('./pages/CompanySettingsPage'));

const RULES = 'admin.settings.manage';

/** Company account, settings and access rules (SaaS). Needs the backend: hidden in demo mode. */
export const companyModule: AppModule = env.useMockApi
  ? { id: 'company', nav: [], routes: [] }
  : {
      id: 'company',
      nav: [
        { label: 'Overview', order: 1, items: [{ label: 'Account Info', path: '/account', icon: IdCard }] },
        {
          label: 'Administration',
          order: 70,
          items: [
            { label: 'Company Settings', path: '/company/settings', icon: Building2, permission: SETTINGS_PERMISSIONS },
            { label: 'Access Rules', path: '/company/access-rules', icon: ShieldCheck, permission: RULES },
          ],
        },
      ],
      routes: [
        { path: '/account', element: <AccountPage /> },
        { path: '/company/access-rules', element: <AccessRulesPage />, permission: RULES },
        { path: '/company/settings', element: <CompanySettingsPage />, permission: SETTINGS_PERMISSIONS },
        { path: '/company/settings/:tab', element: <CompanySettingsPage />, permission: SETTINGS_PERMISSIONS },
        { path: '/company/settings/:tab/:item', element: <CompanySettingsPage />, permission: SETTINGS_PERMISSIONS },
      ],
    };
