/**
 * HR Management → Compensation / Bonus: API hooks against the FastAPI payroll endpoints.
 * Shapes follow the HR contract (GET/PUT /employees/{id}/salary, POST /payroll/salary-preview,
 * /payroll/bonuses, /payroll/bonus-types, /employees/{id}/payroll-settings, /employees/{id}/bank-details).
 * Money arrives as strings / numbers / {$numberDecimal}; everything is normalised to decimal strings here.
 */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { money } from '@/lib/backend';
import { formatMoney } from '@/lib/utils';
import { fromPaise, toPaise } from '@/modules/payroll/money';

export { useComponents, useStructures } from '@/modules/payroll/api';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type B = any;

/* ---------------- money helpers ---------------- */

/** "₹1,23,456.00" (locale from env); "—" for empty. */
export const inr = (v?: string | number | null) => formatMoney(v ?? null);
/** Exact ×12 on decimal strings (paise maths). */
export const times12 = (v?: string | null) => fromPaise(toPaise(v ?? '0') * 12);
export const sumLines = (lines: { amount: string }[]) => fromPaise(lines.reduce((a, l) => a + toPaise(l.amount), 0));
export const minus = (a?: string | null, b?: string | null) => fromPaise(toPaise(a ?? '0') - toPaise(b ?? '0'));
/** Tax on an amount at a % rate, rounded to the paisa. */
export const pctOf = (amount: string, rate: string | number) => fromPaise(Math.round((toPaise(amount) * Number(rate || 0)) / 100));
export const isAmount = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim());

/* ---------------- salary ---------------- */

export interface SalaryLine {
  code: string;
  name: string;
  type: string;
  amount: string;
}
export interface TaxInfo {
  fy?: string | null;
  regime?: string | null;
  taxable_income?: string | null;
  annual_tax?: string | null;
  monthly_tds?: string | null;
}
export interface Breakdown {
  ctc: string;
  earnings: SalaryLine[];
  deductions: SalaryLine[];
  employer: SalaryLine[];
  gross: string;
  total_deductions: string;
  net: string;
}
export interface SalarySummary {
  monthly: Breakdown;
  annual: Breakdown;
  /** true when the server sent an annual block (else monthly ×12). */
  annualFromServer: boolean;
  tax: TaxInfo | null;
  warnings: { code?: string; message?: string }[];
}
export interface SalaryCurrent {
  id: string;
  structure_code: string | null;
  structure_name: string | null;
  ctc: string;
  effective_from: string;
  overrides: { code: string; amount: string }[];
  reason: string | null;
  updated_by_name: string | null;
  updated_at: string | null;
}
export interface SalaryView {
  current: SalaryCurrent | null;
  summary: SalarySummary | null;
  last_locked_period: string | null;
  min_effective_from: string | null;
  history: { id: string; ctc: string; effective_from: string; effective_to: string | null; structure_name: string | null; updated_by_name: string | null }[];
}

const lines = (a: B[] | undefined): SalaryLine[] => (a ?? []).map((l) => ({ code: l.code, name: l.name ?? l.code, type: l.type, amount: money(l.amount ?? l.monthly) }));

