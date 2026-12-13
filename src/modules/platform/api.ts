import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';

export type SubscriptionState = 'active' | 'trial' | 'expired' | 'suspended';

export interface Subscription {
  plan_id?: string | null;
  plan_name?: string;
  billing_cycle?: 'monthly' | 'yearly';
  price_per_employee?: string;
  employee_limit?: number | null;
  status?: string;
  starts_on?: string;
  ends_on?: string | null;
  amount: { net: string; gst_percent: string; gst: string; total: string };
}

export interface Company {
  id: string;
  code: string;
  name: string;
  status: string;
  is_default: boolean;
  contact: { name?: string; email?: string; phone?: string; address?: { line1?: string; city?: string; state?: string; postal_code?: string } };
  modules: string[];
  created_at: string;
  admin_email: string | null;
  version: number;
  subscription_state: SubscriptionState;
  subscription: Subscription;
  employees: { limit: number | null; used: number; available: number | null };
}

export interface Payment {
  id: string;
  invoice_no: string;
  company_id: string;
  company: string;
  plan: string;
  employees: number;
  price_per_employee: string;
  billing_cycle: string;
  net: string;
  gst: string;
  gst_percent: string;
  total: string;
  paid_on: string;
  method: string;
  reference: string;
  period?: { from: string; to: string };
}

export interface AuditRow {
  id: string;
  at: string;
  action: string;
  actor: string | null;
  company: string | null;
  details: Record<string, unknown>;
}

export interface CompanyDetail extends Company {
  payments: Payment[];
  history: AuditRow[];
}

export interface Plan {
  id: string;
  name: string;
  description?: string | null;
  price_per_employee: string;
  billing_cycle: 'monthly' | 'yearly';
  employee_limit: number;
  modules: string[];
  active: boolean;
  version: number;
  company_count?: number;
}

export interface ModuleInfo {
  key: string;
  name: string;
  description: string;
  always_on: boolean;
}

export interface SeatRequest {
  id: string;
  company_id: string;
  company: string;
  current_limit: number;
  employee_limit: number;
  company_note?: string | null;
  status: 'open' | 'approved' | 'declined';
  note?: string | null;
  requested_by: string;
  created_at: string;
  decided_by?: string;
  decided_at?: string;
}

export interface PlatformSettings {
  gst_percent: string;
  trial_days: number;
  support_email: string;
  support_phone: string;
  currency: string;
}

export interface Dashboard {
  companies: number;
  by_state: Partial<Record<SubscriptionState, number>>;
  employees: number;
  monthly_recurring: string;
  currency: string;
  collections: { month: string; amount: string }[];
  expiring: Company[];
  recent: Company[];
  open_requests: number;
}

export interface PlatformAdmin {
  id: string;
  name: string;
  email: string;
  status: 'active' | 'disabled';
  last_login_at: string | null;
}

export interface OneTimeLogin {
  email: string;
  temporary_password: string;
}

const get = async <T,>(url: string, params?: object) => (await http.get<T>(url, { params })).data;
const ROOT = ['platform'] as const;

/** Every Super Admin screen depends on the same few records: refresh them together after a change. */
export const PLATFORM_KEYS = [ROOT];

export const useDashboard = () => useQuery({ queryKey: [...ROOT, 'dashboard'], queryFn: () => get<Dashboard>('/platform/dashboard') });
export const useCompanies = (q = '', status = '') =>
  useQuery({ queryKey: [...ROOT, 'companies', q, status], queryFn: () => get<Company[]>('/platform/companies', { q: q || undefined, status: status || undefined }), placeholderData: (p) => p });
export const useCompany = (id: string) => useQuery({ queryKey: [...ROOT, 'company', id], queryFn: () => get<CompanyDetail>(`/platform/companies/${id}`) });
export const usePlans = () => useQuery({ queryKey: [...ROOT, 'plans'], queryFn: () => get<Plan[]>('/platform/plans') });
export const useModuleCatalogue = () => useQuery({ queryKey: [...ROOT, 'modules'], queryFn: () => get<ModuleInfo[]>('/platform/modules'), staleTime: Infinity });
export const usePayments = (page: number, company_id = '') =>
  useQuery({
    queryKey: [...ROOT, 'payments', page, company_id],
    queryFn: () => get<{ items: Payment[]; total: number; page_size: number }>('/platform/payments', { page, page_size: 20, company_id: company_id || undefined }),
    placeholderData: (p) => p,
  });
export const useRequests = (status: string) => useQuery({ queryKey: [...ROOT, 'requests', status], queryFn: () => get<SeatRequest[]>('/platform/requests', { status }) });
export const usePlatformSettings = () => useQuery({ queryKey: [...ROOT, 'settings'], queryFn: () => get<PlatformSettings>('/platform/settings') });
export const useAdmins = () => useQuery({ queryKey: [...ROOT, 'admins'], queryFn: () => get<PlatformAdmin[]>('/platform/admins') });
export const useAudit = (page: number) =>
  useQuery({ queryKey: [...ROOT, 'audit', page], queryFn: () => get<{ items: AuditRow[]; total: number; page_size: number }>('/platform/audit', { page, page_size: 25 }), placeholderData: (p) => p });
