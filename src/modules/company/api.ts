import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import type { Payment, SeatRequest, Subscription, SubscriptionState } from '@/modules/platform/api';

export interface PersonRow {
  id: string;
  name: string;
  department: string | null;
  years?: number;
  joined_on?: string;
}

export interface Overview {
  birthdays: PersonRow[];
  anniversaries: PersonRow[];
  new_joiners: PersonRow[];
  /** Absent when the leave module is not available. */
  on_leave_count?: number;
  /** Names only for people who may see other employees' leave. */
  on_leave?: PersonRow[];
}

export interface Account {
  id: string;
  code: string;
  name: string;
  subscription: Subscription;
  subscription_state: SubscriptionState;
  employees: { limit: number | null; used: number; available: number | null };
  support: { email: string; phone: string };
  payments: Payment[];
  requests: SeatRequest[];
}

export interface AccessRules {
  disabled_modules: string[];
  role_blocks: Record<string, string[]>;
  employee_restrictions: string[];
  blocked_states: string[];
  login_window: { enabled: boolean; start: string; end: string; days: number[] };
  allowed_ips: string[];
  version: number;
}

export interface RulesView {
  rules: AccessRules;
  modules: { key: string; name: string; description: string; always_on: boolean; subscribed: boolean }[];
  roles: { code: string; name: string }[];
  restrictable: { key: string; label: string }[];
}

export const companyKeys = { all: ['company'] as const, rules: ['company', 'rules'] as const };

const get = async <T,>(url: string) => (await http.get<T>(url)).data;

export const useOverview = () => useQuery({ queryKey: ['company', 'overview'], queryFn: () => get<Overview>('/company/overview'), staleTime: 5 * 60_000 });
export const useAccount = (enabled: boolean) => useQuery({ queryKey: ['company', 'account'], queryFn: () => get<Account>('/company/account'), enabled });
export const useAccessRules = () => useQuery({ queryKey: companyKeys.rules, queryFn: () => get<RulesView>('/company/access-rules') });
export const useSeatUsage = (enabled: boolean) => useQuery({ queryKey: ['company', 'usage'], queryFn: () => get<{ limit: number | null; used: number; available: number | null }>('/company/usage'), enabled, staleTime: 0 });
