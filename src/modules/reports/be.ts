/**
 * Real-backend (FastAPI /reporting) shapes and mappers to the Reports module's frontend types.
 * Used only by api.ts inside viaBackend(...) — pages never see these shapes.
 */
import { http } from '@/lib/http';
import { env } from '@/config/env';
import { orgDictionaries } from '@/api/beShapes';
import type {
  AdhocPreview,
  AdhocQuery,
  Cadence,
  ColumnType,
  DashboardDef,
  DashboardId,
  Dataset,
  DistributionList,
  Output,
  ReportCategory,
  ReportColumn,
  ReportDef,
  ReportParam,
  RunResult,
  Schedule,
  ScheduleRun,
} from './types';

const B = '/reporting';

/* ---------------- ids ---------------- */

/** Mock catalogue ids used in dashboard drill-down links → backend report codes. */
const ALIAS: Record<string, string> = {
  wf_headcount: 'workforce.headcount',
  wf_attrition: 'workforce.attrition',
  wf_joiners_leavers: 'workforce.joiners_leavers',
  att_overtime: 'attendance.overtime',
  att_absenteeism: 'attendance.absenteeism',
  pay_cost_by_dept: 'payroll.cost_by_department',
  pay_variance: 'payroll.variance',
  lv_availed: 'leave.availed',
  ros_coverage_gaps: 'roster.coverage_gaps',
};
export const reportCode = (id: string) => ALIAS[id] ?? id;

/** Frontend dashboard id ↔ backend role template. */
export const toBeRole = (id: DashboardId) => (id === 'department' ? 'department_head' : id);
export const fromBeRole = (role: string) => (role === 'department_head' ? 'department' : role) as DashboardId;

export const absoluteUrl = (url: string) => {
  try {
    return new URL(url, env.apiBaseUrl).href;
  } catch {
    return url;
  }
};

/* ---------------- definitions ---------------- */

export interface BeColumn {
  key: string;
  label: string;
  kind: string;
  role?: string;
  masked?: boolean;
}

export interface BeDefinition {
  id: string;
  code: string;
  name: string;
  category: 'standard' | 'compliance' | 'adhoc';
  subject?: string | null;
  dataset?: string | null;
  description?: string | null;
  params?: string[] | null;
  locked?: boolean;
  version?: number;
  owner?: string | null;
  shared_with?: { users?: string[]; roles?: string[] } | null;
  can_export?: boolean;
  can_schedule?: boolean;
  columns?: BeColumn[];
}

const SUBJECT: Record<string, ReportCategory> = {
  attendance: 'attendance',
  roster: 'roster',
  leave: 'leave',
  payroll: 'payroll',
  statutory: 'statutory',
  compliance: 'compliance',
  workforce: 'workforce',
  'core hr': 'workforce',
  'shifts & roster': 'roster',
  recruitment: 'workforce',
  'performance / compliance': 'compliance',
};
const STATUS_KEYS = new Set(['status', 'verification_status', 'state', 'lifecycle_state', 'movement', 'bucket']);
const NAME_KEYS = { department_id: 'Department', facility_id: 'Facility', designation_id: 'Designation' } as const;

export function fromBeColumn(c: BeColumn): ReportColumn {
  const label = (NAME_KEYS as Record<string, string>)[c.key] ?? c.label;
  if (c.masked) return { key: c.key, label, type: 'masked' };
  if (STATUS_KEYS.has(c.key)) return { key: c.key, label, type: 'status' };
  const type: ColumnType = c.kind === 'money' ? 'money' : c.kind === 'pct' ? 'percent' : ['int', 'num'].includes(c.kind) ? 'number' : ['date', 'datetime'].includes(c.kind) ? 'date' : 'text';
  return { key: c.key, label, type };
}

const PAYROLL_DATASETS = new Set(['payroll', 'payroll_lines']);

