/**
 * Real-backend (FastAPI) implementations of the Payroll & Finance API, mapped to the frontend types in ./types.
 * Used by api.ts through viaBackend(mock, backend). Money always stays a decimal string (money()).
 */
import { http, idempotencyKey } from '@/lib/http';
import { money } from '@/lib/backend';
import type { Paginated } from '@/types/common';
import type {
  AllowanceCalculation,
  AllowancePeriod,
  AllowancePreview,
  AllowanceRule,
  BankChangeRequest,
  BankDetails,
  BankFileResult,
  BreakupLine,
  Claim,
  ClaimStatus,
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
  RunStatus,
  RunTimelineEntry,
  RunTotals,
  SalaryBreakup,
  SalaryComponent,
  SalaryStructure,
  Slab,
  StatutoryConfig,
  TableReport,
  TaxStatement,
  TravelAllowanceEstimate,
  TravelRequest,
} from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type B = Record<string, any>;
type Params = Record<string, string | number | boolean | undefined>;

const get = async <T = any>(url: string, params?: Params) => (await http.get<T>(url, { params })).data;
const post = async <T = any>(url: string, body?: unknown, idem = false) =>
  (await http.post<T>(url, body ?? {}, idem ? { headers: { 'Idempotency-Key': idempotencyKey() } } : undefined)).data;
const patch = async <T = any>(url: string, body?: unknown) => (await http.patch<T>(url, body ?? {})).data;
const put = async <T = any>(url: string, body?: unknown) => (await http.put<T>(url, body ?? {})).data;
const del = async <T = any>(url: string) => (await http.delete<T>(url)).data;
const m = (v: unknown) => money(v);
const mOrNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : money(v));
const emp = (e: B | null | undefined) => (e ? { id: e.id, employee_code: e.employee_code ?? '', name: e.name ?? '', department: e.department ?? undefined, designation: e.designation ?? undefined, photo_url: null } : null);
const empRef = (e: B | null | undefined) => emp(e) ?? { id: '', employee_code: '', name: '—' };
const signedPath = (url: string) => url.replace(/^.*\/api\/v1/, '');
const today = () => new Date().toISOString().slice(0, 10);
const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const periodLabel = (p: string) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;
const paginate = <T>(rows: T[], params: Params): Paginated<T> => {
  const page = Number(params.page ?? 1);
  const size = Number(params.page_size ?? 25);
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, page_size: size };
};

