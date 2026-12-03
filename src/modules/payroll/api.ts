/**
 * Typed API functions + React Query hooks for Payroll & Finance.
 * Each call has the mock implementation (demo) and the real FastAPI implementation (./be.ts) via viaBackend().
 */
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { http, idempotencyKey } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { downloadText } from '@/lib/utils';
import { isBackend, viaBackend } from '@/lib/backend';
import type { Paginated } from '@/types/common';
import { allowancesBe, bankBe, claimsBe, dashboardBe, fnfBe, loansBe, payslipsBe, reportsBe, runsBe, setupBe, statutoryBe, travelBe } from './be';
import type {
  AllowanceCalculation,
  AllowancePeriod,
  AllowancePreview,
  AllowanceRule,
  BankChangeRequest,
  BankDetails,
  BankFileResult,
  Claim,
  ComponentPreviewResult,
  DownloadPayload,
  DuplicateCheck,
  EmployeeSalaryDetail,
  EmployeeSalaryRow,
  FileMeta,
  FnfSettlement,
  FormulaInput,
  Loan,
  PayrollDashboard,
  PayrollRun,
  Payslip,
  PayslipSummary,
  RegisterRow,
  RunException,
  RunLineDetail,
  RunTimelineEntry,
  SalaryBreakup,
  SalaryComponent,
  SalaryStructure,
  StatutoryConfig,
  TableReport,
  TaxStatement,
  TravelAllowanceEstimate,
  TravelRequest,
} from './types';

type Params = Record<string, string | number | boolean | undefined>;

async function get<T>(url: string, params?: Params) {
  return (await http.get<T>(url, { params })).data;
}
async function post<T>(url: string, body?: unknown, idem = false) {
  return (await http.post<T>(url, body ?? {}, idem ? { headers: { 'Idempotency-Key': idempotencyKey() } } : undefined)).data;
}
async function patch<T>(url: string, body?: unknown) {
  return (await http.patch<T>(url, body ?? {})).data;
}
async function put<T>(url: string, body?: unknown) {
  return (await http.put<T>(url, body ?? {})).data;
}
async function del<T>(url: string) {
  return (await http.delete<T>(url)).data;
}

/** Files are sent as metadata in mock mode; with the real API the File itself rides along and is uploaded (multipart) first. */
export const fileToMeta = (f: File | null): FileMeta | null => (f ? { name: f.name, size: f.size, type: f.type, ...(isBackend ? { file: f } : {}) } : null);

export const K = {
  root: ['payroll'] as const,
  dashboard: ['payroll', 'dashboard'] as const,
  runs: ['payroll', 'runs'] as const,
  run: (id: string) => ['payroll', 'runs', id] as const,
  components: ['payroll', 'components'] as const,
  structures: ['payroll', 'structures'] as const,
  salaries: ['payroll', 'salaries'] as const,
  statutory: ['payroll', 'statutory'] as const,
  loans: ['payroll', 'loans'] as const,
  fnf: ['payroll', 'fnf'] as const,
  claims: ['payroll', 'claims'] as const,
  travel: ['payroll', 'travel'] as const,
  allowances: ['payroll', 'allowances'] as const,
  bank: ['payroll', 'bank'] as const,
  payslips: ['payroll', 'payslips'] as const,
  reports: ['payroll', 'reports'] as const,
};

/** Open an HTML payload in a printable tab, or download CSV/other content. */
export function deliverDownload(p: DownloadPayload) {
  if (p.mime === 'text/html') {
    const url = URL.createObjectURL(new Blob([p.content], { type: 'text/html' }));
    const w = window.open(url, '_blank', 'noopener');
    if (!w) downloadText(p.filename, p.content, p.mime);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } else downloadText(p.filename, p.content, p.mime);
}

/* ---------------- Dashboard & runs ---------------- */

export const useDashboard = () => useQuery({ queryKey: K.dashboard, queryFn: () => viaBackend(() => get<PayrollDashboard>('/payroll/dashboard'), dashboardBe) });

