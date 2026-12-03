/** Mock API handlers for module: reports (base `/reporting`). Read-only insight layer over shared collections. */
import { mock, paginate, notFound, badRequest, forbidden, MockError, type MockRequest } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import { audit, col, ctx, empRef, inScope, type Ctx, type Emp } from '@/lib/mock/shared';
import { cc, complianceSummary, credDto, credStatus, credType, daysTo, evaluateEmployee, hash, isoDate } from '@/modules/compliance/engine';
import { pendingSignaturesFor } from '@/modules/compliance/mock';
import { ROLE_LABELS } from '@/auth/rbac';
import type {
  AdhocQuery,
  Aggregation,
  Cadence,
  DashboardDef,
  DashboardId,
  Dataset,
  DistributionList,
  Output,
  Period,
  ReportCategory,
  ReportColumn,
  ReportDef,
  ReportParam,
  RunResult,
  Schedule,
  ScheduleRun,
  WidgetDef,
} from './types';

type Row = Record<string, string | number | null>;
interface F {
  period: Period;
  facility?: string;
  department?: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const DAY = 86_400_000;
const MONTHLY_GROSS: Record<string, number> = { M1: 345000, M2: 138000, N1: 92000, N2: 51500, T1: 47800, A1: 108000, A2: 44500, S1: 21800 };
const gross = (e: Emp) => MONTHLY_GROSS[e.grade_code] ?? 40000;
const money = (n: number) => n.toFixed(2);
const pctOf = (n: number, d: number, digits = 1): number | null => (d > 0 ? Math.round((n / d) * 100 * 10 ** digits) / 10 ** digits : null);
const deptName = (id: string) => col.departments().find((d) => d.id === id)?.name ?? id;
const deptCode = (id: string) => col.departments().find((d) => d.id === id)?.code ?? id;
const facName = (id: string) => col.facilities().find((f) => f.id === id)?.name ?? id;
const desigName = (id: string) => col.designations().find((d) => d.id === id)?.name ?? id;

function monthsBack(n: number) {
  const out: { key: string; label: string; end: string; start: string }[] = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    out.push({
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
      label: d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }) + ' ' + String(d.getUTCFullYear()).slice(2),
      start: d.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10),
    });
  }
  return out;
}

const PERIOD_MONTHS: Record<Period, number> = { this_month: 1, last_month: 1, last_3_months: 3, last_6_months: 6, last_12_months: 12 };
const PERIOD_LABEL: Record<Period, string> = { this_month: 'This month', last_month: 'Last month', last_3_months: 'Last 3 months', last_6_months: 'Last 6 months', last_12_months: 'Last 12 months' };

function periodRange(p: Period) {
  const ms = monthsBack(p === 'last_month' ? 2 : PERIOD_MONTHS[p]);
  const used = p === 'last_month' ? [ms[0]!] : ms;
  return { from: used[0]!.start, to: p === 'this_month' ? isoDate(0) : used[used.length - 1]!.end, months: used };
}

const activeEmps = () => col.employees().filter((e) => e.status !== 'exited' && e.status !== 'pre_joining');

function scoped(c: Ctx, f: { facility?: string; department?: string; employment_type?: string }) {
  return activeEmps().filter((e) => inScope(c, e) && (!f.facility || e.facility_id === f.facility) && (!f.department || e.department_id === f.department) && (!f.employment_type || e.employment_type === f.employment_type));
}

function scopeLabel(c: Ctx, f: { facility?: string; department?: string; period?: Period }) {
  const parts = [f.facility ? facName(f.facility) : c.scope === 'facility' ? facName(c.employee.facility_id) : 'All facilities'];
  parts.push(f.department ? deptName(f.department) : c.scope === 'department' ? deptName(c.employee.department_id) : c.scope === 'self' ? 'Own records' : 'All departments');
  if (f.period) parts.push(PERIOD_LABEL[f.period]);
  return parts.join(' · ');
}

const r01 = (seed: string) => (hash(seed) % 10000) / 10000;

/** Deterministic daily status for an employee. */
function dayStatus(e: Emp, date: string): 'present' | 'absent' | 'on_leave' | 'weekly_off' {
  const x = r01(e.id + date);
  if (x < 0.06) return 'absent';
  if (x < 0.15) return 'on_leave';
  if (x < 0.25) return 'weekly_off';
  return 'present';
}

const SHIFTS = [
  { name: 'Morning', start: '07:00', end: '15:00' },
  { name: 'Evening', start: '15:00', end: '23:00' },
  { name: 'Night', start: '23:00', end: '07:00' },
  { name: 'General', start: '09:00', end: '17:30' },
];
const shiftFor = (e: Emp, date: string) => (e.staff_category === 'clinical' ? SHIFTS[hash(e.id + date) % 3]! : SHIFTS[3]!);

function dates(from: string, to: string, cap = 400) {
  const out: string[] = [];
  let t = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  while (t <= end && out.length < cap) {
    out.push(new Date(t).toISOString().slice(0, 10));
    t += DAY;
  }
  return out;
}

function otHours(e: Emp, month: string) {
  return e.staff_category === 'clinical' ? 4 + (hash(e.id + month + 'ot') % 22) : hash(e.id + month + 'ot') % 6;
}
const otRate = (e: Emp) => Math.round((gross(e) / 26 / 8) * 1.5);

/** Seeded leavers for a month, proportional to headcount (~1.5% monthly) so small cohorts stay realistic. */
function leaversIn(month: string, f: { facility?: string; department?: string }, headcount: number) {
  const expected = headcount * 0.015;
  return Math.min(headcount, Math.floor(expected) + (r01(month + (f.facility ?? '') + (f.department ?? '')) < expected % 1 ? 1 : 0));
}

/* ------------------------------------------------------------------ */
/* Dashboards                                                          */
/* ------------------------------------------------------------------ */

const W = (id: string, type: WidgetDef['type'], title: string, mandatory = false): WidgetDef => ({ id, type, title, mandatory });

const DASHBOARDS: Record<DashboardId, { name: string; description: string; widgets: WidgetDef[] }> = {
  leadership: {
    name: 'Organisation dashboard',
    description: 'Headcount, attrition, overtime & payroll cost, absenteeism and compliance across facilities',
    widgets: [
      W('kpi_headcount', 'kpi', 'Headcount', true),
      W('kpi_attrition', 'kpi', 'Attrition (annualised)'),
      W('kpi_overtime_cost', 'kpi', 'Overtime cost'),
      W('kpi_absenteeism', 'kpi', 'Absenteeism'),
      W('kpi_compliance', 'kpi', 'Compliance', true),
      W('chart_headcount_trend', 'chart', 'Headcount trend'),
      W('chart_payroll_by_dept', 'chart', 'Payroll cost by department'),
      W('chart_overtime_trend', 'chart', 'Overtime cost trend'),
      W('chart_absenteeism_by_dept', 'chart', 'Absenteeism by department'),
      W('chart_compliance_status', 'chart', 'Compliance status'),
      W('table_ot_budget', 'table', 'Departments over overtime budget'),
    ],
  },
  hr: {
    name: 'HR operations',
    description: 'Joiners & leavers, approvals, credential expiries, leave trends and recruitment pipeline',
    widgets: [
      W('kpi_joiners', 'kpi', 'Joiners'),
      W('kpi_leavers', 'kpi', 'Leavers'),
      W('kpi_pending_approvals', 'kpi', 'Pending approvals', true),
      W('kpi_cred_expiring', 'kpi', 'Credentials expiring (30d)', true),
      W('chart_joiners_leavers', 'chart', 'Joiners vs leavers'),
      W('chart_leave_trend', 'chart', 'Leave trend by type'),
      W('chart_recruitment_pipeline', 'chart', 'Recruitment pipeline'),
      W('chart_headcount_by_dept', 'chart', 'Headcount by department'),
      W('table_expiring_credentials', 'table', 'Credentials expiring soon'),
    ],
  },
  payroll: {
    name: 'Payroll & finance',
    description: 'Payroll cost, statutory liabilities, variance vs last cycle and pending reimbursements',
    widgets: [
      W('kpi_payroll_cost', 'kpi', 'Payroll cost (this cycle)', true),
      W('kpi_variance', 'kpi', 'Variance vs last cycle'),
      W('kpi_statutory', 'kpi', 'Statutory liabilities'),
      W('kpi_reimbursements', 'kpi', 'Pending reimbursements'),
      W('chart_payroll_trend', 'chart', 'Payroll cost trend'),
      W('chart_statutory', 'chart', 'Statutory liabilities'),
      W('chart_cost_by_dept', 'chart', 'Cost by department'),
      W('table_variance', 'table', 'Variance by department'),
    ],
  },
  department: {
    name: 'Department dashboard',
    description: 'Live presence, coverage vs required, overtime and the team leave calendar',
    widgets: [
      W('kpi_present', 'kpi', 'Present now', true),
      W('kpi_absent', 'kpi', 'Absent today'),
      W('kpi_on_leave', 'kpi', 'On leave today'),
      W('kpi_coverage', 'kpi', 'Coverage vs required', true),
      W('chart_coverage', 'chart', 'Coverage by shift (today)'),
      W('chart_dept_overtime', 'chart', 'Team overtime hours'),
      W('table_live_status', 'table', 'Live team status'),
      W('table_team_leave', 'table', 'Team leave calendar (next 14 days)'),
    ],
  },
  employee: {
    name: 'My workspace',
    description: 'Your shift, leave, pay, credentials and requests at a glance',
    widgets: [
      W('card_today', 'card', "Today's shift", true),
      W('card_leave_balance', 'card', 'Leave balance'),
      W('card_next_shifts', 'card', 'Next shifts'),
      W('card_payslip', 'card', 'Latest payslip'),
      W('card_credentials', 'card', 'Credential reminders'),
      W('card_requests', 'card', 'My pending requests'),
    ],
  },
};

function availableDashboards(c: Ctx): DashboardId[] {
  switch (c.role) {
    case 'super_admin':
      return ['leadership', 'hr', 'payroll', 'department', 'employee'];
    case 'hr_manager':
    case 'hr_executive':
      return ['hr', 'employee'];
    case 'payroll_officer':
      return ['payroll', 'employee'];
    case 'department_head':
      return ['department', 'employee'];
    default:
      return ['employee'];
  }
}

const prefs = () => db.collection<{ id: string; hidden: string[]; default_period: Period }>('reporting_dashboard_prefs', () => []);

function dashDef(c: Ctx, id: DashboardId): DashboardDef {
  const d = DASHBOARDS[id];
  const pref = prefs().find((p) => p.id === `${c.user.id}:${id}`);
  const lockedDept = id === 'department' && c.role === 'department_head' ? c.employee.department_id : null;
  return {
    id,
    name: d.name,
    description: d.description,
    widgets: d.widgets,
    hidden: pref?.hidden ?? [],
    default_period: pref?.default_period ?? 'last_6_months',
    locked_department: lockedDept,
    scope_label: scopeLabel(c, { department: lockedDept ?? undefined }),
  };
}

function kpi(value: number | string | null, unit: 'number' | 'percent' | 'money' | 'hours', extra: { delta?: number | null; delta_label?: string; good?: 'up' | 'down'; hint?: string } = {}) {
  return { value, unit, ...extra };
}

function payrollTotals(emps: Emp[], month: string) {
  let g = 0;
  let pf = 0;
  let esi = 0;
  let pt = 0;
  let tds = 0;
  let ot = 0;
  for (const e of emps) {
    const drift = 1 + ((hash(e.id + month) % 40) - 20) / 1000;
    const gm = gross(e) * drift;
    const basic = gm * 0.4;
    g += gm;
    pf += Math.min(basic, 15000) * 0.24;
    if (gm <= 21000) esi += gm * 0.04;
    pt += 200;
    if (gm > 60000) tds += gm * 0.09;
    ot += otHours(e, month) * otRate(e);
  }
  return { gross: g + ot, base: g, pf, esi, pt, tds, ot };
}

