/**
 * Leave — real-backend (FastAPI) implementations of the leave API, mapped to the frontend types in ./types.
 * Used by ./api.ts through `viaBackend(mock, backend)`; the mock (./mock.ts) keeps the demo working.
 *
 * Backend differences handled here:
 *  - field names: leave_type_code/from_date/to_date/half_day_session, sensitive (= confidential), active (= status)
 *  - policies are effective-dated versions: "save" posts a new version (in-effect versions are immutable)
 *  - holidays are per-calendar documents {facility_id|null, year, holidays[]}: rows are flattened, edits patch the calendar
 *  - comp-off is /comp-offs (request -> decide), redemption = applying the comp-off leave type (FIFO at approval)
 *  - encashment is /leave/encashments; money (rate/amount) is computed by Payroll, so it is not shown here
 */
import type { AxiosError } from 'axios';
import { http } from '@/lib/http';
import { mapPage, money, type BePage } from '@/lib/backend';
import { orgDictionaries } from '@/api/beShapes';
import type { EmployeeRef } from '@/api/lookups';
import type { ApiErrorBody, Paginated } from '@/types/common';
import { dayjs } from '@/lib/utils';
import type {
  ApplyInput,
  CompOff,
  Holiday,
  LeaveBalance,
  LeavePolicy,
  LeavePolicyInput,
  LeavePreview,
  LeaveRequest,
  LeaveRequestDetail,
  LeaveType,
  LeaveTypeInput,
  LedgerEntry,
  LedgerReason,
  RosterImpactView,
  TeamCalendar,
  WeeklyOffPattern,
} from './types';

/* ------------------------------------------------------------------ */
/* Backend shapes                                                      */
/* ------------------------------------------------------------------ */
type Num = number | string | { $numberDecimal: string } | null | undefined;
const num = (v: Num): number => (v === null || v === undefined || v === '' ? 0 : Number(money(v)));

interface BeBrief {
  name: string;
  employee_code?: string | null;
  department_id?: string | null;
  designation_id?: string | null;
  facility_id?: string | null;
}
interface BeApprover {
  user_ids: string[];
  employee_id?: string | null;
  name: string;
}
export interface BeLeaveType {
  id: string;
  code: string;
  name: string;
  paid: boolean;
  encashable: boolean;
  half_day_allowed: boolean;
  sensitive: boolean;
  is_comp_off?: boolean;
  facility_scope?: string[];
  color?: string | null;
  active: boolean;
  created_at?: string;
  updated_at?: string;
  version?: number;
}
interface BePolicy {
  id: string;
  type_code: string;
  facility_id: string | null;
  effective_from: string;
  entitlement: Num;
  entitlement_overrides?: Record<string, Record<string, Num>>;
  accrual: { method: LeavePolicy['accrual']['method']; start: 'doj' | 'confirmation'; prorate: boolean; probation_gate?: boolean };
  carry_forward_cap: Num;
  lapse_excess?: boolean;
  max_balance?: Num;
  encashment: { enabled: boolean; on_exit?: boolean; on_year_end?: boolean; max_days_exit?: Num; max_days_year_end?: Num; rate_basis?: string; payroll_component?: string | null };
  eligibility: { grades: string[]; employment_types: string[]; genders: string[]; min_tenure_days: number; exclude_probation: boolean };
  min_notice_days: number;
  max_consecutive_days: Num;
  half_day_allowed: boolean | null;
  negative_balance_allowed: boolean;
  negative_limit: Num;
  docs_required_after_days: Num;
  count_holidays: boolean | null;
  count_weekly_offs: boolean | null;
  blackout_dates?: { from: string; to: string }[];
  hide_reason_from_approvers?: boolean | null;
  active: boolean;
  version: number;
  updated_at?: string;
}
interface BeBalance {
  type_code: string;
  name: string;
  paid: boolean;
  balance: Num;
  pending: Num;
  available: Num;
  by_reason?: Record<string, Num>;
  as_of?: string | null;
  entitlement?: Num;
  eligible?: boolean;
  ineligible_reason?: string | null;
  color?: string | null;
  half_day_allowed?: boolean;
  allow_negative?: boolean;
  negative_limit?: Num;
}
interface BeLedger {
  id: string;
  employee_id: string;
  type_code: string;
  delta: Num;
  reason: string;
  ref?: string | null;
  note?: string | null;
  timestamp: string;
  actor?: string | null;
  actor_name?: string | null;
}
interface BeImpact {
  has_roster: boolean;
  shifts: { assignment_id: string; date: string; shift_code?: string | null; department_id?: string | null; start_at?: string | null; end_at?: string | null }[];
  coverage: { date: string; shift_code?: string | null; required: number; assigned: number; after_leave: number; below_min: boolean }[];
  below_min_count: number;
  shifts_released?: string[];
}
interface BeRequest {
  id: string;
  employee_id: string;
  employee?: BeBrief | null;
  leave_type_code: string;
  from_date: string;
  to_date: string;
  half_day: boolean;
  half_day_session?: 'first' | 'second' | null;
  days: Num;
  unpaid?: boolean;
  reason?: string | null;
  reason_hidden?: boolean;
  attachment_file_ids?: string[];
  status: LeaveRequest['status'];
  workflow_instance_id?: string | null;
  approver?: BeApprover | null;
  applied_by?: string | null;
  applied_by_name?: string | null;
  decided_by?: string | null;
  decided_at?: string | null;
  rejection_reason?: string | null;
  cancel_reason?: string | null;
  cancelled_at?: string | null;
  cancelled_by_name?: string | null;
  approvals?: { step: number; name?: string; status?: string; decided_by?: string | null; comment?: string | null; decided_at?: string | null }[];
  roster_impact?: BeImpact | null;
  excluded_dates?: { date: string; reason: string }[];
  can_cancel?: boolean;
  can_decide?: boolean;
  workflow?: { status: string; current_step?: number; steps: { step: number; name?: string; status?: string; decided_by?: string | null; decided_by_name?: string | null; comment?: string | null; decided_at?: string | null }[] } | null;
  created_at: string;
  updated_at: string;
}
interface BeCalendar {
  id: string;
  facility_id: string | null;
  year: number;
  name: string;
  holidays: { date: string; name: string; type: string; optional: boolean }[];
  active: boolean;
  version?: number;
}
interface BeCompOff {
  id: string;
  employee_id: string;
  employee?: BeBrief | null;
  type_code: string;
  work_date: string;
  earned_on: string;
  days: Num;
  redeemed_days?: Num;
  expiry?: string | null;
  status: string;
  reason?: string | null;
  requested_by?: string | null;
  decided_by?: string | null;
  redemptions?: { at?: string }[];
  created_at: string;
}
interface BeEncashment {
  id: string;
  employee_id: string;
  employee?: BeBrief | null;
  leave_type_code: string;
  days: Num;
  source: 'year_end' | 'exit';
  status: 'pending' | 'approved' | 'rejected' | 'paid';
  rate_basis?: string | null;
  requested_by?: string | null;
  approved_by?: string | null;
  decided_by?: string | null;
  comment?: string | null;
  created_at: string;
}

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */
type Dicts = Awaited<ReturnType<typeof orgDictionaries>>;

