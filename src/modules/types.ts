import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  label: string;
  path: string;
  icon: LucideIcon;
  /** Visible if the user has ANY of these permissions. Omit = visible to all signed-in users. */
  permission?: string | string[];
  /** Match nested paths as active (default true). */
  matchPrefix?: boolean;
}

export interface NavSection {
  label: string;
  /** Lower comes first in the sidebar. */
  order: number;
  items: NavItem[];
}

export interface ModuleRoute {
  /** Absolute path, e.g. "/employees/:id". */
  path: string;
  element: ReactNode;
  /** Route guard — user needs ANY of these permissions, else a 403 screen is shown. */
  permission?: string | string[];
}

export interface AppModule {
  id: string;
  nav: NavSection[];
  routes: ModuleRoute[];
  /** Routes rendered WITHOUT the app shell and WITHOUT login (public job portal, kiosk). */
  publicRoutes?: ModuleRoute[];
}
