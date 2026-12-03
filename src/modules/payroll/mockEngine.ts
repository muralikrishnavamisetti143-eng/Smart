/**
 * Mock payroll calculation engine. All money maths is integer paise; formulas are
 * evaluated in fixed-point (1 rupee = 10 000 units) so there is no float drift.
 * The real backend owns these rules — this mirrors them for the demo.
 */
import { fromPaise, percentOf, toPaise } from './money';
import type { BreakupLine, SalaryComponent, SalaryStructure, Slab, StatutoryConfig } from './types';

/* ------------------------------------------------------------------ */
/* Formula parser / evaluator                                          */
/* ------------------------------------------------------------------ */

const SCALE = 10_000; // units per rupee
const PAISE_TO_UNITS = SCALE / 100;

export const FORMULA_INPUTS: { code: string; label: string; money: boolean }[] = [
  { code: 'CTC_M', label: 'Monthly CTC (₹)', money: true },
  { code: 'PAYABLE_DAYS', label: 'Payable days', money: false },
  { code: 'DAYS_IN_MONTH', label: 'Days in month', money: false },
  { code: 'LOP_DAYS', label: 'Loss-of-pay days', money: false },
  { code: 'NIGHT_SHIFTS', label: 'Night shifts worked', money: false },
  { code: 'EVENING_SHIFTS', label: 'Evening shifts worked', money: false },
  { code: 'OT_HOURS', label: 'Approved overtime hours', money: false },
  { code: 'ONCALL_COUNT', label: 'On-call duties', money: false },
  { code: 'VISITS', label: 'Consultant visits', money: false },
  { code: 'LOCUM_SHIFTS', label: 'Locum shifts', money: false },
  { code: 'RISK_ELIGIBLE', label: 'Risk-area posting (1/0)', money: false },
];

const FUNCS = ['min', 'max', 'round'];

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };
type Ast =
  | { k: 'num'; v: number }
  | { k: 'id'; v: string }
  | { k: 'neg'; e: Ast }
  | { k: 'bin'; op: string; l: Ast; r: Ast }
  | { k: 'call'; f: string; args: Ast[] };

export class FormulaError extends Error {}

function literalToUnits(s: string): number {
  const [int = '0', frac = ''] = s.split('.');
  if (frac.length > 4) throw new FormulaError(`Use at most 4 decimals in "${s}"`);
  return Number(int) * SCALE + Number((frac + '0000').slice(0, 4));
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const lit = src.slice(i, j);
      if (!/^\d+(\.\d+)?$/.test(lit)) throw new FormulaError(`Invalid number "${lit}"`);
      out.push({ t: 'num', v: literalToUnits(lit) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j++;
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if ('+-*/(),'.includes(ch)) {
      out.push({ t: 'op', v: ch });
      i++;
      continue;
    }
    throw new FormulaError(`Unexpected character "${ch}"`);
  }
  return out;
}

class Parser {
  private p = 0;
  refs = new Set<string>();
  constructor(private toks: Tok[]) {}
  private peek() {
    return this.toks[this.p];
  }
  private eat(v?: string): Tok {
    const t = this.toks[this.p];
    if (!t) throw new FormulaError('Unexpected end of formula');
    if (v && !(t.t === 'op' && t.v === v)) throw new FormulaError(`Expected "${v}"`);
    this.p++;
    return t;
  }
  parse(): Ast {
    if (!this.toks.length) throw new FormulaError('Formula is empty');
    const e = this.expr();
    if (this.p < this.toks.length) throw new FormulaError('Unexpected token after end of expression');
    return e;
  }
  private expr(): Ast {
    let l = this.term();
    for (let t = this.peek(); t && t.t === 'op' && (t.v === '+' || t.v === '-'); t = this.peek()) {
      this.p++;
      l = { k: 'bin', op: t.v, l, r: this.term() };
    }
    return l;
  }
  private term(): Ast {
    let l = this.factor();
    for (let t = this.peek(); t && t.t === 'op' && (t.v === '*' || t.v === '/'); t = this.peek()) {
      this.p++;
      l = { k: 'bin', op: t.v, l, r: this.factor() };
    }
    return l;
  }
  private factor(): Ast {
    const t = this.eat();
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'op' && t.v === '-') return { k: 'neg', e: this.factor() };
    if (t.t === 'op' && t.v === '(') {
      const e = this.expr();
      this.eat(')');
      return e;
    }
    if (t.t === 'id') {
      const nx = this.peek();
      if (nx && nx.t === 'op' && nx.v === '(') {
        const f = t.v.toLowerCase();
        if (!FUNCS.includes(f)) throw new FormulaError(`Unknown function "${t.v}"`);
        this.p++;
        const args: Ast[] = [this.expr()];
        while (this.peek()?.t === 'op' && (this.peek() as Tok).v === ',') {
          this.p++;
          args.push(this.expr());
        }
        this.eat(')');
        return { k: 'call', f, args };
      }
      this.refs.add(t.v);
      return { k: 'id', v: t.v };
    }
    throw new FormulaError(`Unexpected "${t.v}"`);
  }
}