const toRef = (id: string, b: BeBrief | null | undefined, d: Dicts): EmployeeRef | null =>
  b
    ? {
        id,
        employee_code: b.employee_code ?? '',
        name: b.name,
        department: b.department_id ? d.dept.get(b.department_id)?.name : undefined,
        designation: b.designation_id ? d.desig.get(b.designation_id)?.name : undefined,
        photo_url: null,
      }
    : null;

let typesCache: { at: number; p: Promise<BeLeaveType[]> } | null = null;
function beTypes(fresh = false) {
  if (fresh || !typesCache || Date.now() - typesCache.at > 60_000) {
    const p = http.get<BeLeaveType[]>('/leave/types', { params: { include_inactive: true } }).then((r) => r.data);
    typesCache = { at: Date.now(), p };
    p.catch(() => (typesCache = null));
  }
  return typesCache.p;
}
const typeMap = async () => new Map((await beTypes()).map((t) => [t.code, t]));

/** Backend validation (4xx with an error code) → preview issue instead of a thrown error. */
function businessError(e: unknown): { code: string; message: string } | null {
  const ax = e as AxiosError<ApiErrorBody>;
  const s = ax?.response?.status;
  const body = ax?.response?.data?.error;
  if (!body || !s || s === 401 || s === 403 || s === 404 || s >= 500) return null;
  return { code: body.code, message: body.message };
}

/* ------------------------------------------------------------------ */
/* Types & policies                                                    */
/* ------------------------------------------------------------------ */
const fromBeType = (t: BeLeaveType): LeaveType => ({
  id: t.id,
  code: t.code,
  name: t.name,
  paid: t.paid,
  encashable: t.encashable,
  half_day_allowed: t.half_day_allowed,
  confidential: !!t.sensitive,
  facility_scope: t.facility_scope?.length ? t.facility_scope : null,
  color: t.color || (t.is_comp_off ? 'teal' : t.paid ? 'blue' : 'gray'),
  status: t.active === false ? 'inactive' : 'active',
  created_at: t.created_at ?? '',
  updated_at: t.updated_at ?? '',
});

export async function listTypes(): Promise<LeaveType[]> {
  return (await beTypes(true)).map(fromBeType);
}

export async function saveType(v: { id?: string; data: Partial<LeaveTypeInput> }): Promise<LeaveType> {
  const d = v.data;
  const common = {
    name: d.name,
    paid: d.paid,
    encashable: d.encashable,
    half_day_allowed: d.half_day_allowed,
    sensitive: d.confidential,
    facility_scope: d.facility_scope === undefined ? undefined : d.facility_scope ?? [],
    color: d.color,
  };
  let saved: BeLeaveType;
  if (v.id) {
    saved = (await http.patch<BeLeaveType>(`/leave/types/${v.id}`, { ...common, active: d.status ? d.status === 'active' : undefined })).data;
  } else {
    saved = (await http.post<BeLeaveType>('/leave/types', { code: d.code, ...common })).data;
    if (d.status === 'inactive') saved = (await http.patch<BeLeaveType>(`/leave/types/${saved.id}`, { active: false })).data;
  }
  typesCache = null;
  return fromBeType(saved);
}

/** The version in effect today per type (group-wide preferred), else the latest future version. */
function currentPolicies(rows: BePolicy[]): BePolicy[] {
  const today = dayjs().format('YYYY-MM-DD');
  const byType = new Map<string, BePolicy[]>();
  rows.filter((p) => p.active).forEach((p) => byType.set(p.type_code, [...(byType.get(p.type_code) ?? []), p]));
  const rank = (p: BePolicy) => `${p.facility_id ? 0 : 1}|${p.effective_from}|${String(p.version).padStart(6, '0')}`;
  return [...byType.values()].map((list) => {
    const inEffect = list.filter((p) => p.effective_from <= today).sort((a, b) => rank(b).localeCompare(rank(a)));
    return inEffect[0] ?? list.sort((a, b) => rank(b).localeCompare(rank(a)))[0]!;
  });
}

