/** Company Settings screens (ticket categories, employee types, emp ID, sub departments, leave disable,
 *  HR letters, payslip templates, branding, custom domain, support access): types and React Query hooks. */
import { useQuery } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import type { Paginated } from '@/types/common';

const get = async <T>(url: string, params?: Record<string, unknown>) => (await http.get<T>(url, { params })).data;
const post = async <T>(url: string, body?: unknown) => (await http.post<T>(url, body ?? {})).data;
const put = async <T>(url: string, body?: unknown) => (await http.put<T>(url, body ?? {})).data;
const patch = async <T>(url: string, body?: unknown) => (await http.patch<T>(url, body ?? {})).data;

export const SK = {
  root: ['company', 'settings'] as const,
  ticketCategories: ['company', 'settings', 'ticket-categories'] as const,
  ticketTeams: ['company', 'settings', 'ticket-teams'] as const,
  employmentTypes: ['company', 'settings', 'employment-types'] as const,
  adminSettings: ['company', 'settings', 'admin-settings'] as const,
  departments: ['company', 'settings', 'departments'] as const,
  facilities: ['company', 'settings', 'facilities'] as const,
  blackouts: ['company', 'settings', 'blackouts'] as const,
  leaveTypes: ['company', 'settings', 'leave-types'] as const,
  letterTypes: ['company', 'settings', 'letter-types'] as const,
  letterTemplates: ['company', 'settings', 'letter-templates'] as const,
  stamp: ['company', 'settings', 'stamp'] as const,
  issued: ['company', 'settings', 'issued'] as const,
  domain: ['company', 'settings', 'domain'] as const,
  support: ['company', 'settings', 'support-access'] as const,
};

/* ---- ticket categories (Issue types / Employee feedback categories) ---- */
export type TicketKind = 'it' | 'hr' | 'general' | 'complaint' | 'feedback';

export interface Subcategory {
  code: string;
  name: string;
  team_code?: string | null;
}

export interface TicketCategory {
  id: string;
  code: string;
  name: string;
  kind: TicketKind;
  team_code: string;
  subcategories: Subcategory[];
  default_priority: string;
  sla_hours?: Record<string, number> | null;
  hr_private?: boolean;
  allow_anonymous?: boolean;
  active: boolean;
}

export interface TicketTeam {
  id: string;
  code: string;
  name: string;
  private?: boolean;
  active?: boolean;
}

export interface CategoryInput {
  code: string;
  name: string;
  kind: TicketKind;
  team_code: string;
  subcategories: Subcategory[];
  default_priority: string;
  sla_hours: Record<string, number> | null;
  hr_private: boolean;
  allow_anonymous: boolean;
}

export const useTicketCategories = (kinds: TicketKind[]) =>
  useQuery({ queryKey: [...SK.ticketCategories, kinds.join(',')], queryFn: () => get<TicketCategory[]>('/ticket-categories', { kind: kinds.join(','), include_inactive: true }) });
export const useTicketTeams = () => useQuery({ queryKey: SK.ticketTeams, queryFn: () => get<TicketTeam[]>('/admin/ticket-teams') });

export const useSaveCategory = () =>
  useApiMutation(
    (b: { id?: string } & Partial<CategoryInput> & { active?: boolean }) => {
      const { id, ...rest } = b;
      if (id) {
        const { code: _c, kind: _k, ...changes } = rest;
        return patch<TicketCategory>(`/admin/ticket-categories/${id}`, changes);
      }
      return post<TicketCategory>('/admin/ticket-categories', rest);
    },
    { success: (c) => `${c.name} saved`, invalidate: [SK.ticketCategories], silentError: true },
  );

/* ---- employment types ---- */
export interface MasterValue {
  id: string;
  type: string;
  code: string;
  label: string;
  description?: string | null;
  active: boolean;
  version?: number;
}

export const useEmploymentTypeValues = () =>
  useQuery({ queryKey: SK.employmentTypes, queryFn: async () => (await get<Paginated<MasterValue>>('/admin/master/employment_type', { page_size: 200 })).items });

