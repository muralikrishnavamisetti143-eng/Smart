/**
 * Real-backend (FastAPI) shapes for Company Administration and their mappers to this module's frontend types.
 * Used only by the backend branch of `viaBackend(...)` in ./api.ts.
 */
import type { OneTimeLogin } from '@/components/OneTimeLoginModal';
import { http } from '@/lib/http';
import type { Paginated } from '@/types/common';
import { useAuth } from '@/auth/store';
import type { DataScope, RoleCode } from '@/auth/rbac';
import type { Department, Designation, Facility, Grade } from '@/api/lookups';
import { fromBeFacility, invalidateOrgDictionaries, orgDictionaries, type BeAddress, type BeFacility } from '@/api/beShapes';
import { titleCase } from '@/lib/utils';
import type {
  AdminRole,
  AdminUser,
  Approver,
  AuditEntry,
  CustomField,
  DirectorContact,
  DirectorField,
  Integration,
  PermissionCatalogue,
  Policy,
  PolicyDefinition,
  PolicyMeta,
  PolicyResolution,
  PolicyScope,
  StepCondition,
  SystemSettings,
  VisibilityTier,
  WorkflowDefinition,
  WorkflowStep,
  WorkflowVersion,
} from './types';
import { DIRECTOR_FIELDS } from './types';
import { computeStatuses } from './lib/policy';
import { seedSettings } from './seed';

const get = async <T>(url: string, params?: Record<string, unknown>) => (await http.get<T>(url, { params })).data;
const post = async <T>(url: string, body?: unknown) => (await http.post<T>(url, body)).data;
const patch = async <T>(url: string, body?: unknown) => (await http.patch<T>(url, body)).data;
const put = async <T>(url: string, body?: unknown) => (await http.put<T>(url, body)).data;
const today = () => new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Facilities & org masters                                            */
/* ------------------------------------------------------------------ */
type BeAdminFacility = BeFacility & { geofence?: Facility['geofence'] | null };

export async function beAdminFacilities(): Promise<(Facility & { version?: number })[]> {
  const page = await get<Paginated<BeAdminFacility>>('/admin/facilities', { page_size: 200 });
  return page.items.map((f) => ({ ...fromBeFacility(f), geofence: f.geofence ?? undefined, version: f.version }));
}

/** "Line 1, Line 2, City" → backend address object (last segment = city) so addressText() round-trips. */
export function toBeAddress(text?: string): BeAddress | undefined {
  if (text === undefined) return undefined;
  const parts = text.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return { line1: text.trim(), city: '' };
  return { line1: parts.slice(0, -1).join(', '), city: parts[parts.length - 1]! };
}

const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

export async function beSaveFacility(id: string | null, b: Partial<Facility> & { version?: number }): Promise<Facility & { version?: number }> {
  const body = clean({ name: b.name, type: b.type, timezone: b.timezone, address: toBeAddress(b.address) });
  const f = id
    ? await patch<BeFacility>(`/admin/facilities/${id}`, { ...body, active: b.status ? b.status === 'active' : undefined, version: b.version })
    : await post<BeFacility>('/admin/facilities', { ...body, code: b.code });
  invalidateOrgDictionaries();
  return { ...fromBeFacility(f), version: f.version };
}

const DEPT_TYPE_TO_BE: Record<string, string> = { ICU: 'icu', OT: 'ot' };
const CADRE_TO_BE: Record<string, string> = { allied_health: 'paramedical' };
const CLINICAL_CADRES = new Set(['doctor', 'nurse', 'technician', 'allied_health', 'paramedical']);
const active = (s?: string) => (s === undefined ? undefined : s === 'active');

