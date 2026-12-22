/**
 * Employee profile ("editEmployee") data helpers — read-only queries for the profile sections.
 * Everything here talks to the real backend; in mock mode the queries are disabled and the
 * sections fall back to "Not available".
 */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { isBackend, money } from '@/lib/backend';
import { orgDictionaries } from '@/api/beShapes';
import type { EmployeeDetail, LifecycleState, PostalAddress } from '../types';

/* ---------------- tiny readers for loosely-typed backend objects ---------------- */

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
/** First defined string among `keys` on any of `sources`. */
const firstStr = (sources: Obj[], ...keys: string[]) => {
  for (const s of sources) for (const k of keys) if (str(s[k])) return str(s[k]);
  return undefined;
};

/* ---------------- employee extras (fields added in the HR rebuild) ---------------- */

export interface StructuredAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  notes?: string;
}

export interface EmployeeExtras {
  fatherName?: string;
  motherName?: string;
  maritalStatus?: string;
  category?: string;
  subDepartmentId?: string;
  subDepartment?: string;
  jobTitle?: string;
  jobDescription?: string;
  assetDescription?: string;
  reportsView?: boolean;
  workPreference?: string;
  attendanceSource?: string;
  presentAddress?: StructuredAddress;
  permanentAddress?: StructuredAddress;
  pan?: string;
  aadhaar?: string;
  uan?: string;
  pfNo?: string;
  esiNo?: string;
  loginEmail?: string;
  activated: boolean;
}

function toAddress(v: unknown): StructuredAddress | undefined {
  if (typeof v === 'string') return v.trim() ? { line1: v } : undefined;
  const a = asObj(v);
  const out: StructuredAddress = {
    line1: str(a.line1),
    line2: str(a.line2),
    city: str(a.city),
    state: str(a.state),
    postalCode: str(a.postal_code) ?? str(a.postalCode),
    country: str(a.country),
    notes: str(a.notes),
  };
  return Object.values(out).some(Boolean) ? out : undefined;
}

/** Reads the new fields from a raw backend employee (nested sections, snake_case) or a flat camelCase object. */
export function readExtras(raw: unknown, deptName?: (id: string) => string | undefined): EmployeeExtras {
  const top = asObj(raw);
  const identity = asObj(top.identity);
  const employment = asObj(top.employment);
  const contact = asObj(top.contact);
  const statutory = asObj(top.statutory);
  const all = [employment, identity, top];
  const subId = firstStr(all, 'sub_department_id', 'subDepartmentId');
  const state = str(top.lifecycle_state) as LifecycleState | undefined;
  const presentRaw = contact.present_address ?? top.presentAddress;
  const permanentRaw = contact.permanent_address ?? top.permanentAddress;
  return {
    fatherName: firstStr([identity, top], 'father_name', 'fatherName'),
    motherName: firstStr([identity, top], 'mother_name', 'motherName'),
    maritalStatus: firstStr([identity, top], 'marital_status', 'maritalStatus'),
    category: firstStr(all, 'category'),
    subDepartmentId: subId,
    subDepartment: subId ? (deptName?.(subId) ?? undefined) : undefined,
    jobTitle: firstStr(all, 'job_title', 'jobTitle'),
    jobDescription: firstStr(all, 'job_description', 'jobDescription'),
    assetDescription: firstStr(all, 'asset_description', 'assetDescription'),
    reportsView: bool(employment.reports_view) ?? bool(top.reports_view) ?? bool(top.reportsView),
    workPreference: firstStr(all, 'work_preference', 'workPreference'),
    attendanceSource: firstStr(all, 'attendance_source', 'attendanceSource'),
    presentAddress: toAddress(presentRaw),
    permanentAddress: toAddress(permanentRaw),
    pan: str(statutory.pan),
    aadhaar: str(identity.national_id) ?? str(statutory.aadhaar),
    uan: str(statutory.uan),
    pfNo: str(statutory.pf_no),
    esiNo: str(statutory.esi_no),
    loginEmail: str(contact.official_email) ?? str(contact.personal_email),
    activated: !!state && state !== 'pre_boarding',
  };
}

const fromPostal = (a?: PostalAddress | null): StructuredAddress | undefined =>
  a && Object.values(a).some(Boolean) ? { line1: a.line1 || undefined, line2: a.line2 || undefined, city: a.city || undefined, state: a.state || undefined, postalCode: a.postalCode || undefined, notes: a.notes || undefined } : undefined;

/** Typed fields on the mapped EmployeeDetail win; the raw read fills the rest (sub-department name, login, attendance source). */
export function mergeExtras(e: EmployeeDetail, raw?: EmployeeExtras): EmployeeExtras {
  return {
    ...(raw ?? { activated: e.lifecycle_state !== 'pre_boarding' }),
    fatherName: e.fatherName || raw?.fatherName,
    motherName: e.motherName || raw?.motherName,
    category: e.category || raw?.category,
    subDepartmentId: e.subDepartmentId || raw?.subDepartmentId,
    jobTitle: e.jobTitle || raw?.jobTitle,
    jobDescription: e.jobDescription || raw?.jobDescription,
    assetDescription: e.assetDescription || raw?.assetDescription,
    reportsView: e.reportsView ?? raw?.reportsView,
    workPreference: e.workPreference || raw?.workPreference,
    presentAddress: fromPostal(e.presentAddress) ?? raw?.presentAddress,
    permanentAddress: fromPostal(e.permanentAddress) ?? raw?.permanentAddress,
    pan: e.statutory?.pan || raw?.pan,
    uan: e.statutory?.uan || raw?.uan,
    pfNo: e.statutory?.pfNo || raw?.pfNo,
    esiNo: e.statutory?.esiNo || raw?.esiNo,
  };
}