export const useSaveEmploymentType = () =>
  useApiMutation(
    (b: { id?: string; version?: number; code?: string; label?: string; description?: string | null; active?: boolean }) =>
      b.id ? patch<MasterValue>(`/admin/master/employment_type/${b.id}`, { active: b.active, label: b.label, description: b.description, version: b.version }) : post<MasterValue>('/admin/master/employment_type', { code: b.code, label: b.label, description: b.description, active: b.active ?? true }),
    { invalidate: [SK.employmentTypes, ['admin', 'masters']], silentError: true },
  );

/* ---- /admin/settings (employee code, payslip template) ---- */
export interface EmployeeCodeSetting {
  pattern: string;
  padding: number;
  next_seq: number;
  auto?: boolean;
}

export type AdminSettings = Record<string, unknown> & {
  employee_code?: EmployeeCodeSetting;
  payslip_template?: { template?: string };
};

export const useAdminSettings = () => useQuery({ queryKey: SK.adminSettings, queryFn: () => get<AdminSettings>('/admin/settings') });

export const useSaveAdminSettings = (success?: string) =>
  useApiMutation((b: Partial<AdminSettings>) => put<AdminSettings>('/admin/settings', b), {
    success,
    invalidate: [SK.adminSettings, ['admin', 'settings']],
    silentError: true,
  });

/* ---- departments ---- */
export interface Dept {
  id: string;
  name: string;
  code: string;
  facility_id: string;
  type: string;
  parent_department_id?: string | null;
  active: boolean;
  version?: number;
  headcount?: number;
}

export interface FacilityRef {
  id: string;
  name: string;
  code?: string;
}

export const useAllDepartments = () => useQuery({ queryKey: SK.departments, queryFn: async () => (await get<Paginated<Dept>>('/org/departments', { page_size: 200 })).items });
export const useOrgFacilities = () => useQuery({ queryKey: SK.facilities, queryFn: () => get<FacilityRef[]>('/org/facilities') });

export const useSaveDepartment = () =>
  useApiMutation(
    (b: { id?: string; version?: number; name?: string; code?: string; facility_id?: string; type?: string; parent_department_id?: string | null; active?: boolean }) => {
      const { id, version, ...rest } = b;
      return id ? patch<Dept>(`/org/departments/${id}`, { active: rest.active, version }) : post<Dept>('/org/departments', rest);
    },
    { invalidate: [SK.departments, ['org']], silentError: true },
  );

/* ---- leave disable ---- */
export interface Blackout {
  id: string;
  name: string;
  from_date: string;
  to_date: string;
  leave_type_codes: string[];
  department_ids: string[];
  facility_id?: string | null;
  reason?: string | null;
  active: boolean;
}

export type BlackoutInput = Omit<Blackout, 'id' | 'active'>;

export interface LeaveTypeRef {
  id: string;
  code: string;
  name: string;
  active?: boolean;
}

export const useBlackouts = () => useQuery({ queryKey: SK.blackouts, queryFn: () => get<Blackout[]>('/leave/blackouts') });
export const useLeaveTypeRefs = () => useQuery({ queryKey: SK.leaveTypes, queryFn: () => get<LeaveTypeRef[]>('/leave/types') });

export const useSaveBlackout = () =>
  useApiMutation(
    (b: { id?: string } & Partial<BlackoutInput> & { active?: boolean }) => {
      const { id, ...rest } = b;
      return id ? patch<Blackout>(`/leave/blackouts/${id}`, rest) : post<Blackout>('/leave/blackouts', rest);
    },
    { success: (b) => `${b.name} saved`, invalidate: [SK.blackouts], silentError: true },
  );

/* ---- HR letters ---- */
export interface LetterType {
  type: string;
  label: string;
  templates: number;
  active: number;
}

export interface DocTemplate {
  id: string;
  name: string;
  doc_type: string | null;
  status: string;
  body?: string;
  merge_fields?: string[];
  updated_at?: string;
}

export interface Mark {
  kind: 'image' | 'text';
  image?: string | null;
  text?: string | null;
  position: 'bottom_left' | 'bottom_center' | 'bottom_right';
}

export interface StampSettings {
  combined: boolean;
  stamp: Mark;
  signature: Mark;
  signatory_name?: string | null;
  signatory_title?: string | null;
}

export interface IssuedLetter {
  id: string;
  employee_id: string;
  employee_name: string | null;
  employee_code: string | null;
  type: string;
  label: string;
  template_name?: string | null;
  created_at: string;
}

