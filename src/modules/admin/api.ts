/** Typed API functions + React Query hooks for Company Administration. */
import type { OneTimeLogin } from '@/components/OneTimeLoginModal';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { toast } from 'sonner';
import { http, apiErrorCode, apiErrorMessage } from '@/lib/http';
import type { Paginated } from '@/types/common';
import { lookupApi, type Department, type Designation, type EmployeeRef, type Facility, type Grade } from '@/api/lookups';
import { isBackend, viaBackend } from '@/lib/backend';
import { usePermissions } from '@/auth/store';
import {
  beAdminFacilities,
  beAuditLog,
  beDirectors,
  beIntegrations,
  beOrg,
  bePermissionCatalogue,
  bePolicies,
  bePolicyMeta,
  bePolicyWrite,
  beResolvePolicy,
  beRoles,
  beSaveFacility,
  beSettings,
  beUsers,
  beWorkflows,
  toBeCustomField,
  toBeDirector,
  toCustomField,
  toDirector,
} from './be';
import type {
  AdminRole,
  AdminSummary,
  AdminUser,
  AuditEntry,
  CustomField,
  DirectorContact,
  FacilitySetup,
  FacilitySetupStatus,
  HolidayCalendarRef,
  ImpactReport,
  Integration,
  MasterType,
  MasterValue,
  MergeField,
  PermissionCatalogue,
  Policy,
  PolicyMeta,
  PolicyResolution,
  RetentionRule,
  SettingsSection,
  SsoConfig,
  SystemSettings,
  Template,
  TemplateEvent,
  VisibilityTier,
  WorkflowDefinition,
  WorkflowIssue,
  WorkflowStep,
  WorkflowVersion,
} from './types';

/* ------------------------------------------------------------------ */
/* Keys                                                                */
/* ------------------------------------------------------------------ */
export const K = {
  summary: ['admin', 'summary'] as const,
  setup: ['admin', 'facility-setup'] as const,
  calendars: ['admin', 'calendars'] as const,
  masters: ['admin', 'masters'] as const,
  policies: ['admin', 'policies'] as const,
  workflows: ['admin', 'workflows'] as const,
  templates: ['admin', 'templates'] as const,
  users: ['admin', 'users'] as const,
  roles: ['admin', 'roles'] as const,
  permissions: ['admin', 'permissions'] as const,
  settings: ['admin', 'settings'] as const,
  sso: ['admin', 'sso'] as const,
  integrations: ['admin', 'integrations'] as const,
  retention: ['admin', 'retention'] as const,
  customFields: ['admin', 'custom-fields'] as const,
  directors: ['director-contacts'] as const,
  audit: ['audit-log'] as const,
  org: ['org'] as const,
};

/* ------------------------------------------------------------------ */
/* Mutation helper with optimistic-concurrency handling                */
/* ------------------------------------------------------------------ */
export const isConflict = (err: unknown) => apiErrorCode(err) === 'VERSION_CONFLICT';

/** field_errors from a 422 response (for react-hook-form setError). */
export function fieldErrorsOf(err: unknown): Record<string, string> {
  return ((err as any)?.response?.data?.error?.field_errors as Record<string, string> | undefined) ?? {};
}

/**
 * Like useApiMutation, but a 409 VERSION_CONFLICT shows "Someone else changed this — reload"
 * with a Reload action that refetches the affected queries instead of a generic error toast.
 */