/** Upload a picked file to a receipt endpoint; returns the receipt_file_id (or null when no real file). */
async function uploadReceipt(url: string, f: FileMeta | null | undefined): Promise<string | null> {
  if (!f?.file) return null;
  const fd = new FormData();
  fd.append('file', f.file, f.name);
  const r = await http.post<{ receipt_file_id: string }>(url, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  return r.data.receipt_file_id;
}

/* ================================================================================================ */
/* Runs                                                                                             */
/* ================================================================================================ */

const RUN_STATUS: Record<string, RunStatus> = {
  creating: 'computing', created: 'draft', returned: 'draft', computed: 'review', compute_failed: 'compute_failed',
  approved: 'approved', locked: 'locked', disbursed: 'disbursed', cancelled: 'cancelled',
};

function mapTotals(t: B | null | undefined): RunTotals | null {
  if (!t) return null;
  return {
    headcount: Number(t.headcount ?? 0), gross: m(t.gross), deductions: m(t.deductions), net: m(t.net), employer_cost: m(t.employer_cost),
    pf_employee: m(t.pf_employee), pf_employer: m(t.pf_employer), esi_employee: m(t.esi_employee), esi_employer: m(t.esi_employer),
    pt: m(t.pt), tds: m(t.tds), held_count: Number(t.held_count ?? 0),
  };
}

export function mapRun(b: B): PayrollRun & { timeline: RunTimelineEntry[] } {
  const ppl = b.people ?? {};
  const runType = b.run_type === 'regular' ? 'regular' : b.run_type === 'supplementary' && b.correction_type !== 'off_cycle' ? 'arrears' : 'off_cycle';
  return {
    id: b.id, run_no: b.run_no, period: b.period, period_label: b.period_label ?? periodLabel(b.period), run_type: runType,
    facility_scope: b.facility_id ?? 'all', facility_scope_name: b.facility_scope_name ?? 'All facilities',
    status: RUN_STATUS[b.status] ?? 'draft', progress: b.status === 'creating' ? 50 : 100,
    maker: emp(ppl.maker), computed_by: emp(ppl.computed_by), checker: emp(ppl.checker), approved_at: b.approved_at ?? null,
    locked_by: emp(ppl.locked_by), locked_at: b.locked_at ?? null, disbursed_by: emp(ppl.disbursed_by), disbursed_at: b.disbursed_at ?? null,
    payment_reference: b.utr_ref ?? null, payment_date: b.paid_on ?? null, inputs_locked_at: b.inputs_frozen_at ?? b.created_at,
    computed_at: b.computed_at ?? null, totals: mapTotals(b.totals_ui), exceptions_open: b.exceptions_open ?? 0,
    exceptions_blocking_open: b.exceptions_blocking_open ?? 0,
    outputs: {
      payslips_generated_at: b.outputs?.payslips_generated_at ?? null, bank_file_generated_at: b.outputs?.bank_file_generated_at ?? null,
      registers_generated_at: b.outputs?.registers_generated_at ?? null, bank_excluded: b.outputs?.bank_excluded ?? 0,
    },
    corrects_run_id: b.corrects_run_id ?? null, corrects_run_no: b.corrects_run_no ?? null,
    correction_reason: b.correction_reason ?? null,
    compute_error: b.compute_error_message ?? null,
    can_approve: !!b.can_approve, approve_block_reason: b.approve_block_reason ?? null, is_maker: !!b.is_maker, created_at: b.created_at,
    timeline: (b.timeline ?? []).map((t: B) => ({ id: t.id, action: titleCase(t.action), by_name: t.by_name, at: t.at, comment: t.comment ?? null })),
  };
}

export const runsBe = {
  list: async (params: Params): Promise<Paginated<PayrollRun>> => {
    const status = params.status ? Object.entries(RUN_STATUS).filter(([, v]) => v === params.status).map(([k]) => k).join(',') : undefined;
    const runType = params.run_type === 'regular' ? 'regular' : params.run_type ? 'supplementary' : undefined;
    const r = await get<Paginated<B>>('/payroll/runs', { ...params, status, run_type: runType });
    return { ...r, items: r.items.map(mapRun) };
  },
  get: async (id: string) => mapRun(await get(`/payroll/runs/${id}`)),
  create: async (b: { period: string; facility_scope: string }) => mapRun(await post('/payroll/runs', { period: b.period, facility_id: b.facility_scope === 'all' ? null : b.facility_scope }, true)),
  step: async (id: string, action: string, body?: B): Promise<PayrollRun> => {
    if (action === 'return') await post(`/payroll/runs/${id}/reject`, { reason: body?.reason });
    else if (action === 'disburse') await post(`/payroll/runs/${id}/disburse`, { utr_ref: body?.payment_reference, paid_on: body?.payment_date }, true);
    else if (action === 'approve') await post(`/payroll/runs/${id}/approve`, body ?? {});
    else await post(`/payroll/runs/${id}/${action}`, undefined, action === 'compute');
    return runsBe.get(id);
  },
  register: async (id: string, params: Params): Promise<Paginated<RegisterRow>> => {
    const r = await get<Paginated<B>>(`/payroll/runs/${id}/register`, params);
    return {
      ...r,
      items: r.items.map((x) => ({ ...x, id: x.id, employee: empRef(x.employee), payable_days: String(x.payable_days ?? '0'), lop_days: String(x.lop_days ?? '0'), gross: m(x.gross), deductions: m(x.deductions), net: m(x.net), previously_paid: mOrNull(x.previously_paid), net_delta: mOrNull(x.net_delta) }) as RegisterRow),
    };
  },
  line: async (id: string, employeeId: string): Promise<RunLineDetail> => {
    const x = await get(`/payroll/runs/${id}/lines/${employeeId}`);
    const lines = (a: B[]): BreakupLine[] => a.map((l) => ({ ...l, amount: m(l.amount) }) as BreakupLine);
    return { ...x, employee: empRef(x.employee), earnings: lines(x.earnings), deductions: lines(x.deductions), employer: lines(x.employer), gross: m(x.gross), deductions_total: m(x.deductions_total), net: m(x.net), previously_paid: mOrNull(x.previously_paid), net_delta: mOrNull(x.net_delta) };
  },
  exceptions: async (id: string) => {
    const r = await get(`/payroll/runs/${id}/exceptions`);
    return (r.items as B[]).map((x) => {
      const eid = x.employee_id as string | undefined;
      const fix: Record<string, [string, string]> = {
        MISSING_BANK_DETAILS: [`/payroll/bank-verification?employee=${eid}`, 'Verify bank details'],
        NO_SALARY: [`/payroll/employees/${eid}/salary`, 'Assign salary'],
        MISSING_RATE: [`/payroll/salary-setup?edit=${x.component ?? ''}`, 'Set the component rate'],
        INVALID_FORMULA: [`/payroll/salary-setup?edit=${x.component ?? ''}`, 'Fix the formula'],
        MISSING_STATUTORY_CONFIG: ['/payroll/statutory', 'Statutory settings'],
        EMI_DEFERRED: [`/payroll/loans?employee=${eid}`, 'View loans'],
        NEGATIVE_NET: [`/payroll/loans?employee=${eid}`, 'Review loans / recoveries'],
      };
      const [link, label] = eid || x.code === 'MISSING_STATUTORY_CONFIG' ? fix[x.code] ?? [null, null] : [null, null];
      return {
        id: x.id, run_id: id, employee: emp(x.employee), code: x.code, severity: x.blocking ? 'blocking' : 'warning', message: x.message,
        fix_link: link, fix_label: label, status: x.status ?? 'open', resolution: x.resolution ?? null, resolved_by_name: x.resolved_by_name ?? null,
        resolved_at: x.resolved_at ?? null, alt_link: null, alt_label: null,
      } as RunException & { alt_link: string | null; alt_label: string | null };
    });
  },
  /** Backend exceptions are re-evaluated by recomputing the run from its frozen inputs (idempotent). */
  recheck: async (runId: string) => {
    await post(`/payroll/runs/${runId}/compute`, undefined, true);
    return {} as RunException;
  },
  /** Holding salary = excluding the employee from this run (audited, with reason). */
  hold: async (runId: string, exId: string, reason: string) => {
    await post(`/payroll/runs/${runId}/exclude`, { employee_id: exId.split(':')[0], reason });
    return {} as RunException;
  },
  payslips: async (runId: string): Promise<PayslipSummary[]> => (await get<Paginated<B>>('/payslips', { run_id: runId, page_size: 200 })).items.map(mapSlipSummary),
  bankFile: async (runId: string): Promise<BankFileResult> => {
    const r = await post(`/payroll/runs/${runId}/bank-file`, {}, true);
    const content = (await http.get<string>(signedPath(r.download_url), { responseType: 'text' })).data;
    return {
      filename: `bank-transfer-${runId}.csv`, content, mime: 'text/csv', included: r.count, total: m(r.total_amount),
      excluded: (r.blocked ?? []).map((x: B) => ({ employee: { id: x.employee_id, employee_code: x.employee_code ?? '', name: x.name ?? x.employee_code ?? x.employee_id }, reason: String(x.reason).replace(/_/g, ' ').toLowerCase() })),
    };
  },
  register_report: async (runId: string, type: string) => mapReport(await get(`/payroll/reports/${type}-register`, { run_id: runId }), `${type}-register`),
  correction: async (runId: string, b: B) => mapRun(await post(`/payroll/runs/${runId}/correction`, b, true)),
};

/* ---------------- reports ---------------- */

const MONEY_COLS = new Set(['gross', 'deductions', 'net', 'employer', 'cost', 'previous_net', 'current_net', 'delta', 'pf_wage', 'esi_wage', 'employee_share', 'employer_share', 'pt', 'tds', 'taxable', 'principal', 'emi', 'outstanding', 'total_amount']);
const HIDDEN_COLS = new Set(['employee_id', 'department_id', 'loan_id', 'bank_file_id']);

export function mapReport(r: B, key: string, title?: string): TableReport {
  const rows: B[] = r.rows ?? [];
  const cols: string[] = [];
  rows.forEach((x) => Object.keys(x).forEach((k) => !cols.includes(k) && !HIDDEN_COLS.has(k) && cols.push(k)));
  const isMoney = (k: string) => MONEY_COLS.has(k) || /^[A-Z][A-Z0-9_]+$/.test(k);
  const totals = r.totals && Object.values(r.totals).every((v) => typeof v !== 'object') ? Object.fromEntries(Object.entries(r.totals).map(([k, v]) => [k, isMoney(k) ? m(v) : (v as string)])) : undefined;
  if (totals && cols[0] && !(cols[0] in totals)) totals[cols[0]] = 'Total';
  return {
    key, title: title ?? titleCase(key.replace(/-/g, ' ')),
    columns: cols.map((k) => ({ key: k, label: /^[A-Z][A-Z0-9_]+$/.test(k) ? k : titleCase(k), money: isMoney(k) })),
    rows: rows.map((x) => Object.fromEntries(cols.map((k) => [k, isMoney(k) && x[k] !== null && x[k] !== undefined ? m(x[k]) : (x[k] ?? null)]))),
    totals,
  };
}

const REPORTS = [
  { key: 'salary-register', title: 'Salary register', description: 'Component-wise pay per employee', needs_run: true },
  { key: 'variance', title: 'Variance vs previous run', description: 'Net pay change per employee', needs_run: true },
  { key: 'cost-by-department', title: 'Cost by department', description: 'Gross + employer contributions', needs_run: true },
  { key: 'pf-register', title: 'PF register', description: 'PF wage and contributions', needs_run: true },
  { key: 'esi-register', title: 'ESI register', description: 'ESI wage and contributions', needs_run: true },
  { key: 'pt-register', title: 'Professional tax register', description: 'PT deducted per employee', needs_run: true },
  { key: 'tds-register', title: 'TDS register', description: 'Taxable income and TDS', needs_run: true },
  { key: 'disbursement-register', title: 'Disbursement register', description: 'Bank files, UTRs, blocked credits', needs_run: true },
  { key: 'loans', title: 'Loans outstanding', description: 'Active and paused loans', needs_run: false },
];

export const reportsBe = {
  catalog: async () => REPORTS,
  get: async (key: string, params: Params): Promise<TableReport> => {
    const meta = REPORTS.find((r) => r.key === key);
    let runId = params.run_id as string | undefined;
    if (meta?.needs_run && !runId) {
      const runs = await get<Paginated<B>>('/payroll/runs', { status: 'locked,disbursed', page_size: 1 });
      runId = runs.items[0]?.id;
      if (!runId) return { key, title: meta.title, subtitle: 'No locked run yet', columns: [], rows: [] };
    }
    return mapReport(await get(`/payroll/reports/${key}`, { run_id: runId }), key, meta?.title);
  },
};

/* ---------------- dashboard ---------------- */

export const dashboardBe = async (): Promise<PayrollDashboard> => {
  const d = await get('/payroll/dashboard');
  return {
    current_run: d.current_run ? mapRun(d.current_run) : null,
    previous_run: d.previous_run ? { ...d.previous_run, totals: mapTotals(d.previous_run.totals) } : null,
    variance: d.variance ? { ...d.variance, gross_delta: m(d.variance.gross_delta), net_delta: m(d.variance.net_delta) } : null,
    pending: { ...d.pending, reimbursements_payable_amount: m(d.pending.reimbursements_payable_amount) },
    cost_by_department: d.cost_by_department.map((x: B) => ({ ...x, gross: m(x.gross), employer_cost: m(x.employer_cost) })),
    trend: d.trend.map((x: B) => ({ period_label: x.period_label, gross: m(x.gross), net: m(x.net) })),
    statutory_unconfirmed: d.statutory_unconfirmed,
  };
};

/* ================================================================================================ */
/* Salary setup                                                                                     */
/* ================================================================================================ */

const HOSPITAL_CATS = new Set(['hospital', 'night', 'on_call', 'oncall', 'shift_differential', 'overtime', 'risk', 'locum', 'visiting']);
const VIRTUAL_COMPONENTS: SalaryComponent[] = [
  ['PF_EE', 'Provident Fund', 'statutory'], ['ESI_EE', 'ESI', 'statutory'], ['PT', 'Professional Tax', 'statutory'], ['TDS', 'Income Tax (TDS)', 'statutory'], ['LOAN_EMI', 'Loan EMI', 'system'],
].map(([code, name, method], i) => ({
  id: `sys-${code}`, code: code!, name: name!, type: 'deduction', method: method as 'statutory' | 'system', category: method as 'statutory' | 'system',
  basis: 'full', taxable: false, pf_applicable: false, esi_applicable: false, order: 900 + i, effective_from: '2000-01-01', version: 1, status: 'active',
  needs_confirmation: false, updated_at: '',
}));
const isVirtual = (code: string) => VIRTUAL_COMPONENTS.some((c) => c.code === code);

function mapComponent(c: B): SalaryComponent {
  const method = c.method === 'percent' ? 'percentage' : c.method === 'balance' ? 'formula' : c.method;
  return {
    id: c.id, code: c.code, name: c.name, type: c.type === 'deduction' ? 'deduction' : 'earning', method, category: HOSPITAL_CATS.has(c.category) ? 'hospital' : 'standard',
    amount: mOrNull(c.amount), percentage: c.percent != null ? String(c.percent) : null, base_component: c.of_component ?? null,
    formula: c.method === 'balance' ? 'CTC_M − other earnings (balance)' : c.formula ?? c.rate_formula ?? null, rate: mOrNull(c.rate),
    unit_input: c.input ?? null, basis: c.basis ?? 'prorated', taxable: !!c.flags?.taxable, pf_applicable: !!c.flags?.pf_applicable,
    esi_applicable: !!c.flags?.esi_applicable, order: c.order ?? 0, effective_from: c.effective_from, version: c.version ?? 1,
    status: c.active === false ? 'inactive' : 'active', needs_confirmation: !!c.needs_confirmation, description: c.description ?? null, updated_at: c.updated_at ?? c.created_at,
  };
}

function toBeComponent(d: Partial<SalaryComponent>, forCreate: boolean): B {
  const method = d.method === 'percentage' ? 'percent' : d.method;
  const out: B = {
    name: d.name, method, order: d.order, basis: d.basis === 'actuals' ? 'full' : d.basis, effective_from: d.effective_from,
    category: d.category === 'hospital' ? 'hospital' : 'standard', needs_confirmation: !!d.needs_confirmation, description: d.description || null,
    flags: { taxable: !!d.taxable, pf_applicable: !!d.pf_applicable, esi_applicable: !!d.esi_applicable },
    amount: method === 'fixed' ? d.amount || null : null, percent: method === 'percent' ? d.percentage || null : null,
    of_component: method === 'percent' ? d.base_component || null : null, formula: method === 'formula' ? d.formula || null : null,
    rate: method === 'rate' ? d.rate || null : null, input: method === 'rate' ? d.unit_input || null : null,
  };
  if (forCreate) Object.assign(out, { code: d.code, type: d.type });
  return out;
}

function mapStructure(s: B): SalaryStructure {
  return {
    id: s.id, code: s.code, name: s.name, grade_ids: s.scope?.grade_ids ?? [], facility_id: s.scope?.facility_ids?.[0] ?? null,
    statutory_profile: s.statutory_profile ?? 'employee', component_codes: (s.components ?? []).map((c: B) => c.code), effective_from: s.effective_from,
    version: s.version ?? 1, status: s.active === false ? 'inactive' : 'active', employee_count: s.employee_count ?? 0, updated_at: s.updated_at ?? s.created_at,
  };
}

const mapLines = (a: B[] | undefined): BreakupLine[] => (a ?? []).map((l) => ({ code: l.code, name: l.name, type: l.type, amount: m(l.amount), basis: l.basis ?? undefined }));
function mapBreakup(s: B | null | undefined): SalaryBreakup | null {
  if (!s) return null;
  return {
    ctc_annual: m(s.ctc_annual), ctc_monthly: m(s.ctc_monthly), earnings: mapLines(s.earnings), deductions: mapLines(s.deductions), employer: mapLines(s.employer),
    variable: s.variable ?? [], gross_monthly: m(s.gross_monthly), deductions_monthly: m(s.deductions_monthly), net_monthly: m(s.net_monthly), employer_monthly: m(s.employer_monthly),
  };
}

async function structureCode(id: string): Promise<string> {
  if (!id) return id;
  const s = (await get<B[]>('/payroll/structures')).find((x) => x.id === id || x.code === id);
  if (s) return s.code;
  return (await get(`/payroll/structures/${id}`)).code;
}

export const setupBe = {
  components: async (): Promise<SalaryComponent[]> => [...(await get<B[]>('/payroll/components')).map(mapComponent), ...VIRTUAL_COMPONENTS],
  inputs: async (): Promise<FormulaInput[]> => get('/payroll/components/inputs'),
  saveComponent: async (d: Partial<SalaryComponent>) =>
    mapComponent(d.id && !d.id.startsWith('sys-') ? await patch(`/payroll/components/${d.id}`, toBeComponent(d, false)) : await post('/payroll/components', toBeComponent(d, true))),
  previewComponent: async (b: { component: Partial<SalaryComponent>; sample_ctc_annual: string; structure_id?: string }): Promise<ComponentPreviewResult> => {
    const r = await post('/payroll/components/preview', {
      component: { ...toBeComponent(b.component, true), code: b.component.code || 'DRAFT' }, sample_ctc_annual: b.sample_ctc_annual || '600000',
      structure_code: b.structure_id ? await structureCode(b.structure_id) : null,
    });
    return { ...r, sample_ctc_annual: m(r.sample_ctc_annual), result: mOrNull(r.result), lines: mapLines(r.lines) };
  },
  structures: async (): Promise<SalaryStructure[]> => (await get<B[]>('/payroll/structures')).map(mapStructure),
  saveStructure: async (d: Partial<SalaryStructure>) => {
    const body = {
      name: d.name, statutory_profile: d.statutory_profile, effective_from: d.effective_from,
      scope: { grade_ids: d.grade_ids ?? [], facility_ids: d.facility_id ? [d.facility_id] : [] },
      components: (d.component_codes ?? []).filter((c) => !isVirtual(c) && !['PF', 'ESI', 'PT', 'TDS', 'SPL'].includes(c)).map((code) => ({ code })),
    };
    return mapStructure(d.id ? await patch(`/payroll/structures/${d.id}`, body) : await post('/payroll/structures', { ...body, code: d.code }));
  },
  employeeSalaries: async (params: Params): Promise<Paginated<EmployeeSalaryRow>> => {
    const r = await get<Paginated<B>>('/payroll/employee-salaries', params);
    return { ...r, items: r.items.map((x) => ({ ...x, employee: { ...empRef(x.employee), grade_code: x.employee?.grade_code, employment_type: x.employee?.employment_type, status: x.employee?.status }, ctc_annual: mOrNull(x.ctc_annual), gross_monthly: mOrNull(x.gross_monthly) }) as EmployeeSalaryRow) };
  },
  employeeSalary: async (id: string): Promise<EmployeeSalaryDetail> => {
    const d = await get(`/employees/${id}/salary`);
    const e = d.employee ?? {};
    return {
      employee: { ...empRef(e), grade_code: e.grade_code, employment_type: e.employment_type, status: e.status, facility_id: e.facility_id },
      current: d.current ? {
        id: d.current.id, structure_id: d.current.structure_id, structure_name: d.current.structure_name, ctc_annual: m(d.current.ctc), effective_from: d.current.effective_from,
        overrides: (d.current.overrides ?? []).filter((o: B) => o.amount != null).map((o: B) => ({ code: o.code, amount: m(o.amount) })),
        updated_by_name: d.current.updated_by_name, updated_at: d.current.updated_at ?? d.current.created_at,
      } : null,
      breakup: mapBreakup(d.summary),
      history: (d.history ?? []).map((h: B) => ({ id: h.id, structure_name: h.structure_name, ctc_annual: m(h.ctc), effective_from: h.effective_from, effective_to: h.effective_to ?? null, updated_by_name: h.updated_by_name ?? '—' })),
      last_locked_period: d.last_locked_period ?? null, min_effective_from: d.min_effective_from ?? null,
    };
  },
  assignSalary: async (id: string, b: { structure_id: string; ctc_annual: string; effective_from: string; overrides: { code: string; amount: string }[] }) => {
    await put(`/employees/${id}/salary`, { structure_code: await structureCode(b.structure_id), ctc: b.ctc_annual, effective_from: b.effective_from, overrides: b.overrides });
    return setupBe.employeeSalary(id);
  },
  previewSalary: async (b: { structure_id: string; ctc_annual: string; overrides?: { code: string; amount: string }[] }) =>
    mapBreakup(await post('/payroll/salary-preview', { structure_code: await structureCode(b.structure_id), ctc: b.ctc_annual, overrides: b.overrides ?? [] })) as SalaryBreakup,
};

/* ---------------- statutory ---------------- */

const slabsFromBe = (a: B[] | undefined, key: 'amount' | 'rate'): Slab[] => (a ?? []).map((s) => ({ from: m(s.min), to: mOrNull(s.max), [key]: key === 'amount' ? m(s.amount) : String(s.rate ?? '') }));
const slabsToBe = (a: Slab[] | undefined, key: 'amount' | 'rate') => (a ?? []).map((s) => ({ min: s.from || '0', max: s.to || null, [key]: (key === 'amount' ? s.amount : s.rate) || '0' }));

function paramsFromBe(type: string, p: B): StatutoryConfig['params'] {
  const out: B = { ...p };
  if (type === 'PT') out.slabs = slabsFromBe(p.slabs, 'amount');
  if (type === 'TDS') {
    const reg = p.regimes?.[p.default_regime] ?? {};
    Object.assign(out, { regime: p.default_regime, standard_deduction: reg.standard_deduction ?? '', rebate_limit: reg.rebate?.max_income ?? '', cess_rate: reg.cess_rate ?? '', slabs: slabsFromBe(reg.slabs, 'rate') });
    delete out.regimes;
    delete out.default_regime;
  }
  if (type === 'LWF') {
    out.deduction_months = (p.months ?? []).join(',');
    delete out.months;
  }
  return out as StatutoryConfig['params'];
}

function paramsToBe(type: string, p: StatutoryConfig['params']): B {
  const out: B = { ...p };
  if (type === 'PT') out.slabs = slabsToBe(p.slabs as Slab[], 'amount');
  if (type === 'TDS') {
    const regime = String(p.regime || 'new');
    out.default_regime = regime;
    out.regimes = { [regime]: { slabs: slabsToBe(p.slabs as Slab[], 'rate'), standard_deduction: p.standard_deduction || '0', cess_rate: p.cess_rate || '0', ...(p.rebate_limit ? { rebate: { max_income: p.rebate_limit, max_rebate: p.rebate_limit } } : {}) } };
    ['regime', 'slabs', 'standard_deduction', 'cess_rate', 'rebate_limit'].forEach((k) => delete out[k]);
  }
  if (type === 'LWF') {
    out.months = String(p.deduction_months ?? '').split(',').map((x) => x.trim()).filter(Boolean).map(Number);
    delete out.deduction_months;
  }
  Object.keys(out).forEach((k) => out[k] === '' && delete out[k]);
  return out;
}

function mapStatutory(s: B): StatutoryConfig {
  return {
    id: s.id, type: s.type, jurisdiction: s.jurisdiction ?? 'National', params: paramsFromBe(s.type, s.params ?? {}), effective_from: s.effective_from,
    effective_to: s.effective_to ?? null, version: s.seq ?? s.version ?? 1, status: s.status ?? 'active', confirmed_by_finance: !!s.confirmed_by_finance,
    confirmed_by_name: s.confirmed_by_name ?? null, notes: s.description ?? null, updated_by_name: s.updated_by_name ?? '—', updated_at: s.updated_at ?? s.created_at,
  };
}

export const statutoryBe = {
  list: async () => (await get<B[]>('/payroll/statutory-configs')).map(mapStatutory),
  save: async (b: Partial<StatutoryConfig>) => {
    const params = paramsToBe(b.type!, b.params ?? {});
    const jurisdiction = !b.jurisdiction || /^national$/i.test(b.jurisdiction) ? null : b.jurisdiction;
    const r = b.id
      ? await patch(`/payroll/statutory-configs/${b.id}`, { params, effective_from: b.effective_from, description: b.notes ?? null })
      : await post('/payroll/statutory-configs', { type: b.type, jurisdiction, params, effective_from: b.effective_from, description: b.notes ?? null });
    return mapStatutory(r);
  },
  confirm: async (id: string) => mapStatutory(await post(`/payroll/statutory-configs/${id}/confirm`)),
};

/* ================================================================================================ */
/* Loans & F&F                                                                                      */
/* ================================================================================================ */

const LOAN_STATUS: Record<string, Loan['status']> = { pending_approval: 'requested' };
function mapLoan(l: B): Loan {
  return {
    id: l.id, loan_no: l.loan_no, employee: empRef(l.employee), kind: l.type ?? 'loan', purpose: l.purpose ?? '', principal: m(l.principal),
    interest_rate: String(Number(l.interest_rate ?? 0)), tenure_months: l.tenure_months, emi: m(l.emi), outstanding: m(l.status === 'pending_approval' ? l.principal : l.outstanding),
    recovered: m(l.recovered), start_period: l.start_period, status: LOAN_STATUS[l.status] ?? l.status,
    schedule: (l.schedule ?? []).map((r: B) => ({ ...r, emi: m(r.emi), principal: m(r.principal), interest: m(r.interest), balance: m(r.balance) })),
    requested_by: emp(l.requested_by_ref), approved_by: emp(l.approved_by_ref), approved_at: l.approved_at ?? null,
    history: (l.history ?? []).map((h: B) => ({ ...h, by: h.by ?? '' })), created_at: l.created_at,
  };
}

export const loansBe = {
  list: async (params: Params) => (await get<B[]>('/payroll/loans', { ...params, status: params.status === 'requested' ? 'pending_approval' : params.status })).map(mapLoan),
  create: async (b: { employee_id: string; kind: string; purpose: string; principal: string; interest_rate: string; tenure_months: number; start_period: string }) =>
    mapLoan(await post('/payroll/loans', { employee_id: b.employee_id, type: b.kind, purpose: b.purpose, principal: b.principal, interest_rate: b.interest_rate, tenure_months: Number(b.tenure_months), start_period: b.start_period }, true)),
  action: async (id: string, action: string, body?: B) => {
    if (action === 'approve') return mapLoan(await post(`/payroll/loans/${id}/decide`, { approve: true }));
    if (action === 'reject') return mapLoan(await post(`/payroll/loans/${id}/decide`, { approve: false, reason: body?.reason }));
    return mapLoan(await post(`/payroll/loans/${id}/${action}`, body ?? {}, action === 'foreclose'));
  },
};

function mapFnf(f: B): FnfSettlement {
  return {
    ...f, employee: { ...empRef(f.employee), date_of_joining: f.employee?.date_of_joining, status: f.employee?.status === 'on_notice' ? 'notice' : f.employee?.status },
    lines: (f.lines ?? []).map((l: B) => ({ ...l, amount: m(l.amount) })), total_dues: m(f.total_dues), total_recoveries: m(f.total_recoveries), net_payable: m(f.net_payable),
    computed_by: emp(f.computed_by), approved_by: emp(f.approved_by), notes: f.notes ?? [],
  } as FnfSettlement;
}

export const fnfBe = {
  list: async () => (await get<B[]>('/payroll/fnf-statements')).map(mapFnf),
  get: async (employeeId: string) => mapFnf(await get(`/payroll/fnf/employee/${employeeId}`)),
  action: async (employeeId: string, action: string, body?: B) => mapFnf(await post(`/payroll/fnf/employee/${employeeId}/${action}`, body ?? {}, action === 'mark-paid')),
};

/* ================================================================================================ */
/* Reimbursements                                                                                   */
/* ================================================================================================ */

function mapClaim(c: B): Claim {
  let status = c.status as ClaimStatus;
  if (c.status === 'submitted' && (c.current_step ?? 1) > 1) status = 'manager_approved';
  if (c.status === 'approved' && c.approved_amount != null && Number(c.approved_amount) < Number(c.claimed_amount)) status = 'partially_approved';
  return {
    id: c.id, claim_no: c.claim_no, employee: empRef(c.employee), expense_date: c.expense_date, category: c.category, purpose: c.purpose, amount: m(c.claimed_amount),
    approved_amount: mOrNull(c.approved_amount), currency: c.currency ?? 'INR', cost_center: c.cost_center ?? '—', receipt: c.receipt ?? null, status,
    duplicate_of: c.duplicate_of_nos ?? [], manager: emp(c.manager), approval_id: c.workflow_instance_id ?? null,
    clarification_question: c.clarification_question ?? null, clarification_response: c.clarification_response ?? null, finance_note: c.finance_note ?? null,
    payout_mode: ['approved', 'paid'].includes(c.status) ? (c.payout_via === 'payroll' ? 'payroll' : 'separate') : null,
    payout_run_no: c.payroll_period ? `PR-${c.payroll_period}` : null,
    payment: c.status === 'paid' ? { payment_date: c.payment_date ?? c.payroll_period ?? '', payment_reference: c.payment_reference ?? '', paid_by_name: c.payout_via === 'payroll' ? 'Payroll' : 'Finance', paid_at: c.paid_at } : null,
    history: c.history ?? [], created_at: c.created_at, can_decide_manager: !!c.can_decide && c.stage === 'manager',
  };
}

export const claimsBe = {
  mine: async () => (await get<Paginated<B>>('/reimbursements/mine', { page_size: 200 })).items.map(mapClaim),
  queue: async (params: Params): Promise<Paginated<Claim>> => {
    const r = await get<Paginated<B>>('/reimbursements', params);
    return { ...r, items: r.items.map(mapClaim) };
  },
  get: async (id: string) => mapClaim(await get(`/reimbursements/${id}`)),
  checkDuplicate: async (b: { expense_date: string; category: string; amount: string }): Promise<DuplicateCheck> => {
    const r = await post('/reimbursements/check-duplicate', b);
    return { duplicates: r.duplicates.map((d: B) => ({ ...d, amount: m(d.amount) })) };
  },
  create: async (b: { expense_date: string; category: string; purpose: string; amount: string; cost_center?: string; receipt: FileMeta | null; submit: boolean }) => {
    const receipt_file_id = await uploadReceipt('/reimbursements/receipts', b.receipt);
    const c = await post('/reimbursements', { expense_date: b.expense_date, category: b.category, purpose: b.purpose, amount: b.amount, cost_center: b.cost_center || null, receipt_file_id }, true);
    return mapClaim(b.submit ? await post(`/reimbursements/${c.id}/submit`) : c);
  },
  action: async (id: string, action: string, body?: B) => {
    const map: Record<string, () => Promise<B>> = {
      approve: () => post(`/reimbursements/${id}/approve`, { approved_amount: body?.approved_amount, comment: body?.note }),
      reject: () => post(`/reimbursements/${id}/reject`, { comment: body?.reason }),
      clarify: () => post(`/reimbursements/${id}/clarify`, { question: body?.question }),
      respond: async () => post(`/reimbursements/${id}/respond`, { response: body?.response, receipt_file_id: await uploadReceipt('/reimbursements/receipts', body?.receipt) }),
      'mark-paid': () => post(`/reimbursements/${id}/mark-paid`, { payment_reference: body?.payment_reference, payment_date: body?.payment_date }, true),
      'queue-payroll': () => post(`/reimbursements/${id}/queue-payroll`, { undo: !!body?.undo }),
    };
    return mapClaim(await (map[action] ?? (() => post(`/reimbursements/${id}/${action}`, body ?? {})))());
  },
};

/* ================================================================================================ */
/* Travel                                                                                           */
/* ================================================================================================ */

function mapTravel(t: B): TravelRequest {
  return {
    id: t.id, travel_no: t.request_no, employee: empRef(t.employee), purpose: t.purpose, origin: t.origin, destination: t.destination,
    departure_at: String(t.departure_at).slice(0, 10), return_at: String(t.return_at).slice(0, 10), mode: t.mode, estimated_cost: m(t.estimated_cost),
    approved_amount: mOrNull(t.approved_amount), actual_total: m(t.actual_total), allowance_estimate: mOrNull(t.allowance_estimate?.estimated_allowance),
    settled_amount: mOrNull(t.settled_amount), cost_center: t.cost_center ?? '—', status: t.status === 'claim_submitted' ? 'expenses_submitted' : t.status,
    approval_id: t.workflow_instance_id ?? null, approver: emp(t.approver),
    expenses: (t.expenses ?? []).map((e: B) => ({ id: e.id, expense_type: e.expense_type, amount: m(e.amount), currency: e.currency ?? 'INR', expense_date: e.expense_date, description: e.description ?? '', receipt: e.receipt ?? null })),
    settlement: t.status === 'settled' ? { amount: m(t.settled_amount), payment_reference: t.payment_reference ?? '', payment_date: t.payment_date ?? '', settled_by_name: t.settled_by_name ?? 'Finance', settled_at: t.settled_at, note: t.settlement_remarks ?? null } : null,
    history: t.history ?? [], created_at: t.created_at, can_decide: !!t.can_decide,
  };
}

export const travelBe = {
  mine: async () => (await get<Paginated<B>>('/travel-requests/mine', { page_size: 200 })).items.map(mapTravel),
  queue: async (params: Params): Promise<Paginated<TravelRequest>> => {
    const r = await get<Paginated<B>>('/travel-requests', params);
    return { ...r, items: r.items.map(mapTravel) };
  },
  get: async (id: string) => mapTravel(await get(`/travel-requests/${id}`)),
  estimate: async (departure_at?: string, return_at?: string): Promise<TravelAllowanceEstimate> => {
    const e = await get('/travel-allowance/estimate', { departure_date: departure_at, return_date: return_at });
    return { days: e.days, per_diem: m(e.per_diem), per_diem_total: m(e.per_diem_total), rule_code: e.rule_name ?? null, rule_version: e.rule_version ?? (e.rule_id ? 1 : null), placeholder: true, note: e.note ?? '' };
  },
  create: async (b: { purpose: string; origin: string; destination: string; departure_at: string; return_at: string; mode: string; estimated_cost: string; cost_center: string }) =>
    mapTravel(await post('/travel-requests', { ...b, departure_at: `${b.departure_at}T06:00:00+05:30`, return_at: `${b.return_at}T20:00:00+05:30` }, true)),
  action: async (id: string, action: string, body?: B) => {
    const map: Record<string, () => Promise<B>> = {
      approve: () => post(`/travel-requests/${id}/approve`, { approve: true, approved_amount: body?.approved_amount, comment: body?.comment }),
      reject: () => post(`/travel-requests/${id}/approve`, { approve: false, comment: body?.reason }),
      'submit-expenses': () => post(`/travel-requests/${id}/submit-claim`),
      settle: () => post(`/travel-requests/${id}/settle`, { payment_reference: body?.payment_reference, payment_date: body?.payment_date, settled_amount: body?.settled_amount, remarks: body?.note }, true),
    };
    return mapTravel(await (map[action] ?? (() => post(`/travel-requests/${id}/${action}`, body ?? {})))());
  },
  addExpense: async (id: string, b: { expense_type: string; amount: string; expense_date: string; description: string; receipt: FileMeta | null }) => {
    const receipt_file_id = await uploadReceipt(`/travel-requests/${id}/receipts`, b.receipt);
    await post(`/travel-requests/${id}/expenses`, { expense_type: b.expense_type, amount: b.amount, expense_date: b.expense_date, description: b.description || null, receipt_file_id });
    return travelBe.get(id);
  },
  deleteExpense: async (id: string, expId: string) => {
    await del(`/travel-requests/${id}/expenses/${expId}`);
    return travelBe.get(id);
  },
};

/* ================================================================================================ */
/* Allowances                                                                                       */
/* ================================================================================================ */

const unitToBe = (u?: string | null) => (u ? (u === 'ONCALL_COUNT' ? 'oncall_shifts' : u.toLowerCase()) : null);
const unitFromBe = (u?: string | null) => (u ? (u === 'oncall_shifts' ? 'ONCALL_COUNT' : u.toUpperCase()) : null);
const typeFromCode = (code: string) => {
  const t = code.toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^[^A-Z]+/, '').slice(0, 21);
  return t.length >= 2 ? t : `ALW_${t}`;
};
const stringify = (o: B | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => !k.endsWith('_id') && v !== null && typeof v !== 'object').map(([k, v]) => [k, String(v)]));