function evalAst(a: Ast, vars: Record<string, number>): number {
  switch (a.k) {
    case 'num':
      return a.v;
    case 'id':
      return vars[a.v] ?? 0;
    case 'neg':
      return -evalAst(a.e, vars);
    case 'bin': {
      const l = evalAst(a.l, vars);
      const r = evalAst(a.r, vars);
      if (a.op === '+') return l + r;
      if (a.op === '-') return l - r;
      if (a.op === '*') return Math.round((l * r) / SCALE);
      if (r === 0) throw new FormulaError('Division by zero');
      return Math.round((l * SCALE) / r);
    }
    case 'call': {
      const vals = a.args.map((x) => evalAst(x, vars));
      if (a.f === 'min') return Math.min(...vals);
      if (a.f === 'max') return Math.max(...vals);
      return Math.round(vals[0]! / SCALE) * SCALE; // round to whole rupee
    }
  }
}

/** Validate a formula: parses and checks every identifier is an allowed reference. */
export function validateFormula(src: string, allowed: string[]): { ok: boolean; error: string | null; refs: string[] } {
  try {
    const parser = new Parser(tokenize(src));
    parser.parse();
    const refs = Array.from(parser.refs);
    const bad = refs.filter((r) => !allowed.includes(r));
    if (bad.length) return { ok: false, error: `Only earlier components or inputs can be referenced. Not allowed: ${bad.join(', ')}`, refs };
    return { ok: true, error: null, refs };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Invalid formula', refs: [] };
  }
}

function evaluateFormulaPaise(src: string, vars: Record<string, number>): number {
  const parser = new Parser(tokenize(src));
  const ast = parser.parse();
  return Math.round(evalAst(ast, vars) / PAISE_TO_UNITS);
}

/* ------------------------------------------------------------------ */
/* Pay computation                                                     */
/* ------------------------------------------------------------------ */

export interface PayInputs {
  days_in_month: number;
  payable_days: number;
  lop_days: number;
  night_shifts: number;
  evening_shifts: number;
  ot_hours: number;
  oncall_count: number;
  visits: number;
  locum_shifts: number;
  risk_eligible: number;
}

export const ZERO_INPUTS: PayInputs = {
  days_in_month: 30,
  payable_days: 30,
  lop_days: 0,
  night_shifts: 0,
  evening_shifts: 0,
  ot_hours: 0,
  oncall_count: 0,
  visits: 0,
  locum_shifts: 0,
  risk_eligible: 0,
};