export const beOrg = {
  department: async (id: string | null, b: Partial<Department> & { version?: number }) => {
    const body = clean({
      name: b.name, code: id ? undefined : b.code, facility_id: id ? undefined : b.facility_id,
      type: b.type ? DEPT_TYPE_TO_BE[b.type] ?? b.type.toLowerCase() : undefined,
      parent_department_id: b.parent_department_id ?? undefined, head_employee_id: b.head_id ?? undefined,
      active: id ? active(b.status) : undefined, version: b.version,
    });
    const r = id ? await patch<Department>(`/org/departments/${id}`, body) : await post<Department>('/org/departments', body);
    invalidateOrgDictionaries();
    return r;
  },
  designation: async (id: string | null, b: Partial<Designation> & { version?: number }) => {
    const cat = b.cadre ? CADRE_TO_BE[b.cadre] ?? b.cadre : undefined;
    const body = clean({
      name: b.name, code: id ? undefined : b.code, category: cat,
      is_clinical: b.clinical ?? (b.cadre ? CLINICAL_CADRES.has(b.cadre) : undefined),
      default_role_code: b.default_role_code ?? undefined, active: id ? active(b.status) : undefined, version: b.version,
    });
    const r = id ? await patch<Designation>(`/org/designations/${id}`, body) : await post<Designation>('/org/designations', body);
    invalidateOrgDictionaries();
    return r;
  },
  grade: async (id: string | null, b: Partial<Grade> & { version?: number }) => {
    const body = clean({ name: b.name, code: id ? undefined : b.code, band: b.band, rank: b.rank === undefined ? undefined : Number(b.rank),
      active: id ? active(b.status) : undefined, version: b.version });
    if (!id && body.rank === undefined) body.rank = 0;
    const r = id ? await patch<Grade>(`/org/grades/${id}`, body) : await post<Grade>('/org/grades', body);
    invalidateOrgDictionaries();
    return r;
  },
};

/* ------------------------------------------------------------------ */
/* Policies                                                            */
/* ------------------------------------------------------------------ */
interface BePolicy {
  id: string; key: string; scope: string; scope_ref: string | null; value: Record<string, string | number | boolean>;
  effective_from: string; active: boolean; version: number; notes?: string | null; description?: string | null;
  created_at: string; updated_at?: string; updated_by?: string | null;
}

let metaCache: Promise<PolicyMeta> | null = null;
export const bePolicyMeta = () => (metaCache ??= get<PolicyMeta>('/admin/policies/meta').catch((e) => { metaCache = null; throw e; }));

async function scopeLabel(scope: string, ref: string | null) {
  if (scope === 'group' || !ref) return 'Group default';
  const { fac, grade, dept } = await orgDictionaries();
  if (scope === 'facility') return `Facility · ${fac.get(ref)?.name ?? ref}`;
  if (scope === 'grade') { const g = grade.get(ref); return `Grade · ${g ? `${g.code} ${g.name}` : ref}`; }
  if (scope === 'department') return `Department · ${dept.get(ref)?.name ?? ref}`;
  return `${titleCase(scope)} · ${ref}`;
}

async function toPolicy(p: BePolicy, defs: PolicyDefinition[]): Promise<Policy> {
  return {
    id: p.id, key: p.key, area: defs.find((d) => d.key === p.key)?.area ?? 'attendance', scope: p.scope as PolicyScope,
    scope_ref: p.scope_ref, scope_label: await scopeLabel(p.scope, p.scope_ref), value: p.value ?? {},
    effective_from: p.effective_from, status: p.active ? 'active' : 'inactive', notes: p.notes ?? p.description ?? null,
    created_at: p.created_at, version: p.version, updated_at: p.updated_at, updated_by: p.updated_by,
  };
}

export async function bePolicies(params: { area?: string; key?: string }): Promise<Policy[]> {
  const [{ definitions }, page] = await Promise.all([bePolicyMeta(), get<Paginated<BePolicy>>('/admin/policies', { key: params.key, page_size: 200 })]);
  const rows = page.items.filter((p) => ['group', 'facility', 'grade'].includes(p.scope));
  const mapped = computeStatuses(await Promise.all(rows.map((p) => toPolicy(p, definitions))), today());
  return mapped.filter((p) => (!params.area || p.area === params.area) && definitions.some((d) => d.key === p.key));
}

export const bePolicyWrite = {
  create: async (b: Partial<Policy> & { base_version?: number }) => {
    const r = await post<BePolicy>('/admin/policies', { key: b.key, scope: b.scope, scope_ref: b.scope_ref, value: b.value, effective_from: b.effective_from, notes: b.notes, base_version: b.base_version });
    return toPolicy(r, (await bePolicyMeta()).definitions);
  },
  update: async (id: string, b: Partial<Policy>) => {
    const r = await patch<BePolicy>(`/admin/policies/${id}`, clean({ value: b.value, effective_from: b.effective_from, notes: b.notes ?? undefined, status: b.status === 'inactive' ? 'inactive' : undefined, version: b.version, updated_at: b.updated_at }));
    return toPolicy(r, (await bePolicyMeta()).definitions);
  },
};

interface BeResolve {
  key: string; as_of: string; value: Record<string, string | number | boolean>; policy_id: string | null; source_scope: string | null;
  chain: { scope: string; scope_ref: string | null; policy_id: string; version: number; effective_from: string; value: Record<string, string | number | boolean> }[];
  context: PolicyResolution['context'];
}