async function fromBePolicy(p: BePolicy, d?: Dicts): Promise<LeavePolicy> {
  const dicts = d ?? (await orgDictionaries());
  const t = (await typeMap()).get(p.type_code);
  const ent = num(p.entitlement);
  return {
    id: p.id,
    type_code: p.type_code,
    entitlement: ent,
    accrual: { method: p.accrual?.method ?? 'none', rate: p.accrual?.method === 'monthly' ? Math.round((ent / 12) * 100) / 100 : ent, pro_rata: !!p.accrual?.prorate, start_from: p.accrual?.start ?? 'doj' },
    carry_forward_cap: num(p.carry_forward_cap),
    encashable: !!p.encashment?.enabled,
    encash_max_days: num(p.encashment?.max_days_year_end),
    eligibility: {
      grades: (p.eligibility?.grades ?? []).map((g) => dicts.grade.get(g)?.code ?? g),
      employment_types: p.eligibility?.employment_types ?? [],
      genders: p.eligibility?.genders ?? [],
      min_tenure_days: p.eligibility?.min_tenure_days ?? 0,
      exclude_probation: !!p.eligibility?.exclude_probation,
    },
    min_notice_days: p.min_notice_days ?? 0,
    max_days_per_request: p.max_consecutive_days == null ? null : num(p.max_consecutive_days),
    allow_negative: !!p.negative_balance_allowed,
    negative_limit: num(p.negative_limit),
    docs_required: p.docs_required_after_days !== null && p.docs_required_after_days !== undefined,
    docs_required_after_days: num(p.docs_required_after_days),
    half_day_allowed: p.half_day_allowed ?? t?.half_day_allowed ?? false,
    count_calendar_days: !!p.count_holidays && !!p.count_weekly_offs,
    effective_from: p.effective_from,
    version: p.version ?? 1,
    updated_at: p.updated_at ?? '',
  };
}

export async function listPolicies(): Promise<LeavePolicy[]> {
  const [rows, d] = await Promise.all([http.get<BePolicy[]>('/leave/policies').then((r) => r.data), orgDictionaries()]);
  return Promise.all(currentPolicies(rows).map((p) => fromBePolicy(p, d)));
}

export async function findPolicyId(code: string): Promise<string | undefined> {
  return (await listPolicies()).find((p) => p.type_code === code)?.id;
}

/** Save = a new effective-dated version (backend never edits a version already in effect). */
export async function savePolicy(v: { id?: string; data: Partial<LeavePolicyInput> }): Promise<LeavePolicy> {
  const d = v.data;
  const dicts = await orgDictionaries();
  const code2id = new Map([...dicts.grade.values()].map((g) => [g.code, g.id]));
  const prev = v.id ? (await http.get<BePolicy[]>('/leave/policies', { params: { type_code: d.type_code } })).data.find((p) => p.id === v.id) : undefined;
  const enc = { ...(prev?.encashment ?? { enabled: false }) };
  enc.enabled = !!d.encashable;
  if (d.encashable) {
    enc.on_year_end = true;
    enc.on_exit = enc.on_exit ?? true;
    enc.max_days_year_end = d.encash_max_days ?? enc.max_days_year_end ?? null;
    enc.payroll_component = enc.payroll_component || 'LEAVE_ENCASHMENT';
  }
  const today = dayjs().format('YYYY-MM-DD');
  // an edit whose date was left unchanged takes effect today (history is never rewritten)
  const effectiveFrom = !d.effective_from || (prev && d.effective_from <= prev.effective_from && prev.effective_from <= today) ? today : d.effective_from;
  const body = {
    type_code: d.type_code,
    facility_id: prev?.facility_id ?? null,
    effective_from: effectiveFrom,
    entitlement: d.entitlement ?? 0,
    entitlement_overrides: prev?.entitlement_overrides ?? { grade: {}, employment_type: {} },
    accrual: { method: d.accrual?.method ?? 'none', start: d.accrual?.start_from ?? 'doj', prorate: d.accrual?.pro_rata ?? true, probation_gate: prev?.accrual?.probation_gate ?? false },
    carry_forward_cap: d.carry_forward_cap ?? null,
    lapse_excess: prev?.lapse_excess ?? true,
    max_balance: prev?.max_balance ?? null,
    encashment: enc,
    eligibility: { ...(d.eligibility ?? { grades: [], employment_types: [], genders: [], min_tenure_days: 0, exclude_probation: false }), grades: (d.eligibility?.grades ?? []).map((c) => code2id.get(c) ?? c) },
    min_notice_days: d.min_notice_days ?? 0,
    max_consecutive_days: d.max_days_per_request || null,
    half_day_allowed: d.half_day_allowed ?? null,
    negative_balance_allowed: !!d.allow_negative,
    negative_limit: d.allow_negative ? d.negative_limit ?? 0 : 0,
    docs_required_after_days: d.docs_required ? d.docs_required_after_days ?? 0 : null,
    count_holidays: d.count_calendar_days ? true : prev?.count_holidays && !d.count_calendar_days ? null : prev?.count_holidays ?? null,
    count_weekly_offs: d.count_calendar_days ? true : prev?.count_weekly_offs && !d.count_calendar_days ? null : prev?.count_weekly_offs ?? null,
    blackout_dates: prev?.blackout_dates ?? [],
    hide_reason_from_approvers: prev?.hide_reason_from_approvers ?? null,
  };
  const saved = (await http.post<BePolicy>('/leave/policies', body)).data;
  return fromBePolicy(saved, dicts);
}

/* ------------------------------------------------------------------ */
/* Balances & ledger                                                   */
/* ------------------------------------------------------------------ */
const fromBeBalance = (b: BeBalance): LeaveBalance => {
  const r = b.by_reason ?? {};
  const balance = num(b.balance);
  const pending = num(b.pending);
  return {
    type_code: b.type_code,
    type_name: b.name,
    color: b.color || (b.type_code === 'CO' ? 'teal' : b.paid ? 'blue' : 'gray'),
    paid: b.paid,
    half_day_allowed: b.half_day_allowed ?? true,
    balance,
    accrued: num(r.accrual) + num(r.adjust),
    used: -(num(r.leave) + num(r.cancel)),
    pending,
    available: b.available === null || b.available === undefined ? balance - pending : num(b.available),
    carried_forward: num(r.carryforward),
    entitlement: num(b.entitlement),
    eligible: b.eligible ?? true,
    ineligible_reason: b.ineligible_reason ?? null,
    allow_negative: !!b.allow_negative,
    negative_limit: num(b.negative_limit),
    as_of: b.as_of ?? dayjs().toISOString(),
  };
};