function mapRule(r: B): AllowanceRule {
  const el = r.eligibility ?? {};
  return {
    id: r.id, rule_code: r.rule_code ?? r.allowance_type, name: r.name, allowance_type: r.category ?? 'other',
    eligibility: { grade_ids: el.grade_ids ?? [], department_types: el.department_types ?? [], facility_ids: el.facility_ids ?? [], employment_types: el.employment_types ?? [] },
    calculation_method: r.calculation_method, unit_input: unitFromBe(r.unit_input), rate: r.rate != null ? String(r.rate) : '', cap: mOrNull(r.cap),
    frequency: r.frequency === 'per_event' ? 'per_event' : 'monthly', effective_from: r.effective_from, effective_to: r.effective_to ?? null, version: r.version,
    status: r.display_status ?? r.status, placeholder: !!r.placeholder, created_by_name: r.created_by_name ?? '—', created_at: r.created_at,
  };
}

function ruleBody(b: Partial<AllowanceRule>): B {
  return {
    name: b.name, rule_code: b.rule_code, category: b.allowance_type, calculation_method: b.calculation_method, rate: b.rate || null,
    unit_input: b.calculation_method === 'per_unit' ? unitToBe(b.unit_input) : null, cap: b.cap || null, frequency: b.frequency,
    placeholder: !!b.placeholder, effective_from: b.effective_from, eligibility: b.eligibility,
  };
}

