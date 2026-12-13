import { Building2, ClipboardList, CreditCard, Inbox, LayoutDashboard, Package, Percent, ScrollText, Settings, UserCog } from 'lucide-react';
import type { NavNode } from '@/layouts/navGroups';

/** Super Admin menu. */
export const PLATFORM_NAV: NavNode[] = [
  { key: 'dash', label: 'Dashboard', icon: LayoutDashboard, path: '/platform' },
  { key: 'companies', label: 'Company Management', icon: Building2, path: '/platform/companies' },
  {
    key: 'subs',
    label: 'Subscriptions',
    icon: Package,
    children: [
      { key: 'plans', label: 'Plans', icon: ClipboardList, path: '/platform/plans' },
      { key: 'requests', label: 'Company Requests', icon: Inbox, path: '/platform/requests' },
    ],
  },
  { key: 'payments', label: 'Transactions', icon: CreditCard, path: '/platform/payments' },
  {
    key: 'settings',
    label: 'Settings',
    icon: Settings,
    children: [
      { key: 'tax', label: 'Tax & Billing', icon: Percent, path: '/platform/settings' },
      { key: 'admins', label: 'Super Admins', icon: UserCog, path: '/platform/admins' },
      { key: 'audit', label: 'Activity Log', icon: ScrollText, path: '/platform/audit' },
    ],
  },
];
