/**
 * HR policies (Policies Management). Backend: app/modules/hr_policies (contract section E).
 */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';

export const POLICY_CATEGORIES = ['HR', 'Leave', 'Attendance', 'Code of Conduct', 'IT & Security', 'Health & Safety', 'Payroll', 'Other'];

export interface HrPolicy {
  id: string;
  title: string;
  category: string;
  description?: string | null;
  content?: string | null;
  file?: { name: string; mime?: string; size?: number } | null;
  effective_from?: string | null;
  version?: string | number | null;
  requires_ack: boolean;
  published: boolean;
  ack_count?: number;
  employee_count?: number;
  acknowledged?: boolean;
  updated_at?: string | null;
}

export interface HrPolicyInput {
  title: string;
  category: string;
  description?: string;
  content?: string;
  effective_from?: string;
  version?: string;
  requires_ack: boolean;
  published: boolean;
  /** PDF as a data URL (≤ 5 MB). Omit to keep the current file. */
  file_data?: string;
  file_name?: string;
}

export interface PolicyAck {
  employee_id: string;
  name: string;
  code?: string | null;
  acknowledged_at: string;
}

const ROOT = '/hr-policies';

export const policyKeys = {
  all: ['hr-policies'] as const,
  list: (p: object) => ['hr-policies', 'list', p] as const,
  acks: (id: string) => ['hr-policies', 'acks', id] as const,
};

const unwrap = <T,>(d: T[] | { items: T[] }): T[] => (Array.isArray(d) ? d : d.items ?? []);

export const policiesApi = {
  list: async (p: { q?: string; category?: string }) =>
    unwrap((await http.get<HrPolicy[] | { items: HrPolicy[] }>(ROOT, { params: { q: p.q || undefined, category: p.category || undefined } })).data),
  create: async (body: HrPolicyInput) => (await http.post<HrPolicy>(ROOT, body)).data,
  update: async (id: string, body: Partial<HrPolicyInput>) => (await http.patch<HrPolicy>(`${ROOT}/${id}`, body)).data,
  remove: async (id: string) => {
    await http.delete(`${ROOT}/${id}`);
  },
  acknowledge: async (id: string) => (await http.post(`${ROOT}/${id}/acknowledge`)).data,
  acknowledgements: async (id: string) => unwrap((await http.get<PolicyAck[] | { items: PolicyAck[] }>(`${ROOT}/${id}/acknowledgements`)).data),
  file: async (id: string) => (await http.get<Blob>(`${ROOT}/${id}/file`, { responseType: 'blob' })).data,
};

export const usePolicies = (p: { q?: string; category?: string }) =>
  useQuery({ queryKey: policyKeys.list(p), queryFn: () => policiesApi.list(p), placeholderData: (prev) => prev });

export const usePolicyAcks = (id?: string) =>
  useQuery({ queryKey: policyKeys.acks(id ?? ''), queryFn: () => policiesApi.acknowledgements(id!), enabled: !!id });

export const useSavePolicy = (onSuccess?: () => void) =>
  useApiMutation((v: { id?: string; body: HrPolicyInput }) => (v.id ? policiesApi.update(v.id, v.body) : policiesApi.create(v.body)), {
    success: 'Policy saved',
    invalidate: [policyKeys.all],
    onSuccess,
  });

export const useTogglePublish = () =>
  useApiMutation((v: { id: string; published: boolean }) => policiesApi.update(v.id, { published: v.published }), {
    success: (d) => (d.published ? 'Policy published' : 'Policy unpublished'),
    invalidate: [policyKeys.all],
  });

export const useDeletePolicy = (onSuccess?: () => void) =>
  useApiMutation((id: string) => policiesApi.remove(id), { success: 'Policy deleted', invalidate: [policyKeys.all], onSuccess });

export const useAcknowledgePolicy = () =>
  useApiMutation((id: string) => policiesApi.acknowledge(id), { success: 'Thanks — acknowledgement recorded', invalidate: [policyKeys.all] });

/** Read a file as a data URL (for `file_data`). */
export function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}