export function useAdminMutation<TVars, TData = unknown>(
  fn: (vars: TVars) => Promise<TData>,
  opts: {
    success?: string | ((d: TData, v: TVars) => string);
    invalidate?: QueryKey[];
    onSuccess?: (d: TData, v: TVars) => void;
    onError?: (err: unknown) => void;
    /** Error codes the caller renders inline (no toast). */
    quietCodes?: string[];
  } = {},
) {
  const qc = useQueryClient();
  const refresh = () => opts.invalidate?.forEach((k) => qc.invalidateQueries({ queryKey: k }));
  return useMutation({
    mutationFn: fn,
    onSuccess: (data, vars) => {
      refresh();
      qc.invalidateQueries({ queryKey: K.summary });
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(data, vars) : opts.success);
      opts.onSuccess?.(data, vars);
    },
    onError: (err) => {
      const code = apiErrorCode(err);
      if (code === 'VERSION_CONFLICT') {
        toast.error('Someone else changed this — reload', {
          description: 'Your changes were not saved. Reload to get the latest version, then re-apply your edit.',
          action: { label: 'Reload', onClick: refresh },
          duration: 10000,
        });
      } else if (!code || !opts.quietCodes?.includes(code)) {
        toast.error(apiErrorMessage(err));
      }
      opts.onError?.(err);
    },
  });
}

const get = async <T>(url: string, params?: Record<string, unknown>) => (await http.get<T>(url, { params })).data;
const post = async <T>(url: string, body?: unknown) => (await http.post<T>(url, body)).data;
const patch = async <T>(url: string, body?: unknown) => (await http.patch<T>(url, body)).data;
const put = async <T>(url: string, body?: unknown) => (await http.put<T>(url, body)).data;
const del = async <T>(url: string) => (await http.delete<T>(url)).data;

/* ------------------------------------------------------------------ */
/* Summary / impact / facility setup                                   */
/* ------------------------------------------------------------------ */
export const useAdminSummary = () => useQuery({ queryKey: K.summary, queryFn: () => get<AdminSummary>('/admin/summary') });

export const fetchImpact = (entity: ImpactReport['entity'], id: string) => get<ImpactReport>(`/admin/impact/${entity}/${id}`);

export const useFacilitySetupStatus = () => useQuery({ queryKey: [...K.setup, 'status'], queryFn: () => get<FacilitySetupStatus[]>('/admin/facilities/setup-status') });
export const useFacilitySetup = (id?: string) =>
  useQuery({ queryKey: [...K.setup, id], queryFn: () => get<FacilitySetup>(`/admin/facilities/${id}/setup`), enabled: !!id });
export const useHolidayCalendars = () => useQuery({ queryKey: K.calendars, queryFn: () => get<HolidayCalendarRef[]>('/admin/holiday-calendars'), staleTime: 5 * 60_000 });
export const saveFacilitySetup = (id: string, body: Partial<FacilitySetup>) => put<FacilitySetup>(`/admin/facilities/${id}/setup`, body);

/* ------------------------------------------------------------------ */
/* Org masters — served by Core HR under /org (we only call them)       */
/* ------------------------------------------------------------------ */
export type FacilityInput = Omit<Facility, 'id'> & { version?: number };
/** Capabilities that differ by backend: geo-fences are managed in Attendance (/attendance/geofences) on the real backend. */
export const adminCaps = { inlineGeofence: !isBackend };

/** All facilities (incl. inactive) with version + geo-fence summary for the admin screen. */
export const useAdminFacilities = () =>
  useQuery({ queryKey: [...K.org, 'facilities', 'admin'], queryFn: () => viaBackend(() => lookupApi.facilities(), beAdminFacilities) });

export const orgApi = {
  createFacility: (b: FacilityInput) => viaBackend(() => post<Facility>('/org/facilities', b), () => beSaveFacility(null, b)),
  updateFacility: (id: string, b: Partial<FacilityInput>) => viaBackend(() => patch<Facility>(`/org/facilities/${id}`, b), () => beSaveFacility(id, b)),
  createDepartment: (b: Partial<Department>) => viaBackend(() => post<Department>('/org/departments', b), () => beOrg.department(null, b)),
  updateDepartment: (id: string, b: Partial<Department> & { version?: number }) => viaBackend(() => patch<Department>(`/org/departments/${id}`, b), () => beOrg.department(id, b)),
  createDesignation: (b: Partial<Designation>) => viaBackend(() => post<Designation>('/org/designations', b), () => beOrg.designation(null, b)),
  updateDesignation: (id: string, b: Partial<Designation> & { version?: number }) => viaBackend(() => patch<Designation>(`/org/designations/${id}`, b), () => beOrg.designation(id, b)),
  createGrade: (b: Partial<Grade>) => viaBackend(() => post<Grade>('/org/grades', b), () => beOrg.grade(null, b)),
  updateGrade: (id: string, b: Partial<Grade> & { version?: number }) => viaBackend(() => patch<Grade>(`/org/grades/${id}`, b), () => beOrg.grade(id, b)),
};

