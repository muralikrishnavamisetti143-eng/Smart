/** Mock handlers: salary setup, statutory, payroll runs, payslips, reports, dashboard. */
import { mock, paginate, textMatch, badRequest, conflict, forbidden, notFound, MockError } from '@/lib/mock/adapter';
import { newId, nowIso } from '@/lib/mock/db';
import { audit, col, ctx, empById, empRef, inScope, notify, notifyRole, type Ctx } from '@/lib/mock/shared';
import { amountInWords, fromPaise, isMoney, toPaise } from './money';
import { computePay, FORMULA_INPUTS, periodLabel, validateFormula, addMonths, daysInMonth, ZERO_INPUTS, type PayInputs, annualTaxP } from './mockEngine';
import {
  P,
  activeSalary,
  activeStatutory,
  bankStatus,
  computeLine,
  computeRun,
  empName,
  generatePayslipsForRun,
  inputsFor,
  periodEnd,
  runEmployees,
  totalsFor,
  type ExceptionDoc,
  type LineDoc,
  type PayslipDoc,
  type RunDoc,
  type SalaryDoc,
  type StructureDoc,
} from './mockData';
import type { EmployeeRef } from '@/api/lookups';
import type {
  BankFileResult,
  EmployeeSalaryDetail,
  EmployeeSalaryRow,
  PayrollRun,
  Payslip,
  PayslipSummary,
  RegisterRow,
  RunException,
  RunLineDetail,
  SalaryBreakup,
  SalaryComponent,
  StatutoryConfig,
  TableReport,
  TaxStatement,
} from './types';

export const ref = (id?: string | null) => (empRef(id) as EmployeeRef | null) ?? null;
const RUN_PERMS = ['payroll.run', 'payroll.approve', 'payroll.lock', 'payroll.disburse'];
const COMPUTE_MS = 6000;
const TODAY = () => nowIso().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

export function selfForbidden(msg = 'Maker-checker: you cannot approve an action you initiated.'): never {
  throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', msg);
}