export const useRuns = (params: Params) =>
  useQuery({ queryKey: [...K.runs, 'list', params], queryFn: () => viaBackend(() => get<Paginated<PayrollRun>>('/payroll/runs', params), () => runsBe.list(params)) });

export const useRun = (id: string) =>
  useQuery({
    queryKey: K.run(id),
    queryFn: () => viaBackend(() => get<PayrollRun & { timeline: RunTimelineEntry[] }>(`/payroll/runs/${id}`), () => runsBe.get(id)),
    refetchInterval: (q) => (q.state.data?.status === 'computing' ? 1000 : false),
  });

export const useRunRegister = (id: string, params: Params, enabled = true) =>
  useQuery({ queryKey: [...K.run(id), 'register', params], queryFn: () => viaBackend(() => get<Paginated<RegisterRow>>(`/payroll/runs/${id}/register`, params), () => runsBe.register(id, params)), enabled });

export const useRunLine = (id: string, employeeId: string | null) =>
  useQuery({ queryKey: [...K.run(id), 'line', employeeId], queryFn: () => viaBackend(() => get<RunLineDetail>(`/payroll/runs/${id}/lines/${employeeId}`), () => runsBe.line(id, employeeId!)), enabled: !!employeeId });

export const useRunExceptions = (id: string) =>
  useQuery({
    queryKey: [...K.run(id), 'exceptions'],
    queryFn: () => viaBackend(() => get<(RunException & { alt_link: string | null; alt_label: string | null })[]>(`/payroll/runs/${id}/exceptions`), () => runsBe.exceptions(id)),
  });

export const useRunPayslips = (id: string, enabled: boolean) =>
  useQuery({ queryKey: [...K.run(id), 'payslips'], queryFn: () => viaBackend(() => get<PayslipSummary[]>(`/payroll/runs/${id}/payslips`), () => runsBe.payslips(id)), enabled });

const runInvalidate = (id?: string): QueryKey[] => [K.runs, K.dashboard, ...(id ? [K.run(id)] : []), K.loans, K.claims, K.payslips];

export const useCreateRun = () =>
  useApiMutation((b: { period: string; facility_scope: string }) => viaBackend(() => post<PayrollRun>('/payroll/runs', b, true), () => runsBe.create(b)), {
    success: 'Run created — inputs locked',
    invalidate: [K.runs, K.dashboard],
  });

export type RunAction = 'compute' | 'approve' | 'return' | 'lock' | 'payslips' | 'disburse';
const RUN_ACTION_MSG: Record<RunAction, string> = {
  compute: 'Compute started',
  approve: 'Run approved',
  return: 'Run sent back to maker',
  lock: 'Run locked',
  payslips: 'Payslips generated and employees notified',
  disburse: 'Run marked disbursed',
};

export const useRunStep = (id: string, action: RunAction) =>
  useApiMutation((body?: unknown) => viaBackend(() => post<PayrollRun>(`/payroll/runs/${id}/${action}`, body, true), () => runsBe.step(id, action, body as Record<string, string>)), {
    success: RUN_ACTION_MSG[action],
    invalidate: runInvalidate(id),
  });

export const useRecheckException = (runId: string) =>
  useApiMutation((exId: string) => viaBackend(() => post<RunException>(`/payroll/runs/${runId}/exceptions/${exId}/recheck`), () => runsBe.recheck(runId)), {
    success: isBackend ? 'Run recomputed — exceptions re-evaluated' : 'Exception resolved — line recomputed',
    invalidate: runInvalidate(runId),
  });

export const useHoldException = (runId: string) =>
  useApiMutation(({ exId, reason }: { exId: string; reason: string }) => viaBackend(() => post<RunException>(`/payroll/runs/${runId}/exceptions/${exId}/hold`, { reason }), () => runsBe.hold(runId, exId, reason)), {
    success: 'Salary held for this run',
    invalidate: runInvalidate(runId),
  });

export const useBankFile = (runId: string) =>
  useApiMutation(() => viaBackend(() => post<BankFileResult>(`/payroll/runs/${runId}/bank-file`, {}, true), () => runsBe.bankFile(runId)), { success: 'Bank file generated', invalidate: runInvalidate(runId) });