/* ------------------------------------------------------------------ */
/* Master data (both the mock and the backend serve /admin/masters + /admin/master/{type})  */
/* ------------------------------------------------------------------ */
const toMasterValue = (v: MasterValue): MasterValue => ({ ...v, in_use_count: v.in_use_count ?? 0, attributes: v.attributes ?? {}, effective_from: v.effective_from ?? '', sort_order: v.sort_order ?? 0 });
export const useMasterTypes = () => useQuery({ queryKey: [...K.masters, 'types'], queryFn: () => get<MasterType[]>('/admin/masters') });
export const useMasterValues = (type: string, params: { q?: string; active?: string }) =>
  useQuery({
    queryKey: [...K.masters, type, params],
    queryFn: async () => {
      const page = await get<Paginated<MasterValue>>(`/admin/master/${type}`, { ...params, active: params.active || undefined, page_size: 200 });
      return { ...page, items: page.items.map(toMasterValue) };
    },
    enabled: !!type,
  });
export const masterApi = {
  create: (type: string, b: Partial<MasterValue>) => post<MasterValue>(`/admin/master/${type}`, b),
  update: (type: string, id: string, b: Partial<MasterValue>) => patch<MasterValue>(`/admin/master/${type}/${id}`, b),
  remove: (type: string, id: string) => del(`/admin/master/${type}/${id}`),
};

/* ------------------------------------------------------------------ */
/* Policies                                                            */
/* ------------------------------------------------------------------ */
export const usePolicyMeta = () =>
  useQuery({ queryKey: [...K.policies, 'meta'], queryFn: () => viaBackend(() => get<PolicyMeta>('/admin/policies/meta'), bePolicyMeta), staleTime: 5 * 60_000 });
export const usePolicies = (params: { area?: string; key?: string } = {}) =>
  useQuery({ queryKey: [...K.policies, 'list', params], queryFn: () => viaBackend(() => get<Policy[]>('/admin/policies', params), () => bePolicies(params)) });
export const useResolvePolicy = (params: { key?: string; employee_id?: string; facility_id?: string; department_id?: string; grade_id?: string; as_of?: string }, enabled: boolean) =>
  useQuery({
    queryKey: [...K.policies, 'resolve', params],
    queryFn: () => viaBackend(() => get<PolicyResolution>('/admin/policies/resolve', params), () => beResolvePolicy(params)),
    enabled: enabled && !!params.key,
  });
export const policyApi = {
  create: (b: Partial<Policy> & { base_version?: number }) => viaBackend(() => post<Policy>('/admin/policies', b), () => bePolicyWrite.create(b)),
  update: (id: string, b: Partial<Policy>) => viaBackend(() => patch<Policy>(`/admin/policies/${id}`, b), () => bePolicyWrite.update(id, b)),
};

/* ------------------------------------------------------------------ */
/* Workflows (backend stores one document per version; be.ts groups them by key = frontend id) */
/* ------------------------------------------------------------------ */
export const useWorkflows = () => useQuery({ queryKey: [...K.workflows, 'list'], queryFn: () => viaBackend(() => get<WorkflowDefinition[]>('/admin/workflows'), beWorkflows.list) });
export const useWorkflow = (id?: string) =>
  useQuery({ queryKey: [...K.workflows, id], queryFn: () => viaBackend(() => get<WorkflowDefinition>(`/admin/workflows/${id}`), () => beWorkflows.one(id!)), enabled: !!id });
export const useWorkflowVersions = (id?: string) =>
  useQuery({ queryKey: [...K.workflows, id, 'versions'], queryFn: () => viaBackend(() => get<WorkflowVersion[]>(`/admin/workflows/${id}/versions`), () => beWorkflows.versions(id!)), enabled: !!id });