export function fromBeParams(raw: string[] = [], dataset?: string | null): ReportParam[] {
  const has = (k: string) => raw.includes(k);
  const month = has('period') && (!has('date_from') || PAYROLL_DATASETS.has(dataset ?? ''));
  const out: ReportParam[] = [];
  if (month) out.push({ key: 'month', label: 'Month', type: 'month' });
  else if (has('date_from')) out.push({ key: 'range', label: 'Date range', type: 'date_range' });
  if (has('facility_id')) out.push({ key: 'facility', label: 'Facility', type: 'facility' });
  if (has('department_id')) out.push({ key: 'department', label: 'Department', type: 'department' });
  if (has('employment_type')) out.push({ key: 'employment_type', label: 'Employment type', type: 'employment_type' });
  if (has('within_days'))
    out.push({ key: 'within_days', label: 'Expiring within', type: 'status', options: [30, 60, 90, 180, 365].map((d) => ({ value: String(d), label: `${d} days` })) });
  if (has('include_ok')) out.push({ key: 'include_ok', label: 'Shifts', type: 'status', options: [{ value: 'true', label: 'Include fully covered shifts' }] });
  return out;
}

/** Frontend param values → backend params (only those the definition accepts). */
export function toBeParams(p: Record<string, string>, raw: string[] = []): Record<string, string> {
  const m: Record<string, string | undefined> = {
    facility_id: p.facility,
    department_id: p.department,
    employment_type: p.employment_type,
    period: p.month,
    date_from: p.from,
    date_to: p.to,
    within_days: p.within_days,
    include_ok: p.include_ok,
  };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(m)) if (v && raw.includes(k)) out[k] = v;
  // A date range wins over the default period on reports that accept both.
  if (out.date_from || out.date_to) delete out.period;
  return out;
}

export function fromBeDef(d: BeDefinition): ReportDef {
  const sw = d.shared_with ?? {};
  const shared = [...(sw.roles ?? []), ...((sw.users ?? []).length ? [`${sw.users!.length} person(s)`] : [])];
  return {
    id: d.code,
    name: d.name,
    description: d.description || `${d.name} — ${d.category === 'adhoc' ? 'ad-hoc report' : 'governed standard report'} (${d.dataset ?? ''})`,
    category: SUBJECT[(d.subject ?? '').toLowerCase()] ?? 'workforce',
    kind: d.category,
    locked: !!d.locked,
    version: `v${d.version ?? 1}`,
    columns: (d.columns ?? []).map(fromBeColumn),
    params: fromBeParams(d.params ?? [], d.dataset),
    can_export: !!d.can_export,
    can_schedule: d.can_schedule ?? false,
    export_denied_reason: d.can_export ? null : 'Your role has no export right for reports',
    schedule_denied_reason: d.can_schedule ? null : 'Your role cannot schedule reports',
    owner_name: d.category === 'adhoc' && d.owner ? 'Owner' : null,
    shared_with: shared,
    dataset: d.dataset ?? null,
    sign_off_required: d.category === 'compliance',
  };
}

/** Raw definitions (params whitelist) cached per code for run/export/schedule. */
const defCache = new Map<string, BeDefinition>();
export async function rawDef(id: string): Promise<BeDefinition> {
  const code = reportCode(id);
  const hit = defCache.get(code);
  if (hit) return hit;
  const { data } = await http.get<BeDefinition>(`${B}/reports/${encodeURIComponent(code)}`);
  defCache.set(code, data);
  defCache.set(data.code, data);
  return data;
}
export const rememberDefs = (rows: BeDefinition[]) => rows.forEach((d) => defCache.set(d.code, d));

/* ---------------- rows ---------------- */

export async function mapRows(rows: Record<string, unknown>[], columns: BeColumn[]) {
  const needNames = columns.some((c) => c.key in NAME_KEYS && !c.masked);
  const dict = needNames ? await orgDictionaries().catch(() => null) : null;
  return rows.map((r) => {
    const o: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(r)) {
      if (v === null || v === undefined) o[k] = null;
      else if (typeof v === 'boolean') o[k] = v ? 'Yes' : 'No';
      else if (typeof v === 'object') o[k] = '$numberDecimal' in (v as object) ? String((v as Record<string, unknown>).$numberDecimal) : JSON.stringify(v);
      else o[k] = v as string | number;
    }
    if (dict) {
      if (typeof o.department_id === 'string') o.department_id = dict.dept.get(o.department_id)?.name ?? o.department_id;
      if (typeof o.facility_id === 'string') o.facility_id = dict.fac.get(o.facility_id)?.name ?? o.facility_id;
      if (typeof o.designation_id === 'string') o.designation_id = dict.desig.get(o.designation_id)?.name ?? o.designation_id;
    }
    return o;
  });
}