function mapPeriod(p: B): AllowancePeriod {
  return { ...p, total: m(p.total), count: p.count ?? 0 } as AllowancePeriod;
}

function mapCalc(c: B): AllowanceCalculation {
  return {
    id: c.id, period: c.period, employee: empRef(c.employee), rule_id: c.rule_id, rule_code: c.rule_code, rule_name: c.allowance_name ?? c.rule_code, rule_version: c.rule_version,
    input_snapshot: stringify(c.input_snapshot), calculated_amount: m(c.calculated_amount), approved_amount: mOrNull(c.approved_amount), explanation: c.explanation ?? '',
    status: c.status === 'paid' ? 'locked' : c.status,
  };
}

export const allowancesBe = {
  rules: async () => (await get<B[]>('/allowance-rules')).map(mapRule),
  saveRule: async (mode: 'create' | 'version' | 'edit', id: string | undefined, body: Partial<AllowanceRule>) => {
    if (mode === 'create') return mapRule(await post('/allowance-rules', { ...ruleBody(body), allowance_type: typeFromCode(body.rule_code ?? body.name ?? 'ALW'), status: 'draft' }));
    if (mode === 'version') return mapRule(await post(`/allowance-rules/${id}/versions`, ruleBody(body)));
    return mapRule(await patch(`/allowance-rules/${id}`, ruleBody(body)));
  },
  activate: async (id: string) => mapRule(await post(`/allowance-rules/${id}/activate`)),
  preview: async (b: { employee_id: string; rule_id: string; period: string; units?: string }): Promise<AllowancePreview> => {
    const rows = await post<B[]>('/allowance-calculations/preview', { period: b.period, employee_ids: [b.employee_id], rule_id: b.rule_id, units: b.units || null });
    const r = rows[0];
    if (!r) throw Object.assign(new Error('Employee is not employed in this period'), { response: { data: { error: { message: 'Employee is not employed in this period' } } } });
    return { employee: empRef(r.employee), rule_code: r.rule_code, rule_version: r.rule_version, input_snapshot: stringify(r.input_snapshot), calculated_amount: m(r.calculated_amount), explanation: r.explanation ?? '', eligible: !!r.eligible };
  },
  periods: async () => (await get<B[]>('/allowance-calculations/periods')).map(mapPeriod),
  calcs: async (period: string, params: Params) => {
    const [periods, items] = await Promise.all([allowancesBe.periods(), get<B[]>('/allowance-calculations', { period, q: params.q })]);
    const p = periods.find((x) => x.period === period) ?? mapPeriod({ period, status: 'open', total: '0', count: 0 });
    return { period: p, items: items.map(mapCalc) };
  },
  run: async (period: string) => {
    await post('/allowance-calculations/run', { period }, true);
    return (await allowancesBe.periods()).find((x) => x.period === period)!;
  },
  periodAction: async (period: string, action: 'approve' | 'lock') => {
    await post(`/allowance-calculations/${action}`, { period });
    return (await allowancesBe.periods()).find((x) => x.period === period)!;
  },
  approveCalc: async (id: string, approved_amount: string, note?: string) => mapCalc(await post(`/allowance-calculations/${id}/approve`, { approved_amount, comment: note })),
};