export const fetchRegister = (runId: string, type: string) => viaBackend(() => get<TableReport>(`/payroll/runs/${runId}/registers/${type}`), () => runsBe.register_report(runId, type));

export const useCreateCorrection = (runId: string) =>
  useApiMutation(
    (b: { run_type: 'arrears' | 'off_cycle'; employee_ids: string[]; reason: string; adjustments: { employee_id: string; type: 'earning' | 'deduction'; name: string; amount: string; reason?: string }[] }) =>
      viaBackend(() => post<PayrollRun>(`/payroll/runs/${runId}/correction`, b, true), () => runsBe.correction(runId, b)),
    { success: 'Correction run created', invalidate: [K.runs, K.dashboard] },
  );

/* ---------------- Salary setup ---------------- */

export const useComponents = () => useQuery({ queryKey: K.components, queryFn: () => viaBackend(() => get<SalaryComponent[]>('/payroll/components'), setupBe.components) });
export const useFormulaInputs = () => useQuery({ queryKey: [...K.components, 'inputs'], queryFn: () => viaBackend(() => get<FormulaInput[]>('/payroll/components/inputs'), setupBe.inputs), staleTime: Infinity });

export const useSaveComponent = () =>
  useApiMutation(
    (b: Partial<SalaryComponent>) => viaBackend(() => (b.id ? patch<SalaryComponent>(`/payroll/components/${b.id}`, b) : post<SalaryComponent>('/payroll/components', b)), () => setupBe.saveComponent(b)),
    { success: 'Component saved', invalidate: [K.components, K.structures, K.salaries], silentError: true },
  );

export const previewComponent = (b: { component: Partial<SalaryComponent>; sample_ctc_annual: string; structure_id?: string }) =>
  viaBackend(() => post<ComponentPreviewResult>('/payroll/components/preview', b), () => setupBe.previewComponent(b));

export const useStructures = () => useQuery({ queryKey: K.structures, queryFn: () => viaBackend(() => get<SalaryStructure[]>('/payroll/structures'), setupBe.structures) });

export const useSaveStructure = () =>
  useApiMutation(
    (b: Partial<SalaryStructure>) => viaBackend(() => (b.id ? patch<SalaryStructure>(`/payroll/structures/${b.id}`, b) : post<SalaryStructure>('/payroll/structures', b)), () => setupBe.saveStructure(b)),
    { success: 'Structure saved', invalidate: [K.structures], silentError: true },
  );

export const useEmployeeSalaries = (params: Params) =>
  useQuery({ queryKey: [...K.salaries, 'list', params], queryFn: () => viaBackend(() => get<Paginated<EmployeeSalaryRow>>('/payroll/employee-salaries', params), () => setupBe.employeeSalaries(params)) });

export const useEmployeeSalary = (id: string) =>
  useQuery({ queryKey: [...K.salaries, id], queryFn: () => viaBackend(() => get<EmployeeSalaryDetail>(`/payroll/employees/${id}/salary`), () => setupBe.employeeSalary(id)) });

export const useAssignSalary = (id: string) =>
  useApiMutation(
    (b: { structure_id: string; ctc_annual: string; effective_from: string; overrides: { code: string; amount: string }[] }) =>
      viaBackend(() => put<EmployeeSalaryDetail>(`/payroll/employees/${id}/salary`, b), () => setupBe.assignSalary(id, b)),
    { success: 'Salary assignment saved', invalidate: [K.salaries, K.structures], silentError: true },
  );

export const previewSalary = (b: { structure_id: string; ctc_annual: string; overrides?: { code: string; amount: string }[] }) =>
  viaBackend(() => post<SalaryBreakup>('/payroll/salary-preview', b), () => setupBe.previewSalary(b));

/* ---------------- Statutory ---------------- */

export const useStatutory = () => useQuery({ queryKey: K.statutory, queryFn: () => viaBackend(() => get<StatutoryConfig[]>('/payroll/statutory-configs'), statutoryBe.list) });