function mapSummary(s: B | null | undefined): SalarySummary | null {
  if (!s) return null;
  const monthly: Breakdown = {
    ctc: money(s.ctc_monthly ?? (s.ctc_annual != null ? fromPaise(Math.round(toPaise(money(s.ctc_annual)) / 12)) : 0)),
    earnings: lines(s.earnings),
    deductions: lines(s.deductions),
    employer: lines(s.employer),
    gross: money(s.gross_monthly ?? s.gross),
    total_deductions: money(s.deductions_monthly ?? s.total_deductions),
    net: money(s.net_monthly ?? s.net),
  };
  const a = s.annual;
  const x12 = (l: SalaryLine[]) => l.map((x) => ({ ...x, amount: times12(x.amount) }));
  const annual: Breakdown = a
    ? {
        ctc: money(a.ctc ?? a.ctc_annual ?? s.ctc_annual ?? times12(monthly.ctc)),
        earnings: lines(a.earnings),
        deductions: lines(a.deductions),
        employer: a.employer ? lines(a.employer) : a.employer_pf != null ? [{ code: 'PF_ER', name: 'Employer PF Contribution', type: 'employer', amount: money(a.employer_pf) }] : x12(monthly.employer),
        gross: money(a.gross ?? a.gross_annual),
        total_deductions: money(a.total_deductions ?? a.deductions_annual),
        net: money(a.net ?? a.net_annual),
      }
    : {
        ctc: s.ctc_annual != null ? money(s.ctc_annual) : times12(monthly.ctc),
        earnings: x12(monthly.earnings),
        deductions: x12(monthly.deductions),
        employer: x12(monthly.employer),
        gross: times12(monthly.gross),
        total_deductions: times12(monthly.total_deductions),
        net: times12(monthly.net),
      };
  const t = s.tax;
  const tax: TaxInfo | null = t
    ? { fy: t.fy ?? null, regime: t.regime ?? null, taxable_income: t.taxable_income != null ? money(t.taxable_income) : null, annual_tax: t.annual_tax != null ? money(t.annual_tax) : null, monthly_tds: t.monthly_tds != null ? money(t.monthly_tds) : null }
    : null;
  return { monthly, annual, annualFromServer: !!a, tax, warnings: s.warnings ?? [] };
}

export const salaryKey = (id: string) => ['hr', 'salary', id] as const;

export async function fetchSalary(id: string): Promise<SalaryView> {
  const d: B = (await http.get(`/employees/${id}/salary`)).data;
  const c = d.current;
  return {
    current: c
      ? {
          id: c.id,
          structure_code: c.structure_code ?? d.structure?.code ?? null,
          structure_name: c.structure_name ?? d.structure?.name ?? null,
          ctc: money(c.ctc ?? c.ctc_annual),
          effective_from: c.effective_from,
          overrides: (c.overrides ?? []).filter((o: B) => o.amount != null).map((o: B) => ({ code: o.code, amount: money(o.amount) })),
          reason: c.reason ?? null,
          updated_by_name: c.updated_by_name ?? null,
          updated_at: c.updated_at ?? c.created_at ?? null,
        }
      : null,
    summary: mapSummary(d.summary ? { ...d.summary, tax: d.summary.tax ?? d.tax, annual: d.summary.annual ?? d.annual } : null),
    last_locked_period: d.last_locked_period ?? null,
    min_effective_from: d.min_effective_from ?? null,
    history: (d.history ?? []).map((h: B) => ({
      id: h.id, ctc: money(h.ctc ?? h.ctc_annual), effective_from: h.effective_from, effective_to: h.effective_to ?? null,
      structure_name: h.structure_name ?? null, updated_by_name: h.updated_by_name ?? null,
    })),
  };
}

export const useSalaryView = (id: string | null) => useQuery({ queryKey: salaryKey(id ?? ''), queryFn: () => fetchSalary(id!), enabled: !!id });

export interface SalaryPreviewIn {
  employee_id?: string;
  structure_code?: string;
  ctc: string;
  overrides: { code: string; amount: string }[];
}
export const useSalaryPreview = () =>
  useApiMutation(async (b: SalaryPreviewIn) => mapSummary((await http.post('/payroll/salary-preview', b)).data)!, { silentError: true });

export interface SalarySaveIn {
  structure_code?: string;
  ctc: string;
  effective_from: string;
  overrides: { code: string; amount: string }[];
  reason?: string | null;
}
export const useSaveSalary = (id: string) =>
  useApiMutation(async (b: SalarySaveIn) => (await http.put(`/employees/${id}/salary`, b)).data, {
    success: 'Compensation saved',
    invalidate: [salaryKey(id), ['payroll', 'salaries']],
    silentError: true,
  });

/* ---------------- payroll settings & bank (read-only here) ---------------- */