/* ================================================================================================ */
/* Bank details                                                                                     */
/* ================================================================================================ */

const BANK_STATUS: Record<string, BankChangeRequest['status'] | 'superseded'> = { pending: 'pending_verification', verified: 'verified', rejected: 'rejected', superseded: 'superseded' };
function mapBankReq(r: B): BankChangeRequest {
  return {
    id: r.id, request_no: r.request_no, employee: empRef(r.employee), account_holder_name: r.account_holder_name, bank_name: r.bank_name,
    account_number_masked: r.account_masked, ifsc: r.ifsc, account_type: r.account_type ?? 'savings', proof: r.proof ?? null, current_masked: r.current_masked ?? null,
    status: (BANK_STATUS[r.verification_status] ?? r.verification_status) as BankChangeRequest['status'], reason: r.decision_reason ?? r.reason ?? null,
    requested_by_name: r.requested_by_name ?? '—', requested_by_id: r.requested_by_id ?? '', requested_at: r.requested_at, verified_by_name: r.verified_by_name ?? null,
    verified_at: r.verified_at ?? null, name_match: !!r.name_match,
  };
}
const mapBankDetails = (r: B): BankDetails => ({
  account_holder_name: r.account_holder_name, bank_name: r.bank_name, account_number_masked: r.account_masked, ifsc: r.ifsc, account_type: r.account_type ?? 'savings',
  verification_status: 'verified', effective_from: r.effective_from, verified_by_name: r.verified_by_name ?? null, verified_at: r.verified_at ?? null,
});
const bankBody = (b: B) => ({ account_holder_name: b.account_holder_name, bank_name: b.bank_name, account_number: b.account_number, ifsc: b.ifsc, account_type: b.account_type });

