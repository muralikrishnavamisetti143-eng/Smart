/**
 * Backend (FastAPI app/modules/shifts) record shapes and mappers to the roster module's frontend types.
 * Used only when VITE_USE_MOCK_API=false (see api.ts → viaBackend).
 */
import { http } from '@/lib/http';
import { env } from '@/config/env';
import { dayjs } from '@/lib/utils';
import { orgDictionaries } from '@/api/beShapes';
import type { EmployeeRef } from '@/api/lookups';
import type {
  Assignment,
  AssignmentSource,
  CoverageCell,
  CoverageRule,
  CoverageRuleInput,
  FatigueRules,
  GenerateProposal,
  MyShift,
  OnCallSchedule,
  OpenShift,
  RosterDetail,
  RosterStaff,
  RotationPattern,
  Roster,
  RuleCode,
  RuleIssue,
  Shift,
  ShiftInput,
  ShiftType,
  SwapRequest,
  ValidationResult,
} from './types';

type Dict = Awaited<ReturnType<typeof orgDictionaries>>;

/* ------------------------------------------------ backend shapes ------------------------------------------------ */
export interface BeBrief {
  name: string;
  employee_code?: string | null;
  department_id?: string;
  designation_id?: string;
  facility_id?: string;
}
export interface BeShift {
  id: string;
  code: string;
  name: string;
  type: string;
  blocks: { start: string; end: string }[];
  grace_minutes?: number;
  break_minutes?: number;
  ot_threshold_minutes?: number;
  night_window?: { start: string; end: string } | null;
  differentials?: { kind: string; payroll_component: string }[];
  breaks?: { label: string; minutes: number; paid: boolean }[];
  facility_id?: string | null;
  effective_from: string;
  active: boolean;
  version?: number;
  duration_minutes?: number;
  crosses_midnight?: boolean;
  created_at?: string;
  updated_at?: string;
}
export interface BeCoverageRule {
  id: string;
  department_id: string;
  shift_code: string;
  day_type: CoverageRule['day_type'];
  min_headcount: number;
  skill_mix?: { skill: string; min: number }[];
  nurse_bed_ratio?: number | null;
  effective_from: string;
  created_at?: string;
  updated_at?: string;
}
export interface BeRotation {
  id: string;
  name: string;
  sequence: string[];
  cycle_length: number;
  department_ids?: string[] | null;
  description?: string | null;
  created_at?: string;
}
export interface BeFatigue {
  id: string;
  min_rest_hours: number;
  max_consecutive_nights: number;
  max_weekly_hours: number;
  legal_weekly_hours?: number;
  max_consecutive_days: number;
  overridable?: Partial<FatigueRules['overridable']>;
  updated_at?: string | null;
  updated_by?: string | null;
}
export interface BeRoster {
  id: string;
  department_id: string;
  facility_id: string;
  period_start: string;
  period_end: string;
  name?: string | null;
  status: 'draft' | 'published';
  version?: number;
  published_at?: string | null;
  published_by?: string | null;
  override_reason?: string | null;
  coverage_override?: { reason?: string | null } | null;
  created_at?: string;
  updated_at?: string;
  assignment_count?: number;
  below_min_count?: number;
  staff_count?: number;
}
export interface BeAssignment {
  id: string;
  roster_id: string | null;
  employee_id: string;
  department_id: string;
  date: string;
  type?: 'shift' | 'off';
  shift_code: string;
  status: 'assigned' | 'gap' | 'cancelled';
  source?: string;
  oncall?: boolean;
  minutes?: number;
  is_night?: boolean;
  overrides?: { code: string; message: string; hard: boolean }[];
  override_reason?: string | null;
  released_by_leave?: string | null;
  released_reason?: string | null;
  created_at?: string;
  employee?: BeBrief | null;
}
export interface BeRosterDetail extends BeRoster {
  assignments: BeAssignment[];
  staff: {
    employee_id: string;
    name: string;
    employee_code?: string | null;
    department_id?: string;
    designation_id?: string;
    cadre?: string | null;
    status?: string;
    blocked: boolean;
    blocked_reason?: string | null;
    leave_dates: string[];
  }[];
  holidays: { date: string; name: string }[];
  changes: { at: string; by?: string; kind: string; detail?: Record<string, unknown>; reason?: string | null; actor_name?: string }[];
  can_edit: boolean;
  can_publish: boolean;
  can_override: boolean;
}
export interface BeCoverage {
  date: string;
  shift_code: string;
  required: number;
  assigned: number;
  gap: number;
  skill_gaps: { skill: string; required: number; assigned: number }[];
  ok: boolean;
}
export interface BeIssue {
  code: string;
  message: string;
  severity: 'blocker' | 'warning';
  overridable: boolean;
  date?: string;
  shift_code?: string;
  employee_id?: string;
  employee_name?: string;
  overridden?: boolean;
}
export interface BeValidation {
  blockers: BeIssue[];
  warnings: BeIssue[];
  has_hard_blockers: boolean;
  can_override: boolean;
}
export interface BeProposal {
  id: string;
  roster_id: string;
  mode: 'rotation' | 'auto';
  status: GenerateProposal['status'];
  base_version: number;
  proposed: { employee_id: string; date: string; shift_code: string }[];
  diff: GenerateProposal['diff'];
  unmet: { date: string; shift_code: string; message: string }[];
  explanations: string[];
  created_at: string;
}
export interface BeSwap {
  id: string;
  from_emp: string;
  to_emp: string;
  from_assignment_id: string;
  to_assignment_id: string;
  from_date?: string;
  from_shift?: string;
  to_date?: string;
  to_shift?: string;
  from_employee?: BeBrief | null;
  to_employee?: BeBrief | null;
  department_id: string;
  department_name?: string;
  reason?: string | null;
  status: SwapRequest['status'];
  decision_comment?: string | null;
  history: { at: string; actor: string; action: string; note?: string | null }[];
  validation: { code: string; message: string; hard: boolean }[];
  can_decide: boolean;
  created_at: string;
}
export interface BeOpenShift {
  id: string;
  roster_id: string;
  department_id: string;
  department_name?: string;
  date: string;
  shift_code: string;
  eligibility: { cadre?: string | null; designation_ids?: string[] };
  note?: string | null;
  status: OpenShift['status'];
  volunteers: { employee_id: string; at: string; issues?: string[]; employee?: BeBrief | null }[];
  filled_by?: string | null;
  filled_employee?: BeBrief | null;
  created_by: string;
  created_at: string;
  i_volunteered?: boolean;
}
export interface BeOnCall {
  id: string;
  department_id: string;
  department_name?: string;
  employee_id: string;
  employee?: BeBrief | null;
  date: string;
  window_start: string;
  window_end: string;
  start: string;
  end: string;
  status: OnCallSchedule['status'];
  note?: string | null;
  created_at: string;
}