export async function myBalances(): Promise<LeaveBalance[]> {
  return (await http.get<{ balances: BeBalance[] }>('/leave/balances/me')).data.balances.map(fromBeBalance);
}
export async function employeeBalances(employeeId: string): Promise<LeaveBalance[]> {
  return (await http.get<{ balances: BeBalance[] }>(`/leave/balances/${employeeId}`)).data.balances.map(fromBeBalance);
}

const LEDGER_REASONS = new Set<LedgerReason>(['accrual', 'leave', 'cancel', 'adjust', 'carryforward', 'lapse', 'encash', 'compoff']);
export async function ledger(employeeId: string, typeCode?: string): Promise<Paginated<LedgerEntry>> {
  const { data } = await http.get<BePage<BeLedger>>('/leave/ledger', { params: { employee_id: employeeId, type_code: typeCode || undefined, page_size: 200 } });
  // running balance per type, oldest first (complete only when the page holds the whole history)
  const complete = data.total <= data.items.length;
  const run: Record<string, number> = {};
  const after = new Map<string, number>();
  [...data.items].reverse().forEach((l) => {
    run[l.type_code] = Math.round(((run[l.type_code] ?? 0) + num(l.delta)) * 100) / 100;
    after.set(l.id, run[l.type_code]!);
  });
  return mapPage(data, (l) => ({
    id: l.id,
    employee_id: l.employee_id,
    type_code: l.type_code,
    delta: num(l.delta),
    reason: (l.note?.startsWith('Comp-off') ? 'compoff' : LEDGER_REASONS.has(l.reason as LedgerReason) ? l.reason : 'adjust') as LedgerReason,
    note: l.note ?? undefined,
    ref: l.ref ?? null,
    timestamp: l.timestamp,
    actor: l.actor_name ?? (l.actor ? '—' : 'System'),
    balance_after: complete ? after.get(l.id) : undefined,
  }));
}

export async function adjustBalance(v: { employee_id: string; type_code: string; delta: number; reason: string }) {
  return (await http.post('/leave/balance-adjust', { employee_id: v.employee_id, leave_type_code: v.type_code, delta: v.delta, reason: v.reason })).data;
}

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */
const hhmm = (iso?: string | null) => (iso ? dayjs(iso).format('HH:mm') : '');

export function toImpactView(ri?: BeImpact | null): RosterImpactView {
  if (!ri) return { shifts: [], below_min: [], warnings: [], has_roster: false };
  const cov = new Map(ri.coverage.map((c) => [`${c.date}|${c.shift_code ?? ''}`, c]));
  const shifts = ri.shifts.map((s) => {
    const c = cov.get(`${s.date}|${s.shift_code ?? ''}`);
    const state: 'ok' | 'warning' | 'below_min' | 'none' = !c ? 'none' : c.below_min ? 'below_min' : c.after_leave === c.required ? 'warning' : 'ok';
    return {
      assignment_id: s.assignment_id,
      roster_id: '',
      roster_status: 'published' as const,
      date: s.date,
      shift_code: s.shift_code ?? '',
      shift_name: s.shift_code ?? 'Shift',
      time: s.start_at ? `${hhmm(s.start_at)}–${hhmm(s.end_at)}` : '',
      coverage_after: { state, required: c?.required ?? 0, assigned: c?.after_leave ?? 0 },
    };
  });
  return { shifts, below_min: shifts.filter((s) => s.coverage_after.state === 'below_min'), warnings: shifts.filter((s) => s.coverage_after.state === 'warning'), has_roster: ri.has_roster };
}

function fromBeRequest(r: BeRequest, types: Map<string, BeLeaveType>, d: Dicts): LeaveRequest & { can_cancel: boolean } {
  const lastComment = [...(r.approvals ?? [])].reverse().find((a) => a.comment)?.comment ?? null;
  return {
    id: r.id,
    employee_id: r.employee_id,
    employee: toRef(r.employee_id, r.employee, d),
    type_code: r.leave_type_code,
    type_name: types.get(r.leave_type_code)?.name ?? r.leave_type_code,
    start_date: r.from_date,
    end_date: r.to_date,
    days: num(r.days),
    half_day: !!r.half_day,
    half_day_part: r.half_day_session ?? null,
    reason: r.reason_hidden ? 'Confidential — hidden as per leave policy' : r.reason ?? '',
    reason_masked: !!r.reason_hidden,
    attachment_id: r.attachment_file_ids?.[0] ?? null,
    attachment_name: r.attachment_file_ids?.length ? 'Supporting document' : r.reason_hidden ? null : null,
    status: r.status,
    approval_id: r.workflow_instance_id ?? null,
    approver_id: r.approver?.employee_id ?? null,
    approver: r.approver ? { id: r.approver.employee_id ?? r.approver.user_ids[0] ?? '', employee_code: '', name: r.approver.name } : null,
    applied_by: r.applied_by ?? null,
    decision_comment: r.rejection_reason ?? (r.status === 'cancelled' ? r.cancel_reason ?? null : lastComment),
    decided_by: r.decided_by ?? null,
    decided_at: r.decided_at ?? null,
    roster_impact: { shifts_released: r.roster_impact?.shifts_released ?? [] },
    excluded_dates: r.excluded_dates ?? [],
    created_at: r.created_at,
    updated_at: r.updated_at,
    can_cancel: !!r.can_cancel,
  };
}