export async function beResolvePolicy(params: { key?: string; employee_id?: string; facility_id?: string; grade_id?: string; as_of?: string }): Promise<PolicyResolution> {
  const [{ definitions }, r] = await Promise.all([bePolicyMeta(), get<BeResolve>('/admin/policies/resolve', { key: params.key, employee_id: params.employee_id, facility_id: params.facility_id, grade_id: params.grade_id, as_of: params.as_of })]);
  const def = definitions.find((d) => d.key === r.key);
  const chain = await Promise.all(r.chain.map(async (c) => ({ scope: c.scope as PolicyScope, label: await scopeLabel(c.scope, c.scope_ref), policy_id: c.policy_id, version: c.version, effective_from: c.effective_from, value: c.value })));
  const winner = chain.find((c) => c.policy_id === r.policy_id);
  return {
    key: r.key, as_of: r.as_of, context: r.context, chain,
    fields: (def?.fields ?? []).map((f) => {
      const fromPolicy = !!winner && winner.value[f.name] !== undefined;
      return {
        name: f.name, label: f.label, value: r.value[f.name] ?? null,
        source_scope: fromPolicy ? winner!.scope : null, source_label: fromPolicy ? winner!.label : 'Built-in default',
        policy_id: fromPolicy ? winner!.policy_id : null, policy_version: fromPolicy ? winner!.version : null,
        effective_from: fromPolicy ? winner!.effective_from : null,
      };
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Workflows (backend: one document per version; frontend: one per key) */
/* ------------------------------------------------------------------ */
interface BeStep {
  order: number; name?: string | null; approver: { type: string; role_code?: string; user_id?: string; employee_id?: string };
  condition?: { field: string; op: string; value: unknown } | null; escalation?: { after_hours: number; to_role: string } | null;
  action?: string | null; ui_id?: string | null; extra_approvers?: unknown[] | null;
}
interface BeWorkflow {
  id: string; key: string; name: string; applies_to: string; version: number; status: 'draft' | 'published' | 'superseded' | 'inactive';
  active: boolean; steps: BeStep[]; rev?: number; in_flight?: number; published_at?: string; publish_notes?: string | null;
  updated_at?: string; updated_by?: string | null;
}

const APPROVER_TO_BE = (a: Approver): BeStep['approver'] =>
  a.type === 'manager' ? { type: 'reporting_manager' }
    : a.type === 'department_head' ? { type: 'department_head' }
      : a.type === 'specific_user' ? { type: 'user', employee_id: a.user_id ?? undefined }
        : { type: 'role', role_code: a.role ?? undefined };

const APPROVER_TO_FE = (a: BeStep['approver']): Approver =>
  a.type === 'reporting_manager' ? { type: 'manager' }
    : a.type === 'department_head' ? { type: 'department_head' }
      : a.type === 'user' ? { type: 'specific_user', user_id: a.employee_id ?? a.user_id ?? null }
        : a.type === 'hr' ? { type: 'role', role: 'hr_manager' }
          : { type: 'role', role: a.role_code ?? null };

/** Follow `next` from the first step (engine runs steps in `order`); unreachable steps keep their array order. */
export function toBeSteps(steps: WorkflowStep[]): BeStep[] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const ordered: WorkflowStep[] = [];
  let cur: WorkflowStep | undefined = steps[0];
  while (cur && !ordered.includes(cur)) {
    ordered.push(cur);
    cur = cur.next === 'END' ? undefined : byId.get(cur.next);
  }
  steps.forEach((s) => !ordered.includes(s) && ordered.push(s));
  return ordered.map((s, i) => ({
    order: i + 1, name: s.name, ui_id: s.id,
    approver: s.approvers[0] ? APPROVER_TO_BE(s.approvers[0]) : { type: 'role' },
    extra_approvers: s.approvers.length > 1 ? s.approvers.slice(1).map(APPROVER_TO_BE) : null,
    condition: s.condition ? { field: s.condition.field, op: s.condition.op === 'neq' ? 'ne' : s.condition.op, value: s.condition.value } : null,
    escalation: s.escalation ?? null, action: s.action && s.action !== 'none' ? s.action : null,
  }));
}

function toFeSteps(steps: BeStep[]): WorkflowStep[] {
  const sorted = [...steps].sort((a, b) => a.order - b.order);
  const ids = sorted.map((s) => s.ui_id || `s${s.order}`);
  return sorted.map((s, i) => ({
    id: ids[i]!, name: s.name ?? `Step ${i + 1}`, approvers: [APPROVER_TO_FE(s.approver)], mode: 'any',
    condition: s.condition ? { field: s.condition.field, op: (s.condition.op === 'ne' ? 'neq' : s.condition.op) as StepCondition['op'], value: String(s.condition.value ?? '') } : null,
    escalation: s.escalation ?? null, next: ids[i + 1] ?? 'END', action: (s.action as WorkflowStep['action']) ?? 'none',
  }));
}

const CONDITION_FIELDS: Record<string, { field: string; label: string }[]> = {
  leave: [{ field: 'days', label: 'Number of days' }], reimbursement: [{ field: 'amount', label: 'Claim amount (₹)' }],
  travel: [{ field: 'estimated_cost', label: 'Estimated cost (₹)' }],
};

function group(docs: BeWorkflow[], key: string): { draft?: BeWorkflow; published?: BeWorkflow; latest: BeWorkflow; all: BeWorkflow[] } | null {
  const all = docs.filter((d) => d.key === key).sort((a, b) => b.version - a.version);
  if (!all.length) return null;
  return { all, latest: all[0]!, draft: all.find((d) => d.status === 'draft'), published: all.find((d) => d.status === 'published') };
}

function toWorkflow(docs: BeWorkflow[], key: string): WorkflowDefinition {
  const g = group(docs, key)!;
  const work = g.draft ?? g.published ?? g.latest;
  const steps = toFeSteps(work.steps);
  const condFields = [...(CONDITION_FIELDS[key.split('.')[0]!] ?? [{ field: 'amount', label: 'Amount' }, { field: 'days', label: 'Days' }])];
  steps.forEach((s) => s.condition && !condFields.some((f) => f.field === s.condition!.field) && condFields.push({ field: s.condition.field, label: titleCase(s.condition.field) }));
  return {
    id: key, key, name: work.name, applies_to: work.applies_to, description: null, condition_fields: condFields, steps,
    published_version: g.published?.version ?? null, published_at: g.published?.published_at ?? null,
    has_unpublished_changes: !!g.draft, active: !!g.published?.active, in_flight: work.in_flight ?? 0,
    version: g.draft?.rev ?? 0, updated_at: work.updated_at, updated_by: work.updated_by,
  };
}

const wfDocs = (key?: string) => get<BeWorkflow[]>('/admin/workflows', { key });

export const beWorkflows = {
  list: async () => {
    const docs = await wfDocs();
    return [...new Set(docs.map((d) => d.key))].map((k) => toWorkflow(docs, k));
  },
  one: async (key: string) => {
    const docs = await wfDocs(key);
    if (!docs.length) throw Object.assign(new Error('Workflow not found'), { response: { status: 404, data: { error: { code: 'NOT_FOUND', message: 'Workflow not found' } } } });
    return toWorkflow(docs, key);
  },
  versions: async (key: string): Promise<WorkflowVersion[]> =>
    (await wfDocs(key)).filter((d) => d.status !== 'draft').sort((a, b) => b.version - a.version).map((d) => ({
      id: d.id, workflow_id: key, version: d.version, steps: toFeSteps(d.steps), notes: d.publish_notes ?? null,
      published_at: d.published_at ?? d.updated_at ?? '', published_by_name: d.status === 'inactive' ? 'deactivated' : '',
    })),
  create: async (b: Partial<WorkflowDefinition>) => {
    const key = String(b.key ?? '').trim().toLowerCase();
    await post('/admin/workflows', { key, name: b.name, applies_to: b.applies_to, steps: [{ order: 1, name: 'Reporting manager', approver: { type: 'reporting_manager' } }] });
    return beWorkflows.one(key);
  },
  save: async (key: string, b: Partial<WorkflowDefinition>) => {
    const g = group(await wfDocs(key), key);
    if (!g) throw new Error('Workflow not found');
    if (b.active === false) {
      if (g.published) await post(`/admin/workflows/${g.published.id}/deactivate`);
      return beWorkflows.one(key);
    }
    if (b.active === true) {
      let draft = g.draft;
      if (!draft) draft = await post<BeWorkflow>(`/admin/workflows/${g.latest.id}/restore`);
      await post(`/admin/workflows/${draft.id}/publish`, {});
      return beWorkflows.one(key);
    }
    const body = clean({ name: b.name, steps: b.steps ? toBeSteps(b.steps) : undefined });
    if (g.draft) await patch(`/admin/workflows/${g.draft.id}`, { ...body, rev: b.version || undefined });
    else {
      const base = g.published ?? g.latest;
      await post('/admin/workflows', { key, name: b.name ?? base.name, applies_to: base.applies_to, steps: body.steps ?? base.steps });
    }
    return beWorkflows.one(key);
  },
  publish: async (key: string, b: { version: number; notes?: string }) => {
    const g = group(await wfDocs(key), key);
    if (!g?.draft) throw Object.assign(new Error('Nothing to publish'), { response: { data: { error: { code: 'INVALID_STATE', message: 'There is no draft to publish.' } } } });
    await post(`/admin/workflows/${g.draft.id}/publish`, { notes: b.notes });
    return beWorkflows.one(key);
  },
  restore: async (key: string, b: { restore_version: number }) => {
    const src = (await wfDocs(key)).find((d) => d.version === b.restore_version);
    if (!src) throw new Error('Version not found');
    await post(`/admin/workflows/${src.id}/restore`);
    return beWorkflows.one(key);
  },
  validate: (steps: WorkflowStep[]) => post<{ valid: boolean; issues: { step_id?: string; message: string }[] }>('/admin/workflows/validate', { steps: toBeSteps(steps) }),
};

/* ------------------------------------------------------------------ */
/* Users, roles, permission catalogue                                   */
/* ------------------------------------------------------------------ */
interface BeRole { id: string; code: string; name: string; description?: string | null; permissions: string[]; data_scope: DataScope; system?: boolean; active?: boolean; user_count?: number; version?: number; cloned_from?: string | null; updated_at?: string; default_for_new_users?: boolean }
interface BeUser {
  id: string; email: string; username?: string | null; status: string; account_status: AdminUser['status']; mfa_enabled?: boolean; name?: string | null; invite?: AdminUser['invite'];
  last_login_at?: string | null; password_reset_sent_at?: string | null; created_at?: string | null; version?: number;
  roles: { role_id: string; code: string; name: string; system: boolean; data_scope?: DataScope; scope?: { data_scope?: DataScope | null; facility_ids?: string[] } }[];
  employee: AdminUser['employee'];
}
const SCOPE_RANK: DataScope[] = ['self', 'team', 'department', 'facility', 'all'];

export const toRole = (r: BeRole): AdminRole => ({
  id: r.system ? r.code : r.id, code: r.code, name: r.name, description: r.description ?? null, system: !!r.system, permissions: r.permissions,
  data_scope: r.data_scope, facility_scope: [], active: r.active !== false, user_count: r.user_count ?? 0, version: r.version ?? 1,
  cloned_from: r.cloned_from ?? null, updated_at: r.updated_at, default_for_new_users: !!r.default_for_new_users,
});

export function toUser(u: BeUser): AdminUser {
  const scopes = u.roles.map((r) => r.scope?.data_scope ?? r.data_scope ?? 'self');
  return {
    id: u.id, username: u.username || u.email, email: u.email, employee: u.employee, name: u.name ?? u.employee?.name ?? null, invite: u.invite ?? null,
    roles: u.roles.filter((r) => r.system).map((r) => r.code as RoleCode),
    custom_role_ids: u.roles.filter((r) => !r.system).map((r) => r.role_id),
    role_labels: u.roles.map((r) => r.name),
    data_scope: (u.roles.find((r) => r.scope?.data_scope)?.scope?.data_scope as DataScope) ?? scopes.reduce<DataScope>((w, s) => (SCOPE_RANK.indexOf(s) > SCOPE_RANK.indexOf(w) ? s : w), 'self'),
    facility_scope: [...new Set(u.roles.flatMap((r) => r.scope?.facility_ids ?? []))],
    status: u.account_status, mfa_enabled: !!u.mfa_enabled, last_login_at: u.last_login_at ?? null,
    password_reset_sent_at: u.password_reset_sent_at ?? null, created_at: u.created_at ?? null, version: u.version ?? 1,
  };
}

export interface FeAssignment { roles: string[]; custom_role_ids: string[]; data_scope: string; facility_scope: string[] }
const toBeAssignments = (a: FeAssignment) =>
  [...a.roles, ...a.custom_role_ids].map((role_id) => ({ role_id, data_scope: a.data_scope === 'team' ? 'department' : a.data_scope || null, facility_ids: a.facility_scope ?? [] }));

export const beUsers = {
  list: async (p: { q?: string; status?: string; role?: string; facility_id?: string; page?: number; page_size?: number }) => {
    const page = await get<Paginated<BeUser>>('/admin/users', p);
    return { ...page, items: page.items.map(toUser) };
  },
  create: async (b: FeAssignment & { employee_id: string; username: string; email: string; mfa_enabled?: boolean }) =>
    toUser(await post<BeUser>('/admin/users', { email: b.email, username: b.username || undefined, employee_id: b.employee_id, mfa_enabled: !!b.mfa_enabled, roles: toBeAssignments(b) })),
  assignRoles: async (id: string, b: FeAssignment) => toUser(await put<BeUser>(`/admin/users/${id}/roles`, toBeAssignments(b))),
  setStatus: async (id: string, b: { status: AdminUser['status']; reason?: string }) =>
    toUser((await post<{ user: BeUser }>(`/admin/users/${id}/status`, { status: b.status, reason: b.reason })).user),
  resetPassword: async (id: string) => {
    const r = await post<{ ok: boolean; delivered_to: string; one_time_login?: OneTimeLogin }>(`/admin/users/${id}/reset-password`);
    return { ok: r.ok, login: r.one_time_login, message: `Temporary password sent to ${r.delivered_to}; it must be changed at next sign-in.` };
  },
  setMfa: async (id: string, b: { enabled: boolean; version: number }) => toUser(await post<BeUser>(`/admin/users/${id}/mfa`, { enabled: b.enabled })),
};

export const beRoles = {
  list: async () => (await get<BeRole[]>('/admin/roles')).map(toRole),
  one: async (id: string) => {
    const r = await get<BeRole & { users: { id: string; username: string; name: string; status: string }[] }>(`/admin/roles/${id}`);
    return { ...toRole(r), users: r.users };
  },
  create: async (b: Partial<AdminRole> & { clone_from?: string }) =>
    toRole(await post<BeRole>('/admin/roles', { name: b.name, description: b.description || null, permissions: b.permissions ?? [], data_scope: b.data_scope === 'team' ? 'department' : b.data_scope ?? 'self', clone_from: b.clone_from, default_for_new_users: !!b.default_for_new_users })),
  update: async (id: string, b: Partial<AdminRole>) =>
    toRole(await patch<BeRole>(`/admin/roles/${id}`, clean({ name: b.name, description: b.description ?? undefined, permissions: b.permissions, data_scope: b.data_scope === 'team' ? 'department' : b.data_scope, active: b.active, default_for_new_users: b.default_for_new_users, version: b.version }))),
};

const SENSITIVE_BE = /^(user\.|role\.|sso\.|settings\.|audit\.export|payroll\.(run|disburse)|bankdetail\.|employee\.view\.sensitive|reimbursement\.pay|employee\.lifecycle|attendance\.lock)/;
const GROUP_LABELS: Record<string, string> = { admin: 'Company administration', core_hr: 'Core HR', extended: 'Separation, travel, claims & services' };

export async function bePermissionCatalogue(): Promise<PermissionCatalogue> {
  const r = await get<{ modules: Record<string, Record<string, string>>; grantor_permissions: string[] }>('/admin/permissions');
  return {
    modules: Object.entries(r.modules).map(([module, perms]) => ({
      module, label: GROUP_LABELS[module] ?? titleCase(module),
      permissions: Object.keys(perms).sort().map((code) => ({ code, module, action: code, label: perms[code], sensitive: SENSITIVE_BE.test(code) })),
    })),
    grantor_permissions: r.grantor_permissions,
  };
}

/* ------------------------------------------------------------------ */
/* Settings, integrations                                               */
/* ------------------------------------------------------------------ */
const SETTINGS_SECTIONS = ['branding', 'localisation', 'fiscal_year', 'employee_code', 'security'] as const;

function toSettings(stored: Record<string, unknown>): SystemSettings {
  const base = seedSettings()[0]!; // shape + defaults until a section is saved
  const out: SystemSettings = { version: 1, branding: base.branding, localisation: base.localisation, fiscal_year: base.fiscal_year, employee_code: base.employee_code, security: base.security };
  SETTINGS_SECTIONS.forEach((s) => {
    if (stored[s] && typeof stored[s] === 'object') (out as any)[s] = { ...(base as any)[s], ...(stored[s] as object) };
  });
  return out;
}

export const beSettings = {
  get: async () => toSettings(await get<Record<string, unknown>>('/admin/settings')),
  save: async (section: string, value: unknown) => toSettings(await put<Record<string, unknown>>('/admin/settings', { [section]: value })),
};

interface BeIntegration { id: string; type: Integration['type']; name: string; provider?: string | null; config?: Record<string, unknown>; active?: boolean; status?: string; secret_set?: boolean; last_checked_at?: string | null; last_error?: string | null; version?: number }

export const toIntegration = (i: BeIntegration): Integration => ({
  id: i.id, type: i.type, name: i.name, provider: i.provider ?? String(i.config?.provider ?? i.name), enabled: i.active !== false,
  status: i.active === false ? 'disabled' : (['healthy', 'degraded', 'failing'].includes(i.status ?? '') ? i.status : 'degraded') as Integration['status'],
  config: Object.fromEntries(Object.entries(i.config ?? {}).map(([k, v]) => [k, String(v ?? '')])), secret_set: !!i.secret_set,
  last_checked_at: i.last_checked_at ?? null, last_error: i.last_error ?? null, queued: 0, version: i.version ?? 1,
});

export const beIntegrations = {
  list: async () => (await get<BeIntegration[]>('/admin/integrations')).map(toIntegration),
  update: async (id: string, b: { config?: Record<string, string>; secret?: string; enabled?: boolean; provider?: string; version: number }) =>
    toIntegration(await patch<BeIntegration>(`/admin/integrations/${id}`, clean({ config: b.config, secret: b.secret || undefined, active: b.enabled, provider: b.provider, version: b.version }))),
  test: async (id: string) => {
    const r = await post<{ ok: boolean; message: string; integration: BeIntegration }>(`/admin/integrations/${id}/test`);
    return { ...r, integration: toIntegration(r.integration) };
  },
};

/* ------------------------------------------------------------------ */
/* Custom fields                                                        */
/* ------------------------------------------------------------------ */
interface BeCustomField {
  id: string; entity_type: string; field_key: string; label: string; data_type: string; required: boolean;
  options: ({ code: string; label: string } | string)[]; options_ref?: string | null; validation_rule?: CustomField['validation'];
  help_text?: string | null; section?: string | null; visibility_roles?: string[]; editable_roles?: string[]; sort_order: number;
  active: boolean; version: number; updated_at?: string;
}

export const toCustomField = (f: BeCustomField): CustomField => ({
  id: f.id, entity_type: f.entity_type, field_key: f.field_key, label: f.label, data_type: f.data_type as CustomField['data_type'],
  required: f.required, options: (f.options ?? []).map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: o.code, label: o.label })),
  options_ref: f.options_ref ?? null, validation: f.validation_rule ?? {}, help_text: f.help_text ?? null, section: f.section ?? null,
  visible_roles: f.visibility_roles ?? [], editable_roles: f.editable_roles ?? [], sort_order: f.sort_order, active: f.active,
  version: f.version, updated_at: f.updated_at,
});