const INPUT_KEY: Record<string, keyof PayInputs> = {
  PAYABLE_DAYS: 'payable_days',
  DAYS_IN_MONTH: 'days_in_month',
  LOP_DAYS: 'lop_days',
  NIGHT_SHIFTS: 'night_shifts',
  EVENING_SHIFTS: 'evening_shifts',
  OT_HOURS: 'ot_hours',
  ONCALL_COUNT: 'oncall_count',
  VISITS: 'visits',
  LOCUM_SHIFTS: 'locum_shifts',
  RISK_ELIGIBLE: 'risk_eligible',
};

export interface PayIssue {
  code: 'MISSING_RATE' | 'NEGATIVE_NET' | 'EMI_DEFERRED' | 'MISSING_STATUTORY_CONFIG' | 'FORMULA_ERROR';
  message: string;
  component?: string;
}

export interface PayResult {
  earnings: BreakupLine[];
  deductions: BreakupLine[];
  employer: BreakupLine[];
  variable: { code: string; name: string; note: string }[];
  grossP: number;
  deductionsP: number;
  netP: number;
  employerP: number;
  issues: PayIssue[];
}

export interface ExtraLine {
  code: string;
  name: string;
  type: 'earning' | 'deduction';
  amountP: number;
  note?: string;
  taxable?: boolean;
}

export interface ComputeArgs {
  mode: 'breakup' | 'payroll';
  components: SalaryComponent[];
  structure: Pick<SalaryStructure, 'component_codes' | 'statutory_profile'>;
  ctcAnnual: string;
  overrides?: { code: string; amount: string }[];
  inputs?: PayInputs;
  statutory: StatutoryConfig[];
  /** EMI or other recoveries (applied after statutory, deferred if net would go negative). */
  recoveries?: ExtraLine[];
  /** Non-statutory extra earnings (reimbursement payouts, arrears adjustments). */
  extras?: ExtraLine[];
  month?: number; // 1-12 for LWF/PT special months
}

function cfg(statutory: StatutoryConfig[], type: StatutoryConfig['type']) {
  return statutory.find((s) => s.type === type && s.status === 'active');
}

function slabAmount(slabs: Slab[], wageP: number): number {
  const s = slabs.find((x) => wageP >= toPaise(x.from) && (x.to === null || wageP <= toPaise(x.to)));
  return s?.amount ? toPaise(s.amount) : 0;
}

export function annualTaxP(taxableP: number, tds: StatutoryConfig): number {
  const slabs = (tds.params.slabs as Slab[]) ?? [];
  let tax = 0;
  for (const s of slabs) {
    const from = toPaise(s.from);
    const to = s.to === null ? Infinity : toPaise(s.to);
    if (taxableP <= from) continue;
    const portion = Math.min(taxableP, to) - from;
    tax += percentOf(portion, s.rate ?? '0');
  }
  const rebateLimit = toPaise(String(tds.params.rebate_limit ?? '0'));
  if (taxableP <= rebateLimit) tax = 0;
  tax += percentOf(tax, String(tds.params.cess_rate ?? '0'));
  return tax;
}