const WARNING_TEXT: Record<string, (w: Record<string, unknown>) => string> = {
  CONCURRENCY_LIMIT: (w) => `Department already has ${w.on_leave} staff on leave on ${dayjs(String(w.date)).format('DD MMM')}.`,
  COVERAGE_BELOW_MIN: (w) => `${w.count} rostered shift(s) would fall below minimum coverage.`,
};

function applyBody(v: ApplyInput, fileIds: string[] = []) {
  return {
    employee_id: v.employee_id || undefined,
    leave_type_code: v.type_code,
    from_date: v.start_date,
    to_date: v.end_date,
    half_day: !!v.half_day,
    half_day_session: v.half_day ? v.half_day_part ?? 'first' : null,
    reason: v.reason || null,
    attachment_file_ids: fileIds,
  };
}

export async function preview(v: ApplyInput): Promise<LeavePreview> {
  const bal = (await (v.employee_id ? employeeBalances(v.employee_id) : myBalances()).catch(() => [] as LeaveBalance[])).find((b) => b.type_code === v.type_code);
  const empty: LeavePreview = { days: 0, calendar_days: 0, excluded: [], balance_before: bal?.available ?? 0, balance_after: bal?.available ?? 0, docs_required: false, half_day_allowed: bal?.half_day_allowed ?? false, errors: [], warnings: [], impact: toImpactView(null) };
  try {
    const { data } = await http.post<{ days: Num; unpaid: boolean; available: Num | null; counted_dates: string[]; excluded_dates: { date: string; reason: string }[]; warnings: Record<string, unknown>[]; roster_impact: BeImpact; docs_required?: boolean }>(
      '/leave/requests/preview',
      applyBody(v),
    );
    const days = num(data.days);
    const before = data.available === null || data.available === undefined ? 0 : num(data.available);
    const warnings = (data.warnings ?? []).map((w) => ({ code: String(w.code), message: WARNING_TEXT[String(w.code)]?.(w) ?? String(w.code) }));
    if (data.unpaid) warnings.push({ code: 'LOP', message: 'Leave Without Pay is unpaid — these days will be treated as loss of pay.' });
    else if (before - days < 0) warnings.push({ code: 'NEGATIVE_BALANCE', message: `Your balance will go negative (${before - days}). It will be adjusted against future accruals.` });
    if (v.start_date < dayjs().format('YYYY-MM-DD')) warnings.push({ code: 'BACK_DATED', message: 'This is back-dated leave; it will need approval and may be checked against attendance.' });
    return {
      ...empty,
      days,
      calendar_days: (data.counted_dates?.length ?? 0) + (data.excluded_dates?.length ?? 0),
      excluded: data.excluded_dates ?? [],
      balance_before: before,
      balance_after: data.unpaid ? 0 : Math.round((before - days) * 100) / 100,
      docs_required: !!data.docs_required,
      warnings,
      impact: toImpactView(data.roster_impact),
    };
  } catch (e) {
    const issue = businessError(e);
    if (!issue) throw e;
    return { ...empty, errors: [issue] };
  }
}

export async function apply(v: ApplyInput) {
  const fileIds: string[] = [];
  if (v.attachment_file) {
    const fd = new FormData();
    fd.append('file', v.attachment_file);
    const up = await http.post<{ file_id: string }>('/leave/attachments', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
    fileIds.push(up.data.file_id);
  }
  return (await http.post('/leave/requests', { ...applyBody(v, fileIds), client_request_id: crypto.randomUUID() })).data;
}

export async function myRequests(status?: string): Promise<Paginated<LeaveRequest & { can_cancel: boolean }>> {
  const [{ data }, types, d] = await Promise.all([
    http.get<BePage<BeRequest>>('/leave/requests/mine', { params: { status: status || undefined, page_size: 100 } }),
    typeMap(),
    orgDictionaries(),
  ]);
  return mapPage(data, (r) => fromBeRequest(r, types, d));
}

type QueueRow = LeaveRequest & { shift_count: number; coverage_risk: 'ok' | 'warning' | 'below_min'; can_decide: boolean };
const toQueueRow = (r: BeRequest, types: Map<string, BeLeaveType>, d: Dicts, canDecide: boolean): QueueRow => {
  const imp = toImpactView(r.roster_impact);
  return {
    ...fromBeRequest(r, types, d),
    shift_count: imp.shifts.length,
    coverage_risk: (r.roster_impact?.below_min_count ?? 0) > 0 ? 'below_min' : imp.warnings.length ? 'warning' : 'ok',
    can_decide: canDecide,
  };
};

/** Approvals screen: "awaiting my decision" = backend queue; other tabs = scoped request list. */
export async function queue(params: { status?: string; scope?: string; q?: string; type_code?: string; page?: number; page_size?: number }): Promise<Paginated<QueueRow>> {
  const status = params.status ?? 'pending';
  const page = params.page ?? 1;
  const pageSize = params.page_size ?? 20;
  const [types, d] = await Promise.all([typeMap(), orgDictionaries()]);
  const match = (r: QueueRow) =>
    (!params.type_code || r.type_code === params.type_code) &&
    (!params.q || `${r.employee?.name ?? ''} ${r.employee?.employee_code ?? ''}`.toLowerCase().includes(params.q.toLowerCase()));
  if (status === 'pending' && params.scope !== 'all') {
    const rows = (await http.get<BeRequest[]>('/leave/requests/queue')).data.map((r) => toQueueRow(r, types, d, r.can_decide ?? true)).filter(match);
    return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, page_size: pageSize };
  }
  if (params.q || status === 'pending') {
    // client-side search / merge: the whole scoped list for this status (+ items routed to me from outside my scope)
    const [{ data }, routed] = await Promise.all([
      http.get<BePage<BeRequest>>('/leave/requests', { params: { status, leave_type_code: params.type_code || undefined, page_size: 200, sort: status === 'pending' ? 'from_date' : '-updated_at' } }),
      status === 'pending' ? http.get<BeRequest[]>('/leave/requests/queue').then((r) => r.data) : Promise.resolve([] as BeRequest[]),
    ]);
    const seen = new Set(data.items.map((r) => r.id));
    const rows = [...data.items, ...routed.filter((r) => !seen.has(r.id))]
      .map((r) => toQueueRow(r, types, d, !!r.can_decide || routed.some((x) => x.id === r.id)))
      .filter(match)
      .sort((a, b) => (status === 'pending' ? a.start_date.localeCompare(b.start_date) : 0));
    return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, page_size: pageSize };
  }
  const { data } = await http.get<BePage<BeRequest>>('/leave/requests', { params: { status, leave_type_code: params.type_code || undefined, page, page_size: pageSize, sort: status === 'pending' ? 'from_date' : '-updated_at' } });
  return mapPage(data, (r) => toQueueRow(r, types, d, !!r.can_decide));
}