export const workflowApi = {
  create: (b: Partial<WorkflowDefinition>) => viaBackend(() => post<WorkflowDefinition>('/admin/workflows', b), () => beWorkflows.create(b)),
  save: (id: string, b: Partial<WorkflowDefinition>) => viaBackend(() => patch<WorkflowDefinition>(`/admin/workflows/${id}`, b), () => beWorkflows.save(id, b)),
  validate: (steps: WorkflowStep[]) => viaBackend(() => post<{ valid: boolean; issues: WorkflowIssue[] }>('/admin/workflows/validate', { steps }), () => beWorkflows.validate(steps)),
  publish: (id: string, b: { version: number; notes?: string }) => viaBackend(() => post<WorkflowDefinition>(`/admin/workflows/${id}/publish`, b), () => beWorkflows.publish(id, b)),
  restore: (id: string, b: { version: number; restore_version: number }) => viaBackend(() => post<WorkflowDefinition>(`/admin/workflows/${id}/restore`, b), () => beWorkflows.restore(id, b)),
};

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */
export const useTemplates = (params: { kind?: string; channel?: string; status?: string; q?: string }) =>
  useQuery({ queryKey: [...K.templates, 'list', params], queryFn: () => get<Paginated<Template>>('/admin/templates', params) });
export const useTemplate = (id?: string) => useQuery({ queryKey: [...K.templates, id], queryFn: () => get<Template>(`/admin/templates/${id}`), enabled: !!id && id !== 'new' });
export const useMergeFields = () =>
  useQuery({ queryKey: [...K.templates, 'merge-fields'], queryFn: () => get<{ fields: MergeField[]; events: TemplateEvent[] }>('/admin/templates/merge-fields'), staleTime: 10 * 60_000 });
export const templateApi = {
  create: (b: Partial<Template>) => post<Template>('/admin/templates', b),
  update: (id: string, b: Partial<Template>) => patch<Template>(`/admin/templates/${id}`, b),
  activate: (id: string, version: number) => post<Template>(`/admin/templates/${id}/activate`, { version }),
  testSend: (id: string) => post<{ ok: boolean; message: string }>(`/admin/templates/${id}/test-send`),
};

/* ------------------------------------------------------------------ */
/* Users & roles                                                       */
/* ------------------------------------------------------------------ */
export const useAdminUsers = (params: { q?: string; status?: string; role?: string; facility_id?: string; page?: number; page_size?: number }) =>
  useQuery({ queryKey: [...K.users, 'list', params], queryFn: () => viaBackend(() => get<Paginated<AdminUser>>('/admin/users', params), () => beUsers.list(params)), placeholderData: (p) => p });
export const useEligibleEmployees = (q: string, enabled: boolean) =>
  useQuery({
    queryKey: [...K.users, 'eligible', q],
    queryFn: () =>
      get<(EmployeeRef & { work_email: string; status: string; facility_id: string; emails?: { kind: 'official' | 'personal'; email: string }[] })[]>('/admin/users/eligible-employees', { q }),
    enabled,
  });

/** Invitation to set a password (backend only). */
export interface UserInvite {
  id: string;
  user_id: string;
  email: string;
  name: string | null;
  kind: 'employee' | 'user';
  employee_id: string | null;
  employee_code: string | null;
  status: 'pending' | 'expired' | 'accepted' | 'revoked';
  roles: { role_id: string; code: string; name: string }[];
  expires_at: string;
  created_at: string | null;
  last_sent_at: string | null;
  sent_count: number;
  accepted_at: string | null;
  revoked_at: string | null;
  invited_by: string | null;
}
export const useInvites = (status: string, enabled = true) =>
  useQuery({ queryKey: [...K.users, 'invites', status], queryFn: () => get<UserInvite[]>('/admin/users/invites', { status }), enabled: isBackend && enabled });