function widgetData(c: Ctx, _dash: DashboardId, wid: string, f: F): unknown {
  const emps = scoped(c, f);
  const cf = { facility_id: f.facility, department_id: f.department };
  const range = periodRange(f.period);
  const months12 = monthsBack(12);
  const months6 = monthsBack(6);
  const today = isoDate(0);
  const thisMonth = months12[11]!.key;
  const lastMonth = months12[10]!.key;

  switch (wid) {
    /* ---------- leadership ---------- */
    case 'kpi_headcount': {
      const prev = emps.filter((e) => e.date_of_joining <= months12[10]!.end).length;
      return kpi(emps.length, 'number', { delta: emps.length - prev, delta_label: 'vs last month', good: 'up', hint: `${emps.filter((e) => e.staff_category === 'clinical').length} clinical` });
    }
    case 'kpi_attrition': {
      const leavers = range.months.reduce((a, m) => a + leaversIn(m.key, f, emps.length), 0);
      const rate = pctOf(leavers * (12 / range.months.length), emps.length);
      return kpi(rate, 'percent', { hint: `${leavers} leaver(s) in period`, good: 'down', delta: rate === null ? null : Math.round(((hash(f.period + 'att') % 30) - 15) / 10 * 10) / 10, delta_label: 'pts vs previous' });
    }
    case 'kpi_overtime_cost': {
      const cost = range.months.reduce((a, m) => a + emps.reduce((s, e) => s + otHours(e, m.key) * otRate(e), 0), 0);
      const hours = range.months.reduce((a, m) => a + emps.reduce((s, e) => s + otHours(e, m.key), 0), 0);
      return kpi(money(cost), 'money', { hint: `${hours.toLocaleString('en-IN')} OT hours`, good: 'down' });
    }
    case 'kpi_absenteeism': {
      const days = dates(range.from, range.to);
      let sched = 0;
      let abs = 0;
      emps.forEach((e) => days.forEach((d) => {
        const s = dayStatus(e, d);
        if (s !== 'weekly_off' && s !== 'on_leave') sched++;
        if (s === 'absent') abs++;
      }));
      return kpi(pctOf(abs, sched), 'percent', { hint: `${abs} unplanned absence day(s)`, good: 'down' });
    }
    case 'kpi_compliance': {
      const s = complianceSummary(c, cf);
      return kpi(s.empStates.compliant_pct, 'percent', { hint: `${s.activeBlocks} fitness block(s) · ${s.windows.d30} expiring in 30d`, good: 'up' });
    }
    case 'chart_headcount_trend':
      return {
        x: 'month',
        unit: 'number',
        keys: [{ key: 'headcount', label: 'Headcount' }, { key: 'clinical', label: 'Clinical' }],
        rows: months12.map((m) => ({ month: m.label, headcount: emps.filter((e) => e.date_of_joining <= m.end).length, clinical: emps.filter((e) => e.date_of_joining <= m.end && e.staff_category === 'clinical').length })),
      };
    case 'chart_payroll_by_dept':
    case 'chart_cost_by_dept': {
      const byDept: Record<string, Emp[]> = {};
      emps.forEach((e) => (byDept[e.department_id] ??= []).push(e));
      return {
        x: 'department',
        unit: 'money',
        keys: [{ key: 'base', label: 'Salary' }, { key: 'overtime', label: 'Overtime' }],
        rows: Object.entries(byDept)
          .map(([d, list]) => {
            const t = payrollTotals(list, thisMonth);
            return { department: deptCode(d), base: Math.round(t.base), overtime: Math.round(t.ot) };
          })
          .sort((a, b) => b.base + b.overtime - (a.base + a.overtime)),
      };
    }
    case 'chart_overtime_trend':
      return {
        x: 'month',
        unit: 'money',
        keys: [{ key: 'cost', label: 'Overtime cost' }],
        rows: months12.map((m) => ({ month: m.label, cost: Math.round(emps.reduce((s, e) => s + otHours(e, m.key) * otRate(e), 0)) })),
      };
    case 'chart_absenteeism_by_dept': {
      const days = dates(range.from, range.to, 92);
      const byDept: Record<string, { s: number; a: number }> = {};
      emps.forEach((e) => {
        const b = (byDept[e.department_id] ??= { s: 0, a: 0 });
        days.forEach((d) => {
          const st = dayStatus(e, d);
          if (st !== 'weekly_off' && st !== 'on_leave') b.s++;
          if (st === 'absent') b.a++;
        });
      });
      return { x: 'department', unit: 'percent', keys: [{ key: 'rate', label: 'Absenteeism %' }], rows: Object.entries(byDept).map(([d, v]) => ({ department: deptCode(d), rate: pctOf(v.a, v.s) })) };
    }
    case 'chart_compliance_status': {
      const s = complianceSummary(c, cf);
      return {
        x: 'state',
        unit: 'number',
        keys: [{ key: 'value', label: 'Employees' }],
        rows: [
          { state: 'Compliant', value: s.empStates.compliant },
          { state: 'Expiring', value: s.empStates.expiring },
          { state: 'In grace', value: s.empStates.in_grace },
          { state: 'Non-compliant', value: s.empStates.non_compliant },
        ],
      };
    }
    case 'table_ot_budget': {
      const byDept: Record<string, Emp[]> = {};
      emps.forEach((e) => (byDept[e.department_id] ??= []).push(e));
      const rows = Object.entries(byDept)
        .map(([d, list]) => {
          const hours = list.reduce((s, e) => s + otHours(e, thisMonth), 0);
          const budget = list.length * 10;
          return { department: deptName(d), hours, budget, over_pct: pctOf(hours - budget, budget) };
        })
        .filter((r) => (r.over_pct ?? 0) > 0)
        .sort((a, b) => (b.over_pct ?? 0) - (a.over_pct ?? 0))
        .slice(0, 6);
      return { columns: [{ key: 'department', label: 'Department' }, { key: 'hours', label: 'OT hours', align: 'right', type: 'number' }, { key: 'budget', label: 'Budget', align: 'right', type: 'number' }, { key: 'over_pct', label: 'Over budget', align: 'right', type: 'percent' }], rows, link: '/reports/att_overtime' };
    }

    /* ---------- HR ---------- */
    case 'kpi_joiners': {
      const j = emps.filter((e) => e.date_of_joining >= range.from && e.date_of_joining <= range.to).length;
      return kpi(j, 'number', { hint: `${range.from} → ${range.to}`, good: 'up' });
    }
    case 'kpi_leavers': {
      const l = range.months.reduce((a, m) => a + leaversIn(m.key, f, emps.length), 0);
      return kpi(l, 'number', { hint: `${emps.filter((e) => e.status === 'notice').length} currently on notice`, good: 'down' });
    }
    case 'kpi_pending_approvals': {
      const pending = col.approvals().filter((a) => a.status === 'pending' && inScope(c, col.employees().find((e) => e.id === a.requester_id))).length;
      const verif = complianceSummary(c, cf).pending;
      return kpi(pending + verif, 'number', { hint: `${pending} workflow approval(s) · ${verif} verification(s)` });
    }
    case 'kpi_cred_expiring': {
      const s = complianceSummary(c, cf);
      return kpi(s.windows.d30, 'number', { hint: `${s.windows.d60} in 60d · ${s.windows.d90} in 90d · ${s.credCounts.expired} expired`, good: 'down' });
    }
    case 'chart_joiners_leavers':
      return {
        x: 'month',
        unit: 'number',
        keys: [{ key: 'joiners', label: 'Joiners' }, { key: 'leavers', label: 'Leavers' }],
        rows: months6.map((m) => ({ month: m.label, joiners: emps.filter((e) => e.date_of_joining >= m.start && e.date_of_joining <= m.end).length + (hash(m.key + 'j') % 2), leavers: leaversIn(m.key, f, emps.length) })),
      };
    case 'chart_leave_trend':
      return {
        x: 'month',
        unit: 'number',
        keys: [{ key: 'casual', label: 'Casual' }, { key: 'sick', label: 'Sick' }, { key: 'earned', label: 'Earned' }],
        rows: months6.map((m) => ({ month: m.label, casual: Math.round(emps.length * (0.25 + r01(m.key + 'c') * 0.2)), sick: Math.round(emps.length * (0.15 + r01(m.key + 's') * 0.25)), earned: Math.round(emps.length * (0.2 + r01(m.key + 'e') * 0.35)) })),
      };
    case 'chart_recruitment_pipeline': {
      const k = Math.max(1, Math.round(emps.length / 10));
      return { x: 'stage', unit: 'number', keys: [{ key: 'count', label: 'Candidates' }], rows: [['Applied', 21], ['Screened', 12], ['Interview', 7], ['Offer', 3], ['Hired', 2]].map(([s, n]) => ({ stage: s as string, count: (n as number) * k })) };
    }
    case 'chart_headcount_by_dept': {
      const byDept: Record<string, number> = {};
      emps.forEach((e) => (byDept[e.department_id] = (byDept[e.department_id] ?? 0) + 1));
      return { x: 'department', unit: 'number', keys: [{ key: 'count', label: 'Headcount' }], rows: Object.entries(byDept).map(([d, n]) => ({ department: deptCode(d), count: n })).sort((a, b) => b.count - a.count) };
    }
    case 'table_expiring_credentials': {
      const s = complianceSummary(c, cf);
      return {
        columns: [{ key: 'employee', label: 'Employee' }, { key: 'credential', label: 'Credential' }, { key: 'expiry', label: 'Valid through', type: 'date' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: s.expiringSoon.slice(0, 6).map((cr) => ({ employee: empRef(cr.employee_id)?.name ?? cr.employee_id, credential: credType(cr.cred_type)?.label ?? cr.cred_type, expiry: cr.expiry_date, status: credStatus(cr) })),
        link: '/compliance/credentials?expiring_within=90',
      };
    }

    /* ---------- payroll ---------- */
    case 'kpi_payroll_cost': {
      const t = payrollTotals(emps, thisMonth);
      return kpi(money(t.gross), 'money', { hint: `${emps.length} employees · incl. overtime` });
    }
    case 'kpi_variance': {
      const cur = payrollTotals(emps, thisMonth).gross;
      const prev = payrollTotals(emps.filter((e) => e.date_of_joining <= months12[10]!.end), lastMonth).gross;
      const v = pctOf(cur - prev, prev, 2);
      return kpi(v, 'percent', { hint: `Last cycle ${money(prev)}`, good: 'down' });
    }
    case 'kpi_statutory': {
      const t = payrollTotals(emps, thisMonth);
      return kpi(money(t.pf + t.esi + t.pt + t.tds), 'money', { hint: 'PF + ESI + PT + TDS due by the 15th' });
    }
    case 'kpi_reimbursements': {
      const n = Math.max(0, Math.round(emps.length / 4));
      return kpi(n, 'number', { hint: n ? `₹${(n * 6875).toLocaleString('en-IN')} awaiting payment` : 'Nothing pending' });
    }
    case 'chart_payroll_trend':
      return { x: 'month', unit: 'money', keys: [{ key: 'gross', label: 'Gross payroll' }], rows: months12.map((m) => ({ month: m.label, gross: Math.round(payrollTotals(emps.filter((e) => e.date_of_joining <= m.end), m.key).gross) })) };
    case 'chart_statutory': {
      const t = payrollTotals(emps, thisMonth);
      return { x: 'head', unit: 'money', keys: [{ key: 'amount', label: 'Amount' }], rows: [{ head: 'PF', amount: Math.round(t.pf) }, { head: 'ESI', amount: Math.round(t.esi) }, { head: 'PT', amount: Math.round(t.pt) }, { head: 'TDS', amount: Math.round(t.tds) }] };
    }
    case 'table_variance': {
      const byDept: Record<string, Emp[]> = {};
      emps.forEach((e) => (byDept[e.department_id] ??= []).push(e));
      return {
        columns: [{ key: 'department', label: 'Department' }, { key: 'last', label: 'Last cycle', align: 'right', type: 'money' }, { key: 'current', label: 'This cycle', align: 'right', type: 'money' }, { key: 'variance', label: 'Variance', align: 'right', type: 'percent' }],
        rows: Object.entries(byDept).map(([d, list]) => {
          const cur = payrollTotals(list, thisMonth).gross;
          const prev = payrollTotals(list.filter((e) => e.date_of_joining <= months12[10]!.end), lastMonth).gross;
          return { department: deptName(d), last: money(prev), current: money(cur), variance: pctOf(cur - prev, prev, 2) };
        }),
        link: '/reports/pay_variance',
      };
    }

    /* ---------- department head ---------- */
    case 'kpi_present':
    case 'kpi_absent':
    case 'kpi_on_leave': {
      const st = emps.map((e) => dayStatus(e, today));
      const present = st.filter((s) => s === 'present').length;
      const absent = st.filter((s) => s === 'absent').length;
      const leave = st.filter((s) => s === 'on_leave').length;
      if (wid === 'kpi_present') return kpi(present, 'number', { hint: `of ${emps.length - st.filter((s) => s === 'weekly_off').length} rostered today` });
      if (wid === 'kpi_absent') return kpi(absent, 'number', { hint: 'Unplanned — no punch, no leave', good: 'down' });
      return kpi(leave, 'number', { hint: 'Approved leave' });
    }
    case 'kpi_coverage':
    case 'chart_coverage': {
      const clinical = emps.filter((e) => e.staff_category === 'clinical');
      const rows = SHIFTS.slice(0, 3).map((s, i) => {
        const required = clinical.length ? Math.max(1, Math.ceil(clinical.length / 3)) : 0;
        const rostered = clinical.filter((e) => shiftFor(e, today).name === s.name && dayStatus(e, today) === 'present').length;
        return { shift: s.name, required, rostered: Math.min(required + 1, rostered + (i === 0 ? 1 : 0)) };
      });
      if (wid === 'chart_coverage') return { x: 'shift', unit: 'number', keys: [{ key: 'required', label: 'Required' }, { key: 'rostered', label: 'Rostered & present' }], rows };
      const req = rows.reduce((a, r) => a + r.required, 0);
      const ros = rows.reduce((a, r) => a + Math.min(r.rostered, r.required), 0);
      return kpi(pctOf(ros, req, 0), 'percent', { hint: `${rows.filter((r) => r.rostered < r.required).length} shift(s) under minimum`, good: 'up' });
    }
    case 'chart_dept_overtime':
      return { x: 'month', unit: 'hours', keys: [{ key: 'hours', label: 'OT hours' }], rows: months6.map((m) => ({ month: m.label, hours: emps.reduce((s, e) => s + otHours(e, m.key), 0) })) };
    case 'table_live_status': {
      return {
        columns: [{ key: 'employee', label: 'Employee' }, { key: 'shift', label: 'Shift' }, { key: 'status', label: 'Status', type: 'status' }, { key: 'in', label: 'In' }],
        rows: emps.slice(0, 12).map((e) => {
          const s = dayStatus(e, today);
          const sh = shiftFor(e, today);
          return { employee: e.full_name, shift: `${sh.name} ${sh.start}–${sh.end}`, status: s, in: s === 'present' ? sh.start.replace(/:00$/, ':0' + (hash(e.id + today) % 9)) : '—' };
        }),
        link: '/attendance',
      };
    }
    case 'table_team_leave': {
      const next = dates(isoDate(0), isoDate(13));
      const rows: Row[] = [];
      emps.forEach((e) => {
        const start = next.find((d) => dayStatus(e, d) === 'on_leave');
        if (start && rows.length < 8) {
          const len = 1 + (hash(e.id + start) % 3);
          rows.push({ employee: e.full_name, type: ['Casual', 'Sick', 'Earned'][hash(e.id) % 3]!, from: start, to: isoDate((daysTo(start) ?? 0) + len - 1), days: len });
        }
      });
      rows.sort((a, b) => String(a.from).localeCompare(String(b.from)));
      return { columns: [{ key: 'employee', label: 'Employee' }, { key: 'type', label: 'Type' }, { key: 'from', label: 'From', type: 'date' }, { key: 'to', label: 'To', type: 'date' }, { key: 'days', label: 'Days', align: 'right', type: 'number' }], rows, link: '/leave' };
    }

    /* ---------- employee ---------- */
    case 'card_today': {
      const e = c.employee;
      const st = dayStatus(e, today);
      const sh = shiftFor(e, today);
      const block = cc.blocks().find((b) => b.employee_id === e.id && !b.cleared_at);
      const nowH = new Date().getUTCHours() + 5.5;
      const startH = Number(sh.start.slice(0, 2));
      return {
        shift: st === 'weekly_off' || st === 'on_leave' ? null : { ...sh, location: facName(e.facility_id), department: deptName(e.department_id) },
        punch:
          st === 'on_leave'
            ? { status: 'on_leave' }
            : st === 'weekly_off'
              ? { status: 'weekly_off' }
              : nowH >= startH && st === 'present'
                ? { status: 'checked_in', in_at: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(), startH, 0) - 5.5 * 3600_000 - (hash(e.id + today) % 9) * 60_000).toISOString() }
                : { status: 'not_yet_in' },
        blocked: block ? block.reason : null,
      };
    }
    case 'card_leave_balance': {
      const h = hash(c.employee.id);
      return { balances: [{ type: 'Casual leave', available: 4 + (h % 6), total: 12 }, { type: 'Sick leave', available: 6 + (h % 5), total: 12 }, { type: 'Earned leave', available: 8 + (h % 14) + 0.5, total: 30 }] };
    }
    case 'card_next_shifts': {
      const e = c.employee;
      return { shifts: dates(isoDate(1), isoDate(14)).filter((d) => dayStatus(e, d) === 'present').slice(0, 5).map((d) => ({ date: d, ...shiftFor(e, d), department: deptCode(e.department_id) })) };
    }
    case 'card_payslip': {
      const g = gross(c.employee) * (1 + (hash(c.employee.id + lastMonth) % 30) / 1000);
      const m = months12[10]!;
      return { period: m.label.replace(/ (\d\d)$/, ' 20$1'), gross: money(g), net_pay: money(g * 0.83), paid_on: new Date(Date.parse(m.end + 'T00:00:00Z') + DAY).toISOString().slice(0, 10) };
    }
    case 'card_credentials': {
      const items = cc
        .credentials()
        .filter((x) => x.employee_id === c.employee.id)
        .map((x) => credDto(c, x))
        .filter((x) => x.status !== 'active')
        .sort((a, b) => (a.days_to_expiry ?? 9999) - (b.days_to_expiry ?? 9999))
        .map((x) => ({ id: x.id, label: x.cred_type_label, expiry_date: x.expiry_date, days: x.days_to_expiry, status: x.status }));
      return { items };
    }
    case 'card_requests': {
      const mine = col.approvals().filter((a) => a.requester_id === c.employee.id && a.status === 'pending').map((a) => ({ id: a.id, title: a.title, kind: a.entity_type.replace(/_/g, ' '), status: 'pending', created_at: a.created_at, link: a.link ?? '/me/requests' }));
      const sigs = pendingSignaturesFor(c.employee.id).map((r) => ({ id: r.id, title: r.title, kind: r.kind === 'ack' ? 'acknowledgement' : 'signature', status: 'awaiting you', created_at: r.created_at, link: '/me/sign' }));
      const creds = cc.credentials().filter((x) => x.employee_id === c.employee.id && (x.verification_status === 'pending' || x.pending_renewal)).map((x) => ({ id: x.id, title: `${credType(x.cred_type)?.label} — verification`, kind: 'credential', status: 'pending', created_at: x.pending_renewal?.submitted_at ?? x.submitted_at, link: '/me/credentials' }));
      return { items: [...sigs, ...mine, ...creds] };
    }
  }
  throw new MockError(404, 'not_found', `Unknown widget ${wid}`);
}