export function toBeCustomField(b: Partial<CustomField>) {
  const validation = b.validation ? Object.fromEntries(Object.entries(b.validation).filter(([, v]) => v !== null && v !== '' && v !== undefined)) : undefined;
  return clean({
    entity_type: b.entity_type, field_key: b.field_key, label: b.label, data_type: b.data_type, required: b.required,
    options: b.options?.map((o) => ({ code: o.value, label: o.label })), options_ref: b.options_ref ?? undefined, validation_rule: validation,
    help_text: b.help_text ?? undefined, section: b.section ?? undefined, visibility_roles: b.visible_roles, editable_roles: b.editable_roles,
    sort_order: b.sort_order === undefined ? undefined : Number(b.sort_order), active: b.active, version: b.version,
  });
}

/* ------------------------------------------------------------------ */
/* Directors contact book: visibility tiers ↔ role lists                */
/* ------------------------------------------------------------------ */
const LEADERSHIP_ROLES = ['hr_manager', 'hr_executive', 'payroll_officer', 'department_head'];
const ADMIN_ONLY = ['super_admin']; // directory.manage holders always see everything
const tierRoles = (t: VisibilityTier) => (t === 'all' ? [] : t === 'leadership' ? LEADERSHIP_ROLES : ADMIN_ONLY);
const rolesTier = (roles?: string[] | null): VisibilityTier => (!roles?.length ? 'all' : roles.some((r) => LEADERSHIP_ROLES.includes(r)) ? 'leadership' : 'admin');
const DEFAULT_FV: Record<DirectorField, VisibilityTier> = { official_email: 'all', official_phone: 'all', mobile: 'admin', office_location: 'all', assistant: 'all', notes: 'admin' };