/* ------------------------------------------------ mappers ------------------------------------------------ */
export const dict = () => orgDictionaries();

export const ref = (id: string, b: BeBrief | null | undefined, d: Dict): EmployeeRef | null =>
  b ? { id, employee_code: b.employee_code ?? '', name: b.name, department: d.dept.get(b.department_id ?? '')?.name, designation: d.desig.get(b.designation_id ?? '')?.name, photo_url: null } : null;

const TYPE_IN: Record<string, ShiftType> = { twelve_hour: '12h' };
const TYPE_OUT: Partial<Record<ShiftType, string>> = { '12h': 'twelve_hour' };

export function fromBeShift(s: BeShift): Shift {
  const [b1, b2] = s.blocks ?? [];
  const brk = s.break_minutes ?? 0;
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    type: (TYPE_IN[s.type] ?? s.type) as ShiftType,
    start: b1?.start ?? '00:00',
    end: b1?.end ?? '00:00',
    second_start: b2?.start ?? null,
    second_end: b2?.end ?? null,
    crosses_midnight: !!s.crosses_midnight,
    grace_minutes: s.grace_minutes ?? 0,
    breaks: s.breaks?.length ? s.breaks : brk ? [{ label: 'Break', minutes: brk, paid: false }] : [],
    night_window: s.night_window ?? null,
    ot_threshold_minutes: s.ot_threshold_minutes ?? 0,
    differential: !!s.differentials?.length,
    differentials: (s.differentials ?? []).filter((x) => x.kind !== 'holiday').map((x) => ({ kind: x.kind as Shift['differentials'][number]['kind'], component_code: x.payroll_component })),
    facility_id: s.facility_id ?? null,
    effective_from: s.effective_from,
    status: s.active ? 'active' : 'inactive',
    version: s.version ?? 1,
    hours: Math.round((((s.duration_minutes ?? 0) - brk) / 60) * 100) / 100,
    created_at: s.created_at ?? '',
    updated_at: s.updated_at ?? s.created_at ?? '',
  };
}