/* ------------------------------------------------------------------ */
/* Report catalogue                                                    */
/* ------------------------------------------------------------------ */

interface Def {
  id: string;
  name: string;
  description: string;
  category: ReportCategory;
  kind: 'standard' | 'compliance';
  permission: string | string[];
  locked?: boolean;
  sign_off_required?: boolean;
  params: ReportParam[];
  columns: (ReportColumn & { sensitive?: string; total?: boolean })[];
  gen: (c: Ctx, p: Record<string, string>) => Row[];
}

const P = {
  range: { key: 'range', label: 'Date range', type: 'date_range' } as ReportParam,
  month: { key: 'month', label: 'Month', type: 'month' } as ReportParam,
  facility: { key: 'facility', label: 'Facility', type: 'facility' } as ReportParam,
  department: { key: 'department', label: 'Department', type: 'department' } as ReportParam,
  etype: { key: 'employment_type', label: 'Employment type', type: 'employment_type' } as ReportParam,
  status: (options: { value: string; label: string }[]) => ({ key: 'status', label: 'Status', type: 'status', options }) as ReportParam,
};
const col_ = (key: string, label: string, type: ReportColumn['type'] = 'text', extra: { sensitive?: string; total?: boolean } = {}) => ({ key, label, type, ...extra });

const rangeOf = (p: Record<string, string>, defDays = 7) => {
  const to = p.to || isoDate(-1);
  const from = p.from || isoDate(-defDays);
  if (from > to) badRequest('Start date must be on or before end date.', { from: 'Must be before end date' });
  return { from, to };
};
const monthOf = (p: Record<string, string>) => p.month || monthsBack(2)[0]!.key;
const base = (e: Emp) => ({ employee: e.full_name, code: e.employee_code, department: deptName(e.department_id) });