export async function requestDetail(id: string): Promise<LeaveRequestDetail> {
  const [{ data: r }, types, d] = await Promise.all([http.get<BeRequest>(`/leave/requests/${id}`), typeMap(), orgDictionaries()]);
  const base = fromBeRequest(r, types, d);
  const balance = (await employeeBalances(r.employee_id).catch(() => [] as LeaveBalance[])).find((b) => b.type_code === r.leave_type_code) ?? null;
  const fmt = (ts?: string | null) => (ts ? dayjs(ts).format('DD MMM YYYY, hh:mm A') : '');
  const history: LeaveRequestDetail['history'] = [{ id: 'applied', title: `Applied by ${r.applied_by_name ?? r.employee?.name ?? '—'}`, meta: fmt(r.created_at) }];
  (r.workflow?.steps ?? []).forEach((s) => {
    if (s.status === 'approved' || s.status === 'rejected')
      history.push({ id: `s${s.step}`, title: `${s.status === 'rejected' ? 'Rejected' : 'Approved'} by ${s.decided_by_name ?? '—'}${s.name ? ` (${s.name})` : ''}`, meta: `${fmt(s.decided_at)}${s.comment ? ` · “${s.comment}”` : ''}`, tone: s.status === 'rejected' ? 'red' : 'green' });
  });
  if (r.status === 'pending') history.push({ id: 'pending', title: `Awaiting ${r.approver?.name || 'approver'}`, meta: 'Pending decision', tone: 'amber' });
  if (r.status === 'cancelled') history.push({ id: 'cancelled', title: `Cancelled${r.cancelled_by_name ? ` by ${r.cancelled_by_name}` : ''}`, meta: `${fmt(r.cancelled_at ?? r.updated_at)}${r.cancel_reason ? ` · “${r.cancel_reason}”` : ''}`, tone: 'red' });
  return { ...base, balance, impact: toImpactView(r.roster_impact), can_decide: !!r.can_decide, can_cancel: !!r.can_cancel, history };
}

export async function approve(v: { id: string; comment?: string }) {
  return (await http.post(`/leave/requests/${v.id}/approve`, { comment: v.comment || null })).data;
}
export async function reject(v: { id: string; reason: string }) {
  return (await http.post(`/leave/requests/${v.id}/reject`, { comment: v.reason })).data;
}
export async function cancel(v: { id: string; reason?: string }): Promise<{ shifts_restored: number }> {
  await http.post(`/leave/requests/${v.id}/cancel`, { reason: v.reason && v.reason.trim().length >= 3 ? v.reason : 'Withdrawn by the employee' });
  return { shifts_restored: 0 }; // Shifts restores released shifts asynchronously (leave.cancelled event)
}

/* ------------------------------------------------------------------ */
/* Team calendar                                                       */
/* ------------------------------------------------------------------ */
const CONCURRENCY_LIMIT: Record<string, number> = { nurse: 2, doctor: 2, technician: 2 };