/** HR letter type → the short doc_type key the templates API uses. */
export const LETTER_DOC_TYPE: Record<string, string> = {
  increment_letter: 'increment',
  promotion_letter: 'promotion',
  relieving_letter: 'relieving',
  warning_letter: 'warning',
  experience_certificate: 'experience',
  termination_letter: 'termination',
  other_letter: 'other_letter',
};

export const useLetterTypes = () => useQuery({ queryKey: SK.letterTypes, queryFn: () => get<LetterType[]>('/hr-letters/types') });
export const useLetterTemplates = () =>
  useQuery({
    queryKey: SK.letterTemplates,
    queryFn: async () => {
      const keys = new Set(Object.values(LETTER_DOC_TYPE));
      return (await get<Paginated<DocTemplate>>('/admin/templates', { kind: 'document', page_size: 200 })).items.filter((t) => t.doc_type && keys.has(t.doc_type));
    },
  });
export const useStamp = () => useQuery({ queryKey: SK.stamp, queryFn: () => get<StampSettings>('/hr-letters/stamp') });
export const useIssued = () => useQuery({ queryKey: SK.issued, queryFn: () => get<IssuedLetter[]>('/hr-letters/issued') });

export const useCreateLetterTemplate = () =>
  useApiMutation((b: { doc_type: string; name: string; body: string }) => post<DocTemplate>('/admin/templates', { kind: 'document', ...b }), {
    success: 'Template created as a draft',
    invalidate: [SK.letterTemplates, SK.letterTypes, ['admin', 'templates']],
  });

export const useSaveStamp = () =>
  useApiMutation((b: StampSettings) => put<StampSettings>('/hr-letters/stamp', b), { success: 'Stamp and signature saved', invalidate: [SK.stamp], silentError: true });

/** Error thrown by a blob request, with the JSON error envelope read back from the blob. */
export async function blobErrorBody(err: unknown): Promise<{ code?: string; message?: string; details?: Record<string, unknown> } | null> {
  const data = (err as AxiosError)?.response?.data;
  if (data instanceof Blob) {
    try {
      return (JSON.parse(await data.text()) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }).error ?? null;
    } catch {
      return null;
    }
  }
  return ((data as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | undefined)?.error) ?? null;
}

export function saveBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

export function openBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const w = window.open(href, '_blank', 'noopener');
  if (!w) saveBlob(blob, filename);
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

/** Filename from a Content-Disposition header, or the fallback. */
export function fileNameFrom(header: unknown, fallback: string) {
  const m = /filename="?([^";]+)"?/i.exec(String(header ?? ''));
  return m?.[1] ?? fallback;
}

/* ---- custom domain ---- */
export interface DomainView {
  domain: string | null;
  subdomain: string | null;
  status: 'not_set' | 'pending' | 'verified';
  verified_at: string | null;
  last_check: string | null;
  last_error: string | null;
  base_domain: string;
  subdomain_url: string | null;
  records: { type: string; name: string; value: string | null }[];
}

export const useDomain = () => useQuery({ queryKey: SK.domain, queryFn: () => get<DomainView>('/company/domain') });
export const useSaveDomain = () =>
  useApiMutation((b: { domain?: string; subdomain?: string }) => put<DomainView>('/company/domain', b), { success: 'Saved', invalidate: [SK.domain], silentError: true });
export const useVerifyDomain = () => useApiMutation(() => post<DomainView>('/company/domain/verify'), { invalidate: [SK.domain] });

/* ---- support access ---- */
export interface SupportView {
  enabled: boolean;
  until: string | null;
  reason: string | null;
  granted_by: string | null;
  granted_at: string | null;
  history: { action: 'granted' | 'revoked'; by: string; at: string; days: number | null; reason: string | null }[];
}

export const useSupportAccess = () => useQuery({ queryKey: SK.support, queryFn: () => get<SupportView>('/company/support-access') });
export const useSaveSupportAccess = () =>
  useApiMutation((b: { enabled: boolean; days?: number; reason?: string | null }) => put<SupportView>('/company/support-access', b), {
    success: (s) => (s.enabled ? 'Support access granted' : 'Support access revoked'),
    invalidate: [SK.support],
  });

/* ---- branding ---- */
export interface BrandingView {
  color?: string;
  secondary_color?: string;
  app_name?: string | null;
  logo?: string;
}