interface BeDirector {
  id: string; name: string; designation: string; company?: string | null; department?: string | null; official_email?: string | null;
  official_phone?: string | null; mobile?: string | null; office_location?: string | null; assistant_name?: string | null; notes?: string | null;
  visibility: 'all' | 'restricted'; visible_roles?: string[]; field_visibility?: Record<string, string[]> | null; active: boolean;
  sort_order?: number; version?: number; hidden_fields?: string[]; updated_at?: string;
}

export function viewerTier(): VisibilityTier {
  const u = useAuth.getState().user;
  const perms = new Set(u?.permissions ?? []);
  if (perms.has('*') || perms.has('admin.directors.manage')) return 'admin';
  return (u?.roles ?? []).some((r) => r === 'super_admin' || LEADERSHIP_ROLES.includes(r)) ? 'leadership' : 'all';
}

export function toDirector(d: BeDirector): DirectorContact {
  const fv = Object.fromEntries(DIRECTOR_FIELDS.map((f) => {
    const own = d.field_visibility?.[f === 'assistant' ? 'assistant_name' : f];
    return [f, own !== undefined ? rolesTier(own) : DEFAULT_FV[f]];
  })) as Record<DirectorField, VisibilityTier>;
  return {
    id: d.id, name: d.name, designation: d.designation, company: d.company ?? '', department: d.department ?? null,
    official_email: d.official_email ?? null, official_phone: d.official_phone ?? null, mobile: d.mobile ?? null,
    office_location: d.office_location ?? null, assistant: d.assistant_name ?? null, notes: d.notes ?? null,
    visibility: d.visibility === 'all' ? 'all' : rolesTier(d.visible_roles?.length ? d.visible_roles : ADMIN_ONLY),
    field_visibility: fv, active: d.active, sort_order: d.sort_order ?? 100, version: d.version ?? 1, updated_at: d.updated_at,
    hidden_fields: (d.hidden_fields ?? []).map((f) => (f === 'assistant_name' ? 'assistant' : f)).filter((f): f is DirectorField => (DIRECTOR_FIELDS as readonly string[]).includes(f)),
  };
}