const REPORTS: Def[] = [
  /* Attendance */
  {
    id: 'att_daily_register', name: 'Daily attendance register', category: 'attendance', kind: 'standard', permission: 'attendance.view',
    description: 'Day-wise punches, hours and status per employee. Ranges over ~1,000 rows run as a background job.',
    params: [P.range, P.facility, P.department, P.etype, P.status([{ value: 'present', label: 'Present' }, { value: 'absent', label: 'Absent' }, { value: 'on_leave', label: 'On leave' }, { value: 'weekly_off', label: 'Weekly off' }])],
    columns: [col_('date', 'Date', 'date'), col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('shift', 'Shift'), col_('in_time', 'In'), col_('out_time', 'Out'), col_('hours', 'Hours', 'number', { total: true }), col_('status', 'Status', 'status')],
    gen: (c, p) => {
      const { from, to } = rangeOf(p);
      const rows: Row[] = [];
      for (const d of dates(from, to)) for (const e of scoped(c, p)) {
        const st = dayStatus(e, d);
        if (p.status && st !== p.status) continue;
        const sh = shiftFor(e, d);
        const late = hash(e.id + d + 'l') % 15;
        rows.push({ date: d, ...base(e), shift: sh.name, in_time: st === 'present' ? `${sh.start.slice(0, 3)}${String(late).padStart(2, '0')}` : '—', out_time: st === 'present' ? sh.end : '—', hours: st === 'present' ? Math.round((8 - late / 60 + (hash(e.id + d) % 3) * 0.25) * 100) / 100 : 0, status: st });
      }
      return rows;
    },
  },
  {
    id: 'att_late_early', name: 'Lateness & early-out', category: 'attendance', kind: 'standard', permission: 'attendance.view',
    description: 'Late arrivals and early departures by employee for the period.',
    params: [P.range, P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('late_count', 'Late days', 'number', { total: true }), col_('late_minutes', 'Late minutes', 'number', { total: true }), col_('early_outs', 'Early outs', 'number', { total: true })],
    gen: (c, p) => {
      const { from, to } = rangeOf(p, 30);
      const n = dates(from, to).length;
      return scoped(c, p).map((e) => {
        const lc = Math.round((hash(e.id + from) % 6) * (n / 30));
        return { ...base(e), late_count: lc, late_minutes: lc * (6 + (hash(e.id) % 18)), early_outs: Math.round((hash(e.id + to) % 3) * (n / 30)) };
      });
    },
  },
  {
    id: 'att_absenteeism', name: 'Absenteeism by department', category: 'attendance', kind: 'standard', permission: 'attendance.view',
    description: 'Unplanned absence rate. Departments with no scheduled days show “—”.',
    params: [P.range, P.facility],
    columns: [col_('department', 'Department'), col_('headcount', 'Headcount', 'number', { total: true }), col_('scheduled', 'Scheduled days', 'number', { total: true }), col_('absent', 'Absent days', 'number', { total: true }), col_('rate', 'Absenteeism', 'percent')],
    gen: (c, p) => {
      const { from, to } = rangeOf(p, 30);
      const ds = dates(from, to, 120);
      const visible = col.departments().filter((d) => (!p.facility || d.facility_id === p.facility) && (c.scope !== 'department' || d.id === c.employee.department_id));
      return visible.map((d) => {
        const emps = scoped(c, { ...p, department: d.id });
        let s = 0;
        let a = 0;
        emps.forEach((e) => ds.forEach((x) => {
          const st = dayStatus(e, x);
          if (st !== 'weekly_off' && st !== 'on_leave') s++;
          if (st === 'absent') a++;
        }));
        return { department: d.name, headcount: emps.length, scheduled: s, absent: a, rate: pctOf(a, s) };
      });
    },
  },
  {
    id: 'att_overtime', name: 'Overtime hours & cost', category: 'attendance', kind: 'standard', permission: 'attendance.view',
    description: 'Overtime hours by employee. Cost is visible only to roles with payroll access.',
    params: [P.month, P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('ot_hours', 'OT hours', 'number', { total: true }), col_('ot_cost', 'OT cost', 'money', { sensitive: 'payroll.view', total: true })],
    gen: (c, p) => scoped(c, p).map((e) => ({ ...base(e), ot_hours: otHours(e, monthOf(p)), ot_cost: money(otHours(e, monthOf(p)) * otRate(e)) })),
  },
  {
    id: 'att_muster', name: 'Muster roll', category: 'attendance', kind: 'standard', permission: 'attendance.view',
    description: 'Monthly muster roll: present, absent, leave and weekly-off days.',
    params: [P.month, P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('present', 'P', 'number', { total: true }), col_('absent', 'A', 'number', { total: true }), col_('leave', 'L', 'number', { total: true }), col_('weekly_off', 'WO', 'number', { total: true })],
    gen: (c, p) => {
      const m = monthOf(p);
      const ds = dates(`${m}-01`, new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).toISOString().slice(0, 10));
      return scoped(c, p).map((e) => {
        const st = ds.map((d) => dayStatus(e, d));
        return { ...base(e), present: st.filter((s) => s === 'present').length, absent: st.filter((s) => s === 'absent').length, leave: st.filter((s) => s === 'on_leave').length, weekly_off: st.filter((s) => s === 'weekly_off').length };
      });
    },
  },
  /* Roster */
  {
    id: 'ros_schedule', name: 'Shift schedule', category: 'roster', kind: 'standard', permission: 'roster.view',
    description: 'Published roster by date, department and shift.',
    params: [P.range, P.facility, P.department],
    columns: [col_('date', 'Date', 'date'), col_('department', 'Department'), col_('shift', 'Shift'), col_('timing', 'Timing'), col_('employee', 'Employee'), col_('code', 'Code')],
    gen: (c, p) => {
      const { from, to } = rangeOf({ from: p.from || isoDate(0), to: p.to || isoDate(6) });
      const rows: Row[] = [];
      for (const d of dates(from, to)) for (const e of scoped(c, p)) {
        if (dayStatus(e, d) === 'weekly_off') continue;
        const sh = shiftFor(e, d);
        rows.push({ date: d, ...base(e), shift: sh.name, timing: `${sh.start}–${sh.end}` });
      }
      return rows;
    },
  },
  {
    id: 'ros_coverage_gaps', name: 'Coverage gaps', category: 'roster', kind: 'standard', permission: 'roster.view',
    description: 'Required vs rostered staff per clinical department and shift.',
    params: [P.range, P.facility, P.department],
    columns: [col_('date', 'Date', 'date'), col_('department', 'Department'), col_('shift', 'Shift'), col_('required', 'Required', 'number', { total: true }), col_('rostered', 'Rostered', 'number', { total: true }), col_('gap', 'Gap', 'number', { total: true }), col_('status', 'Status', 'status')],
    gen: (c, p) => {
      const { from, to } = rangeOf({ from: p.from || isoDate(0), to: p.to || isoDate(6) });
      const depts = col.departments().filter((d) => d.clinical && (!p.facility || d.facility_id === p.facility) && (!p.department || d.id === p.department) && (c.scope !== 'department' || d.id === c.employee.department_id));
      const rows: Row[] = [];
      for (const d of dates(from, to)) for (const dep of depts) for (const s of SHIFTS.slice(0, 3)) {
        const n = scoped(c, { department: dep.id }).length;
        if (!n) continue;
        const required = Math.max(1, Math.ceil(n / 3));
        const rostered = Math.max(0, required - (hash(d + dep.id + s.name) % 4 === 0 ? 1 : 0));
        rows.push({ date: d, department: dep.name, shift: s.name, required, rostered, gap: required - rostered, status: rostered < required ? 'below_min' : 'ok' });
      }
      return rows;
    },
  },
  {
    id: 'ros_night_distribution', name: 'Night-shift distribution', category: 'roster', kind: 'standard', permission: 'roster.view',
    description: 'Night shifts per clinical employee and maximum consecutive nights (fatigue rule: 4).',
    params: [P.month, P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('nights', 'Night shifts', 'number', { total: true }), col_('max_consecutive', 'Max consecutive', 'number'), col_('status', 'Fatigue rule', 'status')],
    gen: (c, p) => scoped(c, p).filter((e) => e.staff_category === 'clinical').map((e) => {
      const mc = 1 + (hash(e.id + monthOf(p)) % 5);
      return { ...base(e), nights: 2 + (hash(e.id + monthOf(p) + 'n') % 8), max_consecutive: mc, status: mc > 4 ? 'flagged' : 'ok' };
    }),
  },
  /* Leave */
  {
    id: 'lv_balance', name: 'Leave balances', category: 'leave', kind: 'standard', permission: 'leave.view',
    description: 'Current balance per leave type.',
    params: [P.facility, P.department, P.etype],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('casual', 'Casual', 'number', { total: true }), col_('sick', 'Sick', 'number', { total: true }), col_('earned', 'Earned', 'number', { total: true })],
    gen: (c, p) => scoped(c, p).map((e) => ({ ...base(e), casual: 4 + (hash(e.id) % 6), sick: 6 + (hash(e.id) % 5), earned: 8 + (hash(e.id) % 14) + 0.5 })),
  },
  {
    id: 'lv_availed', name: 'Leave availed', category: 'leave', kind: 'standard', permission: 'leave.view',
    description: 'Approved leave taken in the period.',
    params: [P.range, P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('department', 'Department'), col_('type', 'Leave type'), col_('from', 'From', 'date'), col_('to', 'To', 'date'), col_('days', 'Days', 'number', { total: true }), col_('status', 'Status', 'status')],
    gen: (c, p) => {
      const { from, to } = rangeOf(p, 90);
      const rows: Row[] = [];
      scoped(c, p).forEach((e) => {
        const ds = dates(from, to).filter((d) => dayStatus(e, d) === 'on_leave');
        ds.slice(0, 3).forEach((d, i) => rows.push({ employee: e.full_name, department: deptName(e.department_id), type: ['Casual', 'Sick', 'Earned'][(hash(e.id) + i) % 3]!, from: d, to: d, days: 1, status: 'approved' }));
      });
      return rows;
    },
  },
  {
    id: 'lv_liability', name: 'Leave liability', category: 'leave', kind: 'standard', permission: ['leave.view', 'payroll.view'],
    description: 'Earned-leave liability by department (encashable days × daily gross).',
    params: [P.facility],
    columns: [col_('department', 'Department'), col_('employees', 'Employees', 'number', { total: true }), col_('earned_days', 'Earned days', 'number', { total: true }), col_('liability', 'Liability', 'money', { sensitive: 'payroll.view', total: true })],
    gen: (c, p) => {
      const by: Record<string, Emp[]> = {};
      scoped(c, p).forEach((e) => (by[e.department_id] ??= []).push(e));
      return Object.entries(by).map(([d, list]) => {
        const days = list.reduce((a, e) => a + 8 + (hash(e.id) % 14) + 0.5, 0);
        return { department: deptName(d), employees: list.length, earned_days: days, liability: money(list.reduce((a, e) => a + (8 + (hash(e.id) % 14) + 0.5) * (gross(e) / 26), 0)) };
      });
    },
  },
  {
    id: 'lv_encashment', name: 'Leave encashment', category: 'leave', kind: 'standard', permission: ['leave.view', 'payroll.view'],
    description: 'Encashment processed in payroll.',
    params: [P.month, P.department],
    columns: [col_('employee', 'Employee'), col_('department', 'Department'), col_('days', 'Days encashed', 'number', { total: true }), col_('amount', 'Amount', 'money', { sensitive: 'payroll.view', total: true })],
    gen: (c, p) => scoped(c, p).filter((e) => hash(e.id + monthOf(p)) % 5 === 0).map((e) => ({ employee: e.full_name, department: deptName(e.department_id), days: 5, amount: money((gross(e) / 26) * 5) })),
  },
  /* Payroll */
  {
    id: 'pay_salary_register', name: 'Salary register', category: 'payroll', kind: 'standard', permission: 'payroll.view',
    description: 'Gross, deductions and net pay per employee for the pay period.',
    params: [P.month, P.facility, P.department, P.etype],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('gross', 'Gross', 'money', { total: true }), col_('deductions', 'Deductions', 'money', { total: true }), col_('net', 'Net pay', 'money', { total: true }), col_('bank_account', 'Bank account', 'masked')],
    gen: (c, p) => scoped(c, p).map((e) => {
      const g = gross(e) * (1 + (hash(e.id + monthOf(p)) % 30) / 1000);
      return { ...base(e), gross: money(g), deductions: money(g * 0.17), net: money(g * 0.83), bank_account: `XXXXXX${String(1000 + (hash(e.id) % 9000))}` };
    }),
  },
  {
    id: 'pay_cost_by_dept', name: 'Payroll cost by department', category: 'payroll', kind: 'standard', permission: 'payroll.view',
    description: 'Salary, overtime and employer contributions by department.',
    params: [P.month, P.facility],
    columns: [col_('department', 'Department'), col_('headcount', 'Headcount', 'number', { total: true }), col_('salary', 'Salary', 'money', { total: true }), col_('overtime', 'Overtime', 'money', { total: true }), col_('employer', 'Employer contrib.', 'money', { total: true }), col_('total', 'Total cost', 'money', { total: true })],
    gen: (c, p) => {
      const by: Record<string, Emp[]> = {};
      scoped(c, p).forEach((e) => (by[e.department_id] ??= []).push(e));
      return Object.entries(by).map(([d, list]) => {
        const t = payrollTotals(list, monthOf(p));
        const er = t.pf / 2 + t.esi * 0.8;
        return { department: deptName(d), headcount: list.length, salary: money(t.base), overtime: money(t.ot), employer: money(er), total: money(t.base + t.ot + er) };
      });
    },
  },
  {
    id: 'pay_variance', name: 'Payroll variance vs last cycle', category: 'payroll', kind: 'standard', permission: 'payroll.view',
    description: 'Department-level variance between the selected and previous pay period.',
    params: [P.month, P.facility],
    columns: [col_('department', 'Department'), col_('previous', 'Previous', 'money', { total: true }), col_('current', 'Current', 'money', { total: true }), col_('variance', 'Variance', 'money', { total: true }), col_('variance_pct', 'Variance %', 'percent')],
    gen: (c, p) => {
      const m = monthOf(p);
      const prevM = (() => {
        const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 2, 1));
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      })();
      const by: Record<string, Emp[]> = {};
      scoped(c, p).forEach((e) => (by[e.department_id] ??= []).push(e));
      return Object.entries(by).map(([d, list]) => {
        const cur = payrollTotals(list, m).gross;
        const prev = payrollTotals(list, prevM).gross;
        return { department: deptName(d), previous: money(prev), current: money(cur), variance: money(cur - prev), variance_pct: pctOf(cur - prev, prev, 2) };
      });
    },
  },
  {
    id: 'pay_bank_transfer', name: 'Bank transfer statement', category: 'payroll', kind: 'standard', permission: ['payroll.disburse', 'payroll.bank.view'],
    description: 'Net pay disbursement list. Account numbers are always masked.',
    params: [P.month, P.facility],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('bank', 'Bank'), col_('account', 'Account', 'masked'), col_('ifsc', 'IFSC'), col_('amount', 'Amount', 'money', { total: true })],
    gen: (c, p) => scoped(c, p).map((e) => ({ employee: e.full_name, code: e.employee_code, bank: ['HDFC Bank', 'SBI', 'ICICI Bank', 'Canara Bank'][hash(e.id) % 4]!, account: `XXXXXX${String(1000 + (hash(e.id) % 9000))}`, ifsc: ['HDFC0001234', 'SBIN0004567', 'ICIC0007890', 'CNRB0002345'][hash(e.id) % 4]!, amount: money(gross(e) * 0.83) })),
  },
  /* Statutory (locked templates) */
  {
    id: 'stat_pf', name: 'PF register (ECR)', category: 'statutory', kind: 'compliance', permission: 'payroll.view', locked: true, sign_off_required: true,
    description: 'Provident Fund contributions — locked template, reconciles to the closed payroll run.',
    params: [P.month, P.facility],
    columns: [col_('employee', 'Employee'), col_('uan', 'UAN', 'masked'), col_('pf_wages', 'PF wages', 'money', { total: true }), col_('ee', 'Employee 12%', 'money', { total: true }), col_('eps', 'EPS 8.33%', 'money', { total: true }), col_('er', 'Employer EPF 3.67%', 'money', { total: true })],
    gen: (c, p) => scoped(c, p).filter((e) => e.employment_type !== 'outsourced' && e.employment_type !== 'visiting_consultant').map((e) => {
      const w = Math.min(gross(e) * 0.4, 15000);
      return { employee: e.full_name, uan: `XXXXXXXX${String(1000 + (hash(e.id + 'uan') % 9000))}`, pf_wages: money(w), ee: money(w * 0.12), eps: money(w * 0.0833), er: money(w * 0.0367) };
    }),
  },
  {
    id: 'stat_esi', name: 'ESI register', category: 'statutory', kind: 'compliance', permission: 'payroll.view', locked: true, sign_off_required: true,
    description: 'ESI contributions for employees with gross ≤ ₹21,000.',
    params: [P.month, P.facility],
    columns: [col_('employee', 'Employee'), col_('ip_no', 'IP number', 'masked'), col_('gross', 'Gross', 'money', { total: true }), col_('ee', 'Employee 0.75%', 'money', { total: true }), col_('er', 'Employer 3.25%', 'money', { total: true })],
    gen: (c, p) => scoped(c, p).filter((e) => gross(e) <= 21000 || e.grade_code === 'S1').map((e) => ({ employee: e.full_name, ip_no: `XXXXXX${String(1000 + (hash(e.id + 'ip') % 9000))}`, gross: money(gross(e)), ee: money(gross(e) * 0.0075), er: money(gross(e) * 0.0325) })),
  },
  {
    id: 'stat_pt', name: 'Professional Tax register', category: 'statutory', kind: 'compliance', permission: 'payroll.view', locked: true,
    description: 'PT deductions (Karnataka slab).',
    params: [P.month, P.facility],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('gross', 'Gross', 'money', { total: true }), col_('pt', 'PT', 'money', { total: true })],
    gen: (c, p) => scoped(c, p).map((e) => ({ employee: e.full_name, code: e.employee_code, gross: money(gross(e)), pt: money(gross(e) >= 25000 ? 200 : 0) })),
  },
  {
    id: 'stat_tds', name: 'TDS register', category: 'statutory', kind: 'compliance', permission: 'payroll.view', locked: true, sign_off_required: true,
    description: 'Tax deducted at source (Form 24Q basis).',
    params: [P.month, P.facility],
    columns: [col_('employee', 'Employee'), col_('pan', 'PAN', 'masked'), col_('taxable', 'Taxable income', 'money', { total: true }), col_('tds', 'TDS', 'money', { total: true })],
    gen: (c, p) => scoped(c, p).filter((e) => gross(e) > 60000).map((e) => ({ employee: e.full_name, pan: `XXXXX${String(1000 + (hash(e.id + 'pan') % 9000))}X`, taxable: money(gross(e)), tds: money(gross(e) * 0.09) })),
  },
  /* Compliance */
  {
    id: 'comp_credential_expiry', name: 'Licence & credential expiry', category: 'compliance', kind: 'compliance', permission: ['compliance.view', 'documents.view'],
    description: 'Valid / expiring / expired / restricted credentials from Document & Compliance — live, never cached.',
    params: [P.facility, P.department, P.status([{ value: 'active', label: 'Valid' }, { value: 'expiring', label: 'Expiring' }, { value: 'expired', label: 'Expired (in grace)' }, { value: 'restricted', label: 'Restricted' }, { value: 'captured', label: 'Pending verification' }])],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('credential', 'Credential'), col_('number', 'Number'), col_('expiry', 'Valid through', 'date'), col_('days', 'Days left', 'number'), col_('status', 'Status', 'status')],
    gen: (c, p) => {
      const ids = new Set(scoped(c, p).map((e) => e.id));
      return cc.credentials().filter((x) => ids.has(x.employee_id)).map((x) => {
        const e = col.employees().find((y) => y.id === x.employee_id)!;
        return { ...base(e), credential: credType(x.cred_type)?.label ?? x.cred_type, number: x.number, expiry: x.expiry_date, days: daysTo(x.expiry_date), status: credStatus(x) };
      }).filter((r) => !p.status || r.status === p.status).sort((a, b) => String(a.expiry).localeCompare(String(b.expiry)));
    },
  },
  {
    id: 'comp_mandatory_docs', name: 'Mandatory-document compliance', category: 'compliance', kind: 'compliance', permission: ['compliance.view', 'documents.view'],
    description: 'Who holds / is missing each required document.',
    params: [P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('department', 'Department'), col_('requirement', 'Requirement'), col_('state', 'State', 'status'), col_('detail', 'Detail')],
    gen: (c, p) => scoped(c, p).flatMap((e) => evaluateEmployee(e).filter((i) => i.kind === 'document').map((i) => ({ employee: e.full_name, department: deptName(e.department_id), requirement: i.name, state: i.state, detail: i.detail }))),
  },
  {
    id: 'comp_training', name: 'Mandatory-training compliance', category: 'compliance', kind: 'compliance', permission: ['compliance.view', 'documents.view'],
    description: 'BLS/ACLS/NRP, infection control, fire safety — completion and expiry; flags fitness-to-work gaps.',
    params: [P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('department', 'Department'), col_('training', 'Training'), col_('expiry', 'Valid through', 'date'), col_('status', 'Status', 'status')],
    gen: (c, p) => {
      const ids = new Set(scoped(c, p).map((e) => e.id));
      const T = ['bls', 'acls', 'nrp', 'infection_control', 'fire_safety', 'lab_safety'];
      return cc.credentials().filter((x) => ids.has(x.employee_id) && T.includes(x.cred_type)).map((x) => {
        const e = col.employees().find((y) => y.id === x.employee_id)!;
        return { employee: e.full_name, department: deptName(e.department_id), training: credType(x.cred_type)?.label ?? x.cred_type, expiry: x.expiry_date, status: credStatus(x) };
      });
    },
  },
  {
    id: 'comp_background', name: 'Background-check status', category: 'compliance', kind: 'compliance', permission: ['compliance.view', 'documents.view'],
    description: 'Pre-employment background verification status.',
    params: [P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('department', 'Department'), col_('check', 'Check'), col_('status', 'Status', 'status'), col_('completed_on', 'Completed', 'date')],
    gen: (c, p) => scoped(c, p).map((e) => {
      const st = e.status === 'probation' && hash(e.id) % 2 ? 'in_progress' : 'completed';
      return { employee: e.full_name, department: deptName(e.department_id), check: 'Identity, education, employment & police verification', status: st, completed_on: st === 'completed' ? e.date_of_joining : null };
    }),
  },
  /* Workforce */
  {
    id: 'wf_headcount', name: 'Headcount', category: 'workforce', kind: 'standard', permission: 'employee.view',
    description: 'Active headcount by department with clinical split.',
    params: [P.facility, P.etype],
    columns: [col_('facility', 'Facility'), col_('department', 'Department'), col_('headcount', 'Headcount', 'number', { total: true }), col_('clinical', 'Clinical', 'number', { total: true }), col_('non_clinical', 'Non-clinical', 'number', { total: true })],
    gen: (c, p) => {
      const by: Record<string, Emp[]> = {};
      scoped(c, p).forEach((e) => (by[e.department_id] ??= []).push(e));
      return Object.entries(by).map(([d, list]) => ({ facility: facName(list[0]!.facility_id), department: deptName(d), headcount: list.length, clinical: list.filter((e) => e.staff_category === 'clinical').length, non_clinical: list.filter((e) => e.staff_category !== 'clinical').length }));
    },
  },
  {
    id: 'wf_demographics', name: 'Demographics', category: 'workforce', kind: 'standard', permission: 'employee.view',
    description: 'Gender mix and average age by department.',
    params: [P.facility],
    columns: [col_('department', 'Department'), col_('female', 'Female', 'number', { total: true }), col_('male', 'Male', 'number', { total: true }), col_('female_pct', 'Female %', 'percent'), col_('avg_age', 'Avg age', 'number')],
    gen: (c, p) => {
      const by: Record<string, Emp[]> = {};
      scoped(c, p).forEach((e) => (by[e.department_id] ??= []).push(e));
      return Object.entries(by).map(([d, list]) => {
        const f = list.filter((e) => e.gender === 'female').length;
        return { department: deptName(d), female: f, male: list.length - f, female_pct: pctOf(f, list.length), avg_age: Math.round((list.reduce((a, e) => a + (2026 - Number(e.dob.slice(0, 4))), 0) / list.length) * 10) / 10 };
      });
    },
  },
  {
    id: 'wf_attrition', name: 'Attrition', category: 'workforce', kind: 'standard', permission: 'employee.view',
    description: 'Monthly attrition rate (leavers ÷ average headcount).',
    params: [P.facility, P.department],
    columns: [col_('month', 'Month'), col_('headcount', 'Headcount', 'number'), col_('leavers', 'Leavers', 'number', { total: true }), col_('rate', 'Attrition', 'percent')],
    gen: (c, p) => monthsBack(12).map((m) => {
      const hc = scoped(c, p).filter((e) => e.date_of_joining <= m.end).length;
      const l = leaversIn(m.key, p, hc);
      return { month: m.label, headcount: hc, leavers: l, rate: pctOf(l, hc) };
    }),
  },
  {
    id: 'wf_joiners_leavers', name: 'Joiners & leavers', category: 'workforce', kind: 'standard', permission: 'employee.view',
    description: 'Employees who joined or are leaving in the period.',
    params: [P.range, P.facility, P.department],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('department', 'Department'), col_('movement', 'Movement', 'status'), col_('date', 'Date', 'date'), col_('employment_type', 'Type')],
    gen: (c, p) => {
      const { from, to } = rangeOf(p, 365);
      return scoped(c, p)
        .filter((e) => (e.date_of_joining >= from && e.date_of_joining <= to) || e.status === 'notice')
        .map((e) => ({ ...base(e), movement: e.status === 'notice' ? 'on_notice' : 'joined', date: e.status === 'notice' ? isoDate(40) : e.date_of_joining, employment_type: e.employment_type.replace(/_/g, ' ') }));
    },
  },
  {
    id: 'wf_directory', name: 'Employee directory', category: 'workforce', kind: 'standard', permission: 'employee.view',
    description: 'Employee master extract. Personal phone is masked for non-HR roles.',
    params: [P.facility, P.department, P.etype, P.status([{ value: 'active', label: 'Active' }, { value: 'probation', label: 'Probation' }, { value: 'notice', label: 'Notice' }, { value: 'suspended', label: 'Suspended' }])],
    columns: [col_('employee', 'Employee'), col_('code', 'Code'), col_('designation', 'Designation'), col_('department', 'Department'), col_('email', 'Work email'), col_('phone', 'Phone', 'text', { sensitive: 'employee.edit' }), col_('status', 'Status', 'status')],
    gen: (c, p) => scoped(c, p).filter((e) => !p.status || e.status === p.status).map((e) => ({ ...base(e), designation: desigName(e.designation_id), email: e.work_email, phone: e.phone, status: e.status })),
  },
];