export const inviteApi = {
  send: (b: { employee_id?: string; email: string; name?: string; role_id?: string }) =>
    post<{ user: { id: string }; invite: UserInvite; invite_link?: string }>('/admin/users/invite', b),
  resend: (id: string) => post<{ ok: boolean; invite: UserInvite; invite_link?: string }>(`/admin/users/invites/${id}/resend`),
  revoke: (id: string) => post<{ ok: boolean }>(`/admin/users/invites/${id}/revoke`),
};
export interface RoleAssignment {
  roles: string[];
  custom_role_ids: string[];
  data_scope: string;
  facility_scope: string[];
  version?: number;
}
export const userApi = {
  create: (b: RoleAssignment & { employee_id: string; username: string; email: string; mfa_enabled?: boolean }) =>
    viaBackend(() => post<AdminUser>('/admin/users', b), () => beUsers.create(b)),
  assignRoles: (id: string, b: RoleAssignment) => viaBackend(() => put<AdminUser>(`/admin/users/${id}/roles`, b), () => beUsers.assignRoles(id, b)),
  setStatus: (id: string, b: { status: AdminUser['status']; reason?: string; version: number }) =>
    viaBackend(() => post<AdminUser>(`/admin/users/${id}/status`, b), () => beUsers.setStatus(id, b)),
  resetPassword: (id: string) => viaBackend(() => post<{ ok: boolean; message: string; login?: OneTimeLogin }>(`/admin/users/${id}/reset-password`), () => beUsers.resetPassword(id)),
  setMfa: (id: string, b: { enabled: boolean; version: number }) => viaBackend(() => post<AdminUser>(`/admin/users/${id}/mfa`, b), () => beUsers.setMfa(id, b)),
};

export const useRoles = () => useQuery({ queryKey: [...K.roles, 'list'], queryFn: () => viaBackend(() => get<AdminRole[]>('/admin/roles'), beRoles.list) });
export const useRole = (id?: string) =>
  useQuery({
    queryKey: [...K.roles, id],
    queryFn: () => viaBackend(() => get<AdminRole & { users: { id: string; username: string; name: string; status: string }[] }>(`/admin/roles/${id}`), () => beRoles.one(id!)),
    enabled: !!id && id !== 'new',
  });
export const usePermissionCatalogue = () =>
  useQuery({ queryKey: K.permissions, queryFn: () => viaBackend(() => get<PermissionCatalogue>('/admin/permissions'), bePermissionCatalogue), staleTime: 5 * 60_000 });
/** Codes the signed-in admin may grant (backend: real permission keys from /admin/permissions). */
export function useGrantorPermissions(): Set<string> {
  const { perms } = usePermissions();
  const cat = usePermissionCatalogue();
  return isBackend ? new Set(cat.data?.grantor_permissions ?? []) : perms;
}
export const roleApi = {
  create: (b: Partial<AdminRole> & { clone_from?: string }) => viaBackend(() => post<AdminRole>('/admin/roles', b), () => beRoles.create(b)),
  update: (id: string, b: Partial<AdminRole>) => viaBackend(() => patch<AdminRole>(`/admin/roles/${id}`, b), () => beRoles.update(id, b)),
  remove: (id: string) => del(`/admin/roles/${id}`),
};

/* ------------------------------------------------------------------ */
/* Settings / SSO / integrations / retention                           */
/* ------------------------------------------------------------------ */
export const useSettings = () => useQuery({ queryKey: K.settings, queryFn: () => viaBackend(() => get<SystemSettings>('/admin/settings'), beSettings.get) });
export const saveSettings = <S extends SettingsSection>(section: S, value: SystemSettings[S], version: number) =>
  viaBackend(() => put<SystemSettings>('/admin/settings', { section, value, version }), () => beSettings.save(section, value));

export const useSso = () => useQuery({ queryKey: K.sso, queryFn: () => get<SsoConfig>('/admin/sso') });
export const ssoApi = {
  save: (b: Partial<SsoConfig> & { client_secret?: string; saml_certificate?: string; version: number }) => put<SsoConfig>('/admin/sso', b),
  test: () => post<{ ok: boolean; message: string; at: string }>('/admin/sso/test'),
};

