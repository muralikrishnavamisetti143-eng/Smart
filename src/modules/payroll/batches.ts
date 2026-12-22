/** Payroll batches and the step-by-step batch run (real backend only). */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import type { Paginated } from '@/types/common';
import { K } from './api';

export interface EmpRef {
  id: string;
  name: string;
  employee_code?: string;
  department?: string;
  designation?: string;
}

export interface Batch {
  id: string;
  name: string;
  code: string;
  description?: string | null;
  active: boolean;
  employee_count: number;
  created_at: string;
  created_by_name?: string | null;
  version: number;
  last_run: { id: string; period: string; period_label: string; status: string; run_at: string } | null;
}

export interface BatchMember {
  employee: EmpRef;
  employee_id: string;
  added_at?: string;
  has_salary: boolean;
}

export interface BatchCandidate {
  employee: EmpRef;
  employee_id: string;
  batch_id: string | null;
  batch_name: string | null;
}

export interface BatchPeriod {
  period: string;
  label: string;
  run_id: string | null;
  status: string | null;
}

export interface ProcessEmployee {
  employee: EmpRef;
  employee_id: string;
  salary_effective_from: string | null;
  structure_code: string | null;
  ctc_annual: string;
  monthly_gross: string;
  monthly_basic: string;
  period_days: string;
  payable_days: string;
  lop_days: string;
  lop_days_attendance: string;
  lop_changed: boolean;
  lop_reason: string | null;
  lop_amount: string;
  gross: string;
  basic: string;
  bonus: string;
  allowances: string;
  deductions: string;
  income_tax: string;
  net: string;
  tax: {
    fy: string | null;
    regime: string;
    declared: boolean;
    declaration_status: string | null;
    exemptions: string;
    projected_income: string;
    annual_tax: string;
    tds_paid_so_far: string;
    months_remaining: number | null;
  };
  exceptions: { code: string; message: string; blocking: boolean }[];
}

export interface RunProcess {
  run: { id: string; status: string; run_no: string; return_reason?: string | null };
  period: string;
  period_label: string;
  batch: { id: string | null; name: string | null };
  status: string;
  editable: boolean;
  submitted_at: string | null;
  compute_error: string | null;
  employees: ProcessEmployee[];
  skipped: { employee: EmpRef | null; employee_id: string; code: string; message: string | null }[];
  review: { employee: EmpRef | null; code: string; message: string; blocking: boolean }[];
  blocking: number;
  summary: {
    payroll: { type: string; batch: string | null; employee_count: number; gross: string; net: string; lop: string; deductions: string; employer_cost: string };
    tds: { income_tax: string; surcharge: string; cess: string; total: string; total_rounded: string; employee_count: number };
    pf: { employee: string; employer: string; total: string; total_rounded: string; employee_count: number };
    esi: { employee: string; employer: string; total: string; total_rounded: string; employee_count: number; professional_tax: string };
    activity: { started_on: string | null; started_by: string | null; submitted_on: string | null; submitted_by: string | null; approved_by: string | null };
  };
}

export interface SummaryRow {
  id: string;
  run_no: string;
  batch_name: string | null;
  period: string;
  period_label: string;
  status: string;
  stage: 'draft' | 'in_review' | 'submitted' | 'approved' | 'locked' | 'disbursed' | 'cancelled';
  created_at: string;
  submitted_at: string | null;
  totals_ui: { headcount: number; gross: string; net: string; lop: string; tds: string } | null;
}

const BK = {
  list: [...K.root, 'batches'] as const,
  members: (id: string) => [...K.root, 'batches', id, 'members'] as const,
  candidates: (q: string) => [...K.root, 'batches', 'candidates', q] as const,
  periods: (id: string) => [...K.root, 'batches', id, 'periods'] as const,
  process: (id: string) => [...K.root, 'process', id] as const,
  summary: [...K.root, 'summary'] as const,
};

const get = async <T>(url: string, params?: Record<string, unknown>) => (await http.get<T>(url, { params })).data;
const post = async <T>(url: string, body?: unknown) => (await http.post<T>(url, body ?? {})).data;

export const useBatches = () => useQuery({ queryKey: BK.list, queryFn: () => get<Batch[]>('/payroll/batches') });
export const useBatchMembers = (id: string | null) =>
  useQuery({ queryKey: BK.members(id ?? ''), queryFn: () => get<BatchMember[]>(`/payroll/batches/${id}/employees`), enabled: !!id });
export const useBatchCandidates = (q: string, enabled: boolean) =>
  useQuery({ queryKey: BK.candidates(q), queryFn: () => get<BatchCandidate[]>('/payroll/batch-candidates', { q: q || undefined }), enabled });
export const useBatchPeriods = (id: string) => useQuery({ queryKey: BK.periods(id), queryFn: () => get<BatchPeriod[]>(`/payroll/batches/${id}/periods`), enabled: !!id });

export const useSaveBatch = () =>
  useApiMutation(
    (b: { id?: string; name?: string; description?: string | null; active?: boolean }) =>
      b.id ? http.patch<Batch>(`/payroll/batches/${b.id}`, { name: b.name, description: b.description, active: b.active }).then((r) => r.data) : post<Batch>('/payroll/batches', b),
    { success: (b) => `${b.name} saved`, invalidate: [BK.list], silentError: true },
  );

export const useAddMembers = (id: string) =>
  useApiMutation((b: { employee_ids: string[]; move?: boolean }) => post<{ added: number; moved: number }>(`/payroll/batches/${id}/employees`, b), {
    success: (r) => `${r.added + r.moved} employee(s) added${r.moved ? ` (${r.moved} moved from another batch)` : ''}`,
    invalidate: [BK.list, [...K.root, 'batches']],
    silentError: true,
  });

export const useRemoveMember = (id: string) =>
  useApiMutation((employeeId: string) => http.delete(`/payroll/batches/${id}/employees/${employeeId}`).then((r) => r.data), {
    success: 'Removed from the batch',
    invalidate: [BK.list, [...K.root, 'batches']],
  });

export const useStartRun = () =>
  useApiMutation((b: { batch_id: string; period: string }) => post<{ id: string; status: string }>(`/payroll/batches/${b.batch_id}/runs`, { period: b.period }), {
    invalidate: [K.runs, BK.summary, BK.list],
    silentError: true,
  });

export const useRunProcess = (id: string) => useQuery({ queryKey: BK.process(id), queryFn: () => get<RunProcess>(`/payroll/runs/${id}/process`) });

const processInvalidate = (id: string) => [BK.process(id), BK.summary, K.runs, K.run(id), K.dashboard, BK.list];

export const useSetLop = (id: string) =>
  useApiMutation((b: { employee_id: string; lop_days: string; reason?: string }) => post<RunProcess>(`/payroll/runs/${id}/lop`, b), {
    success: 'Loss of pay updated and salary recalculated',
    invalidate: processInvalidate(id),
  });

export const useRecalculate = (id: string) =>
  useApiMutation(() => post<RunProcess>(`/payroll/runs/${id}/recalculate`), { success: 'Recalculated', invalidate: processInvalidate(id) });

export const useSubmitRun = (id: string) =>
  useApiMutation(() => post<RunProcess>(`/payroll/runs/${id}/submit`), { success: 'Submitted to Finance for approval', invalidate: processInvalidate(id) });

export const usePayrollSummary = (params: { q?: string; page: number }) =>
  useQuery({ queryKey: [...BK.summary, params], queryFn: () => get<Paginated<SummaryRow>>('/payroll/summary', { ...params, page_size: 20 }) });