/* ------------------------------------------------------------------ */
/* Ad-hoc datasets                                                     */
/* ------------------------------------------------------------------ */

const DATASETS: (Dataset & { permission: string | string[] })[] = [
  {
    id: 'ds_workforce', name: 'Workforce', subject_area: 'Core HR', permission: 'employee.view', pii_fields: [],
    dimensions: [{ key: 'department', label: 'Department' }, { key: 'facility', label: 'Facility' }, { key: 'designation', label: 'Designation' }, { key: 'cadre', label: 'Cadre' }, { key: 'employment_type', label: 'Employment type' }, { key: 'gender', label: 'Gender' }, { key: 'grade', label: 'Grade' }],
    measures: [{ key: 'headcount', label: 'Headcount', unit: 'number' }, { key: 'tenure_years', label: 'Tenure (years)', unit: 'number' }],
  },
  {
    id: 'ds_attendance', name: 'Attendance', subject_area: 'Attendance', permission: 'attendance.view', pii_fields: [],
    dimensions: [{ key: 'department', label: 'Department' }, { key: 'facility', label: 'Facility' }, { key: 'cadre', label: 'Role / cadre' }, { key: 'employment_type', label: 'Employment type' }, { key: 'month', label: 'Month' }],
    measures: [{ key: 'present_days', label: 'Present days', unit: 'days' }, { key: 'absent_days', label: 'Absent days', unit: 'days' }, { key: 'late_count', label: 'Late arrivals', unit: 'number' }, { key: 'overtime_hours', label: 'Overtime hours', unit: 'hours' }],
  },
  {
    id: 'ds_leave', name: 'Leave', subject_area: 'Leave', permission: 'leave.view', pii_fields: [],
    dimensions: [{ key: 'department', label: 'Department' }, { key: 'cadre', label: 'Cadre' }, { key: 'leave_type', label: 'Leave type' }, { key: 'month', label: 'Month' }],
    measures: [{ key: 'days_taken', label: 'Days taken', unit: 'days' }, { key: 'applications', label: 'Applications', unit: 'number' }],
  },
  {
    id: 'ds_payroll', name: 'Payroll cost', subject_area: 'Payroll', permission: 'payroll.view', pii_fields: ['gross_cost'],
    dimensions: [{ key: 'department', label: 'Department' }, { key: 'grade', label: 'Grade' }, { key: 'cadre', label: 'Cadre' }, { key: 'month', label: 'Month' }],
    measures: [{ key: 'gross_cost', label: 'Gross cost', unit: 'money' }, { key: 'overtime_cost', label: 'Overtime cost', unit: 'money' }],
  },
];