/** Backend lists every effective-dated version (code asc, newest first) — the UI shows the latest per code. */
export const latestShifts = (rows: BeShift[]) => {
  const seen = new Set<string>();
  return rows.filter((s) => {
    const k = `${s.code}|${s.facility_id ?? ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

export function toBeShift(v: Partial<ShiftInput> & { status?: Shift['status'] }) {
  const blocks = v.start && v.end ? [{ start: v.start, end: v.end }, ...(v.second_start && v.second_end ? [{ start: v.second_start, end: v.second_end }] : [])] : undefined;
  const body: Record<string, unknown> = {
    code: v.code,
    name: v.name,
    type: v.type ? (TYPE_OUT[v.type] ?? v.type) : undefined,
    blocks,
    grace_minutes: v.grace_minutes,
    break_minutes: v.breaks ? v.breaks.filter((b) => !b.paid).reduce((a, b) => a + Number(b.minutes || 0), 0) : undefined,
    breaks: v.breaks,
    ot_threshold_minutes: v.ot_threshold_minutes,
    night_window: v.night_window ?? undefined,
    differentials: v.differentials ? (v.differential === false ? [] : v.differentials.map((d) => ({ kind: d.kind, payroll_component: d.component_code }))) : undefined,
    facility_id: v.facility_id === undefined ? undefined : v.facility_id,
    effective_from: v.effective_from,
    active: v.status ? v.status === 'active' : undefined,
  };
  Object.keys(body).forEach((k) => body[k] === undefined && delete body[k]);
  return body;
}

export async function fromBeCoverageRule(r: BeCoverageRule, d: Dict): Promise<CoverageRule & { department_name?: string }> {
  const dep = d.dept.get(r.department_id);
  const desigByCode = new Map([...d.desig.values()].map((x) => [x.code, x]));
  return {
    id: r.id,
    department_id: r.department_id,
    department_name: dep?.name,
    shift_code: r.shift_code,
    day_type: r.day_type,
    min_headcount: r.min_headcount,
    skill_mix: (r.skill_mix ?? []).map((s) => {
      const des = desigByCode.get(s.skill);
      return des ? { label: des.name, designation_ids: [des.id], count: s.min } : { label: s.skill.charAt(0).toUpperCase() + s.skill.slice(1), cadre: s.skill, count: s.min };
    }),
    nurse_bed_ratio: r.nurse_bed_ratio ? `1:${r.nurse_bed_ratio}` : null,
    beds: dep?.bed_count ?? null,
    effective_from: r.effective_from,
    created_at: r.created_at ?? '',
    updated_at: r.updated_at ?? r.created_at ?? '',
  };
}

export function toBeCoverageRule(v: Partial<CoverageRuleInput>, d: Dict) {
  const ratio = v.nurse_bed_ratio && /^\d+:\d+$/.test(v.nurse_bed_ratio) ? v.nurse_bed_ratio.split(':').map(Number) : null;
  return {
    department_id: v.department_id,
    shift_code: v.shift_code,
    day_type: v.day_type,
    min_headcount: v.min_headcount,
    skill_mix: v.skill_mix?.map((s) => ({ skill: s.cadre || d.desig.get(s.designation_ids?.[0] ?? '')?.code || s.label, min: Number(s.count) })),
    nurse_bed_ratio: ratio && ratio[0] ? ratio[1]! / ratio[0] : null,
    effective_from: v.effective_from,
  };
}

export const fromBeRotation = (r: BeRotation): RotationPattern => ({
  id: r.id,
  name: r.name,
  sequence: r.sequence,
  cycle_length: r.cycle_length ?? r.sequence.length,
  department_scope: r.department_ids ?? [],
  description: r.description ?? undefined,
  created_at: r.created_at ?? '',
});

export const toBeRotation = (v: Partial<RotationPattern>) => {
  const b: Record<string, unknown> = { name: v.name, sequence: v.sequence, department_ids: v.department_scope, description: v.description };
  Object.keys(b).forEach((k) => b[k] === undefined && delete b[k]);
  return b;
};

export const fromBeFatigue = (f: BeFatigue): FatigueRules => ({
  id: f.id,
  min_rest_hours: f.min_rest_hours,
  max_consecutive_nights: f.max_consecutive_nights,
  weekly_hour_cap: f.max_weekly_hours,
  legal_weekly_hour_cap: f.legal_weekly_hours ?? f.max_weekly_hours,
  max_consecutive_days: f.max_consecutive_days,
  overridable: { rest: false, consecutive_nights: true, hour_cap: false, coverage: true, ...(f.overridable ?? {}) },
  updated_at: f.updated_at ?? '',
  updated_by: f.updated_by ?? null,
});

export const toBeFatigue = (v: Partial<FatigueRules>) => {
  const b: Record<string, unknown> = {
    min_rest_hours: v.min_rest_hours,
    max_consecutive_nights: v.max_consecutive_nights,
    max_weekly_hours: v.weekly_hour_cap,
    legal_weekly_hours: v.legal_weekly_hour_cap,
    max_consecutive_days: v.max_consecutive_days,
    overridable: v.overridable,
  };
  Object.keys(b).forEach((k) => b[k] === undefined && delete b[k]);
  return b;
};

export const fromBeRoster = (r: BeRoster, d: Dict): Roster => ({
  id: r.id,
  department_id: r.department_id,
  department_name: d.dept.get(r.department_id)?.name,
  facility_id: r.facility_id,
  period_type: dayjs(r.period_end).diff(dayjs(r.period_start), 'day') > 7 ? 'month' : 'week',
  start_date: r.period_start,
  end_date: r.period_end,
  status: r.status,
  version: r.version ?? 1,
  published_at: r.published_at ?? null,
  published_by: r.published_by ?? null,
  override_reason: r.override_reason ?? r.coverage_override?.reason ?? null,
  created_at: r.created_at ?? '',
  updated_at: r.updated_at ?? r.created_at ?? '',
  assignment_count: r.assignment_count,
  below_min_count: r.below_min_count,
  staff_count: r.staff_count,
});

const SOURCE: Record<string, AssignmentSource> = { manual: 'manual', auto: 'auto', rotation: 'auto', swap: 'swap', openshift: 'open_shift', oncall: 'manual' };

export const fromBeAssignment = (a: BeAssignment): Assignment => ({
  id: a.id,
  roster_id: a.roster_id ?? '',
  employee_id: a.employee_id,
  date: a.date,
  shift_code: a.shift_code,
  status: a.status === 'assigned' ? 'scheduled' : 'released',
  source: SOURCE[a.source ?? 'manual'] ?? 'manual',
  oncall: !!a.oncall,
  override_reason: a.override_reason ?? null,
  released_reason: a.released_by_leave ? 'Approved leave' : (a.released_reason ?? null),
  leave_request_id: a.released_by_leave ?? null,
  created_at: a.created_at ?? '',
});

const CODE: Record<string, RuleCode> = { LEAVE_COLLISION: 'ON_LEAVE', FITNESS_BLOCKED: 'BLOCKED', NOT_ROSTERABLE: 'BLOCKED' };

export const fromBeIssue = (i: BeIssue): RuleIssue => ({
  code: (CODE[i.code] ?? i.code) as RuleCode,
  message: i.message,
  severity: i.severity,
  overridable: i.overridable,
  date: i.date,
  shift_code: i.shift_code,
  employee_id: i.employee_id,
  employee_name: i.employee_name,
  overridden: i.overridden,
});

export const fromBeViolation = (v: { code: string; message: string; hard: boolean }): RuleIssue => ({
  code: (CODE[v.code] ?? v.code) as RuleCode,
  message: v.message,
  severity: v.hard ? 'blocker' : 'warning',
  overridable: !v.hard,
});

export const fromBeValidation = (v: BeValidation): ValidationResult => ({
  blockers: v.blockers.map(fromBeIssue),
  warnings: v.warnings.map(fromBeIssue),
  can_override: v.can_override,
  has_hard_blockers: v.has_hard_blockers,
});

export const fromBeCoverage = (c: BeCoverage): CoverageCell => ({
  date: c.date,
  shift_code: c.shift_code,
  required: c.required,
  assigned: c.assigned,
  state: c.ok ? 'ok' : c.gap > 0 ? 'below_min' : 'warning',
  missing_skills: c.skill_gaps.map((g) => `${g.skill} ${g.assigned}/${g.required}`),
  ratio_required: null,
  message: c.ok ? undefined : [c.gap ? `${c.assigned}/${c.required} staff` : '', ...c.skill_gaps.map((g) => `${g.skill}: ${g.assigned}/${g.required}`)].filter(Boolean).join(' · '),
});

const changeSummary = (c: BeRosterDetail['changes'][number], names: Map<string, string>) => {
  const det = c.detail ?? {};
  const who = names.get(String(det.employee_id ?? '')) ?? '';
  const when = det.date ? dayjs(String(det.date)).format('DD MMM') : '';
  const base =
    c.kind === 'add' ? `Assigned ${det.shift_code ?? ''} to ${who} on ${when}`
    : c.kind === 'replace' ? `Changed ${who} on ${when} to ${det.shift_code ?? ''}`
    : c.kind === 'remove' ? `Cleared ${det.shift_code ?? ''} for ${who} on ${when}`
    : c.kind === 'open_shift' ? `Open shift ${det.shift_code ?? ''} on ${when} filled by ${who}`
    : c.kind === 'republish' ? 'Re-published'
    : c.kind;
  return c.reason && c.kind !== 'add' && c.kind !== 'replace' && c.kind !== 'remove' ? `${base} — ${c.reason}` : base;
};

export async function fetchRosterDetail(id: string): Promise<RosterDetail> {
  const [det, shiftRows, cov, val, d] = await Promise.all([
    http.get<BeRosterDetail>(`/rosters/${id}`).then((r) => r.data),
    http.get<BeShift[]>('/shifts', { params: { include_inactive: true } }).then((r) => r.data),
    http.get<BeCoverage[]>(`/rosters/${id}/coverage`).then((r) => r.data),
    http.get<BeValidation>(`/rosters/${id}/validate`).then((r) => r.data),
    dict(),
  ]);
  const dates: string[] = [];
  for (let x = dayjs(det.period_start); !x.isAfter(dayjs(det.period_end)); x = x.add(1, 'day')) dates.push(x.format('YYYY-MM-DD'));
  const live = det.assignments.filter((a) => a.status === 'assigned' && a.type !== 'off');
  const staff: RosterStaff[] = det.staff.map((s) => {
    const mine = live.filter((a) => a.employee_id === s.employee_id);
    return {
      employee: { id: s.employee_id, employee_code: s.employee_code ?? '', name: s.name, department: d.dept.get(s.department_id ?? '')?.name, designation: d.desig.get(s.designation_id ?? '')?.name, photo_url: null },
      designation_id: s.designation_id ?? '',
      cadre: s.cadre ?? '',
      status: s.status ?? 'confirmed',
      blocked: s.blocked,
      blocked_reason: s.blocked_reason ?? null,
      leave_dates: s.leave_dates,
      stats: {
        shifts: mine.length,
        nights: mine.filter((a) => a.is_night).length,
        weekends: mine.filter((a) => [0, 6].includes(dayjs(a.date).day())).length,
        hours: Math.round(mine.reduce((t, a) => t + (a.minutes ?? 0), 0) / 6) / 10,
      },
    };
  });
  const names = new Map(det.staff.map((s) => [s.employee_id, s.name]));
  const shifts = latestShifts(shiftRows)
    .filter((s) => s.active || det.assignments.some((a) => a.shift_code === s.code))
    .filter((s) => !s.facility_id || s.facility_id === det.facility_id)
    .map(fromBeShift);
  return {
    roster: fromBeRoster(det, d),
    dates,
    staff,
    assignments: det.assignments.map(fromBeAssignment),
    shifts,
    coverage: cov.map(fromBeCoverage),
    issues: [...val.blockers, ...val.warnings].map(fromBeIssue),
    holidays: det.holidays,
    can_edit: det.can_edit,
    can_publish: det.can_publish,
    can_override: det.can_override,
    changes: [...det.changes].reverse().map((c, i) => ({ id: `${det.id}-${det.changes.length - i}`, at: c.at, actor: c.actor_name ?? 'System', summary: changeSummary(c, names) })),
  };
}

export const fromBeProposal = (p: BeProposal): GenerateProposal => ({
  id: p.id,
  roster_id: p.roster_id,
  mode: p.mode,
  status: p.status,
  base_version: p.base_version,
  proposed: p.proposed,
  diff: p.diff ?? { added: [], removed: [], changed: [] },
  unmet: p.unmet ?? [],
  explanations: p.explanations ?? [],
  created_at: p.created_at,
});

export async function toMyShifts(rows: BeAssignment[]): Promise<MyShift[]> {
  const [shiftRows, d] = await Promise.all([http.get<BeShift[]>('/shifts', { params: { include_inactive: true } }).then((r) => r.data), dict()]);
  const byCode = new Map(latestShifts(shiftRows).map((s) => [s.code, fromBeShift(s)]));
  return rows
    .filter((a) => a.type !== 'off')
    .map((a) => {
      const s = byCode.get(a.shift_code);
      return {
        id: a.id,
        date: a.date,
        shift_code: a.shift_code,
        shift: s ? { code: s.code, name: s.name, type: s.type, start: s.start, end: s.end, second_start: s.second_start, second_end: s.second_end, crosses_midnight: s.crosses_midnight, hours: s.hours } : null,
        department_id: a.department_id,
        department_name: d.dept.get(a.department_id)?.name,
        roster_id: a.roster_id ?? '',
        source: SOURCE[a.source ?? 'manual'] ?? 'manual',
        oncall: !!a.oncall,
        status: a.status === 'assigned' ? 'scheduled' : 'released',
      };
    });
}

export const fromBeSwap = (s: BeSwap, d: Dict): SwapRequest & { department_name?: string; validation: RuleIssue[]; can_decide: boolean } => ({
  id: s.id,
  from_emp: s.from_emp,
  to_emp: s.to_emp,
  from_employee: ref(s.from_emp, s.from_employee, d),
  to_employee: ref(s.to_emp, s.to_employee, d),
  from_assignment_id: s.from_assignment_id,
  to_assignment_id: s.to_assignment_id,
  from_date: s.from_date ?? '',
  from_shift: s.from_shift ?? '',
  to_date: s.to_date ?? '',
  to_shift: s.to_shift ?? '',
  department_id: s.department_id,
  department_name: s.department_name ?? d.dept.get(s.department_id)?.name,
  reason: s.reason ?? undefined,
  status: s.status,
  approval_id: null,
  decision_comment: s.decision_comment ?? null,
  history: s.history.map((h) => ({ at: h.at, actor: h.actor, action: h.action, note: h.note ?? undefined })),
  created_at: s.created_at,
  validation: (s.validation ?? []).map(fromBeViolation),
  can_decide: s.can_decide,
});

export const fromBeOpenShift = (o: BeOpenShift, d: Dict): OpenShift => ({
  id: o.id,
  roster_id: o.roster_id,
  department_id: o.department_id,
  department_name: o.department_name ?? d.dept.get(o.department_id)?.name,
  date: o.date,
  shift_code: o.shift_code,
  eligibility: { cadre: o.eligibility?.cadre ?? null, designation_ids: o.eligibility?.designation_ids ?? [] },
  note: o.note ?? undefined,
  status: o.status,
  volunteers: o.volunteers.map((v) => ({ employee_id: v.employee_id, employee: ref(v.employee_id, v.employee, d), at: v.at, eligible: true, issues: v.issues ?? [] })),
  filled_by: o.filled_by ?? null,
  filled_employee: o.filled_by ? ref(o.filled_by, o.filled_employee, d) : null,
  created_by: o.created_by,
  created_at: o.created_at,
  i_volunteered: !!o.i_volunteered,
});

export const fromBeOnCall = (o: BeOnCall, d: Dict): OnCallSchedule => ({
  id: o.id,
  department_id: o.department_id,
  department_name: o.department_name ?? d.dept.get(o.department_id)?.name,
  employee_id: o.employee_id,
  employee: ref(o.employee_id, o.employee, d),
  start: o.start,
  end: o.end,
  status: o.status,
  note: o.note ?? undefined,
  created_at: o.created_at,
});

/** Frontend on-call windows are ISO instants; the backend stores business date + local HH:mm window. */
export const toBeOnCall = (v: { department_id: string; employee_id: string; start: string; end: string; note?: string }) => {
  const s = dayjs(v.start).tz(env.timezone);
  const e = dayjs(v.end).tz(env.timezone);
  return { department_id: v.department_id, employee_id: v.employee_id, date: s.format('YYYY-MM-DD'), window_start: s.format('HH:mm'), window_end: e.format('HH:mm'), note: v.note || undefined };
};