export const useSaveStatutory = () =>
  useApiMutation(
    (b: Partial<StatutoryConfig>) => viaBackend(() => (b.id ? patch<StatutoryConfig>(`/payroll/statutory-configs/${b.id}`, b) : post<StatutoryConfig>('/payroll/statutory-configs', b)), () => statutoryBe.save(b)),
    { success: 'Statutory configuration saved', invalidate: [K.statutory, K.dashboard], silentError: true },
  );

export const useConfirmStatutory = () =>
  useApiMutation((id: string) => viaBackend(() => post<StatutoryConfig>(`/payroll/statutory-configs/${id}/confirm`), () => statutoryBe.confirm(id)), {
    success: 'Confirmed by Finance',
    invalidate: [K.statutory, K.dashboard],
  });

/* ---------------- Loans & F&F ---------------- */

export const useLoans = (params: Params) => useQuery({ queryKey: [...K.loans, params], queryFn: () => viaBackend(() => get<Loan[]>('/payroll/loans', params), () => loansBe.list(params)) });

export const useCreateLoan = () =>
  useApiMutation(
    (b: { employee_id: string; kind: 'loan' | 'advance'; purpose: string; principal: string; interest_rate: string; tenure_months: number; start_period: string }) =>
      viaBackend(() => post<Loan>('/payroll/loans', b, true), () => loansBe.create(b)),
    { success: 'Loan request created — awaiting approval', invalidate: [K.loans, K.dashboard], silentError: true },
  );

export const useLoanAction = () =>
  useApiMutation(
    ({ id, action, body }: { id: string; action: 'approve' | 'reject' | 'pause' | 'resume' | 'revise' | 'foreclose'; body?: unknown }) =>
      viaBackend(() => post<Loan>(`/payroll/loans/${id}/${action}`, body, action === 'foreclose'), () => loansBe.action(id, action, body as Record<string, string>)),
    { success: (l) => `Loan ${l.loan_no} updated (${l.status})`, invalidate: [K.loans, K.dashboard, K.runs] },
  );

export const useFnfList = () => useQuery({ queryKey: K.fnf, queryFn: () => viaBackend(() => get<FnfSettlement[]>('/fnf'), fnfBe.list) });
export const useFnf = (employeeId: string) => useQuery({ queryKey: [...K.fnf, employeeId], queryFn: () => viaBackend(() => get<FnfSettlement>(`/fnf/${employeeId}`), () => fnfBe.get(employeeId)) });
export const useFnfAction = (employeeId: string) =>
  useApiMutation(
    ({ action, body }: { action: 'compute' | 'approve' | 'mark-paid'; body?: unknown }) =>
      viaBackend(() => post<FnfSettlement>(`/fnf/${employeeId}/${action}`, body, action === 'mark-paid'), () => fnfBe.action(employeeId, action, body as Record<string, string>)),
    { success: (f) => `Settlement ${f.status}`, invalidate: [K.fnf, K.dashboard] },
  );

/* ---------------- Reimbursements ---------------- */

export const useMyClaims = () => useQuery({ queryKey: [...K.claims, 'mine'], queryFn: () => viaBackend(() => get<Claim[]>('/reimbursements/mine'), claimsBe.mine) });
export const useClaimsQueue = (params: Params) =>
  useQuery({ queryKey: [...K.claims, 'queue', params], queryFn: () => viaBackend(() => get<Paginated<Claim>>('/reimbursements', params), () => claimsBe.queue(params)) });
export const useClaim = (id: string | null) => useQuery({ queryKey: [...K.claims, 'one', id], queryFn: () => viaBackend(() => get<Claim>(`/reimbursements/${id}`), () => claimsBe.get(id!)), enabled: !!id });

export const checkDuplicate = (b: { expense_date: string; category: string; amount: string }) =>
  viaBackend(() => post<DuplicateCheck>('/reimbursements/check-duplicate', b), () => claimsBe.checkDuplicate(b));