export function computePay(a: ComputeArgs): PayResult {
  const inputs = a.inputs ?? ZERO_INPUTS;
  const issues: PayIssue[] = [];
  const earnings: (BreakupLine & { _p: number; _pf: boolean; _esi: boolean; _tax: boolean })[] = [];
  const deductions: BreakupLine[] = [];
  const employer: BreakupLine[] = [];
  const variable: PayResult['variable'] = [];
  const ctcMP = Math.round(toPaise(a.ctcAnnual) / 12);

  const vars: Record<string, number> = { CTC_M: ctcMP * PAISE_TO_UNITS };
  Object.entries(INPUT_KEY).forEach(([k, f]) => (vars[k] = inputs[f] * SCALE));

  const byCode = new Map(a.components.map((c) => [c.code, c]));
  const ordered = a.structure.component_codes
    .map((code) => byCode.get(code))
    .filter((c): c is SalaryComponent => !!c && c.status === 'active')
    .sort((x, y) => x.order - y.order);
  const overrides = new Map((a.overrides ?? []).map((o) => [o.code, toPaise(o.amount)]));

  const manualDeductions: { c: SalaryComponent; p: number }[] = [];

  for (const c of ordered) {
    if (c.method === 'statutory' || c.method === 'system') continue;
    const isVariable = c.method === 'rate' || c.basis === 'actuals';
    if (a.mode === 'breakup' && isVariable) {
      variable.push({ code: c.code, name: c.name, note: c.method === 'rate' ? `${c.rate ? `₹${c.rate}` : 'Rate not set'} per ${unitLabel(c.unit_input)}` : 'Paid on actuals' });
      vars[c.code] = 0;
      continue;
    }
    let fullP = 0;
    try {
      if (overrides.has(c.code)) fullP = overrides.get(c.code)!;
      else if (c.method === 'fixed') fullP = toPaise(c.amount ?? '0');
      else if (c.method === 'percentage') fullP = percentOf(Math.round((vars[c.base_component ?? ''] ?? 0) / PAISE_TO_UNITS), c.percentage ?? '0');
      else if (c.method === 'formula') fullP = Math.max(0, evaluateFormulaPaise(c.formula ?? '0', vars));
      else if (c.method === 'rate') {
        const units = inputs[INPUT_KEY[c.unit_input ?? ''] ?? 'visits'] ?? 0;
        if (units > 0 && (c.rate === null || c.rate === undefined || c.rate === '')) {
          issues.push({ code: 'MISSING_RATE', component: c.code, message: `No approved rate configured for ${c.name} (${units} ${unitLabel(c.unit_input)} recorded). Rate is not assumed.` });
          fullP = 0;
        } else fullP = toPaise(c.rate ?? '0') * units;
      }
    } catch (e) {
      issues.push({ code: 'FORMULA_ERROR', component: c.code, message: `${c.name}: ${e instanceof Error ? e.message : 'formula error'}` });
    }
    vars[c.code] = fullP * PAISE_TO_UNITS;
    let p = fullP;
    if (a.mode === 'payroll' && c.basis === 'prorated' && inputs.days_in_month > 0) p = Math.round((fullP * inputs.payable_days) / inputs.days_in_month);
    if (c.type === 'deduction') {
      manualDeductions.push({ c, p });
      continue;
    }
    if (p === 0 && c.method !== 'fixed' && c.category === 'hospital') continue;
    earnings.push({
      code: c.code,
      name: c.name,
      type: 'earning',
      amount: fromPaise(p),
      basis: c.basis,
      note: a.mode === 'payroll' && c.basis === 'prorated' && inputs.lop_days > 0 ? `Prorated ${inputs.payable_days}/${inputs.days_in_month} days` : c.method === 'rate' ? `${unitsOf(c, inputs)} × ₹${c.rate}` : null,
      _p: p,
      _pf: c.pf_applicable,
      _esi: c.esi_applicable,
      _tax: c.taxable,
    });
  }

  (a.extras ?? []).forEach((x) => {
    if (x.type === 'earning') earnings.push({ code: x.code, name: x.name, type: 'earning', amount: fromPaise(x.amountP), note: x.note ?? null, _p: x.amountP, _pf: false, _esi: false, _tax: !!x.taxable });
    else manualDeductions.push({ c: { code: x.code, name: x.name } as SalaryComponent, p: x.amountP });
  });

  const grossP = earnings.reduce((s, e) => s + e._p, 0);
  const taxableP = earnings.filter((e) => e._tax).reduce((s, e) => s + e._p, 0);
  const has = (code: string) => a.structure.component_codes.includes(code);
  const profile = a.structure.statutory_profile;
  let dedP = 0;
  const addDed = (code: string, name: string, p: number, note?: string) => {
    if (p <= 0) return;
    deductions.push({ code, name, type: 'deduction', amount: fromPaise(p), note: note ?? null });
    dedP += p;
  };
  let employerP = 0;
  const addEmp = (code: string, name: string, p: number, note?: string) => {
    if (p <= 0) return;
    employer.push({ code, name, type: 'employer', amount: fromPaise(p), note: note ?? null });
    employerP += p;
  };

  if (profile === 'employee') {
    if (has('PF')) {
      const pf = cfg(a.statutory, 'PF');
      if (!pf) issues.push({ code: 'MISSING_STATUTORY_CONFIG', message: 'No active PF configuration.' });
      else {
        const wage = earnings.filter((e) => e._pf).reduce((s, e) => s + e._p, 0);
        const ceiling = toPaise(String(pf.params.wage_ceiling ?? '0'));
        const base = pf.params.cap_at_ceiling && ceiling > 0 ? Math.min(wage, ceiling) : wage;
        addDed('PF', 'Provident Fund (Employee)', percentOf(base, String(pf.params.employee_rate ?? '0')), `${pf.params.employee_rate}% of ₹${fromPaise(base)}`);
        addEmp('PF_ER', 'Provident Fund (Employer)', percentOf(base, String(pf.params.employer_rate ?? '0')), `${pf.params.employer_rate}% of ₹${fromPaise(base)}`);
      }
    }
    if (has('ESI')) {
      const esi = cfg(a.statutory, 'ESI');
      if (!esi) issues.push({ code: 'MISSING_STATUTORY_CONFIG', message: 'No active ESI configuration.' });
      else {
        const wage = earnings.filter((e) => e._esi).reduce((s, e) => s + e._p, 0);
        if (wage > 0 && wage <= toPaise(String(esi.params.wage_threshold ?? '0'))) {
          addDed('ESI', 'ESI (Employee)', percentOf(wage, String(esi.params.employee_rate ?? '0')), `${esi.params.employee_rate}% of ₹${fromPaise(wage)}`);
          addEmp('ESI_ER', 'ESI (Employer)', percentOf(wage, String(esi.params.employer_rate ?? '0')));
        }
      }
    }
    if (has('PT')) {
      const pt = cfg(a.statutory, 'PT');
      if (!pt) issues.push({ code: 'MISSING_STATUTORY_CONFIG', message: 'No active Professional Tax configuration.' });
      else addDed('PT', 'Professional Tax', slabAmount((pt.params.slabs as Slab[]) ?? [], grossP), String(pt.jurisdiction));
    }
    if (has('LWF') && a.month) {
      const lwf = cfg(a.statutory, 'LWF');
      const months = String(lwf?.params.deduction_months ?? '').split(',').map((m) => Number(m.trim()));
      if (lwf && months.includes(a.month)) {
        addDed('LWF', 'Labour Welfare Fund', toPaise(String(lwf.params.employee_amount ?? '0')));
        addEmp('LWF_ER', 'Labour Welfare Fund (Employer)', toPaise(String(lwf.params.employer_amount ?? '0')));
      }
    }
    if (has('TDS')) {
      const tds = cfg(a.statutory, 'TDS');
      if (!tds) issues.push({ code: 'MISSING_STATUTORY_CONFIG', message: 'No active TDS configuration.' });
      else {
        const annual = Math.max(0, taxableP * 12 - toPaise(String(tds.params.standard_deduction ?? '0')));
        const monthly = Math.round(annualTaxP(annual, tds) / 12);
        addDed('TDS', 'Income Tax (TDS)', monthly, `${String(tds.params.regime ?? '').toUpperCase()} regime, projected annual taxable ₹${fromPaise(annual)}`);
      }
    }
  } else if (profile === 'professional' && has('TDS')) {
    const tds = cfg(a.statutory, 'TDS');
    if (!tds) issues.push({ code: 'MISSING_STATUTORY_CONFIG', message: 'No active TDS configuration.' });
    else addDed('TDS', 'TDS on professional fees', percentOf(taxableP, String(tds.params.professional_fee_rate ?? '10')), `${tds.params.professional_fee_rate ?? '10'}% (fee-based engagement)`);
  }

  manualDeductions.forEach(({ c, p }) => addDed(c.code, c.name, p));

  (a.recoveries ?? []).forEach((r) => {
    if (grossP - dedP - r.amountP < 0) {
      issues.push({ code: 'EMI_DEFERRED', component: r.code, message: `${r.name} of ₹${fromPaise(r.amountP)} deferred — net pay would go negative.` });
      return;
    }
    addDed(r.code, r.name, r.amountP, r.note);
  });

  const netP = grossP - dedP;
  if (a.mode === 'payroll' && netP < 0) issues.push({ code: 'NEGATIVE_NET', message: `Net pay is negative (₹${fromPaise(netP)}). Never disbursed negative — reduce or defer recoveries.` });

  return {
    earnings: earnings.map(({ _p, _pf, _esi, _tax, ...rest }) => rest),
    deductions,
    employer,
    variable,
    grossP,
    deductionsP: dedP,
    netP,
    employerP,
    issues,
  };
}

