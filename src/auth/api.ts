/**
 * Authentication calls, shaped for whichever API is active.
 *   mock    : POST /auth/login {username, password} → { access_token, refresh_token, user } | { mfa_required, mfa_token }
 *   backend : POST /auth/login {email, password}    → { access_token, refresh_token, ... }    | { mfa_required, mfa_token, channel }
 *             then GET /auth/me → { id, email, roles[], permissions{key: scope}, employee{...}, mfa_enabled, home }
 */
import { http } from '@/lib/http';
import { isBackend, toRoleCodes, translatePermissions } from '@/lib/backend';
import { useAuth, type CompanyRef, type SessionUser } from './store';

export interface Tokens {
  access_token: string;
  refresh_token: string;
}

export type LoginResult = { kind: 'session'; tokens: Tokens; user: SessionUser } | { kind: 'mfa'; mfa_token: string; destination?: string };

interface BeMe {
  id: string;
  email: string;
  name?: string | null;
  roles: string[];
  permissions: Record<string, string>;
  employee: { id: string; employee_code?: string; name?: string; facility_id?: string; department_id?: string; designation_id?: string } | null;
  mfa_enabled?: boolean;
  must_change_password?: boolean;
  company?: CompanyRef;
  modules?: string[];
}

/** Session of a platform Super Admin (GET /platform/me). */
async function fetchPlatformUser(accessToken: string): Promise<SessionUser> {
  const { data } = await http.get<{ id: string; name: string; email: string; must_change_password: boolean }>('/platform/me', { headers: { Authorization: `Bearer ${accessToken}` } });
  return { ...data, employee_id: '', roles: ['super_admin'], active_role: 'super_admin', data_scope: 'all', permissions: ['none'], modules: [], platform: true };
}

/** Re-read roles, modules and branding so changes made by an administrator show up without signing in again. */
export async function refreshSession() {
  const { user, accessToken, updateUser } = useAuth.getState();
  if (!isBackend || !user || !accessToken) return null;
  if (user.platform) return user.id;
  const { data: me } = await http.get<BeMe>('/auth/me');
  if (useAuth.getState().user?.id !== me.id) return null; // signed out or switched meanwhile
  const { perms, scope } = translatePermissions(me.permissions ?? {}, me.roles, !!me.employee);
  const roles = toRoleCodes(me.roles);
  updateUser({ permissions: perms, data_scope: scope, roles, active_role: roles.includes(user.active_role) ? user.active_role : roles[0]!, modules: me.modules, company: me.company });
  return me.id;
}

async function lookupName(path: string, id?: string | null): Promise<string | undefined> {
  if (!id) return undefined;
  try {
    const { data } = await http.get(`${path}/${id}`);
    return data?.name;
  } catch {
    return undefined;
  }
}

/** Build the session user from GET /auth/me (real backend). Pass the access token explicitly — the store isn't set yet. */
export async function fetchBackendUser(accessToken: string): Promise<SessionUser> {
  const { data: me } = await http.get<BeMe>('/auth/me', { headers: { Authorization: `Bearer ${accessToken}` } });
  const roles = toRoleCodes(me.roles);
  const { perms, scope } = translatePermissions(me.permissions ?? {}, me.roles, !!me.employee);
  const auth = { headers: { Authorization: `Bearer ${accessToken}` } };
  const name = async (p: string, id?: string | null) => {
    if (!id) return undefined;
    try {
      return (await http.get(`${p}/${id}`, auth)).data?.name as string | undefined;
    } catch {
      return undefined;
    }
  };
  const designationName = async (id?: string | null) => {
    if (!id) return undefined;
    try {
      const { data } = await http.get<{ items: { id: string; name: string }[] }>('/org/designations', { ...auth, params: { page_size: 200 } });
      return data.items.find((d) => d.id === id)?.name;
    } catch {
      return undefined;
    }
  };
  // Until a one-time password is replaced the API refuses everything else; changePassword() loads these.
  const [facility, department, designation] = me.must_change_password ? [] : await Promise.all([
    name('/admin/facilities', me.employee?.facility_id),
    name('/org/departments', me.employee?.department_id),
    designationName(me.employee?.designation_id),
  ]);
  return {
    id: me.id,
    employee_id: me.employee?.id ?? '',
    name: me.employee?.name || me.name || me.email.split('@')[0]!,
    email: me.email,
    designation,
    department,
    department_id: me.employee?.department_id,
    facility,
    facility_id: me.employee?.facility_id,
    roles,
    active_role: roles[0]!,
    data_scope: scope,
    permissions: perms,
    mfa_enabled: me.mfa_enabled,
    company: me.company,
    modules: me.modules,
    must_change_password: me.must_change_password,
  };
}

export async function login(username: string, password: string, companyCode?: string): Promise<LoginResult> {
  const { data } = await http.post('/auth/login', isBackend ? { email: username, password, company_code: companyCode } : { username, password });
  if (data.mfa_required) return { kind: 'mfa', mfa_token: data.mfa_token, destination: data.masked_destination ?? data.channel };
  const tokens = { access_token: data.access_token, refresh_token: data.refresh_token };
  const user: SessionUser = !isBackend ? data.user : data.platform ? await fetchPlatformUser(tokens.access_token) : await fetchBackendUser(tokens.access_token);
  return { kind: 'session', tokens, user };
}

export async function changePassword(current: string, next: string) {
  await http.post(useAuth.getState().user?.platform ? '/platform/change-password' : '/auth/change-password', { current_password: current, new_password: next });
  const { user, accessToken, updateUser } = useAuth.getState();
  if (isBackend && user && !user.platform && accessToken) updateUser(await fetchBackendUser(accessToken));
  else updateUser({ must_change_password: false });
}

export async function verifyMfa(mfaToken: string, code: string): Promise<LoginResult> {
  const { data } = await http.post('/auth/mfa/verify', isBackend ? { mfa_token: mfaToken, otp: code } : { mfa_token: mfaToken, code });
  const tokens = { access_token: data.access_token, refresh_token: data.refresh_token };
  const user: SessionUser = isBackend ? await fetchBackendUser(tokens.access_token) : data.user;
  return { kind: 'session', tokens, user };
}

export async function logout(refreshToken?: string | null) {
  if (useAuth.getState().user?.platform) return;
  await http.post('/auth/logout', isBackend && refreshToken ? { refresh_token: refreshToken } : undefined);
}

/** Exported for pages that need to resolve a single name (kept for parity with lookupName). */
export { lookupName };