export const useIntegrations = () => useQuery({ queryKey: K.integrations, queryFn: () => viaBackend(() => get<Integration[]>('/admin/integrations'), beIntegrations.list) });
export const integrationApi = {
  update: (id: string, b: { config?: Record<string, string>; secret?: string; enabled?: boolean; provider?: string; version: number }) =>
    viaBackend(() => patch<Integration>(`/admin/integrations/${id}`, b), () => beIntegrations.update(id, b)),
  test: (id: string) => viaBackend(() => post<{ ok: boolean; message: string; integration: Integration }>(`/admin/integrations/${id}/test`), () => beIntegrations.test(id)),
};

export const useRetention = () => useQuery({ queryKey: K.retention, queryFn: () => get<RetentionRule[]>('/admin/retention') });
export const retentionApi = { update: (id: string, b: Partial<RetentionRule>) => patch<RetentionRule>(`/admin/retention/${id}`, b) };

/* ------------------------------------------------------------------ */
/* Custom fields                                                       */
/* ------------------------------------------------------------------ */
export const useCustomFieldEntities = () => useQuery({ queryKey: [...K.customFields, 'entities'], queryFn: () => get<{ value: string; label: string; count: number }[]>('/admin/custom-fields/entities') });
export const useCustomFields = (entity_type?: string) =>
  useQuery({
    queryKey: [...K.customFields, 'list', entity_type ?? 'all'],
    queryFn: () =>
      viaBackend(
        () => get<CustomField[]>('/admin/custom-fields', { entity_type }),
        async () => (await get<Parameters<typeof toCustomField>[0][]>('/admin/custom-fields', { entity_type, include_inactive: true })).map(toCustomField),
      ),
  });
export const customFieldApi = {
  create: (b: Partial<CustomField>) => viaBackend(() => post<CustomField>('/admin/custom-fields', b), async () => toCustomField(await post<any>('/admin/custom-fields', toBeCustomField(b)))),
  update: (id: string, b: Partial<CustomField>) =>
    viaBackend(() => patch<CustomField>(`/admin/custom-fields/${id}`, b), async () => toCustomField(await patch<any>(`/admin/custom-fields/${id}`, toBeCustomField(b)))),
};

/* ------------------------------------------------------------------ */
/* Directors contact book                                              */
/* ------------------------------------------------------------------ */
export const useDirectors = (params: { q?: string; admin?: boolean; active?: string }) =>
  useQuery({
    queryKey: [...K.directors, params],
    queryFn: () =>
      viaBackend(
        () => get<{ items: DirectorContact[]; viewer_tier: VisibilityTier }>('/director-contacts', { ...params, admin: params.admin ? 'true' : undefined }),
        () => beDirectors(params),
      ),
  });
export const directorApi = {
  create: (b: Partial<DirectorContact>) => viaBackend(() => post<DirectorContact>('/director-contacts', b), async () => toDirector(await post<any>('/director-contacts', toBeDirector(b)))),
  update: (id: string, b: Partial<DirectorContact>) =>
    viaBackend(() => patch<DirectorContact>(`/director-contacts/${id}`, b), async () => toDirector(await patch<any>(`/director-contacts/${id}`, toBeDirector(b)))),
  remove: (id: string) => del(`/director-contacts/${id}`),
};

/* ------------------------------------------------------------------ */
/* Audit                                                               */
/* ------------------------------------------------------------------ */
/** Server filters entity/actor; date & action filters + paging are applied client-side over the latest 200 rows. */
export const useAuditLog = (params: { entity?: string; actor?: string }) =>
  useQuery({ queryKey: [...K.audit, params], queryFn: () => viaBackend(() => get<Paginated<AuditEntry>>('/audit-log', { ...params, page_size: 200 }), () => beAuditLog(params)) });
export const recordAuditExport = (b: { filters: Record<string, string>; rows: number; sha256: string }) => post('/admin/audit/export', b);