export const bankBe = {
  mine: async (): Promise<{ current: BankDetails | null; requests: BankChangeRequest[] }> => {
    const r = await get('/employees/me/bank-details');
    return { current: r.current ? mapBankDetails(r.current) : null, requests: ((r.history ?? []) as B[]).map(mapBankReq) };
  },
  change: async (b: B) => mapBankReq({ ...(await post('/employees/me/bank-details/change-request', bankBody(b))), request_no: '' }),
  changeFor: async (b: B) => mapBankReq({ ...(await post(`/employees/${b.employee_id}/bank-details`, bankBody(b))), request_no: '' }),
  requests: async (params: Params) => {
    const rows = await get<B[]>('/admin/bank-change-requests', { status: params.status ? 'pending' : 'all', employee_id: params.employee_id, q: params.q });
    return paginate(rows.map(mapBankReq), params);
  },
  accounts: async (params: Params) => {
    const r = await get<Paginated<B>>('/payroll/bank-details', params);
    return { ...r, items: r.items.map((x) => ({ ...x, employee: empRef(x.employee) })) };
  },
  decide: async (id: string, action: 'verify' | 'reject', reason?: string) =>
    mapBankReq(await post(`/admin/bank-change-requests/${id}/verify`, action === 'verify' ? { approve: true } : { approve: false, reason })),
};