export interface PayrollSettings {
  include_in_payroll: boolean;
  hra_mode: 'structure' | 'metro' | 'non_metro' | 'custom';
  hra_percent: number | null;
  pf_enabled: boolean;
  pt_enabled: boolean;
  tds_enabled: boolean;
  batch_name: string | null;
}
export const usePayrollSettings = (id: string | null) =>
  useQuery({
    queryKey: ['hr', 'payroll-settings', id],
    queryFn: async () => (await http.get<PayrollSettings>(`/employees/${id}/payroll-settings`)).data,
    enabled: !!id,
    retry: false,
    staleTime: 60_000,
  });

export interface BankCurrent {
  bank_name: string | null;
  account_masked: string | null;
  ifsc: string | null;
  account_holder_name: string | null;
  verification_status?: string | null;
}
/** Masked current salary account (server audits each read; restricted to bank verifiers / disbursers). */
export const useEmployeeBank = (id: string | null, enabled = true) =>
  useQuery({
    queryKey: ['hr', 'bank', id],
    queryFn: async (): Promise<BankCurrent | null> => {
      const c: B = (await http.get(`/employees/${id}/bank-details`)).data?.current;
      return c ? { bank_name: c.bank_name ?? null, account_masked: c.account_masked ?? c.account_number_masked ?? null, ifsc: c.ifsc ?? null, account_holder_name: c.account_holder_name ?? null, verification_status: c.verification_status ?? null } : null;
    },
    enabled: !!id && enabled,
    retry: false,
    staleTime: 5 * 60_000,
  });

/* ---------------- bonus / incentive ---------------- */

export interface Bonus {
  id: string;
  employee_id: string;
  employee_name: string;
  employee_code: string;
  bonus_type: string;
  amount: string;
  period: string;
  tax_enabled: boolean;
  tax_rate: number;
  tax_amount: string;
  net_amount: string;
  notes: string | null;
  status: 'pending' | 'paid' | string;
  payroll_run_id: string | null;
  created_at: string;
}
const mapBonus = (b: B): Bonus => ({
  id: b.id, employee_id: b.employee_id, employee_name: b.employee_name ?? '—', employee_code: b.employee_code ?? '', bonus_type: b.bonus_type,
  amount: money(b.amount), period: b.period, tax_enabled: !!b.tax_enabled, tax_rate: Number(money(b.tax_rate ?? 0)), tax_amount: money(b.tax_amount),
  net_amount: money(b.net_amount), notes: b.notes ?? null, status: b.status, payroll_run_id: b.payroll_run_id ?? null, created_at: b.created_at,
});

export const BONUS_KEY = ['hr', 'bonuses'] as const;
export const useBonusTypes = () =>
  useQuery({ queryKey: ['hr', 'bonus-types'], queryFn: async () => (await http.get<string[]>('/payroll/bonus-types')).data, staleTime: 30 * 60_000 });

export const useBonuses = (params: { employee_id?: string; period?: string; page?: number; page_size?: number }) =>
  useQuery({
    queryKey: [...BONUS_KEY, params],
    queryFn: async () => {
      const d: B = (await http.get('/payroll/bonuses', { params })).data;
      const items: B[] = Array.isArray(d) ? d : d.items ?? [];
      return { items: items.map(mapBonus), total: Array.isArray(d) ? d.length : d.total ?? items.length };
    },
  });

export interface BonusIn {
  employee_id: string;
  bonus_type: string;
  amount: string;
  period: string;
  tax_enabled: boolean;
  tax_rate: number;
  notes?: string | null;
}
export const useSaveBonus = () =>
  useApiMutation(
    async ({ id, ...b }: BonusIn & { id?: string }) => mapBonus((id ? await http.patch(`/payroll/bonuses/${id}`, b) : await http.post('/payroll/bonuses', b)).data),
    { success: 'Bonus saved', invalidate: [BONUS_KEY], silentError: true },
  );

export const useDeleteBonus = () =>
  useApiMutation(async (id: string) => (await http.delete(`/payroll/bonuses/${id}`)).data, { success: 'Bonus deleted', invalidate: [BONUS_KEY] });