function datasetFacts(c: Ctx, ds: string, f: AdhocQuery['filters']): Row[] {
  const emps = scoped(c, f);
  const months = monthsBack(6).filter((m) => (!f.from || m.end >= f.from) && (!f.to || m.start <= f.to));
  const dimsOf = (e: Emp): Row => ({ department: deptName(e.department_id), facility: facName(e.facility_id), designation: desigName(e.designation_id), cadre: e.cadre, employment_type: e.employment_type.replace(/_/g, ' '), gender: e.gender, grade: e.grade_code });
  if (ds === 'ds_workforce') return emps.map((e) => ({ ...dimsOf(e), headcount: 1, tenure_years: Math.round(((Date.now() - Date.parse(e.date_of_joining)) / (365.25 * DAY)) * 10) / 10 }));
  const out: Row[] = [];
  for (const e of emps) for (const m of months) {
    if (ds === 'ds_attendance') {
      const ds_ = dates(m.start, m.end > isoDate(0) ? isoDate(0) : m.end, 31).map((d) => dayStatus(e, d));
      out.push({ ...dimsOf(e), month: m.label, present_days: ds_.filter((s) => s === 'present').length, absent_days: ds_.filter((s) => s === 'absent').length, late_count: hash(e.id + m.key) % 5, overtime_hours: otHours(e, m.key) });
    } else if (ds === 'ds_leave') {
      ['Casual', 'Sick', 'Earned'].forEach((t, i) => {
        const days = (hash(e.id + m.key + t) % 7) > 4 ? 1 + i : 0;
        if (days) out.push({ ...dimsOf(e), month: m.label, leave_type: t, days_taken: days, applications: 1 });
      });
    } else if (ds === 'ds_payroll') {
      out.push({ ...dimsOf(e), month: m.label, gross_cost: gross(e), overtime_cost: otHours(e, m.key) * otRate(e) });
    }
  }
  return out;
}

function runAdhoc(c: Ctx, q: AdhocQuery, cap = 500) {
  const ds = DATASETS.find((d) => d.id === q.dataset);
  if (!ds) throw new MockError(422, 'INVALID_QUERY', 'Choose a dataset.');
  c.require(ds.permission);
  if (!q.measures?.length) throw new MockError(422, 'INVALID_QUERY', 'Pick at least one measure.', { measures: 'Pick at least one measure' });
  const badDim = q.dimensions.find((d) => !ds.dimensions.some((x) => x.key === d));
  const badMeasure = q.measures.find((m) => !ds.measures.some((x) => x.key === m));
  if (badDim || badMeasure) throw new MockError(409, 'INVALID_QUERY', `Field "${badDim ?? badMeasure}" is not part of the governed ${ds.name} dataset.`);
  const facts = datasetFacts(c, ds.id, q.filters ?? {});
  const groups = new Map<string, { dims: Row; vals: Record<string, number[]> }>();
  for (const r of facts) {
    const key = q.dimensions.map((d) => String(r[d])).join('|') || '__all__';
    const g = groups.get(key) ?? { dims: Object.fromEntries(q.dimensions.map((d) => [d, r[d] ?? null])), vals: {} };
    q.measures.forEach((m) => (g.vals[m] ??= []).push(Number(r[m] ?? 0)));
    groups.set(key, g);
  }
  const agg = (vals: number[], a: Aggregation) => {
    if (!vals.length) return null;
    switch (a) {
      case 'sum': return Math.round(vals.reduce((x, y) => x + y, 0) * 100) / 100;
      case 'average': return Math.round((vals.reduce((x, y) => x + y, 0) / vals.length) * 100) / 100;
      case 'count': return vals.length;
      case 'min': return Math.min(...vals);
      case 'max': return Math.max(...vals);
    }
  };
  let rows: Row[] = [...groups.values()].map((g) => ({ ...g.dims, ...Object.fromEntries(q.measures.map((m) => [m, agg(g.vals[m]!, q.aggregation)])) }));
  const sortKey = q.sort?.replace(/^-/, '') || q.measures[0]!;
  const desc = !q.sort || q.sort.startsWith('-');
  rows.sort((a, b) => {
    const x = a[sortKey];
    const y = b[sortKey];
    const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''));
    return desc ? -cmp : cmp;
  });
  if (q.top_n) rows = rows.slice(0, q.top_n);
  const totalGroups = rows.length;
  const columns: ReportColumn[] = [
    ...q.dimensions.map((d) => ({ key: d, label: ds.dimensions.find((x) => x.key === d)!.label, type: 'text' as const })),
    ...q.measures.map((m) => {
      const md = ds.measures.find((x) => x.key === m)!;
      return { key: m, label: `${md.label} (${q.aggregation})`, type: md.unit === 'money' && q.aggregation !== 'count' ? ('money' as const) : ('number' as const) };
    }),
  ];
  rows = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, columns.find((cc_) => cc_.key === k)?.type === 'money' && typeof v === 'number' ? money(v) : v])));
  return { columns, rows: rows.slice(0, cap), total_groups: totalGroups, capped: totalGroups > cap };
}

/* ------------------------------------------------------------------ */
/* Stored collections                                                  */
/* ------------------------------------------------------------------ */

interface AdhocRec {
  id: string;
  name: string;
  description: string;
  query: AdhocQuery;
  owner_id: string;
  owner_user: string;
  shared_roles: string[];
  shared_users: string[];
  created_at: string;
}
interface JobRec {
  id: string;
  report_id: string;
  params: Record<string, string>;
  user_id: string;
  created_at: string;
}
interface OutputRec {
  id: string;
  report_id: string;
  report_name: string;
  format: 'csv' | 'xlsx' | 'pdf';
  params: Record<string, string>;
  user_id: string;
  requested_by: string;
  created_at: string;
  row_count: number | null;
  source: 'manual' | 'schedule';
}
interface ScheduleRec extends Omit<Schedule, 'report_name' | 'next_run' | 'owner_name' | 'last_run' | 'distribution_list_name'> {
  owner_id: string;
  owner_user: string;
}

const seedLists = (): DistributionList[] => [
  { id: 'dl_leadership', name: 'Leadership team', members: ['ceo@cityhospital.example', 'vikram.menon@cityhospital.example', 'cfo@cityhospital.example', 'ananya.rao@cityhospital.example'], facility_scope: 'All facilities' },
  { id: 'dl_facility_leads', name: 'Facility leads', members: ['admin.cgh@cityhospital.example', 'admin.nwc@cityhospital.example', 'admin.wfc@cityhospital.example'], facility_scope: 'Per facility (burst)' },
  { id: 'dl_payroll', name: 'Payroll & finance', members: ['rahul.kapoor@cityhospital.example', 'accounts@cityhospital.example'], facility_scope: 'All facilities' },
];

const seedSchedules = (): ScheduleRec[] => [
  { id: 'sch_board', report_id: 'pay_cost_by_dept', name: 'Monthly Board Pack', cadence: 'period_end', time: '07:00', formats: ['pdf'], recipients: [], distribution_list_id: 'dl_leadership', burst_by: null, active: true, owner_id: 'emp_001', owner_user: 'usr_hr' },
  { id: 'sch_cred', report_id: 'comp_credential_expiry', name: 'Weekly credential expiry — facility leads', cadence: 'weekly', weekday: 1, time: '08:00', formats: ['xlsx'], recipients: [], distribution_list_id: 'dl_facility_leads', burst_by: 'facility', active: true, owner_id: 'emp_001', owner_user: 'usr_hr' },
  { id: 'sch_icu_att', report_id: 'att_daily_register', name: 'Daily attendance register — ICU', cadence: 'daily', time: '09:00', formats: ['csv'], recipients: ['meera.iyer@cityhospital.example', 'icu.office@cityhospital.example'], distribution_list_id: null, burst_by: null, active: true, owner_id: 'emp_010', owner_user: 'usr_hre' },
  { id: 'sch_pf', report_id: 'stat_pf', name: 'PF register after payroll close', cadence: 'monthly', day_of_month: 3, time: '10:00', formats: ['xlsx', 'csv'], recipients: [], distribution_list_id: 'dl_payroll', burst_by: null, active: false, owner_id: 'emp_006', owner_user: 'usr_pay' },
];

function seedRuns(): ScheduleRun[] {
  const out: ScheduleRun[] = [];
  const lists = seedLists();
  for (const s of seedSchedules()) {
    const members = s.distribution_list_id ? lists.find((l) => l.id === s.distribution_list_id)!.members : s.recipients;
    for (let i = 0; i < 3; i++) {
      const at = new Date(Date.now() - (i + 1) * (s.cadence === 'daily' ? 1 : s.cadence === 'weekly' ? 7 : 30) * DAY).toISOString();
      const failIdx = s.id === 'sch_board' && i === 0 ? 2 : -1;
      out.push({
        id: `run_${s.id}_${i}`,
        schedule_id: s.id,
        started_at: at,
        finished_at: new Date(Date.parse(at) + 42_000).toISOString(),
        status: failIdx >= 0 ? 'partial' : 'success',
        row_count: 20 + (hash(s.id + i) % 400),
        deliveries: members.map((m, j) => ({ recipient: m, status: j === failIdx ? 'failed' : 'delivered', error: j === failIdx ? 'Mailbox full (552) — will retry with backoff' : null })),
      });
    }
  }
  return out;
}

const rc = {
  adhoc: () => db.collection<AdhocRec>('reporting_adhoc_reports', () => [
    { id: 'adhoc_ot_role', name: 'Overtime by role & facility (last quarter)', description: 'Analyst view of overtime hours by cadre and facility', query: { dataset: 'ds_attendance', dimensions: ['cadre', 'facility'], measures: ['overtime_hours'], aggregation: 'sum', filters: { from: isoDate(-92), to: isoDate(0) } }, owner_id: 'emp_001', owner_user: 'usr_hr', shared_roles: ['department_head'], shared_users: [], created_at: new Date(Date.now() - 12 * DAY).toISOString() },
  ]),
  jobs: () => db.collection<JobRec>('reporting_jobs', () => []),
  outputs: () => db.collection<OutputRec>('reporting_outputs', () => [
    { id: 'out_seed_1', report_id: 'comp_credential_expiry', report_name: 'Licence & credential expiry', format: 'xlsx', params: {}, user_id: 'usr_hr', requested_by: 'emp_001', created_at: new Date(Date.now() - 7 * DAY).toISOString(), row_count: 64, source: 'schedule' },
    { id: 'out_seed_2', report_id: 'pay_cost_by_dept', report_name: 'Payroll cost by department', format: 'pdf', params: {}, user_id: 'usr_pay', requested_by: 'emp_006', created_at: new Date(Date.now() - 2 * DAY).toISOString(), row_count: 14, source: 'manual' },
  ]),
  schedules: () => db.collection<ScheduleRec>('reporting_schedules', seedSchedules),
  runs: () => db.collection<ScheduleRun>('reporting_schedule_runs', seedRuns),
  lists: () => db.collection<DistributionList>('reporting_distribution_lists', seedLists),
};

/* ------------------------------------------------------------------ */
/* Report access                                                       */
/* ------------------------------------------------------------------ */

const canExport = (c: Ctx) => c.can(['reports.export', 'reports.build']);
const canSchedule = (c: Ctx) => c.can('reports.schedule');

function adhocVisible(c: Ctx, a: AdhocRec) {
  return a.owner_user === c.user.id || a.shared_roles.includes(c.role) || a.shared_users.includes(c.employee.id) || c.role === 'super_admin';
}

function defDto(c: Ctx, d: Def): ReportDef {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    category: d.category,
    kind: d.kind,
    locked: !!d.locked,
    version: d.locked ? 'Template v2026.1' : 'v1',
    columns: d.columns.map(({ key, label, type, sensitive }) => ({ key, label, type: sensitive && !c.can(sensitive) ? 'masked' : type })),
    params: d.params,
    can_export: canExport(c),
    can_schedule: canSchedule(c),
    export_denied_reason: canExport(c) ? null : 'Your role can view this report but has no export right.',
    schedule_denied_reason: canSchedule(c) ? null : 'Scheduling requires the report-scheduling right.',
    sign_off_required: !!d.sign_off_required,
  };
}

function adhocDto(c: Ctx, a: AdhocRec): ReportDef {
  const ds = DATASETS.find((d) => d.id === a.query.dataset);
  const preview = (() => {
    try {
      return runAdhoc(c, a.query, 1).columns;
    } catch {
      return [];
    }
  })();
  return {
    id: a.id,
    name: a.name,
    description: a.description || `Ad-hoc report on ${ds?.name ?? a.query.dataset}`,
    category: ds?.id === 'ds_payroll' ? 'payroll' : ds?.id === 'ds_leave' ? 'leave' : ds?.id === 'ds_attendance' ? 'attendance' : 'workforce',
    kind: 'adhoc',
    locked: false,
    version: 'ad-hoc',
    columns: preview,
    params: [P.facility, P.department],
    can_export: canExport(c),
    can_schedule: canSchedule(c),
    export_denied_reason: canExport(c) ? null : 'Your role can view this report but has no export right.',
    schedule_denied_reason: canSchedule(c) ? null : 'Scheduling requires the report-scheduling right.',
    owner_name: col.employees().find((e) => e.id === a.owner_id)?.full_name ?? null,
    shared_with: [...a.shared_roles.map((r) => ROLE_LABELS[r as keyof typeof ROLE_LABELS] ?? r), ...a.shared_users.map((u) => empRef(u)?.name ?? u)],
    dataset: ds?.name ?? null,
  };
}