export const profileKeys = {
  raw: (id: string) => ['employees', 'profile-raw', id] as const,
  payrollSettings: (id: string) => ['employees', 'payroll-settings', id] as const,
  salary: (id: string) => ['employees', 'profile-salary', id] as const,
  bank: (id: string) => ['employees', 'profile-bank', id] as const,
};

/** Raw backend employee → the extra fields (sub-department name resolved). */
export const useEmployeeExtras = (id?: string) =>
  useQuery({
    queryKey: profileKeys.raw(id ?? ''),
    enabled: !!id && isBackend,
    retry: false,
    queryFn: async () => {
      const [{ data }, d] = await Promise.all([http.get<unknown>(`/employees/${id}`), orgDictionaries().catch(() => null)]);
      return readExtras(data, (dep) => d?.dept.get(dep)?.name);
    },
  });

/* ---------------- payroll settings ---------------- */

export interface PayrollSettings {
  include_in_payroll: boolean;
  hra_mode: 'structure' | 'metro' | 'non_metro' | 'custom';
  hra_percent: number | null;
  pt_enabled: boolean;
  pt_amount: number | null;
  pf_enabled: boolean;
  pf_rate: number;
  employee_pf: 'actual' | 'capped';
  employer_pf: 'actual' | 'capped';
  tds_enabled: boolean;
  batch_id: string | null;
  batch_name: string | null;
  updated_at?: string | null;
}

export const usePayrollSettings = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: profileKeys.payrollSettings(id),
    enabled: enabled && isBackend,
    retry: false,
    queryFn: async () => (await http.get<PayrollSettings>(`/employees/${id}/payroll-settings`)).data,
  });

/* ---------------- salary summary ---------------- */

export interface SalaryOverview {
  assigned: boolean;
  structureName?: string;
  effectiveFrom?: string;
  ctcAnnual: string;
  ctcMonthly: string;
  grossMonthly: string;
  deductionsMonthly: string;
  netMonthly: string;
  grossAnnual?: string;
  netAnnual?: string;
  tax?: { fy?: string; regime?: string; annual_tax?: string; monthly_tds?: string };
}

export const useSalaryOverview = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: profileKeys.salary(id),
    enabled: enabled && isBackend,
    retry: false,
    queryFn: async (): Promise<SalaryOverview> => {
      const d = asObj((await http.get<unknown>(`/employees/${id}/salary`)).data);
      const cur = asObj(d.current);
      const sum = asObj(d.summary);
      const annual = asObj(d.annual ?? sum.annual);
      const tax = asObj(d.tax ?? sum.tax);
      return {
        assigned: !!d.current,
        structureName: str(asObj(d.structure).name) ?? str(cur.structure_name),
        effectiveFrom: str(cur.effective_from),
        ctcAnnual: money(sum.ctc_annual ?? cur.ctc),
        ctcMonthly: money(sum.ctc_monthly ?? d.monthly_ctc),
        grossMonthly: money(sum.gross_monthly),
        deductionsMonthly: money(sum.deductions_monthly),
        netMonthly: money(sum.net_monthly),
        grossAnnual: annual.gross !== undefined ? money(annual.gross) : undefined,
        netAnnual: annual.net !== undefined ? money(annual.net) : undefined,
        tax: Object.keys(tax).length
          ? { fy: str(tax.fy), regime: str(tax.regime), annual_tax: tax.annual_tax !== undefined ? money(tax.annual_tax) : undefined, monthly_tds: tax.monthly_tds !== undefined ? money(tax.monthly_tds) : undefined }
          : undefined,
      };
    },
  });

/* ---------------- bank details (masked) ---------------- */

export interface BankOverview {
  bankName?: string;
  ifsc?: string;
  accountMasked?: string;
  holder?: string;
  accountType?: string;
  status?: string;
}

export const useEmployeeBank = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: profileKeys.bank(id),
    enabled: enabled && isBackend,
    retry: false,
    queryFn: async (): Promise<BankOverview | null> => {
      const d = asObj((await http.get<unknown>(`/employees/${id}/bank-details`)).data);
      if (!d.current) return null;
      const c = asObj(d.current);
      return {
        bankName: str(c.bank_name),
        ifsc: str(c.ifsc),
        accountMasked: str(c.account_masked) ?? str(c.account_number_masked),
        holder: str(c.account_holder_name),
        accountType: str(c.account_type),
        status: str(c.verification_status) ?? 'verified',
      };
    },
  });

/** HTTP status of a failed query (403 → restricted). */
export const errorStatus = (e: unknown): number | undefined => {
  const r = asObj(asObj(e).response);
  return typeof r.status === 'number' ? r.status : undefined;
};
