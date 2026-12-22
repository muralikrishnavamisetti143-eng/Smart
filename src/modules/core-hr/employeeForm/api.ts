/** Extra employee-form calls: categories, resume / card parsing, payroll settings, bank, shift, opening leave (real backend). */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { isBackend } from '@/lib/backend';

export const DEFAULT_CATEGORIES = ['Clinical', 'Nursing', 'Paramedical', 'Administrative', 'Support', 'Management'];

export const efKeys = {
  categories: ['employees', 'categories'] as const,
  payrollSettings: (id: string) => ['employees', 'payroll-settings', id] as const,
  bank: (id: string) => ['employees', 'bank-details', id] as const,
  shift: (id: string) => ['employees', 'shift-assignment', id] as const,
  empCode: ['employees', 'emp-code-setting'] as const,
};

/* ---------------- categories ---------------- */
export const useEmployeeCategories = () =>
  useQuery({
    queryKey: efKeys.categories,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      if (!isBackend) return DEFAULT_CATEGORIES;
      try {
        return (await http.get<string[]>('/employees/categories')).data;
      } catch {
        return DEFAULT_CATEGORIES;
      }
    },
  });

/* ---------------- employee code auto generation (Company Settings → Emp ID) ---------------- */
/** true = IDs are generated on activation (manual code optional). Unknown / no access → assume generated. */
export const useEmpCodeAuto = () =>
  useQuery({
    queryKey: efKeys.empCode,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      if (!isBackend) return true;
      try {
        const { data } = await http.get<{ employee_code?: { auto?: boolean } }>('/admin/settings');
        return data.employee_code?.auto !== false;
      } catch {
        return true;
      }
    },
  });

/* ---------------- resume / card parsing ---------------- */
export interface ResumeParse {
  first_name?: string | null;
  middle_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  job_title?: string | null;
  job_description?: string | null;
  gender?: string | null;
  dob?: string | null;
}

export interface CardParse {
  kind: 'pan' | 'aadhaar';
  number?: string | null;
  name?: string | null;
  dob?: string | null;
  gender?: string | null;
  father_name?: string | null;
}

const upload = (file: File) => {
  const fd = new FormData();
  fd.append('file', file, file.name);
  return fd;
};

export const parseResume = async (file: File) =>
  (await http.post<ResumeParse>('/employees/parse-resume', upload(file), { headers: { 'Content-Type': 'multipart/form-data' } })).data;

export const parseCard = async (kind: 'pan' | 'aadhaar', file: File) =>
  (await http.post<CardParse>('/employees/parse-card', upload(file), { params: { kind }, headers: { 'Content-Type': 'multipart/form-data' } })).data;

/* ---------------- payroll settings (contract A) ---------------- */
export type HraMode = 'structure' | 'metro' | 'non_metro' | 'custom';
export type PfBase = 'actual' | 'capped';

export interface PayrollSettings {
  include_in_payroll: boolean;
  hra_mode: HraMode;
  hra_percent: number | null;
  pt_enabled: boolean;
  pt_amount: number | null;
  pf_enabled: boolean;
  pf_rate: number;
  employee_pf: PfBase;
  employer_pf: PfBase;
  tds_enabled: boolean;
  batch_id: string | null;
  batch_name?: string | null;
  updated_at?: string | null;
}

export const usePayrollSettings = (id?: string, enabled = true) =>
  useQuery({
    queryKey: efKeys.payrollSettings(id ?? ''),
    enabled: !!id && enabled && isBackend,
    retry: false,
    queryFn: async () => (await http.get<PayrollSettings>(`/employees/${id}/payroll-settings`)).data,
  });

export const savePayrollSettings = async (id: string, body: Omit<PayrollSettings, 'batch_name' | 'updated_at'>) =>
  (await http.put<PayrollSettings>(`/employees/${id}/payroll-settings`, body)).data;

/* ---------------- bank details ---------------- */
export interface BankCurrent {
  account_holder_name?: string;
  bank_name?: string;
  account_masked?: string;
  ifsc?: string;
  branch?: string | null;
  verification_status?: string;
}

/** Masked current account + whether a change is pending (needs bank-verify / disburse rights; null when not allowed). */
export const useBankDetails = (id?: string, enabled = true) =>
  useQuery({
    queryKey: efKeys.bank(id ?? ''),
    enabled: !!id && enabled && isBackend,
    retry: false,
    queryFn: async () => {
      try {
        const { data } = await http.get<{ current: BankCurrent | null; history: BankCurrent[] }>(`/employees/${id}/bank-details`);
        return { current: data.current, pending: (data.history ?? []).find((h) => h.verification_status === 'pending') ?? null };
      } catch {
        return null;
      }
    },
  });

export const submitBankDetails = async (id: string, b: { ifsc: string; bank_name: string; branch?: string; account_holder_name: string; account_number: string }) =>
  (
    await http.post(`/employees/${id}/bank-details`, {
      ifsc: b.ifsc.trim().toUpperCase(),
      bank_name: b.bank_name.trim(),
      branch: b.branch?.trim() || undefined,
      account_holder_name: b.account_holder_name.trim(),
      account_number: b.account_number.replace(/[\s-]/g, ''),
      account_type: 'salary',
      reason: 'Entered on the employee form',
    })
  ).data;

/* ---------------- shift assignment ---------------- */
export interface CurrentShift {
  mode: 'fixed' | 'rotational' | 'none';
  shift_code: string | null;
  rotation_id: string | null;
}

/** Current shift assignment of one employee (searched by name/code, matched by id). */
export const useEmployeeShift = (id?: string, q?: string) =>
  useQuery({
    queryKey: efKeys.shift(id ?? ''),
    enabled: !!id && !!q && isBackend,
    retry: false,
    queryFn: async (): Promise<CurrentShift | null> => {
      try {
        const { data } = await http.get<(CurrentShift & { employee_id: string })[]>('/shift-assignments', { params: { q } });
        const row = data.find((r) => r.employee_id === id);
        return row ? { mode: row.mode, shift_code: row.shift_code, rotation_id: row.rotation_id } : null;
      } catch {
        return null;
      }
    },
  });

export const assignShift = async (b: { employee_ids: string[]; mode: 'fixed' | 'rotational' | 'none'; shift_code?: string; rotation_id?: string; rotation_start?: string }) =>
  (await http.put<{ updated: number }>('/shift-assignments', b)).data;

/* ---------------- opening leave balance ---------------- */
export const adjustOpeningLeave = async (b: { employee_id: string; leave_type_code: string; delta: number; reason: string }) =>
  (await http.post('/leave/balance-adjust', { ...b, opening_balance: true })).data;

/** Fallback when the ledger cannot take it yet: keep it on the record for HR to apply later. */
export const storeOpeningLeave = async (id: string, opening: { leave_type_code: string; days: number; period: string }) => {
  const { data } = await http.get<{ version?: number; custom_fields?: Record<string, unknown> | null }>(`/employees/${id}`);
  await http.patch(`/employees/${id}`, { custom_fields: { ...(data.custom_fields ?? {}), opening_leaves: [{ ...opening, applied: false }] }, version: data.version });
};