function resolveReport(c: Ctx, id: string): { def: ReportDef; gen: (p: Record<string, string>) => Row[]; maskCols: string[]; totals: string[] } {
  const d = REPORTS.find((x) => x.id === id);
  if (d) {
    c.require('reports.view');
    if (!c.can(d.permission)) throw new MockError(403, 'forbidden', 'This report is outside your access.');
    const mask = d.columns.filter((x) => (x.sensitive && !c.can(x.sensitive)) || x.type === 'masked').map((x) => x.key);
    const hard = d.columns.filter((x) => x.sensitive && !c.can(x.sensitive)).map((x) => x.key);
    return {
      def: defDto(c, d),
      gen: (p) => d.gen(c, p).map((r) => (hard.length ? { ...r, ...Object.fromEntries(hard.map((k) => [k, '••••'])) } : r)),
      maskCols: mask,
      totals: d.columns.filter((x) => x.total && !hard.includes(x.key)).map((x) => x.key),
    };
  }
  const a = rc.adhoc().find((x) => x.id === id);
  if (!a || !adhocVisible(c, a)) notFound('Report');
  return {
    def: adhocDto(c, a),
    gen: (p) => runAdhoc(c, { ...a.query, filters: { ...a.query.filters, facility: p.facility || a.query.filters.facility, department: p.department || a.query.filters.department } }, 5000).rows,
    maskCols: [],
    totals: [],
  };
}

const ASYNC_THRESHOLD = 1000;

function buildResult(c: Ctx, id: string, params: Record<string, string>, page: number, pageSize: number, sort?: string): RunResult {
  const r = resolveReport(c, id);
  let rows = r.gen(params);
  if (sort) {
    const k = sort.replace(/^-/, '');
    const desc = sort.startsWith('-');
    rows = [...rows].sort((a, b) => {
      const x = a[k];
      const y = b[k];
      const nx = Number(x);
      const ny = Number(y);
      const cmp = x !== null && y !== null && !Number.isNaN(nx) && !Number.isNaN(ny) && x !== '' && y !== '' ? nx - ny : String(x ?? '').localeCompare(String(y ?? ''));
      return desc ? -cmp : cmp;
    });
  }
  const totals = r.totals.length
    ? Object.fromEntries(
        r.totals.map((k) => {
          const isMoney = r.def.columns.find((cl) => cl.key === k)?.type === 'money';
          const sum = rows.reduce((a, row) => a + (Number(row[k]) || 0), 0);
          return [k, isMoney ? money(sum) : Math.round(sum * 100) / 100];
        }),
      )
    : null;
  const pg = paginate(rows, { page: String(page), page_size: String(pageSize) });
  return {
    status: 'success',
    columns: r.def.columns,
    rows: pg.items,
    total: pg.total,
    page: pg.page,
    page_size: pg.page_size,
    as_of: new Date(Date.now() - (r.def.kind === 'compliance' ? 0 : 7 * 60_000)).toISOString(),
    scope_label: scopeLabel(c, { facility: params.facility, department: params.department }),
    totals,
    masked_columns: r.maskCols,
    watermark: r.def.category === 'payroll' || r.def.category === 'statutory' ? `${c.employee.full_name} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC` : null,
  };
}

/* ------------------------------------------------------------------ */
/* Schedules helpers                                                   */
/* ------------------------------------------------------------------ */

function nextRun(s: ScheduleRec): string | null {
  if (!s.active) return null;
  const [hh, mm] = (s.time || '08:00').split(':').map(Number) as [number, number];
  const now = new Date();
  const at = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm) - 5.5 * 3600_000);
  const cadence: Cadence = s.cadence;
  if (cadence === 'one_off') return s.run_on ? at(new Date(s.run_on + 'T00:00:00Z')).toISOString() : null;
  for (let i = 0; i < 62; i++) {
    const d = new Date(now.getTime() + i * DAY);
    const t = at(d);
    if (t <= now) continue;
    if (cadence === 'daily') return t.toISOString();
    if (cadence === 'weekly' && d.getUTCDay() === (s.weekday ?? 1)) return t.toISOString();
    if (cadence === 'monthly' && d.getUTCDate() === (s.day_of_month ?? 1)) return t.toISOString();
    if (cadence === 'period_end' && new Date(d.getTime() + DAY).getUTCDate() === 1) return t.toISOString();
  }
  return null;
}

function scheduleDto(s: ScheduleRec): Schedule {
  const runs = rc.runs().filter((r) => r.schedule_id === s.id).sort((a, b) => b.started_at.localeCompare(a.started_at));
  const last = runs[0];
  const reportName = REPORTS.find((r) => r.id === s.report_id)?.name ?? rc.adhoc().find((a) => a.id === s.report_id)?.name ?? s.report_id;
  const { owner_id, owner_user, ...rest } = s;
  void owner_user;
  return {
    ...rest,
    report_name: reportName,
    next_run: nextRun(s),
    owner_name: col.employees().find((e) => e.id === owner_id)?.full_name ?? '—',
    distribution_list_name: s.distribution_list_id ? rc.lists().find((l) => l.id === s.distribution_list_id)?.name ?? null : null,
    last_run: last ? { status: last.status, at: last.started_at, delivered: last.deliveries.filter((d) => d.status === 'delivered').length, failed: last.deliveries.filter((d) => d.status === 'failed').length } : null,
  };
}