/* ================================================================================================ */
/* Payslips & tax                                                                                   */
/* ================================================================================================ */

function mapSlipSummary(s: B): PayslipSummary {
  return {
    id: s.id, run_id: s.run_id, run_type: s.run_type === 'regular' ? 'regular' : s.run_type === 'fnf' ? 'off_cycle' : 'arrears', period: s.period,
    period_label: s.period_label ?? periodLabel(s.period), employee: empRef(s.employee), gross: m(s.gross), deductions_total: m(s.deductions_total), net: m(s.net),
    status: s.status === 'superseded' ? 'superseded' : 'published', revised: s.run_type === 'supplementary', generated_at: s.published_at ?? s.created_at,
  };
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function words(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${words(n % 100)}` : ''}`;
  for (const [v, w] of [[1e7, 'Crore'], [1e5, 'Lakh'], [1e3, 'Thousand']] as const) if (n >= v) return `${words(Math.floor(n / v))} ${w}${n % v ? ` ${words(n % v)}` : ''}`;
  return '';
}
/** Rupees in words from a decimal string (integer part via string → number is safe for salary magnitudes). */
export function rupeesInWords(amount: string): string {
  const [r = '0', p = '0'] = amount.replace('-', '').split('.');
  const rupees = Number(r);
  const paise = Number(p.padEnd(2, '0').slice(0, 2));
  return `Rupees ${rupees ? words(rupees) : 'Zero'}${paise ? ` and ${words(paise)} Paise` : ''} only`;
}

async function payslipDetail(id: string): Promise<Payslip> {
  const s = await get(`/payslips/${id}`);
  const lines = (t: string): BreakupLine[] => (s.lines ?? []).filter((l: B) => l.type === t).map((l: B) => ({ code: l.component_code, name: l.name, type: t === 'employer_contribution' ? 'employer' : t, amount: m(l.amount), basis: l.basis }));
  return {
    ...mapSlipSummary(s), facility_name: s.facility_name ?? '', designation: s.designation ?? undefined, department: s.department ?? undefined,
    pan_masked: s.pan_masked ?? '—', uan_masked: s.uan_masked ?? '—', esi_masked: s.esi_masked ?? null, bank_masked: s.bank_masked ?? null, bank_name: s.bank_name ?? null,
    payable_days: String(s.payable_days ?? ''), lop_days: String(s.lop_days ?? '0'), days_in_month: String(s.days_in_month ?? ''),
    earnings: lines('earning'), deductions: lines('deduction'), employer: lines('employer_contribution'), net_in_words: rupeesInWords(m(s.net)),
    ytd: { gross: m(s.ytd?.gross), deductions: m(s.ytd?.deductions), net: m(s.ytd?.net), tds: m(s.ytd?.tds), pf: m(s.ytd?.pf) },
  };
}

async function openBlob(url: string, filename: string) {
  const blob = (await http.get<Blob>(signedPath(url), { responseType: 'blob' })).data;
  const href = URL.createObjectURL(blob);
  const w = window.open(href, '_blank', 'noopener');
  if (!w) {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

export const payslipsBe = {
  mine: async () => (await get<B[]>('/payslips/me')).map(mapSlipSummary),
  get: payslipDetail,
  /** html → opens the server-rendered PDF (audited download); csv → built from the server's line items. */
  download: async (id: string, format: 'html' | 'csv'): Promise<DownloadPayload | null> => {
    if (format === 'html') {
      const { url } = await get(`/payslips/${id}/download`);
      await openBlob(url, `payslip-${id}.pdf`);
      return null;
    }
    const p = await payslipDetail(id);
    const rows = [['Section', 'Component', 'Amount'], ...p.earnings.map((l) => ['Earning', l.name, l.amount]), ...p.deductions.map((l) => ['Deduction', l.name, l.amount]), ['Total', 'Gross', p.gross], ['Total', 'Deductions', p.deductions_total], ['Total', 'Net pay', p.net]];
    return { filename: `payslip-${p.period}.csv`, mime: 'text/csv', content: rows.map((r) => r.map(csvCell).join(',')).join('\n') };
  },
  taxStatements: async (): Promise<TaxStatement[]> => {
    const t = await get('/payroll/tax-statement/me');
    if (!t.fy) return [];
    const finished = (t.to_period ?? '') < today().slice(0, 7);
    return [{
      id: t.fy, financial_year: t.fy, kind: finished ? 'form16' : 'projection', status: finished ? 'available' : 'projected', gross_salary: m(t.totals?.gross),
      exemptions: m(t.declaration?.exemptions_total), standard_deduction: '0.00', taxable_income: m(t.totals?.taxable), tax_payable: m(t.totals?.tds),
      tds_deducted: m(t.totals?.tds), regime: t.declaration?.regime ?? 'default', generated_at: null,
    }];
  },
  downloadTax: async (fy: string): Promise<DownloadPayload> => {
    const t = await get('/payroll/tax-statement/me', { fy });
    const rows = (t.months ?? []).map((x: B) => `<tr><td>${x.period}</td><td>${m(x.gross)}</td><td>${m(x.taxable)}</td><td>${m(x.tds)}</td><td>${m(x.net)}</td></tr>`).join('');
    const content = `<!doctype html><html><head><meta charset="utf-8"><title>Tax statement FY ${t.fy}</title><style>body{font-family:sans-serif;padding:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px;text-align:right}</style></head><body><h2>Annual tax statement · FY ${t.fy}</h2><p>From locked payroll runs ${t.from_period} – ${t.to_period}</p><table><tr><th>Period</th><th>Gross</th><th>Taxable</th><th>TDS</th><th>Net</th></tr>${rows}<tr><th>Total</th><th>${m(t.totals?.gross)}</th><th>${m(t.totals?.taxable)}</th><th>${m(t.totals?.tds)}</th><th>${m(t.totals?.net)}</th></tr></table></body></html>`;
    return { filename: `tax-statement-${t.fy}.html`, mime: 'text/html', content };
  },
};