export async function teamCalendar(params: { from: string; to: string; department_id?: string }): Promise<TeamCalendar> {
  const [{ data }, types, d] = await Promise.all([
    http.get<{
      entries: { id?: string; employee_id: string; employee?: string; employee_code?: string; department_id?: string; designation_id?: string; from_date: string; to_date: string; half_day: boolean; leave_type_code?: string; status?: 'approved' | 'pending' }[];
      holidays?: TeamCalendar['holidays'];
    }>('/leave/calendar/team', { params: { date_from: params.from, date_to: params.to, department_id: params.department_id || undefined, include_pending: true } }),
    typeMap(),
    orgDictionaries(),
  ]);
  const entries: TeamCalendar['entries'] = data.entries.map((e, i) => {
    const t = e.leave_type_code ? types.get(e.leave_type_code) : undefined;
    const desig = e.designation_id ? d.desig.get(e.designation_id) : undefined;
    return {
      employee: toRef(e.employee_id, { name: e.employee ?? '', employee_code: e.employee_code, department_id: e.department_id, designation_id: e.designation_id }, d)!,
      cadre: desig?.category ?? 'other',
      department_id: e.department_id ?? '',
      request_id: e.id ?? `${e.employee_id}-${i}`,
      type_code: e.leave_type_code ?? 'LEAVE',
      type_name: t?.name ?? 'Leave',
      color: t ? fromBeType(t).color : 'gray',
      status: e.status ?? 'approved',
      start_date: e.from_date,
      end_date: e.to_date,
      half_day: e.half_day,
    };
  });
  const counts = new Map<string, number>();
  entries.forEach((en) => {
    for (let x = dayjs(en.start_date < params.from ? params.from : en.start_date); !x.isAfter(dayjs(en.end_date > params.to ? params.to : en.end_date)); x = x.add(1, 'day')) {
      const k = `${x.format('YYYY-MM-DD')}|${en.department_id}|${en.cadre}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  });
  const concurrency: TeamCalendar['concurrency'] = [];
  counts.forEach((n, k) => {
    const [date, dep, cadre] = k.split('|') as [string, string, string];
    const limit = CONCURRENCY_LIMIT[cadre] ?? 3;
    if (n >= limit) concurrency.push({ date, department_id: dep, department: d.dept.get(dep)?.name ?? dep, cadre, count: n, limit });
  });
  return { from: params.from, to: params.to, entries, concurrency: concurrency.sort((a, b) => a.date.localeCompare(b.date)), holidays: data.holidays ?? [] };
}

/* ------------------------------------------------------------------ */
/* Holidays (calendar documents flattened to rows) + weekly-offs       */
/* ------------------------------------------------------------------ */
const holidayId = (calendarId: string, date: string) => `${calendarId}:${date}`;
const splitHolidayId = (id: string) => {
  const i = id.lastIndexOf(':');
  return { calendarId: id.slice(0, i), date: id.slice(i + 1) };
};
type HolidayItem = { date: string; name: string; type: string; optional: boolean };
const toItem = (h: { date: string; name: string; type?: string }): HolidayItem => ({ date: h.date, name: h.name, type: h.type === 'optional' ? 'optional' : 'public', optional: h.type === 'optional' });

export async function listHolidays(facilityId: string, year?: number): Promise<Holiday[]> {
  const y = year ?? dayjs().year();
  const cals = (await http.get<BeCalendar[]>('/holidays', { params: { facility_id: facilityId, year: y } })).data;
  const byDate = new Map<string, Holiday>();
  // group-wide first so a facility-specific entry on the same date wins
  [...cals].sort((a, b) => (a.facility_id ? 1 : 0) - (b.facility_id ? 1 : 0)).forEach((c) =>
    c.holidays.forEach((h) => byDate.set(h.date, { id: holidayId(c.id, h.date), facility_id: c.facility_id ?? facilityId, year: c.year, date: h.date, name: h.name, type: h.optional ? 'optional' : 'public' })),
  );
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

async function patchCalendar(calendarId: string, edit: (items: HolidayItem[]) => HolidayItem[]) {
  const cal = (await http.get<BeCalendar>(`/holidays/${calendarId}`)).data;
  const items = edit(cal.holidays.map((h) => ({ date: h.date, name: h.name, type: h.type, optional: h.optional })));
  return (await http.patch<BeCalendar>(`/holidays/${calendarId}`, { holidays: items, version: cal.version })).data;
}

export async function saveHoliday(v: { id?: string; data: Partial<Holiday> }) {
  const h = v.data;
  if (v.id) {
    const { calendarId, date } = splitHolidayId(v.id);
    const sameYear = !h.date || h.date.slice(0, 4) === date.slice(0, 4);
    if (sameYear) return patchCalendar(calendarId, (items) => [...items.filter((x) => x.date !== date), toItem({ date: h.date ?? date, name: h.name ?? '', type: h.type })]);
    await patchCalendar(calendarId, (items) => items.filter((x) => x.date !== date)); // moved to another year
  }
  if (!h.facility_id || !h.date) throw new Error('Facility and date are required');
  const year = Number(h.date.slice(0, 4));
  const cals = (await http.get<BeCalendar[]>('/holidays', { params: { facility_id: h.facility_id, year, include_group: false } })).data;
  const own = cals.find((c) => c.facility_id === h.facility_id);
  if (own) {
    if (own.holidays.some((x) => x.date === h.date)) {
      const err = new Error(`A holiday already exists on ${h.date} for this facility.`) as Error & { response?: unknown };
      err.response = { status: 409, data: { error: { code: 'DUPLICATE_HOLIDAY', message: err.message } } };
      throw err;
    }
    return patchCalendar(own.id, (items) => [...items, toItem({ date: h.date!, name: h.name ?? '', type: h.type })]);
  }
  return (await http.post('/holidays', { facility_id: h.facility_id, year, name: `Holidays ${year}`, holidays: [toItem({ date: h.date, name: h.name ?? '', type: h.type })] })).data;
}

export async function deleteHoliday(id: string) {
  const { calendarId, date } = splitHolidayId(id);
  await patchCalendar(calendarId, (items) => items.filter((x) => x.date !== date));
  return { ok: true };
}

export async function listWeeklyOffs(facilityId?: string): Promise<WeeklyOffPattern[]> {
  return (await http.get<WeeklyOffPattern[]>('/holidays/weekly-offs', { params: { facility_id: facilityId || undefined } })).data;
}
export async function saveWeeklyOff(v: { id?: string; data: Partial<WeeklyOffPattern> }) {
  const { id: _id, ...d } = v.data;
  if (v.id) return (await http.patch<WeeklyOffPattern>(`/holidays/weekly-offs/${v.id}`, { name: d.name, applies_to: d.applies_to, days: d.days, shift_aware: d.shift_aware, status: d.status })).data;
  return (await http.post<WeeklyOffPattern>('/holidays/weekly-offs', { name: d.name, facility_id: d.facility_id, applies_to: d.applies_to ?? 'all', days: d.days, shift_aware: d.shift_aware ?? true })).data;
}

/* ------------------------------------------------------------------ */
/* Comp-off                                                            */
/* ------------------------------------------------------------------ */
const CO_STATUS: Record<string, CompOff['status']> = { credited: 'earned', partially_redeemed: 'earned', redeemed: 'redeemed', expired: 'expired', pending: 'pending', rejected: 'rejected' };
const CO_FILTER: Record<string, string> = { earned: 'credited,partially_redeemed', redeemed: 'redeemed', expired: 'expired', pending: 'pending', rejected: 'rejected' };

export async function listCompOffs(params: { mine?: boolean; status?: string; employee_id?: string }): Promise<Paginated<CompOff>> {
  const [{ data }, d] = await Promise.all([
    http.get<BePage<BeCompOff>>('/comp-offs', { params: { page_size: 100, mine: params.mine || undefined, employee_id: params.employee_id, status: params.status ? CO_FILTER[params.status] ?? params.status : undefined } }),
    orgDictionaries(),
  ]);
  return mapPage(data, (c) => ({
    id: c.id,
    employee_id: c.employee_id,
    employee: toRef(c.employee_id, c.employee, d),
    earned_on: c.work_date,
    earned_ref: c.reason || (c.earned_on === 'holiday' ? 'Holiday worked' : 'Weekly-off worked'),
    days: num(c.days),
    expiry: c.expiry ?? '',
    status: CO_STATUS[c.status] ?? 'pending',
    granted_by: c.decided_by ?? c.requested_by ?? '',
    redeemed_at: c.redemptions?.length ? c.redemptions[c.redemptions.length - 1]!.at ?? null : null,
    created_at: c.created_at,
  }));
}

/** "Grant" = request on the employee's behalf (verified against attendance) + approve when allowed (compoff.approve). */
export async function grantCompOff(v: { employee_id: string; earned_on: string; earned_ref: string; days: number }) {
  const co = (await http.post<BeCompOff>('/comp-offs', { employee_id: v.employee_id, work_date: v.earned_on, days: v.days, reason: v.earned_ref })).data;
  try {
    return (await http.post<BeCompOff>(`/comp-offs/${co.id}/decide`, { approve: true, comment: v.earned_ref })).data;
  } catch (e) {
    if ((e as AxiosError)?.response?.status === 403) {
      await http.post(`/comp-offs/${co.id}/recommend`).catch(() => undefined); // manager: recommended, HR credits
      return co;
    }
    throw e;
  }
}

/** Redeem = apply the comp-off leave type for that date (backend consumes credits FIFO on approval). */
export async function redeemCompOff(v: { id: string; date: string }) {
  const co = (await http.get<BePage<BeCompOff>>('/comp-offs', { params: { mine: true, page_size: 200 } })).data.items.find((x) => x.id === v.id);
  const remaining = co ? num(co.days) - num(co.redeemed_days) : 1;
  return apply({ type_code: co?.type_code ?? 'CO', start_date: v.date, end_date: v.date, half_day: remaining < 1, half_day_part: remaining < 1 ? 'first' : null, reason: `Redeeming comp-off earned on ${co?.work_date ?? ''}`.trim() });
}

/* ------------------------------------------------------------------ */
/* Encashment                                                          */
/* ------------------------------------------------------------------ */
type EncRow = import('./types').Encashment & { rate_per_day: string; amount: string };
export async function listEncashments(status?: string): Promise<Paginated<EncRow>> {
  const [{ data }, d] = await Promise.all([http.get<BePage<BeEncashment>>('/leave/encashments', { params: { status: status || undefined, page_size: 100, sort: '-created_at' } }), orgDictionaries()]);
  return mapPage(data, (e) => ({
    id: e.id,
    employee_id: e.employee_id,
    employee: toRef(e.employee_id, e.employee, d),
    type_code: e.leave_type_code,
    days: num(e.days),
    rate_basis: e.rate_basis === 'gross_per_day' ? 'gross_per_day' : 'basic_per_day',
    reason: e.source,
    status: e.status === 'paid' ? 'approved' : e.status,
    requested_by: e.requested_by ?? '',
    decided_by: e.approved_by ?? e.decided_by ?? null,
    decision_comment: e.comment ?? null,
    created_at: e.created_at,
    rate_per_day: '', // computed by Payroll in the run (rate basis is a payroll input)
    amount: '',
  }));
}
export async function requestEncashment(v: { employee_id?: string; type_code: string; days: number; reason: string }) {
  return (await http.post('/leave/encashments', { employee_id: v.employee_id || undefined, leave_type_code: v.type_code, days: v.days })).data;
}
export async function decideEncashment(v: { id: string; decision: 'approve' | 'reject'; reason?: string }) {
  return (await http.post(`/leave/encashments/${v.id}/${v.decision}`, { comment: v.reason || null })).data;
}

/* ------------------------------------------------------------------ */
/* Reports                                                             */
/* ------------------------------------------------------------------ */
export async function report(key: string, params: { department_id?: string; type_code?: string; year?: number }): Promise<{ key: string; rows: Record<string, string | number>[]; total?: string }> {
  const y = params.year ?? dayjs().year();
  const [{ data }, d] = await Promise.all([
    http.get<Record<string, unknown>[]>(`/leave/reports/${key}`, { params: { department_id: params.department_id, type_code: key === 'liability' ? 'EL' : params.type_code, date_from: `${y}-01-01`, date_to: `${y}-12-31` } }),
    orgDictionaries(),
  ]);
  const who = (r: Record<string, unknown>) => {
    const b = (r.employee ?? {}) as BeBrief;
    return { employee_code: b.employee_code ?? '', name: b.name ?? '', department: (b.department_id && d.dept.get(b.department_id)?.name) || '' };
  };
  if (key === 'balance') {
    const rows = data
      .map((r) => {
        const br = (r.by_reason ?? {}) as Record<string, Num>;
        const bal = num(r.balance as Num);
        const pending = num(r.pending as Num);
        return { ...who(r), type: String(r.type_code), accrued: num(br.accrual) + num(br.adjust), used: -(num(br.leave) + num(br.cancel)), pending, available: Math.round((bal - pending) * 100) / 100 };
      })
      .filter((r) => r.accrued || r.used || r.available);
    return { key, rows };
  }
  if (key === 'availed') return { key, rows: data.map((r) => ({ ...who(r), type: String(r.type_code), requests: Number(r.requests ?? 0), days: num(r.days as Num) })) };
  if (key === 'liability') return { key, rows: data.map((r) => ({ ...who(r), type: String(r.type_code), days: num(r.days as Num), rate_per_day: '', amount: '' })), total: '' };
  return { key, rows: data.map((r) => ({ ...who(r), ...Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v !== 'object')) }) as Record<string, string | number>) };
}