export function sortRows(rows: Record<string, string | number | null>[], sort?: string) {
  if (!sort) return rows;
  const desc = sort.startsWith('-');
  const key = sort.replace(/^-/, '');
  const num = (v: unknown) => (typeof v === 'number' ? v : v !== null && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : null);
  return [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    const nx = num(x);
    const ny = num(y);
    const cmp = nx !== null && ny !== null ? nx - ny : String(x ?? '').localeCompare(String(y ?? ''));
    return desc ? -cmp : cmp;
  });
}

export interface BeRunResponse {
  status: string;
  job_id: string;
  row_count: number;
  columns?: BeColumn[];
  rows?: Record<string, unknown>[];
  totals?: Record<string, unknown>;
  data_as_of?: string;
  message?: string;
  truncated?: boolean;
}

export async function toRunResult(
  r: { columns: BeColumn[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> | null; data_as_of?: string },
  scopeLabel: string,
  page: number,
  pageSize: number,
  sort?: string,
): Promise<RunResult> {
  const all = sortRows(await mapRows(r.rows, r.columns), sort);
  const totals = r.totals && Object.keys(r.totals).length ? (await mapRows([r.totals], []))[0]! : null;
  return {
    status: 'success',
    columns: r.columns.map(fromBeColumn),
    rows: all.slice((page - 1) * pageSize, page * pageSize),
    total: all.length,
    page,
    page_size: pageSize,
    as_of: r.data_as_of ?? new Date().toISOString(),
    scope_label: scopeLabel,
    totals,
    masked_columns: r.columns.filter((c) => c.masked).map((c) => c.key),
    watermark: null,
  };
}

export async function scopeLabel(p: Record<string, string>) {
  const parts: string[] = [];
  if (p.facility || p.department) {
    const d = await orgDictionaries().catch(() => null);
    if (p.facility) parts.push(d?.fac.get(p.facility)?.name ?? 'Selected facility');
    if (p.department) parts.push(d?.dept.get(p.department)?.name ?? 'Selected department');
  }
  if (p.month) parts.push(p.month);
  if (p.from || p.to) parts.push(`${p.from ?? '…'} → ${p.to ?? '…'}`);
  return ['Your data scope', ...parts].join(' · ');
}

/* ---------------- dashboards ---------------- */

export type BeLayout = Omit<DashboardDef, 'id'> & { id: string };
export const fromBeLayout = (l: BeLayout): DashboardDef => ({ ...l, id: fromBeRole(l.id) });

/* ---------------- outputs ---------------- */

export interface BeOutput {
  output_id: string;
  report_code: string;
  report_name?: string;
  format: string;
  size: number;
  row_count?: number | null;
  retain_until?: string | null;
  created_at: string;
  schedule_id?: string | null;
}

export const fromBeOutput = (o: BeOutput): Output => ({
  id: o.output_id,
  report_id: o.report_code,
  report_name: o.report_name ?? o.report_code,
  format: (['csv', 'xlsx', 'pdf'].includes(o.format) ? o.format : 'xlsx') as Output['format'],
  status: 'ready',
  size_kb: o.size ? Math.max(1, Math.round(o.size / 1024)) : null,
  row_count: o.row_count ?? null,
  requested_by_name: o.schedule_id ? 'Scheduled delivery' : 'You',
  created_at: o.created_at,
  retain_until: o.retain_until ?? o.created_at,
  source: o.schedule_id ? 'schedule' : 'manual',
});

/* ---------------- datasets / builder ---------------- */

export interface BeDataset {
  key: string;
  name: string;
  subject_area: string;
  date_field?: string | null;
  pii_unmasked?: boolean;
  fields: { key: string; label: string; kind: string; pii: boolean }[];
  measures: { key: string; label: string; kind: string; aggregation: string }[];
}

const dsCache = new Map<string, BeDataset>();
const DIM_EXCLUDE = new Set(['employee_id', 'run_id', 'manager_id']);

export function fromBeDataset(d: BeDataset): Dataset {
  dsCache.set(d.key, d);
  return {
    id: d.key,
    name: d.name,
    subject_area: d.subject_area,
    dimensions: d.fields.filter((f) => !DIM_EXCLUDE.has(f.key) && f.kind !== 'datetime' && !f.pii).map((f) => ({ key: f.key, label: (NAME_KEYS as Record<string, string>)[f.key] ?? f.label })),
    measures: d.measures.map((m) => ({ key: m.key, label: m.label, unit: m.kind === 'money' ? 'money' : /hours/i.test(m.label) ? 'hours' : /days/i.test(m.label) ? 'days' : 'number' })),
    pii_fields: d.pii_unmasked ? [] : d.fields.filter((f) => f.pii).map((f) => f.key),
  };
}

export function toBeSpec(q: AdhocQuery) {
  const ds = dsCache.get(q.dataset);
  const fields = new Set(ds?.fields.map((f) => f.key) ?? []);
  const filters: { field: string; op: string; value: unknown }[] = [];
  const add = (field: string, value?: string) => value && fields.has(field) && filters.push({ field, op: 'in', value: [value] });
  add('facility_id', q.filters.facility);
  add('department_id', q.filters.department);
  add('employment_type', q.filters.employment_type);
  const df = ds?.date_field;
  if (df && (q.filters.from || q.filters.to)) {
    if (q.filters.from && q.filters.to) filters.push({ field: df, op: 'between', value: [q.filters.from, q.filters.to] });
    else if (q.filters.from) filters.push({ field: df, op: 'gte', value: q.filters.from });
    else filters.push({ field: df, op: 'lte', value: q.filters.to });
  }
  const chosen = new Set([...q.dimensions, ...q.measures]);
  const sort = q.sort && chosen.has(q.sort.replace(/^-/, '')) ? [q.sort] : q.measures[0] ? [`-${q.measures[0]}`] : [];
  return { dataset: q.dataset, dimensions: q.dimensions, measures: q.measures, filters, sort, ...(q.top_n ? { limit: q.top_n } : {}) };
}

export async function fromBePreview(r: { columns: BeColumn[]; rows: Record<string, unknown>[]; truncated: boolean }): Promise<AdhocPreview> {
  const rows = await mapRows(r.rows, r.columns);
  return { columns: r.columns.map(fromBeColumn), rows, total_groups: rows.length, capped: r.truncated };
}

/* ---------------- schedules ---------------- */

export interface BeSchedule {
  id: string;
  report_key: string;
  report_name?: string;
  name: string;
  cadence: string;
  cron?: string | null;
  run_at?: string | null;
  formats: string[];
  burst_by?: string | null;
  distribution_list_id?: string | null;
  distribution_list_name?: string | null;
  recipient_emails?: string[];
  active: boolean;
  next_run?: string | null;
  owner_name?: string;
  last_run?: { status: string; at: string; delivered: number; failed: number } | null;
}

const pad = (n: number | string) => String(n).padStart(2, '0');
const runStatus = (s: string): 'success' | 'partial' | 'failed' => (s === 'succeeded' ? 'success' : s === 'partial' ? 'partial' : 'failed');

export function fromBeSchedule(s: BeSchedule): Schedule {
  let cadence: Cadence = 'daily';
  let time = '06:00';
  let weekday: number | null = null;
  let day_of_month: number | null = null;
  let run_on: string | null = null;
  if (s.cadence === 'one-off') {
    cadence = 'one_off';
    if (s.run_at) {
      const d = new Date(s.run_at);
      run_on = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  } else if (s.cron) {
    const [mi = '0', hr = '6', dom = '*', , dow = '*'] = s.cron.split(/\s+/);
    time = `${pad(hr)}:${pad(mi)}`;
    if (s.cadence === 'period-end') cadence = 'period_end';
    else if (dom !== '*') ((cadence = 'monthly'), (day_of_month = Number(dom) || 1));
    else if (dow !== '*') ((cadence = 'weekly'), (weekday = Number(dow) % 7));
    else cadence = 'daily';
  }
  return {
    id: s.id,
    report_id: s.report_key,
    report_name: s.report_name ?? s.report_key,
    name: s.name,
    cadence,
    time,
    weekday,
    day_of_month,
    run_on,
    formats: s.formats.filter((f): f is 'csv' | 'xlsx' | 'pdf' => ['csv', 'xlsx', 'pdf'].includes(f)),
    recipients: s.recipient_emails ?? [],
    distribution_list_id: s.distribution_list_id ?? null,
    distribution_list_name: s.distribution_list_name ?? null,
    burst_by: (s.burst_by as Schedule['burst_by']) ?? null,
    active: s.active,
    next_run: s.next_run ?? null,
    owner_name: s.owner_name ?? '',
    last_run: s.last_run ? { status: runStatus(s.last_run.status), at: s.last_run.at, delivered: s.last_run.delivered, failed: s.last_run.failed } : null,
  };
}

export function toBeSchedule(v: Omit<Schedule, 'id' | 'report_name' | 'next_run' | 'owner_name' | 'last_run' | 'distribution_list_name'>, defParams: string[]) {
  const [h = '6', m = '0'] = (v.time || '06:00').split(':');
  const hh = Number(h);
  const mm = Number(m);
  let cadence = 'cron';
  let cron: string | null = null;
  let run_at: string | null = null;
  if (v.cadence === 'daily') cron = `${mm} ${hh} * * *`;
  else if (v.cadence === 'weekly') cron = `${mm} ${hh} * * ${v.weekday ?? 1}`;
  else if (v.cadence === 'monthly') cron = `${mm} ${hh} ${v.day_of_month ?? 1} * *`;
  else if (v.cadence === 'period_end') cadence = 'period-end';
  else {
    cadence = 'one-off';
    run_at = v.run_on ? new Date(`${v.run_on}T${pad(hh)}:${pad(mm)}:00`).toISOString() : null;
  }
  const params: Record<string, string> = {};
  if (defParams.includes('period')) params.period = ['daily', 'weekly'].includes(v.cadence) ? 'current' : 'previous';
  return {
    report_key: reportCode(v.report_id),
    name: v.name,
    cadence,
    cron,
    run_at,
    params,
    formats: v.formats,
    burst_by: v.burst_by || null,
    distribution_list_id: v.distribution_list_id || null,
    recipient_emails: v.recipients,
    active: v.active,
  };
}

export interface BeRun {
  id: string;
  schedule_id: string;
  started_at: string;
  finished_at?: string | null;
  status: string;
  row_count?: number | null;
  deliveries: { recipient_user_id: string; recipient_email?: string | null; status: string; error?: string | null }[];
}

export const fromBeRun = (r: BeRun): ScheduleRun => ({
  id: r.id,
  schedule_id: r.schedule_id,
  started_at: r.started_at,
  finished_at: r.finished_at ?? r.started_at,
  status: runStatus(r.status),
  row_count: r.row_count ?? 0,
  deliveries: r.deliveries.map((d) => ({
    recipient: d.recipient_email ?? d.recipient_user_id,
    status: d.status === 'failed' ? 'failed' : 'delivered',
    error: d.status === 'skipped' ? `Skipped (${(d.error ?? '').replace(/_/g, ' ')})` : d.error ?? null,
  })),
});

export interface BeList {
  id: string;
  name: string;
  member_emails?: string[];
  facility_scope?: string[];
}

export const fromBeList = (l: BeList): DistributionList => ({
  id: l.id,
  name: l.name,
  members: l.member_emails ?? [],
  facility_scope: l.facility_scope?.length ? `${l.facility_scope.length} facility(ies)` : 'All facilities',
});