function unitsOf(c: SalaryComponent, inputs: PayInputs) {
  return inputs[INPUT_KEY[c.unit_input ?? ''] ?? 'visits'] ?? 0;
}

export function unitLabel(code?: string | null) {
  const m: Record<string, string> = {
    NIGHT_SHIFTS: 'night shift',
    EVENING_SHIFTS: 'evening shift',
    OT_HOURS: 'OT hour',
    ONCALL_COUNT: 'on-call duty',
    VISITS: 'visit',
    LOCUM_SHIFTS: 'locum shift',
  };
  return m[code ?? ''] ?? 'unit';
}

/* ------------------------------------------------------------------ */
/* Loans                                                               */
/* ------------------------------------------------------------------ */

export function addMonths(period: string, k: number) {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const d = y * 12 + (m - 1) + k;
  return `${Math.floor(d / 12)}-${String((d % 12) + 1).padStart(2, '0')}`;
}

export function periodLabel(period: string) {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}

export function daysInMonth(period: string) {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Reducing-balance schedule in integer paise. EMI found by integer search (whole rupees). */
export function buildSchedule(principal: string, ratePct: string, n: number, startPeriod: string) {
  const P = toPaise(principal);
  const interest = (bal: number) => Math.round((bal * percentMicro(ratePct)) / (1_000_000 * 12));
  const simulate = (emi: number) => {
    let bal = P;
    for (let i = 0; i < n; i++) bal = bal + interest(bal) - emi;
    return bal;
  };
  let lo = Math.ceil(P / n / 100);
  let hi = Math.ceil(P / 100) + 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (simulate(mid * 100) <= 0) hi = mid;
    else lo = mid + 1;
  }
  const emi = lo * 100;
  const rows: { no: number; period: string; emi: string; principal: string; interest: string; balance: string; status: 'due' }[] = [];
  let bal = P;
  for (let i = 0; i < n; i++) {
    const int = interest(bal);
    let pay = emi;
    if (i === n - 1 || bal + int < emi) pay = bal + int;
    const prin = pay - int;
    bal = bal - prin;
    rows.push({ no: i + 1, period: addMonths(startPeriod, i), emi: fromPaise(pay), principal: fromPaise(prin), interest: fromPaise(int), balance: fromPaise(bal), status: 'due' });
    if (bal <= 0) break;
  }
  return { emi: fromPaise(emi), rows };
}

function percentMicro(rate: string) {
  const [int = '0', frac = ''] = rate.split('.');
  return Number(int) * 10000 + Number((frac + '0000').slice(0, 4));
}

/* ------------------------------------------------------------------ */
/* Deterministic pseudo-random for seeded inputs                       */
/* ------------------------------------------------------------------ */

export function seeded(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (min: number, max: number) => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    const r = (h >>> 0) / 4294967296;
    return min + Math.floor(r * (max - min + 1));
  };
}