export const useCreateClaim = () =>
  useApiMutation(
    (b: { expense_date: string; category: string; purpose: string; amount: string; cost_center?: string; receipt: FileMeta | null; submit: boolean }) =>
      viaBackend(() => post<Claim>('/reimbursements', b, true), () => claimsBe.create(b)),
    { success: (c) => (c.status === 'draft' ? `Draft ${c.claim_no} saved` : `Claim ${c.claim_no} submitted`), invalidate: [K.claims, K.dashboard], silentError: true },
  );

export type ClaimAction = 'submit' | 'approve' | 'reject' | 'clarify' | 'respond' | 'cancel' | 'mark-paid' | 'queue-payroll';

export const useClaimAction = () =>
  useApiMutation(
    ({ id, action, body }: { id: string; action: ClaimAction; body?: unknown }) =>
      viaBackend(() => post<Claim>(`/reimbursements/${id}/${action}`, body, action === 'mark-paid'), () => claimsBe.action(id, action, body as Record<string, never>)),
    {
      success: (c) => `${c.claim_no}: ${c.status.replace(/_/g, ' ')}${c.payout_mode === 'payroll' && c.status !== 'paid' ? ' (queued for payroll)' : ''}`,
      invalidate: [K.claims, K.dashboard, ['approvals']],
    },
  );

/** Manager step uses the shared approvals engine (backend: workflow instance id). */
export const useApprovalDecision = () =>
  useApiMutation(({ approvalId, decision, comment }: { approvalId: string; decision: 'approve' | 'reject'; comment?: string }) => post(`/approvals/${approvalId}/${decision}`, { comment }), {
    success: 'Decision recorded',
    invalidate: [K.claims, K.travel, K.dashboard, ['approvals']],
  });

/* ---------------- Travel ---------------- */

export const useMyTravel = () => useQuery({ queryKey: [...K.travel, 'mine'], queryFn: () => viaBackend(() => get<TravelRequest[]>('/travel-requests/mine'), travelBe.mine) });
export const useTravelQueue = (params: Params) =>
  useQuery({ queryKey: [...K.travel, 'queue', params], queryFn: () => viaBackend(() => get<Paginated<TravelRequest>>('/travel-requests', params), () => travelBe.queue(params)) });
export const useTravel = (id: string | null) => useQuery({ queryKey: [...K.travel, 'one', id], queryFn: () => viaBackend(() => get<TravelRequest>(`/travel-requests/${id}`), () => travelBe.get(id!)), enabled: !!id });

export const useTravelEstimate = (departure_at?: string, return_at?: string) =>
  useQuery({
    queryKey: [...K.travel, 'estimate', departure_at, return_at],
    queryFn: () => viaBackend(() => get<TravelAllowanceEstimate>('/travel-allowance/estimate', { departure_at, return_at }), () => travelBe.estimate(departure_at, return_at)),
    enabled: !!departure_at && !!return_at && return_at >= departure_at,
    retry: false,
  });

export const useCreateTravel = () =>
  useApiMutation(
    (b: { purpose: string; origin: string; destination: string; departure_at: string; return_at: string; mode: string; estimated_cost: string; cost_center: string }) =>
      viaBackend(() => post<TravelRequest>('/travel-requests', b, true), () => travelBe.create(b)),
    { success: (t) => `Travel ${t.travel_no} submitted for approval`, invalidate: [K.travel], silentError: true },
  );

export type TravelAction = 'approve' | 'reject' | 'cancel' | 'submit-expenses' | 'settle' | 'return';

export const useTravelAction = () =>
  useApiMutation(
    ({ id, action, body }: { id: string; action: TravelAction; body?: unknown }) =>
      viaBackend(() => post<TravelRequest>(`/travel-requests/${id}/${action}`, body, action === 'settle'), () => travelBe.action(id, action, body as Record<string, string>)),
    { success: (t) => `${t.travel_no}: ${t.status.replace(/_/g, ' ')}`, invalidate: [K.travel, K.dashboard, ['approvals']] },
  );

