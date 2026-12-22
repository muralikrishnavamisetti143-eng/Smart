import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { can, permissionsFor, type DataScope, type RoleCode } from './rbac';

export interface SessionUser {
  id: string;
  employee_id: string;
  name: string;
  email: string;
  designation?: string;
  department?: string;
  department_id?: string;
  facility?: string;
  facility_id?: string;
  avatar_url?: string;
  roles: RoleCode[];
  active_role: RoleCode;
  data_scope: DataScope;
  /** Server-sent explicit permissions (preferred). Falls back to role map when absent. */
  permissions?: string[];
  mfa_enabled?: boolean;
  /** The company this session belongs to (SaaS). Absent for Super Admins and in demo mode. */
  company?: CompanyRef;
  /** Modules this user may open: subscription − switched off by the Company Admin − blocked for the role. */
  modules?: string[];
  /** Platform Super Admin: manages companies, has no access to company data. */
  platform?: boolean;
  must_change_password?: boolean;
}

export interface CompanyRef {
  id: string;
  code: string;
  name: string;
  branding: { color?: string; logo?: string; secondary_color?: string | null; app_name?: string | null };
}

interface AuthState {
  user: SessionUser | null;
  accessToken: string | null;
  refreshToken: string | null;
  setSession: (s: { user: SessionUser; access_token: string; refresh_token: string }) => void;
  setTokens: (access: string, refresh?: string) => void;
  updateUser: (patch: Partial<SessionUser>) => void;
  switchRole: (role: RoleCode) => void;
  logout: () => void;
}

export const useAuth = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      accessToken: null,
      refreshToken: null,
      setSession: ({ user, access_token, refresh_token }) =>
        set({ user, accessToken: access_token, refreshToken: refresh_token }),
      setTokens: (access, refresh) =>
        set((s) => ({ accessToken: access, refreshToken: refresh ?? s.refreshToken })),
      updateUser: (patch) => set((s) => (s.user ? { user: { ...s.user, ...patch } } : s)),
      switchRole: (role) => set((s) => (s.user && s.user.roles.includes(role) ? { user: { ...s.user, active_role: role } } : s)),
      logout: () => set({ user: null, accessToken: null, refreshToken: null }),
    }),
    // sessionStorage: tokens do not outlive the browser tab session.
    { name: 'hrms.session', storage: createJSONStorage(() => sessionStorage) },
  ),
);

// Dev-only hook for automated UI checks (never present in production builds).
if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__hrmsAuth = useAuth;

export function usePermissions() {
  const user = useAuth((s) => s.user);
  const perms = user?.permissions?.length ? new Set(user.permissions) : permissionsFor(user ? [user.active_role] : []);
  return {
    user,
    perms,
    // Self-service needs an employee record. A Company Admin without one has every permission but no own data.
    can: (p?: string | string[]) => {
      if (!p || !user || user.employee_id) return can(perms, p);
      const rest = [p].flat().filter((x) => !x.startsWith('self.'));
      return rest.length > 0 && can(perms, rest);
    },
  };
}

/** Public job page of the signed-in user's company. */
export function careersUrl(slug: string) {
  const code = useAuth.getState().user?.company?.code;
  return `/careers/${slug}${code ? `?company=${code}` : ''}`;
}