export function toBeDirector(b: Partial<DirectorContact>) {
  const blank = (v: string | null | undefined) => (v === undefined ? undefined : v || null);
  const fv = b.field_visibility
    ? Object.fromEntries(Object.entries(b.field_visibility).flatMap(([f, t]) => (f === 'assistant' ? [['assistant_name', tierRoles(t)], ['assistant_phone', tierRoles(t)]] : [[f, tierRoles(t)]])))
    : undefined;
  return clean({
    name: b.name, designation: b.designation, company: blank(b.company), department: blank(b.department), official_email: blank(b.official_email),
    official_phone: blank(b.official_phone), mobile: blank(b.mobile), office_location: blank(b.office_location), assistant_name: blank(b.assistant),
    notes: blank(b.notes), visibility: b.visibility === undefined ? undefined : b.visibility === 'all' ? 'all' : 'restricted',
    visible_roles: b.visibility === undefined ? undefined : tierRoles(b.visibility), field_visibility: fv, active: b.active,
    sort_order: b.sort_order === undefined ? undefined : Number(b.sort_order), version: b.version,
  });
}

export async function beDirectors(params: { q?: string; admin?: boolean; active?: string }) {
  const page = await get<Paginated<BeDirector>>('/director-contacts', { q: params.q || undefined, include_inactive: params.admin ? true : undefined, page_size: 200 });
  let items = page.items.map(toDirector);
  if (params.admin && params.active === 'true') items = items.filter((d) => d.active);
  if (params.admin && params.active === 'false') items = items.filter((d) => !d.active);
  return { items, viewer_tier: params.admin ? ('admin' as const) : viewerTier() };
}

/* ------------------------------------------------------------------ */
/* Audit                                                                */
/* ------------------------------------------------------------------ */
interface BeAudit { id: string; seq: number; timestamp: string; actor_id: string | null; actor_name?: string; action: string; entity_type: string; entity_id: string | null; before?: unknown; after?: unknown; meta?: unknown; ip?: string | null }

export async function beAuditLog(params: { entity?: string; actor?: string }): Promise<Paginated<AuditEntry>> {
  const page = await get<Paginated<BeAudit>>('/admin/audit', { entity_type: params.entity, actor: params.actor, page_size: 200 });
  return {
    ...page,
    items: page.items.map((a) => ({
      id: a.id, actor_id: a.actor_id ?? 'system', actor_name: a.actor_name ?? a.actor_id ?? 'System', action: a.action, entity: a.entity_type,
      entity_id: a.entity_id ?? '', before: a.before ?? null, after: a.after ?? a.meta ?? null, ip: a.ip ?? undefined, timestamp: a.timestamp,
    })),
  };
}