export const useAddExpense = (id: string) =>
  useApiMutation(
    (b: { expense_type: string; amount: string; expense_date: string; description: string; receipt: FileMeta | null }) =>
      viaBackend(() => post<TravelRequest>(`/travel-requests/${id}/expenses`, b), () => travelBe.addExpense(id, b)),
    { success: 'Expense added', invalidate: [K.travel], silentError: true },
  );

export const useDeleteExpense = (id: string) =>
  useApiMutation((expId: string) => viaBackend(() => del<TravelRequest>(`/travel-requests/${id}/expenses/${expId}`), () => travelBe.deleteExpense(id, expId)), {
    success: 'Expense removed',
    invalidate: [K.travel],
  });

/* ---------------- Allowances ---------------- */

export const useAllowanceRules = () => useQuery({ queryKey: [...K.allowances, 'rules'], queryFn: () => viaBackend(() => get<AllowanceRule[]>('/allowance-rules'), allowancesBe.rules) });

export const useSaveRule = () =>
  useApiMutation(
    ({ mode, id, body }: { mode: 'create' | 'version' | 'edit'; id?: string; body: Partial<AllowanceRule> }) =>
      viaBackend(
        () => (mode === 'create' ? post<AllowanceRule>('/allowance-rules', body) : mode === 'version' ? post<AllowanceRule>(`/allowance-rules/${id}/versions`, body) : patch<AllowanceRule>(`/allowance-rules/${id}`, body)),
        () => allowancesBe.saveRule(mode, id, body),
      ),
    { success: (r) => `${r.rule_code} v${r.version} saved as ${r.status}`, invalidate: [K.allowances], silentError: true },
  );

export const useActivateRule = () =>
  useApiMutation((id: string) => viaBackend(() => post<AllowanceRule>(`/allowance-rules/${id}/activate`), () => allowancesBe.activate(id)), {
    success: (r) => `${r.rule_code} v${r.version} activated`,
    invalidate: [K.allowances],
  });

export const previewAllowance = (b: { employee_id: string; rule_id: string; period: string; units?: string }) =>
  viaBackend(() => post<AllowancePreview>('/allowance-calculations/preview', b), () => allowancesBe.preview(b));

export const useAllowancePeriods = () =>
  useQuery({ queryKey: [...K.allowances, 'periods'], queryFn: () => viaBackend(() => get<AllowancePeriod[]>('/allowance-calculations/periods'), allowancesBe.periods) });
export const useAllowanceCalcs = (period: string, params: Params) =>
  useQuery({
    queryKey: [...K.allowances, 'calcs', period, params],
    queryFn: () => viaBackend(() => get<{ period: AllowancePeriod; items: AllowanceCalculation[] }>('/allowance-calculations', { period, ...params }), () => allowancesBe.calcs(period, params)),
    enabled: !!period,
  });

export const useRunAllowances = () =>
  useApiMutation((period: string) => viaBackend(() => post<AllowancePeriod>('/allowance-calculations/run', { period }, true), () => allowancesBe.run(period)), {
    success: 'Calculation run complete',
    invalidate: [K.allowances],
  });
export const useAllowancePeriodAction = () =>
  useApiMutation(
    ({ period, action }: { period: string; action: 'approve' | 'lock' }) =>
      viaBackend(() => post<AllowancePeriod>(`/allowance-calculations/periods/${period}/${action}`), () => allowancesBe.periodAction(period, action)),
    { success: (p) => `Period ${p.status}`, invalidate: [K.allowances] },
  );
export const useApproveCalc = () =>
  useApiMutation(
    ({ id, approved_amount, note }: { id: string; approved_amount: string; note?: string }) =>
      viaBackend(() => post<AllowanceCalculation>(`/allowance-calculations/${id}/approve`, { approved_amount, note }), () => allowancesBe.approveCalc(id, approved_amount, note)),
    { success: 'Line approved', invalidate: [K.allowances] },
  );

/* ---------------- Bank ---------------- */

export const useMyBank = () =>
  useQuery({ queryKey: [...K.bank, 'me'], queryFn: () => viaBackend(() => get<{ current: BankDetails | null; requests: BankChangeRequest[] }>('/employees/me/bank-details'), bankBe.mine) });