function dayBefore(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function pctStr(deltaP: number, baseP: number) {
  if (baseP === 0) return '0.00';
  const v = Math.round((deltaP * 10000) / baseP);
  const a = Math.abs(v);
  return `${v < 0 ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

const n = (id: string) => Number(id.replace(/\D/g, '')) || 1;
const panMasked = (id: string) => `XXXXX${String(1000 + n(id) * 37).slice(-4)}X`;
const uanMasked = (id: string) => `XXXXXXXX${String(4000 + n(id) * 53).slice(-4)}`;

function sampleStructure(codes: string[]): StructureDoc {
  return { id: 'preview', code: 'PREVIEW', name: 'Preview', grade_ids: [], facility_id: null, statutory_profile: 'employee', component_codes: codes, effective_from: '2026-04-01', version: 1, status: 'active', updated_at: nowIso() };
}

const SAMPLE_INPUTS: PayInputs = { ...ZERO_INPUTS, night_shifts: 6, evening_shifts: 4, ot_hours: 8, oncall_count: 3, visits: 12, locum_shifts: 12, risk_eligible: 1 };

export function breakupFor(structure: StructureDoc, ctc: string, overrides: { code: string; amount: string }[] = []): SalaryBreakup {
  const r = computePay({ mode: 'breakup', components: P.components(), structure, ctcAnnual: ctc, overrides, statutory: activeStatutory(TODAY()) });
  return {
    ctc_annual: fromPaise(toPaise(ctc)),
    ctc_monthly: fromPaise(Math.round(toPaise(ctc) / 12)),
    earnings: r.earnings,
    deductions: r.deductions,
    employer: r.employer,
    variable: r.variable,
    gross_monthly: fromPaise(r.grossP),
    deductions_monthly: fromPaise(r.deductionsP),
    net_monthly: fromPaise(r.netP),
    employer_monthly: fromPaise(r.employerP),
  };
}

function validateComponent(draft: Partial<SalaryComponent>, all: SalaryComponent[], selfId?: string) {
  const fe: Record<string, string> = {};
  if (!draft.code || !/^[A-Z][A-Z0-9_]{1,19}$/.test(draft.code)) fe.code = 'Use 2–20 uppercase letters, digits or _ (start with a letter).';
  else if (all.some((c) => c.code === draft.code && c.id !== selfId)) fe.code = 'Code already exists.';
  if (!draft.name || draft.name.trim().length < 2) fe.name = 'Name is required.';
  if (draft.type !== 'earning' && draft.type !== 'deduction') fe.type = 'Choose Earning or Deduction.';
  if (draft.pf_applicable && draft.type !== 'earning') fe.pf_applicable = 'PF-applicable must be an Earning.';
  if (draft.esi_applicable && draft.type !== 'earning') fe.esi_applicable = 'ESI-applicable must be an Earning.';
  const order = Number(draft.order ?? 0);
  const earlier = all.filter((c) => c.order < order && c.id !== selfId && c.method !== 'statutory' && c.method !== 'system').map((c) => c.code);
  const allowed = [...earlier, ...FORMULA_INPUTS.map((i) => i.code)];
  if (draft.method === 'fixed') {
    if (!isMoney(draft.amount ?? '')) fe.amount = 'Enter an amount like 1600.00';
  } else if (draft.method === 'percentage') {
    if (!draft.percentage || !/^\d{1,3}(\.\d{1,4})?$/.test(draft.percentage)) fe.percentage = 'Enter a percentage (e.g. 40).';
    if (!draft.base_component || !allowed.includes(draft.base_component)) fe.base_component = 'Base must be an earlier component or CTC_M.';
  } else if (draft.method === 'formula') {
    const v = validateFormula(draft.formula ?? '', allowed);
    if (!v.ok) fe.formula = v.error ?? 'Invalid formula';
  } else if (draft.method === 'rate') {
    if (draft.rate && !isMoney(draft.rate)) fe.rate = 'Enter a rate like 450.00 or leave blank (blocks payroll until set).';
    if (!draft.unit_input || !FORMULA_INPUTS.some((i) => i.code === draft.unit_input)) fe.unit_input = 'Choose the unit input.';
  } else if (!selfId) fe.method = 'Choose a calculation method.';
  return { fe, allowed };
}

/* ------------------------------------------------------------------ */
/* Run view                                                            */
/* ------------------------------------------------------------------ */

export function tick(run: RunDoc) {
  if (run.status !== 'computing' || !run.compute_started_at) return;
  const elapsed = Date.now() - new Date(run.compute_started_at).getTime();
  if (elapsed < COMPUTE_MS) return;
  try {
    computeRun(run);
    run.status = 'review';
    run.computed_at = nowIso();
    run.compute_error = null;
    const open = P.exceptions().filter((e) => e.run_id === run.id && e.status === 'open').length;
    run.timeline.push({ id: newId('tl'), action: 'Computed', by_name: empName(run.computed_by_id), at: nowIso(), comment: open ? `${open} exception(s) raised` : 'No exceptions' });
    notify(run.computed_by_id, `Payroll ${run.run_no} computed`, open ? `${open} exception(s) need attention.` : 'Ready for checker approval.', `/payroll/runs/${run.id}`);
    if (!open) notifyRole('super_admin', `Run awaiting approval: ${run.run_no}`, periodLabel(run.period), `/payroll/runs/${run.id}`);
  } catch (e) {
    run.status = 'compute_failed';
    run.compute_error = e instanceof Error ? e.message : 'Compute failed';
    run.timeline.push({ id: newId('tl'), action: 'Compute failed', by_name: 'System', at: nowIso(), comment: run.compute_error });
  }
}

function runOut(run: RunDoc, c: Ctx): PayrollRun {
  tick(run);
  const exs = P.exceptions().filter((e) => e.run_id === run.id && e.status === 'open');
  const blocking = exs.filter((e) => e.severity === 'blocking').length;
  const isMaker = run.maker_id === c.employee.id || run.computed_by_id === c.employee.id;
  let reason: string | null = null;
  if (!c.can('payroll.approve')) reason = 'You do not have payroll approval permission.';
  else if (run.status !== 'review') reason = `Run is ${run.status.replace('_', ' ')}.`;
  else if (isMaker) reason = 'Maker-checker: you created or computed this run, so another approver must approve it.';
  else if (blocking) reason = `${blocking} blocking exception(s) must be resolved first.`;
  const elapsed = run.compute_started_at ? Date.now() - new Date(run.compute_started_at).getTime() : 0;
  const orig = run.corrects_run_id ? P.runs().find((r) => r.id === run.corrects_run_id) : undefined;
  const fac = run.facility_scope === 'all' ? 'All facilities' : (col.facilities().find((f: any) => f.id === run.facility_scope) as any)?.name ?? run.facility_scope;
  return {
    id: run.id,
    run_no: run.run_no,
    period: run.period,
    period_label: periodLabel(run.period),
    run_type: run.run_type,
    facility_scope: run.facility_scope,
    facility_scope_name: fac,
    status: run.status,
    progress: run.status === 'computing' ? Math.min(99, Math.round((elapsed / COMPUTE_MS) * 100)) : run.computed_at ? 100 : 0,
    maker: ref(run.maker_id),
    computed_by: ref(run.computed_by_id),
    checker: ref(run.checker_id),
    approved_at: run.approved_at,
    locked_by: ref(run.locked_by_id),
    locked_at: run.locked_at,
    disbursed_by: ref(run.disbursed_by_id),
    disbursed_at: run.disbursed_at,
    payment_reference: run.payment_reference,
    payment_date: run.payment_date,
    inputs_locked_at: run.inputs_locked_at,
    computed_at: run.computed_at,
    totals: run.totals,
    exceptions_open: exs.length,
    exceptions_blocking_open: blocking,
    outputs: run.outputs,
    corrects_run_id: run.corrects_run_id,
    corrects_run_no: orig?.run_no ?? null,
    correction_reason: run.correction_reason,
    compute_error: run.compute_error,
    can_approve: reason === null,
    approve_block_reason: reason,
    is_maker: isMaker,
    created_at: run.created_at,
  };
}

function getRun(id: string) {
  const r = P.runs().find((x) => x.id === id);
  if (!r) notFound('Payroll run');
  return r;
}

function assertNotLocked(run: RunDoc) {
  if (['locked', 'disbursed'].includes(run.status)) conflict('RUN_LOCKED', 'This run is locked and read-only. Create a correction run instead.');
}

function exOut(e: ExceptionDoc): RunException & { alt_link: string | null; alt_label: string | null } {
  const { employee_id, ...rest } = e;
  return { ...rest, employee: ref(employee_id) };
}

function lineFor(run: RunDoc, empId: string) {
  return P.lines().find((l) => l.run_id === run.id && l.employee_id === empId);
}

function replaceLine(run: RunDoc, line: LineDoc) {
  const lines = P.lines();
  const i = lines.findIndex((l) => l.run_id === run.id && l.employee_id === line.employee_id);
  if (i >= 0) lines.splice(i, 1, line);
  else lines.push(line);
  run.totals = totalsFor(lines.filter((l) => l.run_id === run.id));
}

function inputsOut(i: PayInputs): Record<string, string> {
  return {
    'Days in month': String(i.days_in_month),
    'Payable days': String(i.payable_days),
    'LOP days': String(i.lop_days),
    'Night shifts': String(i.night_shifts),
    'Evening shifts': String(i.evening_shifts),
    'OT hours': String(i.ot_hours),
    'On-call duties': String(i.oncall_count),
    Visits: String(i.visits),
    'Locum shifts': String(i.locum_shifts),
    'Risk-area posting': i.risk_eligible ? 'Yes' : 'No',
  };
}

/* ------------------------------------------------------------------ */
/* Payslip view                                                        */
/* ------------------------------------------------------------------ */

function slipSummary(s: PayslipDoc): PayslipSummary {
  const run = P.runs().find((r) => r.id === s.run_id);
  return {
    id: s.id,
    run_id: s.run_id,
    run_type: run?.run_type ?? 'regular',
    period: s.period,
    period_label: periodLabel(s.period),
    employee: ref(s.employee_id)!,
    gross: s.gross,
    deductions_total: s.deductions_total,
    net: s.net,
    status: s.status,
    revised: s.revised,
    generated_at: s.generated_at,
  };
}

function fyStart(period: string) {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  return m >= 4 ? `${y}-04` : `${y - 1}-04`;
}

function slipFull(s: PayslipDoc): Payslip {
  const line = P.lines().find((l) => l.id === s.line_id);
  const e = empById(s.employee_id)!;
  const bank = P.bank().find((b) => b.employee_id === s.employee_id);
  const fac = col.facilities().find((f: any) => f.id === e.facility_id) as any;
  const r = ref(s.employee_id)!;
  const fy = fyStart(s.period);
  const inFy = P.payslips().filter((x) => x.employee_id === s.employee_id && x.status === 'published' && x.period >= fy && x.period <= s.period);
  const opening = P.ytdOpening().find((o) => o.id === s.employee_id);
  const dedOf = (code: string, ids: PayslipDoc[]) =>
    ids.reduce((acc, x) => acc + (P.lines().find((l) => l.id === x.line_id)?.deductions.filter((d) => d.code === code).reduce((a, d) => a + toPaise(d.amount), 0) ?? 0), 0);
  const ytdP = (f: (x: PayslipDoc) => string, o?: string) => fromPaise(inFy.reduce((a, x) => a + toPaise(f(x)), 0) + toPaise(o ?? '0'));
  return {
    ...slipSummary(s),
    facility_name: fac?.name ?? '',
    designation: r.designation,
    department: r.department,
    pan_masked: panMasked(s.employee_id),
    uan_masked: uanMasked(s.employee_id),
    esi_masked: line?.deductions.some((d) => d.code === 'ESI') ? `XXXXXX${String(7000 + n(s.employee_id) * 11).slice(-4)}` : null,
    bank_masked: bank?.account_number_masked ?? null,
    bank_name: bank?.bank_name ?? null,
    payable_days: String(line?.inputs.payable_days ?? ''),
    lop_days: String(line?.inputs.lop_days ?? '0'),
    days_in_month: String(line?.inputs.days_in_month ?? daysInMonth(s.period)),
    earnings: line?.earnings ?? [],
    deductions: line?.deductions ?? [],
    employer: line?.employer ?? [],
    net_in_words: amountInWords(s.net),
    ytd: {
      gross: ytdP((x) => x.gross, opening?.gross),
      deductions: ytdP((x) => x.deductions_total, opening?.deductions),
      net: ytdP((x) => x.net, opening?.net),
      tds: fromPaise(dedOf('TDS', inFy) + toPaise(opening?.tds ?? '0')),
      pf: fromPaise(dedOf('PF', inFy) + toPaise(opening?.pf ?? '0')),
    },
    previously_paid: line?.previously_paid ?? null,
    net_delta: line?.net_delta ?? null,
    superseded_by: s.superseded_by,
    supersedes: s.supersedes,
  };
}

function canSeeSlip(c: Ctx, s: PayslipDoc) {
  if (s.employee_id === c.employee.id) return true;
  return c.can(RUN_PERMS) && inScope(c, empById(s.employee_id));
}

function payslipHtml(p: Payslip) {
  const rows = (lines: { name: string; amount: string }[]) => lines.map((l) => `<tr><td>${l.name}</td><td style="text-align:right">${Number(l.amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>`).join('');
  const m = (v: string) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2 });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Payslip ${p.period_label} — ${p.employee.name}</title>
<style>body{font-family:Arial,sans-serif;color:#0f172a;margin:32px}h1{font-size:18px;margin:0}table{width:100%;border-collapse:collapse;margin-top:12px;font-size:12px}td,th{border:1px solid #cbd5e1;padding:6px}th{background:#f1f5f9;text-align:left}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.muted{color:#64748b;font-size:12px}.net{font-size:16px;font-weight:bold;margin-top:12px}@media print{button{display:none}}</style></head>
<body><button onclick="window.print()">Print / Save as PDF</button>
<h1>${p.facility_name}</h1><p class="muted">Payslip for ${p.period_label}${p.revised ? ' (Revised)' : ''}${p.status === 'superseded' ? ' — SUPERSEDED' : ''}</p>
<table><tr><th>Employee</th><td>${p.employee.name} (${p.employee.employee_code})</td><th>Designation</th><td>${p.designation ?? ''}</td></tr>
<tr><th>Department</th><td>${p.department ?? ''}</td><th>PAN</th><td>${p.pan_masked}</td></tr>
<tr><th>UAN</th><td>${p.uan_masked}</td><th>ESI No.</th><td>${p.esi_masked ?? '—'}</td></tr>
<tr><th>Bank A/c</th><td>${p.bank_masked ?? '—'} ${p.bank_name ?? ''}</td><th>Payable / LOP days</th><td>${p.payable_days} / ${p.lop_days} of ${p.days_in_month}</td></tr></table>
<div class="grid"><table><tr><th>Earnings</th><th style="text-align:right">₹</th></tr>${rows(p.earnings)}<tr><th>Gross earnings</th><th style="text-align:right">${m(p.gross)}</th></tr></table>
<table><tr><th>Deductions</th><th style="text-align:right">₹</th></tr>${rows(p.deductions)}<tr><th>Total deductions</th><th style="text-align:right">${m(p.deductions_total)}</th></tr></table></div>
<p class="net">Net pay: ₹${m(p.net)}</p><p class="muted">${p.net_in_words}</p>
${p.previously_paid ? `<p class="muted">Previously paid ₹${m(p.previously_paid)} · Difference this run ₹${m(p.net_delta ?? '0')}</p>` : ''}
<table><tr><th>YTD (FY)</th><th>Gross</th><th>Deductions</th><th>Net</th><th>TDS</th><th>PF</th></tr><tr><td></td><td>${m(p.ytd.gross)}</td><td>${m(p.ytd.deductions)}</td><td>${m(p.ytd.net)}</td><td>${m(p.ytd.tds)}</td><td>${m(p.ytd.pf)}</td></tr></table>
<p class="muted">Employer contributions: ${p.employer.map((e) => `${e.name} ₹${m(e.amount)}`).join(' · ') || '—'}</p>
<p class="muted">This is a system-generated payslip and does not require a signature.</p></body></html>`;
}

function taxStatements(empId: string): TaxStatement[] {
  const sal = activeSalary(empId, TODAY());
  const tds = activeStatutory(TODAY()).find((s) => s.type === 'TDS');
  const out: TaxStatement[] = [];
  if (!sal || !tds) return out;
  const r = breakupFor(P.structures().find((s) => s.id === sal.structure_id)!, sal.ctc_annual, sal.overrides);
  const annualGross = toPaise(r.gross_monthly) * 12;
  const std = toPaise(String(tds.params.standard_deduction ?? '0'));
  const taxable = Math.max(0, annualGross - std);
  const tax = annualTaxP(taxable, tds);
  const projTds = P.payslips()
    .filter((p) => p.employee_id === empId && p.status === 'published' && p.period >= '2026-04')
    .reduce((a, p) => a + (P.lines().find((l) => l.id === p.line_id)?.deductions.filter((d) => d.code === 'TDS').reduce((s, d) => s + toPaise(d.amount), 0) ?? 0), 0);
  const opening = P.ytdOpening().find((o) => o.id === empId);
  out.push({
    id: `tax_${empId}_fy27`,
    financial_year: '2026-27',
    kind: 'projection',
    status: 'projected',
    gross_salary: fromPaise(annualGross),
    exemptions: '0.00',
    standard_deduction: fromPaise(std),
    taxable_income: fromPaise(taxable),
    tax_payable: fromPaise(tax),
    tds_deducted: fromPaise(projTds + toPaise(opening?.tds ?? '0')),
    regime: 'New',
    generated_at: null,
  });
  const prevGross = Math.round((annualGross * 100) / 108);
  const prevTaxable = Math.max(0, prevGross - toPaise('75000'));
  const prevTax = annualTaxP(prevTaxable, tds);
  out.push({
    id: `tax_${empId}_fy26`,
    financial_year: '2025-26',
    kind: 'form16',
    status: 'available',
    gross_salary: fromPaise(prevGross),
    exemptions: '0.00',
    standard_deduction: '75000.00',
    taxable_income: fromPaise(prevTaxable),
    tax_payable: fromPaise(prevTax),
    tds_deducted: fromPaise(prevTax),
    regime: 'New',
    generated_at: '2026-06-10T06:00:00Z',
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Reports                                                             */
/* ------------------------------------------------------------------ */

const sumCodes = (l: LineDoc, kind: 'earnings' | 'deductions' | 'employer', codes: string[]) =>
  fromPaise(l[kind].filter((x) => codes.includes(x.code)).reduce((a, x) => a + toPaise(x.amount), 0));

function scopedLines(c: Ctx, run: RunDoc) {
  return P.lines().filter((l) => l.run_id === run.id && inScope(c, empById(l.employee_id)));
}

function totalsRow(rows: Record<string, string | number | null>[], keys: string[], label: Record<string, string>) {
  const t: Record<string, string | number | null> = { ...label };
  keys.forEach((k) => (t[k] = fromPaise(rows.reduce((a, r) => a + toPaise(String(r[k] ?? '0')), 0))));
  return t;
}

export function registerReport(c: Ctx, run: RunDoc, type: string): TableReport {
  const lines = scopedLines(c, run);
  const e = (id: string) => ref(id)!;
  const sub = `${run.run_no} · ${periodLabel(run.period)}`;
  if (type === 'pf') {
    const rows = lines
      .filter((l) => l.deductions.some((d) => d.code === 'PF'))
      .map((l) => {
        const wage = Math.min(toPaise(sumCodes(l, 'earnings', ['BASIC', 'DA'])), toPaise('15000'));
        return { code: e(l.employee_id).employee_code, name: e(l.employee_id).name, uan: uanMasked(l.employee_id), pf_wages: fromPaise(wage), employee: sumCodes(l, 'deductions', ['PF']), employer: sumCodes(l, 'employer', ['PF_ER']), total: fromPaise(toPaise(sumCodes(l, 'deductions', ['PF'])) + toPaise(sumCodes(l, 'employer', ['PF_ER']))) };
      });
    return { key: 'pf-register', title: 'PF register', subtitle: sub, columns: [{ key: 'code', label: 'Emp code' }, { key: 'name', label: 'Name' }, { key: 'uan', label: 'UAN' }, { key: 'pf_wages', label: 'PF wages', money: true }, { key: 'employee', label: 'Employee 12%', money: true }, { key: 'employer', label: 'Employer 12%', money: true }, { key: 'total', label: 'Total', money: true }], rows, totals: totalsRow(rows, ['pf_wages', 'employee', 'employer', 'total'], { code: 'Total', name: `${rows.length} employees` }) };
  }
  if (type === 'esi') {
    const rows = lines
      .filter((l) => l.deductions.some((d) => d.code === 'ESI'))
      .map((l) => ({ code: e(l.employee_id).employee_code, name: e(l.employee_id).name, esi_wages: l.gross, employee: sumCodes(l, 'deductions', ['ESI']), employer: sumCodes(l, 'employer', ['ESI_ER']) }));
    return { key: 'esi-register', title: 'ESI register', subtitle: sub, columns: [{ key: 'code', label: 'Emp code' }, { key: 'name', label: 'Name' }, { key: 'esi_wages', label: 'ESI wages', money: true }, { key: 'employee', label: 'Employee 0.75%', money: true }, { key: 'employer', label: 'Employer 3.25%', money: true }], rows, totals: totalsRow(rows, ['esi_wages', 'employee', 'employer'], { code: 'Total', name: `${rows.length} employees` }) };
  }
  if (type === 'pt') {
    const rows = lines.map((l) => ({ code: e(l.employee_id).employee_code, name: e(l.employee_id).name, state: 'Karnataka', gross: l.gross, pt: sumCodes(l, 'deductions', ['PT']) }));
    return { key: 'pt-register', title: 'Professional Tax register', subtitle: sub, columns: [{ key: 'code', label: 'Emp code' }, { key: 'name', label: 'Name' }, { key: 'state', label: 'State' }, { key: 'gross', label: 'Gross', money: true }, { key: 'pt', label: 'PT', money: true }], rows, totals: totalsRow(rows, ['gross', 'pt'], { code: 'Total', name: `${rows.length} employees`, state: '' }) };
  }
  if (type === 'tds') {
    const rows = lines.map((l) => ({ code: e(l.employee_id).employee_code, name: e(l.employee_id).name, pan: panMasked(l.employee_id), taxable: fromPaise(l.earnings.filter((x) => x.code !== 'REIMB').reduce((a, x) => a + toPaise(x.amount), 0)), tds: sumCodes(l, 'deductions', ['TDS']) }));
    return { key: 'tds-register', title: 'TDS register', subtitle: sub, columns: [{ key: 'code', label: 'Emp code' }, { key: 'name', label: 'Name' }, { key: 'pan', label: 'PAN' }, { key: 'taxable', label: 'Taxable earnings', money: true }, { key: 'tds', label: 'TDS', money: true }], rows, totals: totalsRow(rows, ['taxable', 'tds'], { code: 'Total', name: `${rows.length} employees`, pan: '' }) };
  }
  badRequest(`Unknown register "${type}"`);
}

function previousRegular(run: RunDoc) {
  return P.runs()
    .filter((r) => r.run_type === 'regular' && r.facility_scope === run.facility_scope && r.period < run.period && r.totals)
    .sort((a, b) => b.period.localeCompare(a.period))[0];
}

function costByDept(c: Ctx, run: RunDoc) {
  const map = new Map<string, { department: string; headcount: number; gross: number; employer: number }>();
  scopedLines(c, run).forEach((l) => {
    const e = empById(l.employee_id);
    const d = (col.departments().find((x: any) => x.id === e?.department_id) as any)?.name ?? 'Unassigned';
    const m = map.get(d) ?? { department: d, headcount: 0, gross: 0, employer: 0 };
    m.headcount++;
    m.gross += toPaise(l.gross);
    m.employer += toPaise(l.employer_total);
    map.set(d, m);
  });
  return Array.from(map.values()).sort((a, b) => b.gross - a.gross);
}

function report(c: Ctx, key: string, q: Record<string, string>): TableReport {
  const hrSummaryOnly = !c.can(RUN_PERMS);
  if (hrSummaryOnly && !['cost-by-department', 'variance'].includes(key)) forbidden('Your role can view cost summaries only.');
  const runs = P.runs().filter((r) => r.totals && r.run_type === 'regular');
  const run = q.run_id ? getRun(q.run_id) : runs.filter((r) => ['locked', 'disbursed'].includes(r.status)).sort((a, b) => b.period.localeCompare(a.period))[0] ?? runs[0];
  if (!run) notFound('Run');
  const sub = `${run.run_no} · ${periodLabel(run.period)} · ${run.status}`;
  const lines = scopedLines(c, run);
  const e = (id: string) => ref(id)!;
  switch (key) {
    case 'salary-register': {
      const rows = lines.map((l) => ({
        code: e(l.employee_id).employee_code,
        name: e(l.employee_id).name,
        department: e(l.employee_id).department ?? '',
        payable_days: l.inputs.payable_days,
        basic: sumCodes(l, 'earnings', ['BASIC', 'STIPEND']),
        hra: sumCodes(l, 'earnings', ['HRA']),
        hospital: sumCodes(l, 'earnings', ['NIGHT_ALW', 'SHIFT_DIFF', 'ONCALL', 'OT', 'RISK', 'VISIT_FEE', 'LOCUM_FEE']),
        gross: l.gross,
        pf: sumCodes(l, 'deductions', ['PF']),
        esi: sumCodes(l, 'deductions', ['ESI']),
        pt: sumCodes(l, 'deductions', ['PT']),
        tds: sumCodes(l, 'deductions', ['TDS']),
        loan: sumCodes(l, 'deductions', ['LOAN_EMI']),
        deductions: l.deductions_total,
        net: l.net,
      }));
      const mk = ['basic', 'hra', 'hospital', 'gross', 'pf', 'esi', 'pt', 'tds', 'loan', 'deductions', 'net'];
      return {
        key,
        title: 'Salary register',
        subtitle: sub,
        columns: [
          { key: 'code', label: 'Emp code' },
          { key: 'name', label: 'Name' },
          { key: 'department', label: 'Department' },
          { key: 'payable_days', label: 'Payable days' },
          { key: 'basic', label: 'Basic/Stipend', money: true },
          { key: 'hra', label: 'HRA', money: true },
          { key: 'hospital', label: 'Hospital pay', money: true },
          { key: 'gross', label: 'Gross', money: true },
          { key: 'pf', label: 'PF', money: true },
          { key: 'esi', label: 'ESI', money: true },
          { key: 'pt', label: 'PT', money: true },
          { key: 'tds', label: 'TDS', money: true },
          { key: 'loan', label: 'Loan EMI', money: true },
          { key: 'deductions', label: 'Total ded.', money: true },
          { key: 'net', label: 'Net', money: true },
        ],
        rows,
        totals: totalsRow(rows, mk, { code: 'Total', name: `${rows.length} employees`, department: '', payable_days: '' }),
      };
    }
    case 'bank-transfer':
    case 'disbursement': {
      const rows = lines.map((l) => {
        const b = P.bank().find((x) => x.employee_id === l.employee_id);
        const ok = !l.held && l.bank_status === 'verified';
        return { code: e(l.employee_id).employee_code, name: e(l.employee_id).name, bank: b?.bank_name ?? '—', ifsc: b?.ifsc ?? '—', account: b?.account_number_masked ?? '—', amount: l.net, status: ok ? (run.status === 'disbursed' ? 'paid' : 'included') : l.held ? 'held' : 'excluded — bank', utr: run.payment_reference ?? '' };
      });
      return {
        key,
        title: key === 'disbursement' ? 'Disbursement register' : 'Bank transfer statement',
        subtitle: sub,
        columns: [{ key: 'code', label: 'Emp code' }, { key: 'name', label: 'Beneficiary' }, { key: 'bank', label: 'Bank' }, { key: 'ifsc', label: 'IFSC' }, { key: 'account', label: 'Account (masked)' }, { key: 'amount', label: 'Net pay', money: true }, { key: 'status', label: 'Status' }, ...(key === 'disbursement' ? [{ key: 'utr', label: 'UTR / reference' }] : [])],
        rows,
        totals: totalsRow(rows, ['amount'], { code: 'Total', name: `${rows.length} employees` }),
      };
    }
    case 'variance': {
      const prev = q.compare_run_id ? getRun(q.compare_run_id) : previousRegular(run);
      if (!prev) return { key, title: 'Variance report', subtitle: 'No earlier run to compare', columns: [], rows: [] };
      const prevLines = scopedLines(c, prev);
      const codes = Array.from(new Set([...lines, ...prevLines].flatMap((l) => [...l.earnings, ...l.deductions].map((x) => `${x.code}|${x.name.replace(/ \(.*\)$/, '')}|${x.type}`))));
      const tot = (ls: LineDoc[], code: string, kind: 'earnings' | 'deductions') => ls.reduce((a, l) => a + l[kind].filter((x) => x.code === code).reduce((s, x) => s + toPaise(x.amount), 0), 0);
      const rows: Record<string, string | number | null>[] = [];
      const push = (label: string, kind: string, a: number, b: number) => rows.push({ component: label, kind, previous: fromPaise(a), current: fromPaise(b), delta: fromPaise(b - a), pct: `${pctStr(b - a, a)}%` });
      rows.push({ component: 'Headcount', kind: '', previous: String(prevLines.length), current: String(lines.length), delta: String(lines.length - prevLines.length), pct: `${pctStr((lines.length - prevLines.length) * 100, prevLines.length * 100)}%` });
      codes.forEach((k) => {
        const [code, name, type] = k.split('|') as [string, string, string];
        const kind = type === 'earning' ? 'earnings' : 'deductions';
        push(name, type, tot(prevLines, code, kind), tot(lines, code, kind));
      });
      const s = (ls: LineDoc[], f: (l: LineDoc) => string) => ls.reduce((a, l) => a + toPaise(f(l)), 0);
      push('Gross pay', 'total', s(prevLines, (l) => l.gross), s(lines, (l) => l.gross));
      push('Total deductions', 'total', s(prevLines, (l) => l.deductions_total), s(lines, (l) => l.deductions_total));
      push('Net pay', 'total', s(prevLines, (l) => l.net), s(lines, (l) => l.net));
      return { key, title: 'Variance report', subtitle: `${prev.run_no} (${periodLabel(prev.period)}) → ${run.run_no} (${periodLabel(run.period)})`, columns: [{ key: 'component', label: 'Component' }, { key: 'kind', label: 'Type' }, { key: 'previous', label: periodLabel(prev.period), money: true }, { key: 'current', label: periodLabel(run.period), money: true }, { key: 'delta', label: 'Change', money: true }, { key: 'pct', label: '% change' }], rows };
    }
    case 'cost-by-department': {
      const rows = costByDept(c, run).map((d) => ({ department: d.department, headcount: d.headcount, gross: fromPaise(d.gross), employer: fromPaise(d.employer), cost: fromPaise(d.gross + d.employer) }));
      return { key, title: 'Cost by department', subtitle: sub, columns: [{ key: 'department', label: 'Department' }, { key: 'headcount', label: 'Headcount' }, { key: 'gross', label: 'Gross pay', money: true }, { key: 'employer', label: 'Employer contributions', money: true }, { key: 'cost', label: 'Employer cost', money: true }], rows, totals: totalsRow(rows, ['gross', 'employer', 'cost'], { department: 'Total', headcount: rows.reduce((a, r) => a + r.headcount, 0) as unknown as string }) };
    }
    case 'pf-register':
    case 'esi-register':
    case 'pt-register':
    case 'tds-register':
      return registerReport(c, run, key.replace('-register', ''));
    case 'loans': {
      const rows = P.loans()
        .filter((l) => inScope(c, empById(l.employee_id)))
        .map((l) => {
          const rec = l.schedule.filter((r) => r.status === 'recovered').reduce((a, r) => a + toPaise(r.principal), 0);
          return { loan_no: l.loan_no, name: empName(l.employee_id), kind: l.kind, principal: l.principal, recovered: fromPaise(rec), outstanding: fromPaise(toPaise(l.principal) - rec), status: l.status };
        });
      return { key, title: 'Loan & advance report', columns: [{ key: 'loan_no', label: 'Loan' }, { key: 'name', label: 'Employee' }, { key: 'kind', label: 'Type' }, { key: 'principal', label: 'Principal', money: true }, { key: 'recovered', label: 'Recovered', money: true }, { key: 'outstanding', label: 'Outstanding', money: true }, { key: 'status', label: 'Status' }], rows, totals: totalsRow(rows, ['principal', 'recovered', 'outstanding'], { loan_no: 'Total', name: '' }) };
    }
    case 'reimbursements': {
      const rows = P.claims()
        .filter((x) => inScope(c, empById(x.employee_id)))
        .map((x) => ({ claim_no: x.claim_no, name: empName(x.employee_id), category: x.category, expense_date: x.expense_date, claimed: x.amount, approved: x.approved_amount ?? '0.00', paid: x.status === 'paid' ? x.approved_amount ?? '0.00' : '0.00', status: x.status }));
      return { key, title: 'Reimbursement report', columns: [{ key: 'claim_no', label: 'Claim' }, { key: 'name', label: 'Employee' }, { key: 'category', label: 'Category' }, { key: 'expense_date', label: 'Expense date' }, { key: 'claimed', label: 'Claimed', money: true }, { key: 'approved', label: 'Approved', money: true }, { key: 'paid', label: 'Paid', money: true }, { key: 'status', label: 'Status' }], rows, totals: totalsRow(rows, ['claimed', 'approved', 'paid'], { claim_no: 'Total', name: '' }) };
    }
    default:
      notFound('Report');
  }
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

export function registerRunHandlers() {
  /* ---------- Components ---------- */
  mock.get('/payroll/components', (req) => {
    const c = ctx(req);
    c.require(['payroll.view', 'payroll.structure.manage']);
    return [...P.components()].sort((a, b) => a.order - b.order);
  });

  mock.get('/payroll/components/inputs', (req) => {
    ctx(req).require(['payroll.view', 'payroll.structure.manage']);
    return FORMULA_INPUTS.map(({ code, label }) => ({ code, label }));
  });

  mock.post('/payroll/components', (req) => {
    const c = ctx(req);
    c.require('payroll.structure.manage');
    const b = req.body ?? {};
    const { fe } = validateComponent(b, P.components());
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const doc: SalaryComponent = {
      id: newId('cmp'),
      code: b.code,
      name: b.name.trim(),
      type: b.type,
      method: b.method,
      category: b.category === 'hospital' ? 'hospital' : 'standard',
      amount: b.method === 'fixed' ? fromPaise(toPaise(b.amount)) : null,
      percentage: b.method === 'percentage' ? b.percentage : null,
      base_component: b.method === 'percentage' ? b.base_component : null,
      formula: b.method === 'formula' ? b.formula : null,
      rate: b.method === 'rate' && b.rate ? fromPaise(toPaise(b.rate)) : null,
      unit_input: b.method === 'rate' ? b.unit_input : null,
      basis: b.basis ?? 'prorated',
      taxable: !!b.taxable,
      pf_applicable: !!b.pf_applicable,
      esi_applicable: !!b.esi_applicable,
      order: Number(b.order),
      effective_from: b.effective_from ?? TODAY(),
      version: 1,
      status: 'active',
      needs_confirmation: b.category === 'hospital' ? true : !!b.needs_confirmation,
      description: b.description ?? null,
      updated_at: nowIso(),
    };
    P.components().push(doc);
    audit(c, 'payroll.component.create', 'salary_component', doc.id, null, doc);
    return doc;
  });

  mock.patch('/payroll/components/:id', (req) => {
    const c = ctx(req);
    c.require('payroll.structure.manage');
    const all = P.components();
    const doc = all.find((x) => x.id === req.params.id);
    if (!doc) notFound('Component');
    const b = req.body ?? {};
    if (doc.method === 'statutory' || doc.method === 'system') {
      if (b.method && b.method !== doc.method) badRequest('Statutory/system components are driven by configuration; only name and description can change.');
    }
    const draft = { ...doc, ...b, code: doc.code };
    const { fe } = validateComponent(draft, all, doc.id);
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    // Reordering must not break later components that reference this one.
    const after = all.map((x) => (x.id === doc.id ? (draft as SalaryComponent) : x));
    for (const other of after) {
      if (other.id === doc.id || other.method === 'statutory' || other.method === 'system') continue;
      const { fe: e2 } = validateComponent(other, after, other.id);
      if (Object.keys(e2).length) badRequest(`This change would break ${other.code}: ${Object.values(e2)[0]}`);
    }
    const before = { ...doc };
    Object.assign(doc, {
      name: draft.name,
      type: draft.type,
      method: draft.method,
      amount: draft.method === 'fixed' ? fromPaise(toPaise(draft.amount)) : null,
      percentage: draft.method === 'percentage' ? draft.percentage : null,
      base_component: draft.method === 'percentage' ? draft.base_component : null,
      formula: draft.method === 'formula' ? draft.formula : null,
      rate: draft.method === 'rate' ? (draft.rate ? fromPaise(toPaise(draft.rate)) : null) : doc.rate,
      unit_input: draft.method === 'rate' ? draft.unit_input : doc.unit_input,
      basis: draft.basis,
      taxable: !!draft.taxable,
      pf_applicable: !!draft.pf_applicable,
      esi_applicable: !!draft.esi_applicable,
      order: Number(draft.order),
      effective_from: draft.effective_from ?? doc.effective_from,
      status: draft.status ?? doc.status,
      needs_confirmation: !!draft.needs_confirmation,
      description: draft.description ?? null,
      version: doc.version + 1,
      updated_at: nowIso(),
    });
    audit(c, 'payroll.component.update', 'salary_component', doc.id, before, doc);
    return doc;
  });

  mock.post('/payroll/components/preview', (req) => {
    const c = ctx(req);
    c.require(['payroll.view', 'payroll.structure.manage']);
    const b = req.body ?? {};
    const draft = b.component ?? {};
    const all = P.components();
    const { fe, allowed } = validateComponent({ ...draft, code: draft.code || 'DRAFT' }, all.filter((x) => x.id !== draft.id), draft.id);
    const errField = fe.formula ?? fe.percentage ?? fe.base_component ?? fe.amount ?? fe.rate ?? fe.unit_input ?? null;
    const ctc = isMoney(b.sample_ctc_annual ?? '') ? b.sample_ctc_annual : '600000.00';
    const structure = b.structure_id ? P.structures().find((s) => s.id === b.structure_id) : undefined;
    const earlier = all.filter((x) => x.order < Number(draft.order ?? 0) && x.id !== draft.id && x.method !== 'statutory' && x.method !== 'system' && (!structure || structure.component_codes.includes(x.code)));
    const code = draft.code || 'DRAFT';
    const v = draft.method === 'formula' ? validateFormula(draft.formula ?? '', allowed) : { refs: draft.base_component ? [draft.base_component] : [] };
    if (errField) return { ok: false, error: errField, references: v.refs, sample_ctc_annual: fromPaise(toPaise(ctc)), lines: [], result: null };
    const comp = { ...draft, code, status: 'active', id: draft.id ?? 'draft', amount: draft.amount || null, rate: draft.rate || null } as SalaryComponent;
    const r = computePay({
      mode: 'payroll',
      components: [...earlier, comp],
      structure: sampleStructure([...earlier.map((x) => x.code), code]),
      ctcAnnual: ctc,
      inputs: { ...SAMPLE_INPUTS, days_in_month: 30, payable_days: 30 },
      statutory: [],
    });
    const lines = [...r.earnings, ...r.deductions.filter((d) => d.code === code)];
    const result = lines.find((l) => l.code === code)?.amount ?? '0.00';
    const issue = r.issues.find((i) => i.component === code);
    return { ok: !issue, error: issue?.message ?? null, references: v.refs, sample_ctc_annual: fromPaise(toPaise(ctc)), lines, result };
  });

  /* ---------- Structures ---------- */
  mock.get('/payroll/structures', (req) => {
    ctx(req).require(['payroll.view', 'payroll.structure.manage']);
    return P.structures().map((s) => ({ ...s, employee_count: P.salaries().filter((x) => x.structure_id === s.id && !x.effective_to).length }));
  });

  const validateStructure = (b: any, selfId?: string) => {
    const fe: Record<string, string> = {};
    if (!b.name || String(b.name).trim().length < 3) fe.name = 'Name is required.';
    if (!b.code || !/^[A-Z][A-Z0-9-]{2,19}$/.test(b.code)) fe.code = 'Use 3–20 uppercase letters, digits or -.';
    else if (P.structures().some((s) => s.code === b.code && s.id !== selfId)) fe.code = 'Code already exists.';
    const codes: string[] = Array.isArray(b.component_codes) ? b.component_codes : [];
    const comps = P.components();
    const unknown = codes.filter((x) => !comps.some((cc) => cc.code === x));
    if (unknown.length) fe.component_codes = `Unknown components: ${unknown.join(', ')}`;
    else if (!codes.length) fe.component_codes = 'Add at least one component.';
    else if ((b.statutory_profile ?? 'employee') === 'employee' && !codes.includes('BASIC')) fe.component_codes = 'Mandatory component BASIC is missing.';
    else if (!codes.some((x) => comps.find((cc) => cc.code === x)?.type === 'earning')) fe.component_codes = 'At least one earning is required.';
    if (!b.effective_from) fe.effective_from = 'Effective date is required.';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    return [...codes].sort((x, y) => (comps.find((cc) => cc.code === x)?.order ?? 0) - (comps.find((cc) => cc.code === y)?.order ?? 0));
  };

  mock.post('/payroll/structures', (req) => {
    const c = ctx(req);
    c.require('payroll.structure.manage');
    const b = req.body ?? {};
    const codes = validateStructure(b);
    const doc: StructureDoc = { id: newId('str'), code: b.code, name: b.name.trim(), grade_ids: b.grade_ids ?? [], facility_id: b.facility_id || null, statutory_profile: b.statutory_profile ?? 'employee', component_codes: codes, effective_from: b.effective_from, version: 1, status: 'active', updated_at: nowIso() };
    P.structures().push(doc);
    audit(c, 'payroll.structure.create', 'salary_structure', doc.id, null, doc);
    return { ...doc, employee_count: 0 };
  });

  mock.patch('/payroll/structures/:id', (req) => {
    const c = ctx(req);
    c.require('payroll.structure.manage');
    const doc = P.structures().find((s) => s.id === req.params.id);
    if (!doc) notFound('Structure');
    const b = { ...doc, ...(req.body ?? {}) };
    const codes = validateStructure(b, doc.id);
    const before = { ...doc };
    Object.assign(doc, { name: b.name, code: b.code, grade_ids: b.grade_ids, facility_id: b.facility_id || null, statutory_profile: b.statutory_profile, component_codes: codes, effective_from: b.effective_from, status: b.status ?? doc.status, version: doc.version + 1, updated_at: nowIso() });
    audit(c, 'payroll.structure.update', 'salary_structure', doc.id, before, doc);
    return { ...doc, employee_count: P.salaries().filter((x) => x.structure_id === doc.id && !x.effective_to).length };
  });

  /* ---------- Employee salary ---------- */
  mock.get('/payroll/employee-salaries', (req) => {
    const c = ctx(req);
    c.require(['payroll.structure.manage', ...RUN_PERMS]);
    const rows: EmployeeSalaryRow[] = col
      .employees()
      .filter((e) => e.status !== 'exited' && inScope(c, e))
      .filter((e) => textMatch(req.query.q, e.full_name, e.employee_code))
      .map((e) => {
        const s = activeSalary(e.id, TODAY()) ?? P.salaries().filter((x) => x.employee_id === e.id && !x.effective_to)[0];
        const st = s ? P.structures().find((x) => x.id === s.structure_id) : undefined;
        const br = s && st ? breakupFor(st, s.ctc_annual, s.overrides) : null;
        return {
          id: e.id,
          employee: { ...(ref(e.id) as EmployeeRef), grade_code: e.grade_code, employment_type: e.employment_type, status: e.status },
          structure_id: s?.structure_id ?? null,
          structure_name: st?.name ?? null,
          ctc_annual: s?.ctc_annual ?? null,
          gross_monthly: br?.gross_monthly ?? null,
          effective_from: s?.effective_from ?? null,
          bank_status: bankStatus(e.id),
        };
      })
      .filter((r) => !req.query.structure_id || r.structure_id === req.query.structure_id);
    return paginate(rows, req.query);
  });

  const lastLockedPeriod = (empId: string) =>
    P.runs()
      .filter((r) => ['locked', 'disbursed'].includes(r.status) && r.employee_ids.includes(empId))
      .map((r) => r.period)
      .sort()
      .pop() ?? null;

  const salaryDetail = (c: Ctx, empId: string): EmployeeSalaryDetail => {
    const e = empById(empId);
    if (!e || !inScope(c, e)) notFound('Employee');
    const cur = P.salaries().filter((x) => x.employee_id === empId && !x.effective_to).sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
    const st = cur ? P.structures().find((x) => x.id === cur.structure_id) : undefined;
    const locked = lastLockedPeriod(empId);
    return {
      employee: { ...(ref(empId) as EmployeeRef), grade_code: e.grade_code, employment_type: e.employment_type, status: e.status, facility_id: e.facility_id },
      current: cur && st ? { id: cur.id, structure_id: cur.structure_id, structure_name: st.name, ctc_annual: cur.ctc_annual, effective_from: cur.effective_from, overrides: cur.overrides, updated_by_name: cur.updated_by_name, updated_at: cur.updated_at } : null,
      breakup: cur && st ? breakupFor(st, cur.ctc_annual, cur.overrides) : null,
      history: P.salaries()
        .filter((x) => x.employee_id === empId)
        .sort((a, b) => b.effective_from.localeCompare(a.effective_from))
        .map((x) => ({ id: x.id, structure_name: P.structures().find((s) => s.id === x.structure_id)?.name ?? x.structure_id, ctc_annual: x.ctc_annual, effective_from: x.effective_from, effective_to: x.effective_to, updated_by_name: x.updated_by_name })),
      last_locked_period: locked,
      min_effective_from: locked ? `${addMonths(locked, 1)}-01` : null,
    };
  };

  mock.get('/payroll/employees/:id/salary', (req) => {
    const c = ctx(req);
    c.require(['payroll.structure.manage', ...RUN_PERMS]);
    return salaryDetail(c, req.params.id!);
  });

  mock.put('/payroll/employees/:id/salary', (req) => {
    const c = ctx(req);
    c.require('payroll.structure.manage');
    const empId = req.params.id!;
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    const st = P.structures().find((s) => s.id === b.structure_id);
    if (!st) fe.structure_id = 'Choose a structure.';
    if (!isMoney(b.ctc_annual ?? '') || toPaise(b.ctc_annual) <= 0) fe.ctc_annual = 'Enter annual CTC like 600000.00';
    if (!b.effective_from || !/^\d{4}-\d{2}-\d{2}$/.test(b.effective_from)) fe.effective_from = 'Effective date is required.';
    (b.overrides ?? []).forEach((o: any, i: number) => {
      if (!isMoney(o.amount ?? '')) fe[`overrides.${i}`] = 'Invalid amount';
    });
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const locked = lastLockedPeriod(empId);
    if (locked && b.effective_from <= periodEnd(locked)) conflict('RUN_LOCKED', `Effective date cannot predate the locked ${periodLabel(locked)} payroll. Use a later date — the difference will be paid as arrears.`);
    const all = P.salaries();
    const before = all.filter((x) => x.employee_id === empId && !x.effective_to);
    before.forEach((x) => {
      if (x.effective_from >= b.effective_from) {
        all.splice(all.indexOf(x), 1);
      } else x.effective_to = dayBefore(b.effective_from);
    });
    const doc: SalaryDoc = { id: newId('sal'), employee_id: empId, structure_id: st!.id, ctc_annual: fromPaise(toPaise(b.ctc_annual)), effective_from: b.effective_from, effective_to: null, overrides: (b.overrides ?? []).map((o: any) => ({ code: o.code, amount: fromPaise(toPaise(o.amount)) })), updated_by_name: c.employee.full_name, updated_at: nowIso() };
    all.push(doc);
    audit(c, 'payroll.salary.assign', 'employee_salary', doc.id, before, { ...doc, ctc_annual: '[restricted]' });
    return salaryDetail(c, empId);
  });

  mock.post('/payroll/salary-preview', (req) => {
    const c = ctx(req);
    c.require(['payroll.structure.manage', ...RUN_PERMS]);
    const b = req.body ?? {};
    const st = P.structures().find((s) => s.id === b.structure_id);
    if (!st) badRequest('Choose a structure.', { structure_id: 'Required' });
    if (!isMoney(b.ctc_annual ?? '')) badRequest('Enter a valid CTC.', { ctc_annual: 'Invalid amount' });
    return breakupFor(st, b.ctc_annual, (b.overrides ?? []).filter((o: any) => isMoney(o.amount ?? '')));
  });

  /* ---------- Statutory ---------- */
  mock.get('/payroll/statutory-configs', (req) => {
    const c = ctx(req);
    c.require(['payroll.view', 'payroll.statutory.manage']);
    let items = [...P.statutory()];
    if (req.query.type) items = items.filter((s) => s.type === req.query.type);
    const t = TODAY();
    items.forEach((s) => {
      if (s.status === 'scheduled' && s.effective_from <= t) s.status = 'active';
    });
    return items.sort((a, b) => a.type.localeCompare(b.type) || b.effective_from.localeCompare(a.effective_from));
  });

  const validateStatutory = (b: any) => {
    const fe: Record<string, string> = {};
    if (!['PF', 'ESI', 'PT', 'TDS', 'LWF'].includes(b.type)) fe.type = 'Choose a type.';
    if (!b.jurisdiction || String(b.jurisdiction).trim().length < 2) fe.jurisdiction = 'Jurisdiction is required.';
    if (!b.effective_from) fe.effective_from = 'Effective date is required.';
    const p = b.params ?? {};
    if (['PF', 'ESI'].includes(b.type)) {
      ['employee_rate', 'employer_rate'].forEach((k) => {
        if (!/^\d{1,2}(\.\d{1,4})?$/.test(String(p[k] ?? ''))) fe[`params.${k}`] = 'Enter a percentage.';
      });
    }
    if (b.type === 'PF' && !isMoney(String(p.wage_ceiling ?? ''))) fe['params.wage_ceiling'] = 'Enter an amount.';
    if (b.type === 'ESI' && !isMoney(String(p.wage_threshold ?? ''))) fe['params.wage_threshold'] = 'Enter an amount.';
    if (['PT', 'TDS'].includes(b.type)) {
      const slabs = Array.isArray(p.slabs) ? p.slabs : [];
      if (!slabs.length) fe['params.slabs'] = 'Add at least one slab.';
      slabs.forEach((s: any, i: number) => {
        if (!isMoney(String(s.from ?? '')) || (s.to !== null && s.to !== '' && !isMoney(String(s.to)))) fe[`params.slabs.${i}`] = 'Invalid slab range.';
      });
    }
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  };

  mock.post('/payroll/statutory-configs', (req) => {
    const c = ctx(req);
    c.require('payroll.statutory.manage');
    const b = req.body ?? {};
    validateStatutory(b);
    const all = P.statutory();
    const prev = all.filter((s) => s.type === b.type && s.jurisdiction === b.jurisdiction && s.status !== 'superseded');
    if (prev.some((s) => s.effective_from === b.effective_from)) conflict('DUPLICATE_CONFIG', 'A version with this effective date already exists — edit it or pick another date.');
    const active = b.effective_from <= TODAY();
    const doc: StatutoryConfig = {
      id: newId('stat'),
      type: b.type,
      jurisdiction: b.jurisdiction.trim(),
      params: b.params,
      effective_from: b.effective_from,
      effective_to: null,
      version: Math.max(0, ...all.filter((s) => s.type === b.type && s.jurisdiction === b.jurisdiction).map((s) => s.version)) + 1,
      status: active ? 'active' : 'scheduled',
      confirmed_by_finance: false,
      confirmed_by_name: null,
      notes: b.notes ?? null,
      updated_by_name: c.employee.full_name,
      updated_at: nowIso(),
    };
    prev
      .filter((s) => s.effective_from < b.effective_from && !s.effective_to)
      .forEach((s) => {
        s.effective_to = dayBefore(b.effective_from);
        if (active) s.status = 'superseded';
      });
    all.push(doc);
    audit(c, 'payroll.statutory.create', 'statutory_config', doc.id, null, doc);
    return doc;
  });

  mock.patch('/payroll/statutory-configs/:id', (req) => {
    const c = ctx(req);
    c.require('payroll.statutory.manage');
    const doc = P.statutory().find((s) => s.id === req.params.id);
    if (!doc) notFound('Config');
    if (doc.status !== 'scheduled') conflict('CONFIG_IN_USE', 'Active or past configurations are immutable. Create a new effective-dated version instead.');
    const b = { ...doc, ...(req.body ?? {}) };
    validateStatutory(b);
    const before = { ...doc };
    Object.assign(doc, { params: b.params, jurisdiction: b.jurisdiction, effective_from: b.effective_from, notes: b.notes ?? null, confirmed_by_finance: false, confirmed_by_name: null, updated_by_name: c.employee.full_name, updated_at: nowIso() });
    audit(c, 'payroll.statutory.update', 'statutory_config', doc.id, before, doc);
    return doc;
  });

  mock.post('/payroll/statutory-configs/:id/confirm', (req) => {
    const c = ctx(req);
    c.require('payroll.approve');
    const doc = P.statutory().find((s) => s.id === req.params.id);
    if (!doc) notFound('Config');
    if (doc.updated_by_name === c.employee.full_name && c.role !== 'super_admin') selfForbidden('The person who entered the configuration cannot confirm it.');
    doc.confirmed_by_finance = true;
    doc.confirmed_by_name = c.employee.full_name;
    audit(c, 'payroll.statutory.confirm', 'statutory_config', doc.id);
    return doc;
  });

  /* ---------- Runs ---------- */
  mock.get('/payroll/runs', (req) => {
    const c = ctx(req);
    c.require('payroll.view');
    let items = [...P.runs()];
    if (req.query.status) items = items.filter((r) => r.status === req.query.status);
    if (req.query.run_type) items = items.filter((r) => r.run_type === req.query.run_type);
    if (req.query.q) items = items.filter((r) => textMatch(req.query.q, r.run_no, periodLabel(r.period)));
    items.sort((a, b) => b.period.localeCompare(a.period) || b.created_at.localeCompare(a.created_at));
    const page = paginate(items, req.query);
    return { ...page, items: page.items.map((r) => runOut(r, c)) };
  });

  mock.post('/payroll/runs', (req) => {
    const c = ctx(req);
    c.require('payroll.run');
    const b = req.body ?? {};
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(b.period ?? '')) badRequest('Choose a pay period.', { period: 'Required (YYYY-MM)' });
    const scope = b.facility_scope || 'all';
    const dup = P.runs().find((r) => r.run_type === 'regular' && r.period === b.period && (r.facility_scope === scope || r.facility_scope === 'all' || scope === 'all'));
    if (dup) conflict('DUPLICATE_RUN', `A regular run already exists for ${periodLabel(b.period)} (${dup.run_no}). Use a correction run for changes.`);
    const end = periodEnd(b.period);
    const stat = activeStatutory(end);
    const missing = ['PF', 'ESI', 'PT', 'TDS'].filter((t) => !stat.some((s) => s.type === t));
    if (missing.length) conflict('MISSING_STATUTORY_CONFIG', `No active statutory configuration for ${missing.join(', ')} on ${end}.`);
    const now = nowIso();
    const seq = P.runs().filter((r) => r.period === b.period).length + 1;
    const run: RunDoc = {
      id: newId('run'),
      run_no: `PR-${b.period}-${String(seq).padStart(2, '0')}`,
      period: b.period,
      run_type: 'regular',
      facility_scope: scope,
      status: 'draft',
      compute_started_at: null,
      maker_id: c.employee.id,
      computed_by_id: null,
      checker_id: null,
      approved_at: null,
      locked_by_id: null,
      locked_at: null,
      disbursed_by_id: null,
      disbursed_at: null,
      payment_reference: null,
      payment_date: null,
      inputs_locked_at: now,
      inputs: {},
      employee_ids: runEmployees(scope),
      computed_at: null,
      totals: null,
      outputs: { payslips_generated_at: null, bank_file_generated_at: null, registers_generated_at: null, bank_excluded: 0 },
      corrects_run_id: null,
      correction_reason: null,
      adjustments: [],
      compute_error: null,
      timeline: [{ id: newId('tl'), action: 'Run created — attendance & leave inputs locked', by_name: c.employee.full_name, at: now }],
      created_at: now,
    };
    run.employee_ids.forEach((id) => (run.inputs[id] = inputsFor(id, run.period)));
    P.runs().unshift(run);
    audit(c, 'payroll.run.create', 'payroll_run', run.id, null, { period: run.period, scope });
    return runOut(run, c);
  });

  mock.get('/payroll/runs/:id', (req) => {
    const c = ctx(req);
    c.require('payroll.view');
    const run = getRun(req.params.id!);
    return { ...runOut(run, c), timeline: [...run.timeline].reverse() };
  });

  mock.post('/payroll/runs/:id/compute', (req) => {
    const c = ctx(req);
    c.require('payroll.run');
    const run = getRun(req.params.id!);
    assertNotLocked(run);
    if (!['draft', 'review', 'compute_failed'].includes(run.status)) conflict('INVALID_STATE', `Cannot compute a run that is ${run.status}.`);
    run.status = 'computing';
    run.compute_started_at = nowIso();
    run.computed_by_id = c.employee.id;
    run.checker_id = null;
    run.approved_at = null;
    run.timeline.push({ id: newId('tl'), action: 'Compute started', by_name: c.employee.full_name, at: nowIso() });
    audit(c, 'payroll.run.compute', 'payroll_run', run.id);
    return runOut(run, c);
  });

  mock.get('/payroll/runs/:id/register', (req) => {
    const c = ctx(req);
    if (!c.can(RUN_PERMS)) forbidden('Your role can view cost summaries only — employee-wise pay is restricted.');
    const run = getRun(req.params.id!);
    tick(run);
    const exEmp = new Set(P.exceptions().filter((e) => e.run_id === run.id && e.status === 'open').map((e) => e.employee_id));
    let rows: RegisterRow[] = scopedLines(c, run).map((l) => ({
      id: l.id,
      employee: ref(l.employee_id)!,
      payable_days: String(l.inputs.payable_days),
      lop_days: String(l.inputs.lop_days),
      gross: l.gross,
      deductions: l.deductions_total,
      net: l.net,
      previously_paid: l.previously_paid,
      net_delta: l.net_delta,
      bank_status: l.bank_status,
      held: l.held,
      hold_reason: l.hold_reason,
      has_exception: exEmp.has(l.employee_id),
    }));
    if (req.query.q) rows = rows.filter((r) => textMatch(req.query.q, r.employee.name, r.employee.employee_code, r.employee.department));
    if (req.query.filter === 'exceptions') rows = rows.filter((r) => r.has_exception);
    if (req.query.filter === 'held') rows = rows.filter((r) => r.held);
    return paginate(rows, req.query);
  });

  mock.get('/payroll/runs/:id/lines/:employeeId', (req) => {
    const c = ctx(req);
    if (!c.can(RUN_PERMS)) forbidden();
    const run = getRun(req.params.id!);
    const l = lineFor(run, req.params.employeeId!);
    if (!l || !inScope(c, empById(l.employee_id))) notFound('Line');
    const out: RunLineDetail = { id: l.id, employee: ref(l.employee_id)!, inputs: inputsOut(l.inputs), earnings: l.earnings, deductions: l.deductions, employer: l.employer, gross: l.gross, deductions_total: l.deductions_total, net: l.net, previously_paid: l.previously_paid, net_delta: l.net_delta, held: l.held, hold_reason: l.hold_reason };
    return out;
  });

  mock.get('/payroll/runs/:id/exceptions', (req) => {
    const c = ctx(req);
    c.require('payroll.view');
    const run = getRun(req.params.id!);
    tick(run);
    return P.exceptions()
      .filter((e) => e.run_id === run.id)
      .sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1))
      .map(exOut);
  });

  mock.post('/payroll/runs/:id/exceptions/:exId/recheck', (req) => {
    const c = ctx(req);
    c.require('payroll.run');
    const run = getRun(req.params.id!);
    assertNotLocked(run);
    if (run.status !== 'review') conflict('INVALID_STATE', 'Exceptions can be re-checked while the run is in review.');
    const ex = P.exceptions().find((e) => e.id === req.params.exId && e.run_id === run.id);
    if (!ex) notFound('Exception');
    if (ex.status !== 'open' || !ex.employee_id) conflict('INVALID_STATE', 'Exception is not open.');
    const r = computeLine(run, ex.employee_id);
    const still = r.exceptions.find((x) => x.code === ex.code);
    if (still) conflict('EXCEPTION_NOT_RESOLVED', `Still failing: ${still.message} Fix it using the link, then re-check.`);
    if (r.line) replaceLine(run, r.line);
    ex.status = 'resolved';
    ex.resolution = 'Re-validated after fix; employee line recomputed.';
    ex.resolved_by_name = c.employee.full_name;
    ex.resolved_at = nowIso();
    const exs = P.exceptions();
    r.exceptions.forEach((nx) => {
      if (!exs.some((e) => e.run_id === run.id && e.employee_id === nx.employee_id && e.code === nx.code && e.status === 'open')) exs.push(nx);
    });
    run.timeline.push({ id: newId('tl'), action: `Exception resolved — ${ex.code}`, by_name: c.employee.full_name, at: nowIso(), comment: empName(ex.employee_id) });
    audit(c, 'payroll.exception.resolve', 'payroll_run', run.id, null, { exception: ex.id });
    return exOut(ex);
  });

  mock.post('/payroll/runs/:id/exceptions/:exId/hold', (req) => {
    const c = ctx(req);
    c.require('payroll.run');
    const run = getRun(req.params.id!);
    assertNotLocked(run);
    if (run.status !== 'review') conflict('INVALID_STATE', 'Salary can be held while the run is in review.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required to hold salary.', { reason: 'Required' });
    const ex = P.exceptions().find((e) => e.id === req.params.exId && e.run_id === run.id);
    if (!ex || !ex.employee_id) notFound('Exception');
    const line = lineFor(run, ex.employee_id);
    if (line) {
      line.held = true;
      line.hold_reason = reason;
    }
    P.exceptions()
      .filter((e) => e.run_id === run.id && e.employee_id === ex.employee_id && e.status === 'open')
      .forEach((e) => {
        e.status = 'held';
        e.resolution = `Salary held: ${reason}`;
        e.resolved_by_name = c.employee.full_name;
        e.resolved_at = nowIso();
      });
    run.totals = totalsFor(P.lines().filter((l) => l.run_id === run.id));
    run.timeline.push({ id: newId('tl'), action: 'Salary held', by_name: c.employee.full_name, at: nowIso(), comment: `${empName(ex.employee_id)} — ${reason}` });
    audit(c, 'payroll.salary.hold', 'payroll_run', run.id, null, { employee_id: ex.employee_id, reason });
    return exOut(ex);
  });

  mock.post('/payroll/runs/:id/approve', (req) => {
    const c = ctx(req);
    c.require('payroll.approve');
    const run = getRun(req.params.id!);
    assertNotLocked(run);
    tick(run);
    if (run.status !== 'review') conflict('INVALID_STATE', `Only runs in review can be approved (current: ${run.status}).`);
    if (run.maker_id === c.employee.id || run.computed_by_id === c.employee.id) selfForbidden('Maker-checker: you created or computed this run and cannot approve it.');
    const blocking = P.exceptions().filter((e) => e.run_id === run.id && e.status === 'open' && e.severity === 'blocking').length;
    if (blocking) conflict('EXCEPTIONS_OPEN', `${blocking} blocking exception(s) must be resolved before approval.`);
    run.status = 'approved';
    run.checker_id = c.employee.id;
    run.approved_at = nowIso();
    run.timeline.push({ id: newId('tl'), action: 'Approved', by_name: c.employee.full_name, at: run.approved_at, comment: req.body?.comment ?? null });
    notify(run.maker_id, `Payroll ${run.run_no} approved`, `Approved by ${c.employee.full_name}. Ready to lock.`, `/payroll/runs/${run.id}`);
    audit(c, 'payroll.run.approve', 'payroll_run', run.id);
    return runOut(run, c);
  });

  mock.post('/payroll/runs/:id/return', (req) => {
    const c = ctx(req);
    c.require('payroll.approve');
    const run = getRun(req.params.id!);
    assertNotLocked(run);
    if (!['review', 'approved'].includes(run.status)) conflict('INVALID_STATE', 'Only runs in review or approved can be sent back.');
    if (run.maker_id === c.employee.id || run.computed_by_id === c.employee.id) selfForbidden('The maker cannot send back their own run — recompute instead.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    run.status = 'draft';
    run.checker_id = null;
    run.approved_at = null;
    run.timeline.push({ id: newId('tl'), action: 'Sent back to maker', by_name: c.employee.full_name, at: nowIso(), comment: reason });
    notify(run.maker_id, `Payroll ${run.run_no} sent back`, reason, `/payroll/runs/${run.id}`);
    audit(c, 'payroll.run.return', 'payroll_run', run.id, null, { reason });
    return runOut(run, c);
  });

  mock.post('/payroll/runs/:id/lock', (req) => {
    const c = ctx(req);
    c.require('payroll.lock');
    const run = getRun(req.params.id!);
    if (['locked', 'disbursed'].includes(run.status)) conflict('RUN_LOCKED', 'Run is already locked.');
    if (run.status !== 'approved') conflict('INVALID_STATE', 'Only approved runs can be locked.');
    if (run.maker_id === c.employee.id || run.computed_by_id === c.employee.id) selfForbidden('Maker-checker: the maker cannot lock their own run.');
    run.status = 'locked';
    run.locked_by_id = c.employee.id;
    run.locked_at = nowIso();
    // EMI recovery is booked against this run.
    P.lines()
      .filter((l) => l.run_id === run.id && !l.held)
      .forEach((l) =>
        l.loan_ids.forEach((lid) => {
          const loan = P.loans().find((x) => x.id === lid);
          const row = loan?.schedule.find((r) => r.period === run.period);
          if (loan && row && row.status === 'due') {
            row.status = 'recovered';
            row.run_no = run.run_no;
            if (loan.schedule.every((r) => r.status === 'recovered' || r.status === 'waived')) loan.status = 'closed';
            notify(loan.employee_id, `Loan EMI deducted (${loan.loan_no})`, `₹${row.emi} recovered in ${periodLabel(run.period)} payroll.`, '/me/payslips');
          }
        }),
      );
    run.timeline.push({ id: newId('tl'), action: 'Locked', by_name: c.employee.full_name, at: run.locked_at });
    notify(run.maker_id, `Payroll ${run.run_no} locked`, 'Generate payslips, bank file and registers.', `/payroll/runs/${run.id}`);
    audit(c, 'payroll.run.lock', 'payroll_run', run.id);
    return runOut(run, c);
  });

  mock.post('/payroll/runs/:id/payslips', (req) => {
    const c = ctx(req);
    c.require(['payroll.run', 'payroll.approve']);
    const run = getRun(req.params.id!);
    if (!['locked', 'disbursed'].includes(run.status)) conflict('RUN_NOT_LOCKED', 'Payslips exist only for locked runs.');
    const at = nowIso();
    generatePayslipsForRun(run, at);
    P.lines()
      .filter((l) => l.run_id === run.id && !l.held)
      .forEach((l) => notify(l.employee_id, 'Payslip available', `Your ${periodLabel(run.period)} payslip${run.corrects_run_id ? ' (revised)' : ''} is ready.`, '/me/payslips'));
    run.timeline.push({ id: newId('tl'), action: 'Payslips generated', by_name: c.employee.full_name, at });
    audit(c, 'payslip.generated', 'payroll_run', run.id);
    return runOut(run, c);
  });

  mock.get('/payroll/runs/:id/payslips', (req) => {
    const c = ctx(req);
    if (!c.can(RUN_PERMS)) forbidden();
    const run = getRun(req.params.id!);
    return P.payslips()
      .filter((s) => s.run_id === run.id && inScope(c, empById(s.employee_id)))
      .map(slipSummary);
  });

  mock.post('/payroll/runs/:id/bank-file', (req) => {
    const c = ctx(req);
    c.require(['payroll.run', 'payroll.approve', 'payroll.disburse']);
    const run = getRun(req.params.id!);
    if (!['locked', 'disbursed'].includes(run.status)) conflict('RUN_NOT_LOCKED', 'Bank file can be generated only from a locked run.');
    const lines = P.lines().filter((l) => l.run_id === run.id);
    const excluded: BankFileResult['excluded'] = [];
    const rows: string[] = ['Sr,Employee Code,Beneficiary Name,Bank,IFSC,Account (token),Amount,Narration'];
    let totalP = 0;
    let i = 0;
    lines.forEach((l) => {
      const amount = run.corrects_run_id && run.run_type === 'arrears' ? toPaise(l.net_delta ?? '0') : toPaise(l.net);
      const b = P.bank().find((x) => x.employee_id === l.employee_id);
      if (l.held) return excluded.push({ employee: ref(l.employee_id)!, reason: `Salary held — ${l.hold_reason}` });
      if (!b || b.verification_status !== 'verified') return excluded.push({ employee: ref(l.employee_id)!, reason: 'No verified bank account' });
      if (amount <= 0) return excluded.push({ employee: ref(l.employee_id)!, reason: amount < 0 ? 'Negative difference — recover in next run' : 'Nothing payable' });
      i++;
      totalP += amount;
      rows.push([i, empById(l.employee_id)?.employee_code, `"${b.account_holder_name}"`, `"${b.bank_name}"`, b.ifsc, b.account_token, fromPaise(amount), `SAL ${run.period}`].join(','));
    });
    const at = nowIso();
    run.outputs.bank_file_generated_at = at;
    run.outputs.bank_excluded = excluded.length;
    run.timeline.push({ id: newId('tl'), action: 'Bank file generated', by_name: c.employee.full_name, at, comment: `${i} credits, ${excluded.length} excluded` });
    audit(c, 'bankfile.generated', 'payroll_run', run.id, null, { included: i, excluded: excluded.length });
    const res: BankFileResult = { filename: `bank-file-${run.run_no}.csv`, content: rows.join('\n'), mime: 'text/csv', included: i, excluded, total: fromPaise(totalP) };
    return res;
  });

  mock.get('/payroll/runs/:id/registers/:type', (req) => {
    const c = ctx(req);
    if (!c.can(RUN_PERMS)) forbidden();
    const run = getRun(req.params.id!);
    if (!['locked', 'disbursed'].includes(run.status)) conflict('RUN_NOT_LOCKED', 'Statutory registers are produced from locked runs only.');
    run.outputs.registers_generated_at ??= nowIso();
    audit(c, 'statutory.register.export', 'payroll_run', run.id, null, { type: req.params.type });
    return registerReport(c, run, req.params.type!);
  });

  mock.post('/payroll/runs/:id/disburse', (req) => {
    const c = ctx(req);
    c.require('payroll.disburse');
    const run = getRun(req.params.id!);
    if (run.status === 'disbursed') conflict('ALREADY_DISBURSED', `Already disbursed (ref ${run.payment_reference}).`);
    if (run.status !== 'locked') conflict('RUN_NOT_LOCKED', 'Only locked runs can be disbursed.');
    if (!run.outputs.payslips_generated_at || !run.outputs.bank_file_generated_at) conflict('OUTPUTS_PENDING', 'Generate payslips and the bank file before disbursing.');
    const refNo = String(req.body?.payment_reference ?? '').trim();
    if (refNo.length < 6) badRequest('Enter the UTR / payment reference.', { payment_reference: 'At least 6 characters' });
    const date = req.body?.payment_date;
    if (!date) badRequest('Payment date is required.', { payment_date: 'Required' });
    run.status = 'disbursed';
    run.payment_reference = refNo;
    run.payment_date = date;
    run.disbursed_by_id = c.employee.id;
    run.disbursed_at = nowIso();
    P.lines()
      .filter((l) => l.run_id === run.id && !l.held)
      .forEach((l) => {
        notify(l.employee_id, 'Salary credited', `${periodLabel(run.period)} salary credited. Ref ${refNo}.`, '/me/payslips');
        l.claim_ids.forEach((cid) => {
          const cl = P.claims().find((x) => x.id === cid);
          if (cl && cl.status !== 'paid') {
            cl.status = 'paid';
            cl.payout_run_id = run.id;
            cl.payment = { payment_date: date, payment_reference: `${run.run_no} / ${refNo}`, paid_by_name: c.employee.full_name, paid_at: nowIso() };
            cl.history.push({ id: newId('h'), action: 'paid', by: c.employee.id, by_name: c.employee.full_name, at: nowIso(), comment: `Paid via payroll ${run.run_no}` });
            notify(cl.employee_id, `Reimbursement ${cl.claim_no} paid`, `₹${cl.approved_amount} paid with ${periodLabel(run.period)} salary.`, '/me/reimbursements');
          }
        });
      });
    run.timeline.push({ id: newId('tl'), action: 'Disbursed', by_name: c.employee.full_name, at: run.disbursed_at, comment: `UTR ${refNo}` });
    audit(c, 'payroll.disbursed', 'payroll_run', run.id, null, { payment_reference: refNo });
    return runOut(run, c);
  });

  mock.post('/payroll/runs/:id/correction', (req) => {
    const c = ctx(req);
    c.require('payroll.run');
    const orig = getRun(req.params.id!);
    if (!['locked', 'disbursed'].includes(orig.status)) conflict('INVALID_STATE', 'Corrections are raised against locked runs. Recompute open runs instead.');
    const b = req.body ?? {};
    const type: 'arrears' | 'off_cycle' = b.run_type === 'off_cycle' ? 'off_cycle' : 'arrears';
    const ids: string[] = (b.employee_ids ?? []).filter((id: string) => orig.employee_ids.includes(id));
    if (!ids.length) badRequest('Select at least one employee from the original run.', { employee_ids: 'Required' });
    const reason = String(b.reason ?? '').trim();
    if (reason.length < 5) badRequest('Describe the reason for the correction.', { reason: 'Required' });
    const adjustments = (b.adjustments ?? []).filter((a: any) => a && ids.includes(a.employee_id));
    for (const a of adjustments) if (!isMoney(a.amount ?? '') || toPaise(a.amount) <= 0) badRequest('Adjustment amounts must be positive decimals.', { adjustments: 'Invalid amount' });
    if (type === 'off_cycle' && !adjustments.length) badRequest('Off-cycle runs need at least one adjustment line.', { adjustments: 'Required' });
    const now = nowIso();
    const seq = P.runs().filter((r) => r.corrects_run_id === orig.id).length + 1;
    const run: RunDoc = {
      ...JSON.parse(JSON.stringify(orig)),
      id: newId('run'),
      run_no: `${orig.run_no}-${type === 'arrears' ? 'A' : 'X'}${seq}`,
      run_type: type,
      status: 'draft',
      compute_started_at: null,
      maker_id: c.employee.id,
      computed_by_id: null,
      checker_id: null,
      approved_at: null,
      locked_by_id: null,
      locked_at: null,
      disbursed_by_id: null,
      disbursed_at: null,
      payment_reference: null,
      payment_date: null,
      inputs_locked_at: now,
      employee_ids: ids,
      computed_at: null,
      totals: null,
      outputs: { payslips_generated_at: null, bank_file_generated_at: null, registers_generated_at: null, bank_excluded: 0 },
      corrects_run_id: orig.id,
      correction_reason: reason,
      adjustments: adjustments.map((a: any) => ({ employee_id: a.employee_id, code: a.type === 'deduction' ? 'RECOVERY' : type === 'arrears' ? 'ARREARS' : 'OFFCYCLE', name: a.name || (a.type === 'deduction' ? 'Recovery' : type === 'arrears' ? 'Arrears' : 'Off-cycle payment'), type: a.type === 'deduction' ? 'deduction' : 'earning', amount: fromPaise(toPaise(a.amount)), reason: a.reason || reason })),
      compute_error: null,
      timeline: [{ id: newId('tl'), action: `${type === 'arrears' ? 'Arrears' : 'Off-cycle'} run created from ${orig.run_no}`, by_name: c.employee.full_name, at: now, comment: reason }],
      created_at: now,
    };
    P.runs().unshift(run);
    audit(c, 'payroll.run.correction', 'payroll_run', run.id, null, { corrects: orig.id, employees: ids.length });
    return runOut(run, c);
  });

  /* ---------- Payslips (self-service) ---------- */
  mock.get('/payslips/me', (req) => {
    const c = ctx(req);
    c.require('self.payslip.view');
    let items = P.payslips().filter((s) => s.employee_id === c.employee.id);
    if (req.query.year) items = items.filter((s) => s.period.startsWith(req.query.year!));
    return items.sort((a, b) => b.period.localeCompare(a.period) || b.generated_at.localeCompare(a.generated_at)).map(slipSummary);
  });

  mock.get('/payslips/me/tax-statements', (req) => {
    const c = ctx(req);
    c.require('self.payslip.view');
    return taxStatements(c.employee.id);
  });

  mock.get('/payslips/me/tax-statements/:id/download', (req) => {
    const c = ctx(req);
    c.require('self.payslip.view');
    const t = taxStatements(c.employee.id).find((x) => x.id === req.params.id);
    if (!t) notFound('Tax statement');
    audit(c, 'tax_statement.download', 'tax_statement', t.id);
    const m = (v: string) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2 });
    const content = `<!doctype html><html><head><meta charset="utf-8"><title>${t.kind === 'form16' ? 'Form 16 (Part B summary)' : 'Tax projection'} FY ${t.financial_year}</title><style>body{font-family:Arial;margin:32px}td,th{border:1px solid #cbd5e1;padding:6px;font-size:13px}table{border-collapse:collapse}</style></head><body><button onclick="window.print()">Print</button><h2>${t.kind === 'form16' ? 'Form 16 — Part B (summary)' : 'Annual tax projection'} · FY ${t.financial_year}</h2><p>${c.employee.full_name} (${c.employee.employee_code}) · PAN ${panMasked(c.employee.id)} · ${t.regime} regime</p><table><tr><th>Gross salary</th><td>${m(t.gross_salary)}</td></tr><tr><th>Exemptions</th><td>${m(t.exemptions)}</td></tr><tr><th>Standard deduction</th><td>${m(t.standard_deduction)}</td></tr><tr><th>Taxable income</th><td>${m(t.taxable_income)}</td></tr><tr><th>Tax payable (incl. cess)</th><td>${m(t.tax_payable)}</td></tr><tr><th>TDS deducted</th><td>${m(t.tds_deducted)}</td></tr></table><p style="color:#64748b">${t.kind === 'projection' ? 'Projection based on current salary; final figures appear in Form 16 after year end.' : 'Summary for reference — the signed Form 16 is issued by the employer as TDS deductor.'}</p></body></html>`;
    return { filename: `tax-${t.financial_year}-${c.employee.employee_code}.html`, content, mime: 'text/html' };
  });

  mock.get('/payslips/:id', (req) => {
    const c = ctx(req);
    const s = P.payslips().find((x) => x.id === req.params.id);
    if (!s) notFound('Payslip');
    if (!canSeeSlip(c, s)) throw new MockError(403, 'FORBIDDEN', 'You cannot view this payslip.');
    return slipFull(s);
  });

  mock.get('/payslips/:id/download', (req) => {
    const c = ctx(req);
    const s = P.payslips().find((x) => x.id === req.params.id);
    if (!s) notFound('Payslip');
    if (!canSeeSlip(c, s)) throw new MockError(403, 'FORBIDDEN', 'You cannot download this payslip.');
    const p = slipFull(s);
    audit(c, 'payslip.download', 'payslip', s.id);
    if (req.query.format === 'csv') {
      const lines = [['Section', 'Component', 'Amount'], ...p.earnings.map((e) => ['Earning', e.name, e.amount]), ['Total', 'Gross', p.gross], ...p.deductions.map((d) => ['Deduction', d.name, d.amount]), ['Total', 'Deductions', p.deductions_total], ['Net', 'Net pay', p.net]];
      return { filename: `payslip-${p.period}-${p.employee.employee_code}.csv`, content: lines.map((l) => l.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n'), mime: 'text/csv' };
    }
    return { filename: `payslip-${p.period}-${p.employee.employee_code}.html`, content: payslipHtml(p), mime: 'text/html' };
  });

  /* ---------- Reports ---------- */
  mock.get('/payroll/reports', (req) => {
    const c = ctx(req);
    c.require(['payroll.view', 'reports.view']);
    const full = c.can(RUN_PERMS);
    const cat = [
      { key: 'salary-register', title: 'Salary register', description: 'Per-employee earnings, deductions, gross and net', needs_run: true, full: true },
      { key: 'bank-transfer', title: 'Bank transfer statement', description: 'Net pay per employee with masked account', needs_run: true, full: true },
      { key: 'variance', title: 'Variance report', description: 'This cycle vs previous: headcount, gross, net, by component', needs_run: true, full: false },
      { key: 'cost-by-department', title: 'Cost by department', description: 'Gross, employer contributions and cost by department', needs_run: true, full: false },
      { key: 'pf-register', title: 'PF register', description: 'PF wages, employee and employer contributions', needs_run: true, full: true },
      { key: 'esi-register', title: 'ESI register', description: 'ESI wages and contributions', needs_run: true, full: true },
      { key: 'pt-register', title: 'Professional Tax register', description: 'PT by state slab', needs_run: true, full: true },
      { key: 'tds-register', title: 'TDS register', description: 'Tax deducted per employee', needs_run: true, full: true },
      { key: 'disbursement', title: 'Disbursement register', description: 'Net paid, UTR/reference, status', needs_run: true, full: true },
      { key: 'loans', title: 'Loan & advance report', description: 'Outstanding, recovered, closed', needs_run: false, full: true },
      { key: 'reimbursements', title: 'Reimbursement report', description: 'Claimed vs approved vs paid', needs_run: false, full: true },
    ];
    return cat.filter((r) => full || !r.full).map(({ full: _f, ...r }) => r);
  });

  mock.get('/payroll/reports/:key', (req) => {
    const c = ctx(req);
    c.require(['payroll.view', 'reports.view']);
    const r = report(c, req.params.key!, req.query);
    audit(c, 'payroll.report.view', 'payroll_report', req.params.key!);
    return r;
  });

  /* ---------- Dashboard ---------- */
  mock.get('/payroll/dashboard', (req) => {
    const c = ctx(req);
    c.require('payroll.view');
    const regular = P.runs()
      .filter((r) => r.run_type === 'regular')
      .sort((a, b) => b.period.localeCompare(a.period));
    const cur = regular[0];
    const prev = cur ? regular.find((r) => r.period < cur.period && r.totals) : undefined;
    let variance = null;
    if (cur?.totals && prev?.totals) {
      const g = toPaise(cur.totals.gross) - toPaise(prev.totals.gross);
      const nn = toPaise(cur.totals.net) - toPaise(prev.totals.net);
      variance = { gross_delta: fromPaise(g), gross_pct: pctStr(g, toPaise(prev.totals.gross)), net_delta: fromPaise(nn), net_pct: pctStr(nn, toPaise(prev.totals.net)), headcount_delta: cur.totals.headcount - prev.totals.headcount };
    }
    const claims = P.claims();
    const payable = claims.filter((x) => ['approved', 'partially_approved'].includes(x.status) && x.payout_mode !== 'payroll');
    const trendRuns = regular.filter((r) => r.totals).map((r) => ({ period: r.period, gross: r.totals!.gross, net: r.totals!.net }));
    const trend = [...P.history().map((h) => ({ period: h.period, gross: h.gross, net: h.net })), ...trendRuns]
      .sort((a, b) => a.period.localeCompare(b.period))
      .slice(-6)
      .map((t) => ({ period_label: periodLabel(t.period), gross: t.gross, net: t.net }));
    return {
      current_run: cur ? runOut(cur, c) : null,
      previous_run: prev ? { id: prev.id, run_no: prev.run_no, period_label: periodLabel(prev.period), totals: prev.totals } : null,
      variance,
      pending: {
        exceptions: cur ? P.exceptions().filter((e) => e.run_id === cur.id && e.status === 'open').length : 0,
        reimbursements_review: claims.filter((x) => x.status === 'manager_approved').length,
        reimbursements_payable: payable.length,
        reimbursements_payable_amount: fromPaise(payable.reduce((a, x) => a + toPaise(x.approved_amount ?? '0'), 0)),
        travel_settlement: P.travel().filter((t) => t.status === 'expenses_submitted').length,
        bank_verifications: P.bankRequests().filter((b) => b.status === 'pending_verification').length,
        loan_requests: P.loans().filter((l) => l.status === 'requested').length,
        fnf_pending: P.fnf().filter((f) => f.status !== 'paid').length,
      },
      cost_by_department: cur?.totals ? costByDept(c, cur).slice(0, 8).map((d) => ({ department: d.department, gross: fromPaise(d.gross), employer_cost: fromPaise(d.gross + d.employer), headcount: d.headcount })) : [],
      trend,
      statutory_unconfirmed: P.statutory().filter((s) => s.status !== 'superseded' && !s.confirmed_by_finance).length,
    };
  });
}
