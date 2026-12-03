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
}

interface AuthState {
  user: SessionUser | null;
  accessToken: string | null;
  refreshToken: string | null;
  setSession: (s: { user: SessionUser; access_token: string; refresh_token: string }) => void;
  setTokens: (access: string, refresh?: string) => void;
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
    can: (p?: string | string[]) => can(perms, p),
  };
}