export interface BankForm {
  account_holder_name: string;
  bank_name: string;
  account_number: string;
  confirm_account_number: string;
  ifsc: string;
  account_type: 'savings' | 'current' | 'salary';
  proof: FileMeta | null;
}

export const useBankChange = () =>
  useApiMutation((b: BankForm) => viaBackend(() => post<BankChangeRequest>('/employees/me/bank-details/change-request', b), () => bankBe.change({ ...b, proof: null })), {
    success: 'Change request submitted for verification',
    invalidate: [K.bank],
    silentError: true,
  });

export const useBankChangeFor = () =>
  useApiMutation((b: BankForm & { employee_id: string }) => viaBackend(() => post<BankChangeRequest>('/admin/bank-change-requests', b), () => bankBe.changeFor({ ...b, proof: null })), {
    success: 'Request recorded — another verifier must verify it',
    invalidate: [K.bank],
    silentError: true,
  });

export const useBankRequests = (params: Params) =>
  useQuery({ queryKey: [...K.bank, 'requests', params], queryFn: () => viaBackend(() => get<Paginated<BankChangeRequest>>('/admin/bank-change-requests', params), () => bankBe.requests(params)) });

type EmployeeRefLite = { id: string; employee_code: string; name: string; department?: string };
type BankAccountRow = { employee: EmployeeRefLite; bank_name: string | null; ifsc: string | null; account_number_masked: string | null; verification_status: string; verified_at: string | null };
export const useBankAccounts = (params: Params) =>
  useQuery({
    queryKey: [...K.bank, 'accounts', params],
    queryFn: () => viaBackend(() => get<Paginated<BankAccountRow>>('/payroll/bank-details', params), () => bankBe.accounts(params) as Promise<Paginated<BankAccountRow>>),
  });

export const useBankDecision = () =>
  useApiMutation(
    ({ id, action, reason }: { id: string; action: 'verify' | 'reject'; reason?: string }) =>
      viaBackend(() => post<BankChangeRequest>(`/admin/bank-change-requests/${id}/${action}`, { reason }), () => bankBe.decide(id, action, reason)),
    { success: (r) => `${r.request_no} ${r.status.replace(/_/g, ' ')}`, invalidate: [K.bank, K.dashboard, K.runs] },
  );

/* ---------------- Payslips ---------------- */

export const useMyPayslips = () => useQuery({ queryKey: [...K.payslips, 'mine'], queryFn: () => viaBackend(() => get<PayslipSummary[]>('/payslips/me'), payslipsBe.mine) });
export const usePayslip = (id: string) => useQuery({ queryKey: [...K.payslips, id], queryFn: () => viaBackend(() => get<Payslip>(`/payslips/${id}`), () => payslipsBe.get(id)) });
export const useTaxStatements = () => useQuery({ queryKey: [...K.payslips, 'tax'], queryFn: () => viaBackend(() => get<TaxStatement[]>('/payslips/me/tax-statements'), payslipsBe.taxStatements) });
export const downloadPayslip = async (id: string, format: 'html' | 'csv' = 'html') => {
  const p = await viaBackend(() => get<DownloadPayload>(`/payslips/${id}/download`, { format }), () => payslipsBe.download(id, format));
  if (p) deliverDownload(p);
};
export const downloadTaxStatement = async (id: string) =>
  deliverDownload(await viaBackend(() => get<DownloadPayload>(`/payslips/me/tax-statements/${id}/download`), () => payslipsBe.downloadTax(id)));

/* ---------------- Reports ---------------- */

export const useReportCatalog = () =>
  useQuery({ queryKey: [...K.reports, 'catalog'], queryFn: () => viaBackend(() => get<{ key: string; title: string; description: string; needs_run: boolean }[]>('/payroll/reports'), reportsBe.catalog) });
export const useReport = (key: string | null, params: Params) =>
  useQuery({ queryKey: [...K.reports, key, params], queryFn: () => viaBackend(() => get<TableReport>(`/payroll/reports/${key}`, params), () => reportsBe.get(key!, params)), enabled: !!key });