function validateSchedule(b: any) {
  const fe: Record<string, string> = {};
  if (!b?.name?.trim()) fe.name = 'Required';
  if (!b?.report_id) fe.report_id = 'Choose a report';
  if (!['daily', 'weekly', 'monthly', 'period_end', 'one_off'].includes(b?.cadence)) fe.cadence = 'Choose a cadence';
  if (!/^\d{2}:\d{2}$/.test(b?.time ?? '')) fe.time = 'HH:MM';
  if (!Array.isArray(b?.formats) || !b.formats.length) fe.formats = 'Pick at least one format';
  if (b?.cadence === 'one_off' && !b?.run_on) fe.run_on = 'Pick the run date';
  const emails = (b?.recipients ?? []) as string[];
  if (!b?.distribution_list_id && !emails.length) fe.recipients = 'Add recipients or a distribution list';
  const bad = emails.find((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (bad) fe.recipients = `Invalid email: ${bad}`;
  if (Object.keys(fe).length) badRequest('Please correct the highlighted fields.', fe);
}

const outputStatus = (o: OutputRec): Output['status'] => (Date.now() - Date.parse(o.created_at) < 3000 ? 'queued' : 'ready');

function outputDto(o: OutputRec): Output {
  const st = outputStatus(o);
  return {
    id: o.id,
    report_id: o.report_id,
    report_name: o.report_name,
    format: o.format,
    status: st,
    size_kb: st === 'ready' ? 8 + ((o.row_count ?? 10) * (o.format === 'pdf' ? 0.9 : 0.25)) | 0 : null,
    row_count: o.row_count,
    requested_by_name: col.employees().find((e) => e.id === o.requested_by)?.full_name ?? '—',
    created_at: o.created_at,
    retain_until: new Date(Date.parse(o.created_at) + 90 * DAY).toISOString(),
    source: o.source,
  };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

function parseFilters(c: Ctx, req: MockRequest, dash: DashboardId): F {
  const period = (req.query.period as Period) in PERIOD_MONTHS ? (req.query.period as Period) : 'last_6_months';
  const department = dash === 'department' && c.role === 'department_head' ? c.employee.department_id : req.query.dept || req.query.department || undefined;
  return { period, facility: req.query.facility || undefined, department };
}

export function registerMock() {
  /* ---------- Dashboards ---------- */
  mock.get('/reporting/dashboards', (req) => {
    const c = ctx(req);
    c.require('dashboard.view');
    return availableDashboards(c).map((id) => ({ id, name: DASHBOARDS[id].name }));
  });
  mock.get('/reporting/dashboards/:id', (req) => {
    const c = ctx(req);
    c.require('dashboard.view');
    const id = req.params.id as DashboardId;
    if (!availableDashboards(c).includes(id)) throw new MockError(403, 'forbidden', 'This dashboard is not available for your role.');
    return dashDef(c, id);
  });
  mock.put('/reporting/dashboards/:id', (req) => {
    const c = ctx(req);
    const id = req.params.id as DashboardId;
    if (!availableDashboards(c).includes(id)) forbidden();
    const mandatory = DASHBOARDS[id].widgets.filter((w) => w.mandatory).map((w) => w.id);
    const hidden = ((req.body?.hidden ?? []) as string[]).filter((w) => !mandatory.includes(w));
    const key = `${c.user.id}:${id}`;
    const existing = prefs().find((p) => p.id === key);
    const rec = { id: key, hidden, default_period: (req.body?.default_period as Period) ?? existing?.default_period ?? 'last_6_months' };
    if (existing) Object.assign(existing, rec);
    else prefs().push(rec);
    return dashDef(c, id);
  });
  mock.get('/reporting/dashboards/:id/widgets/:wid/data', (req) => {
    const c = ctx(req);
    c.require('dashboard.view');
    const id = req.params.id as DashboardId;
    if (!availableDashboards(c).includes(id)) throw new MockError(403, 'forbidden', 'This dashboard is not available for your role.');
    if (!DASHBOARDS[id].widgets.some((w) => w.id === req.params.wid)) notFound('Widget');
    const f = parseFilters(c, req, id);
    const isLive = /present|absent|on_leave|coverage|live|today|cred|compliance/.test(req.params.wid!);
    return { widget_id: req.params.wid, as_of: new Date(Date.now() - (isLive ? 30_000 : 15 * 60_000)).toISOString(), scope_label: scopeLabel(c, f), data: widgetData(c, id, req.params.wid!, f) };
  });

  /* ---------- Catalogue ---------- */
  mock.get('/reporting/reports', (req) => {
    const c = ctx(req);
    c.require('reports.view');
    const std = REPORTS.filter((d) => c.can(d.permission)).map((d) => defDto(c, d));
    const adhoc = rc.adhoc().filter((a) => adhocVisible(c, a)).map((a) => adhocDto(c, a));
    let items = [...std, ...adhoc];
    if (req.query.category) items = items.filter((d) => d.kind === req.query.category || d.category === req.query.category);
    if (req.query.q) items = items.filter((d) => (d.name + ' ' + d.description).toLowerCase().includes(req.query.q!.toLowerCase()));
    return items;
  });

  mock.get('/reporting/reports/jobs/:job_id', (req) => {
    const c = ctx(req);
    const j = rc.jobs().find((x) => x.id === req.params.job_id && x.user_id === c.user.id);
    if (!j) notFound('Job');
    const elapsed = Date.now() - Date.parse(j.created_at);
    if (elapsed < 1200) return { job_id: j.id, status: 'queued', progress: 0 };
    if (elapsed < 4500) return { job_id: j.id, status: 'running', progress: Math.min(95, Math.round(((elapsed - 1200) / 3300) * 100)) };
    return { job_id: j.id, status: 'success', progress: 100, result: buildResult(c, j.report_id, j.params, Number(req.query.page ?? 1), Number(req.query.page_size ?? 25), req.query.sort) };
  });

  mock.get('/reporting/reports/:id', (req) => resolveReport(ctx(req), req.params.id!).def);

  mock.post('/reporting/reports/:id/run', (req) => {
    const c = ctx(req);
    const params = (req.body?.params ?? {}) as Record<string, string>;
    const r = resolveReport(c, req.params.id!);
    if (req.body?.for_export) {
      if (!canExport(c)) throw new MockError(403, 'EXPORT_DENIED', 'Your role can view this report but cannot export it.');
      const res = buildResult(c, req.params.id!, params, 1, 5000, req.body?.sort);
      rc.outputs().unshift({ id: newId('out'), report_id: req.params.id!, report_name: r.def.name, format: 'csv', params, user_id: c.user.id, requested_by: c.employee.id, created_at: new Date(Date.now() - 5000).toISOString(), row_count: res.total, source: 'manual' });
      audit(c, 'report.export', 'report', req.params.id!, null, { format: 'csv', params });
      return { ...res, page_size: 5000 };
    }
    const total = r.gen(params).length;
    audit(c, 'report.run', 'report', req.params.id!, null, { params });
    if (total > ASYNC_THRESHOLD) {
      const job: JobRec = { id: newId('job'), report_id: req.params.id!, params, user_id: c.user.id, created_at: nowIso() };
      rc.jobs().unshift(job);
      return { status: 'queued', job_id: job.id, message: `${total.toLocaleString('en-IN')} rows — running as a background job.` };
    }
    return buildResult(c, req.params.id!, params, Number(req.body?.page ?? 1), Number(req.body?.page_size ?? 25), req.body?.sort);
  });

  mock.post('/reporting/reports/:id/export', (req) => {
    const c = ctx(req);
    const r = resolveReport(c, req.params.id!);
    if (!canExport(c)) throw new MockError(403, 'EXPORT_DENIED', 'Your role can view this report but cannot export it.');
    const format = req.body?.format;
    if (!['csv', 'xlsx', 'pdf'].includes(format)) badRequest('Choose CSV, Excel or PDF.');
    const params = (req.body?.params ?? {}) as Record<string, string>;
    const o: OutputRec = { id: newId('out'), report_id: req.params.id!, report_name: r.def.name, format, params, user_id: c.user.id, requested_by: c.employee.id, created_at: nowIso(), row_count: r.gen(params).length, source: 'manual' };
    rc.outputs().unshift(o);
    audit(c, 'report.export', 'report', req.params.id!, null, { format, params });
    return { output_id: o.id, status: 'queued' };
  });

  mock.post('/reporting/reports/:id/sign-off', (req) => {
    const c = ctx(req);
    const r = resolveReport(c, req.params.id!);
    if (!r.def.sign_off_required) badRequest('This report does not need sign-off.');
    c.require(['payroll.approve', 'compliance.manage']);
    audit(c, 'report.sign_off', 'report', req.params.id!, null, { period: req.body?.period });
    return { ok: true, certified_by: c.employee.full_name, certified_at: nowIso() };
  });

  /* ---------- Outputs ---------- */
  mock.get('/reporting/outputs', (req) => {
    const c = ctx(req);
    c.require('reports.view');
    return rc.outputs().filter((o) => o.user_id === c.user.id || c.role === 'super_admin').map(outputDto);
  });
  mock.get('/reporting/outputs/:id', (req) => {
    const c = ctx(req);
    const o = rc.outputs().find((x) => x.id === req.params.id && (x.user_id === c.user.id || c.role === 'super_admin'));
    if (!o) notFound('Output');
    if (!canExport(c)) throw new MockError(403, 'EXPORT_DENIED', 'You do not have the export right for this output.');
    if (outputStatus(o) !== 'ready') throw new MockError(409, 'NOT_READY', 'The file is still being generated.');
    let content = '';
    try {
      const res = buildResult(c, o.report_id, o.params, 1, 5000);
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      content = [`# ${o.report_name} — generated ${o.created_at} for ${c.employee.full_name} (confidential)`, res.columns.map((cl) => esc(cl.label)).join(','), ...res.rows.map((row) => res.columns.map((cl) => esc(row[cl.key])).join(','))].join('\n');
    } catch (e) {
      if (e instanceof MockError && e.status === 403) throw new MockError(403, 'forbidden', 'Your access to this report has changed; the output is no longer available to you.');
      throw e;
    }
    audit(c, 'report.download', 'report_output', o.id);
    return { file_name: `${o.report_id}-${o.created_at.slice(0, 10)}.${o.format === 'csv' ? 'csv' : `${o.format}.csv`}`, mime: 'text/csv', content };
  });

  /* ---------- Ad-hoc builder ---------- */
  mock.get('/reporting/datasets', (req) => {
    const c = ctx(req);
    c.require('reports.build');
    return DATASETS.filter((d) => c.can(d.permission)).map(({ permission, ...d }) => (void permission, d));
  });
  mock.get('/reporting/datasets/:id', (req) => {
    const c = ctx(req);
    c.require('reports.build');
    const d = DATASETS.find((x) => x.id === req.params.id);
    if (!d || !c.can(d.permission)) notFound('Dataset');
    const { permission, ...rest } = d;
    void permission;
    return rest;
  });
  mock.post('/reporting/reports/adhoc/preview', (req) => {
    const c = ctx(req);
    c.require('reports.build');
    return runAdhoc(c, req.body as AdhocQuery, 50);
  });
  const saveAdhoc = (req: MockRequest, existing?: AdhocRec) => {
    const c = ctx(req);
    c.require('reports.build');
    const b = req.body ?? {};
    if (!b.name?.trim()) badRequest('Name is required.', { name: 'Required' });
    runAdhoc(c, b.query as AdhocQuery, 1);
    if (existing) {
      if (existing.owner_user !== c.user.id && c.role !== 'super_admin') forbidden('Only the owner can edit this report.');
      Object.assign(existing, { name: b.name.trim(), description: b.description ?? '', query: b.query });
      audit(c, 'report.adhoc_update', 'report', existing.id);
      return adhocDto(c, existing);
    }
    const rec: AdhocRec = { id: newId('adhoc'), name: b.name.trim(), description: b.description ?? '', query: b.query, owner_id: c.employee.id, owner_user: c.user.id, shared_roles: [], shared_users: [], created_at: nowIso() };
    rc.adhoc().unshift(rec);
    audit(c, 'report.adhoc_create', 'report', rec.id);
    return adhocDto(c, rec);
  };
  mock.post('/reporting/reports/adhoc', (req) => saveAdhoc(req));
  mock.put('/reporting/reports/adhoc/:id', (req) => {
    const a = rc.adhoc().find((x) => x.id === req.params.id);
    if (!a) notFound('Report');
    return saveAdhoc(req, a);
  });
  mock.post('/reporting/reports/:id/share', (req) => {
    const c = ctx(req);
    c.require('reports.build');
    const a = rc.adhoc().find((x) => x.id === req.params.id);
    if (!a) notFound('Report');
    if (a.owner_user !== c.user.id && c.role !== 'super_admin') forbidden('Only the owner can share this report.');
    a.shared_roles = Array.isArray(req.body?.roles) ? req.body.roles : a.shared_roles;
    a.shared_users = Array.isArray(req.body?.users) ? req.body.users : a.shared_users;
    audit(c, 'report.share', 'report', a.id, null, { roles: a.shared_roles, users: a.shared_users });
    return adhocDto(c, a);
  });
  mock.delete('/reporting/reports/adhoc/:id', (req) => {
    const c = ctx(req);
    const a = rc.adhoc().find((x) => x.id === req.params.id);
    if (!a) notFound('Report');
    if (a.owner_user !== c.user.id && c.role !== 'super_admin') forbidden('Only the owner can delete this report.');
    db.remove('reporting_adhoc_reports', a.id);
    audit(c, 'report.adhoc_delete', 'report', a.id);
    return { ok: true };
  });

  /* ---------- Schedules ---------- */
  mock.get('/reporting/schedules', (req) => {
    const c = ctx(req);
    c.require('reports.schedule');
    return rc.schedules().filter((s) => c.role === 'super_admin' || c.scope === 'all' || s.owner_user === c.user.id || c.can('reports.schedule')).map(scheduleDto);
  });
  mock.post('/reporting/schedules', (req) => {
    const c = ctx(req);
    c.require('reports.schedule');
    validateSchedule(req.body);
    resolveReport(c, req.body.report_id);
    const b = req.body;
    const rec: ScheduleRec = { id: newId('sch'), report_id: b.report_id, name: b.name.trim(), cadence: b.cadence, time: b.time, weekday: b.weekday ?? null, day_of_month: b.day_of_month ?? null, run_on: b.run_on ?? null, formats: b.formats, recipients: b.recipients ?? [], distribution_list_id: b.distribution_list_id || null, burst_by: b.burst_by || null, active: b.active ?? true, owner_id: c.employee.id, owner_user: c.user.id };
    rc.schedules().unshift(rec);
    audit(c, 'report.schedule_create', 'schedule', rec.id, null, rec);
    return scheduleDto(rec);
  });
  mock.put('/reporting/schedules/:id', (req) => {
    const c = ctx(req);
    c.require('reports.schedule');
    const s = rc.schedules().find((x) => x.id === req.params.id);
    if (!s) notFound('Schedule');
    const merged = { ...s, ...req.body };
    validateSchedule(merged);
    const before = { ...s };
    Object.assign(s, { report_id: merged.report_id, name: merged.name, cadence: merged.cadence, time: merged.time, weekday: merged.weekday ?? null, day_of_month: merged.day_of_month ?? null, run_on: merged.run_on ?? null, formats: merged.formats, recipients: merged.recipients ?? [], distribution_list_id: merged.distribution_list_id || null, burst_by: merged.burst_by || null, active: !!merged.active });
    audit(c, 'report.schedule_update', 'schedule', s.id, before, s);
    return scheduleDto(s);
  });
  mock.delete('/reporting/schedules/:id', (req) => {
    const c = ctx(req);
    c.require('reports.schedule');
    const s = rc.schedules().find((x) => x.id === req.params.id);
    if (!s) notFound('Schedule');
    db.remove('reporting_schedules', s.id);
    audit(c, 'report.schedule_delete', 'schedule', s.id, s, null);
    return { ok: true };
  });
  mock.get('/reporting/schedules/:id/runs', (req) => {
    const c = ctx(req);
    c.require('reports.schedule');
    return rc.runs().filter((r) => r.schedule_id === req.params.id).sort((a, b) => b.started_at.localeCompare(a.started_at));
  });
  mock.post('/reporting/schedules/:id/run-now', (req) => {
    const c = ctx(req);
    c.require('reports.schedule');
    const s = rc.schedules().find((x) => x.id === req.params.id);
    if (!s) notFound('Schedule');
    const members = s.distribution_list_id ? rc.lists().find((l) => l.id === s.distribution_list_id)?.members ?? [] : s.recipients;
    const run: ScheduleRun = { id: newId('run'), schedule_id: s.id, started_at: nowIso(), finished_at: new Date(Date.now() + 30_000).toISOString(), status: 'success', row_count: 0, deliveries: members.map((m) => ({ recipient: m, status: 'delivered', error: null })) };
    try {
      run.row_count = resolveReport(c, s.report_id).gen({}).length;
    } catch {
      run.status = 'failed';
    }
    rc.runs().unshift(run);
    s.formats.forEach((fmt) => rc.outputs().unshift({ id: newId('out'), report_id: s.report_id, report_name: scheduleDto(s).report_name, format: fmt, params: {}, user_id: c.user.id, requested_by: c.employee.id, created_at: nowIso(), row_count: run.row_count, source: 'schedule' }));
    audit(c, 'report.schedule_run', 'schedule', s.id);
    return run;
  });
  mock.post('/reporting/schedules/:id/runs/:rid/retry', (req) => {
    const c = ctx(req);
    c.require('reports.schedule');
    const r = rc.runs().find((x) => x.id === req.params.rid && x.schedule_id === req.params.id);
    if (!r) notFound('Run');
    r.deliveries.forEach((d) => {
      if (d.status === 'failed') {
        d.status = 'delivered';
        d.error = null;
      }
    });
    r.status = r.deliveries.every((d) => d.status === 'delivered') ? 'success' : 'partial';
    audit(c, 'report.delivery_retry', 'schedule_run', r.id);
    return r;
  });

  /* ---------- Distribution lists ---------- */
  mock.get('/reporting/distribution-lists', (req) => {
    const c = ctx(req);
    c.require(['reports.schedule', 'reports.build']);
    return rc.lists();
  });
  const saveList = (req: MockRequest, existing?: DistributionList) => {
    const c = ctx(req);
    c.require('reports.schedule');
    const b = req.body ?? {};
    if (!b.name?.trim()) badRequest('Name is required.', { name: 'Required' });
    const members = (b.members ?? []) as string[];
    if (!members.length) badRequest('Add at least one member.', { members: 'Required' });
    const bad = members.find((m) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m));
    if (bad) badRequest(`Invalid email: ${bad}`, { members: `Invalid email: ${bad}` });
    if (existing) {
      Object.assign(existing, { name: b.name.trim(), members, facility_scope: b.facility_scope ?? existing.facility_scope });
      audit(c, 'report.list_update', 'distribution_list', existing.id);
      return existing;
    }
    const rec: DistributionList = { id: newId('dl'), name: b.name.trim(), members, facility_scope: b.facility_scope ?? 'All facilities' };
    rc.lists().push(rec);
    audit(c, 'report.list_create', 'distribution_list', rec.id);
    return rec;
  };
  mock.post('/reporting/distribution-lists', (req) => saveList(req));
  mock.put('/reporting/distribution-lists/:id', (req) => {
    const l = rc.lists().find((x) => x.id === req.params.id);
    if (!l) notFound('List');
    return saveList(req, l);
  });
}
