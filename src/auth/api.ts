/**
 * Authentication calls, shaped for whichever API is active.
 *   mock    : POST /auth/login {username, password} → { access_token, refresh_token, user } | { mfa_required, mfa_token }
 *   backend : POST /auth/login {email, password}    → { access_token, refresh_token, ... }    | { mfa_required, mfa_token, channel }
 *             then GET /auth/me → { id, email, roles[], permissions{key: scope}, employee{...}, mfa_enabled, home }
 */
import { http } from '@/lib/http';
import { isBackend, toRoleCodes, translatePermissions } from '@/lib/backend';
import type { SessionUser } from './store';

export interface Tokens {
  access_token: string;
  refresh_token: string;
}

export type LoginResult = { kind: 'session'; tokens: Tokens; user: SessionUser } | { kind: 'mfa'; mfa_token: string; destination?: string };

interface BeMe {
  id: string;
  email: string;
  roles: string[];
  permissions: Record<string, string>;
  employee: { id: string; employee_code?: string; name?: string; facility_id?: string; department_id?: string; designation_id?: string } | null;
  mfa_enabled?: boolean;
  must_change_password?: boolean;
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
  const [facility, department, designation] = await Promise.all([
    name('/admin/facilities', me.employee?.facility_id),
    name('/org/departments', me.employee?.department_id),
    designationName(me.employee?.designation_id),
  ]);
  return {
    id: me.id,
    employee_id: me.employee?.id ?? '',
    name: me.employee?.name || me.email.split('@')[0]!,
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
  };
}

export async function login(username: string, password: string): Promise<LoginResult> {
  const { data } = await http.post('/auth/login', isBackend ? { email: username, password } : { username, password });
  if (data.mfa_required) return { kind: 'mfa', mfa_token: data.mfa_token, destination: data.masked_destination ?? data.channel };
  const tokens = { access_token: data.access_token, refresh_token: data.refresh_token };
  const user: SessionUser = isBackend ? await fetchBackendUser(tokens.access_token) : data.user;
  return { kind: 'session', tokens, user };
}

export async function verifyMfa(mfaToken: string, code: string): Promise<LoginResult> {
  const { data } = await http.post('/auth/mfa/verify', isBackend ? { mfa_token: mfaToken, otp: code } : { mfa_token: mfaToken, code });
  const tokens = { access_token: data.access_token, refresh_token: data.refresh_token };
  const user: SessionUser = isBackend ? await fetchBackendUser(tokens.access_token) : data.user;
  return { kind: 'session', tokens, user };
}

export async function logout(refreshToken?: string | null) {
  await http.post('/auth/logout', isBackend && refreshToken ? { refresh_token: refreshToken } : undefined);
}

/** Exported for pages that need to resolve a single name (kept for parity with lookupName). */
export { lookupName };
