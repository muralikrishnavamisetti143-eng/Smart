/**
 * Roster mock data layer + rule engine (mock backend only — imported by roster/mock.ts and leave/mock.ts).
 * Collections are prefixed `roster_`. Leave module reads assignments/coverage from here to compute
 * roster impact; this module reads approved leave + holidays from `@/modules/leave/store`.
 */
import { db, newId, nowIso } from '@/lib/mock/db';
import { col, empById, type Emp } from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import { approvedLeaveDates, holidayOn } from '@/modules/leave/store';
import type {
  Assignment,
  CoverageCell,
  CoverageRule,
  FatigueRules,
  GenerateProposal,
  OnCallSchedule,
  OpenShift,
  RotationPattern,
  Roster,
  RuleIssue,
  Shift,
  SwapRequest,
} from './types';

/* ------------------------------------------------------------------ */
/* Date helpers (business dates are YYYY-MM-DD)                        */
/* ------------------------------------------------------------------ */
export const todayStr = () => dayjs().format('YYYY-MM-DD');
export const addDays = (d: string, n: number) => dayjs(d).add(n, 'day').format('YYYY-MM-DD');
export const dow = (d: string) => dayjs(d).day(); // 0 = Sunday
export const isWeekend = (d: string) => dow(d) === 0 || dow(d) === 6;
/** Monday of the week containing d. */
export const weekStart = (d: string) => addDays(d, -((dow(d) + 6) % 7));
export function datesBetween(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/* ------------------------------------------------------------------ */
/* Shift maths                                                         */
/* ------------------------------------------------------------------ */
export function shiftHours(s: Pick<Shift, 'start' | 'end' | 'second_start' | 'second_end' | 'crosses_midnight' | 'breaks'>) {
  let mins = toMin(s.end) - toMin(s.start);
  if (s.crosses_midnight || mins <= 0) mins += 24 * 60;
  if (s.second_start && s.second_end) mins += toMin(s.second_end) - toMin(s.second_start);
  const unpaid = (s.breaks ?? []).filter((b) => !b.paid).reduce((a, b) => a + (b.minutes || 0), 0);
  return Math.round(((mins - unpaid) / 60) * 100) / 100;
}

/** Absolute interval [start, end] in minutes since epoch-day for an assignment on `date`. */
export function interval(date: string, s: Shift) {
  const base = dayjs(date).startOf('day').valueOf() / 60000;
  const start = base + toMin(s.start);
  let endClock = s.second_end ?? s.end;
  let end = base + toMin(endClock);
  if (s.crosses_midnight || end <= start) end += 24 * 60;
  return { start, end };
}

export const isNightShift = (s?: Shift) => !!s && (s.type === 'night' || (s.crosses_midnight && s.type !== 'on_call'));

/* ------------------------------------------------------------------ */
/* Seeds                                                               */
/* ------------------------------------------------------------------ */
const T0 = '2026-01-01T00:00:00Z';

function mkShift(p: Partial<Shift> & Pick<Shift, 'id' | 'code' | 'name' | 'type' | 'start' | 'end'>): Shift {
  const s: Shift = {
    second_start: null,
    second_end: null,
    crosses_midnight: false,
    grace_minutes: 10,
    breaks: [{ label: 'Meal break', minutes: 30, paid: false }],
    night_window: null,
    ot_threshold_minutes: 30,
    differential: false,
    differentials: [],
    facility_id: null,
    effective_from: '2026-01-01',
    status: 'active',
    version: 1,
    hours: 0,
    created_at: T0,
    updated_at: T0,
    ...p,
  };
  s.hours = shiftHours(s);
  return s;
}

function seedShifts(): Shift[] {
  return [
    mkShift({ id: 'shf_mor', code: 'MOR', name: 'Morning', type: 'morning', start: '07:00', end: '14:00', breaks: [{ label: 'Tea break', minutes: 15, paid: true }] }),
    mkShift({ id: 'shf_eve', code: 'EVE', name: 'Evening', type: 'evening', start: '14:00', end: '21:00', breaks: [{ label: 'Tea break', minutes: 15, paid: true }], differentials: [{ kind: 'shift', component_code: 'SHIFT_ALW' }], differential: true }),
    mkShift({
      id: 'shf_ngt',
      code: 'NGT',
      name: 'Night',
      type: 'night',
      start: '21:00',
      end: '07:00',
      crosses_midnight: true,
      night_window: { start: '22:00', end: '06:00' },
      differential: true,
      differentials: [
        { kind: 'night', component_code: 'NIGHT_ALW' },
        { kind: 'weekend', component_code: 'WKND_ALW' },
      ],
    }),
    mkShift({ id: 'shf_gen', code: 'GEN', name: 'General', type: 'general', start: '09:00', end: '17:00', grace_minutes: 15 }),
    mkShift({ id: 'shf_spl', code: 'SPL', name: 'Split (OPD)', type: 'split', start: '08:00', end: '12:00', second_start: '16:00', second_end: '20:00', breaks: [] }),
    mkShift({ id: 'shf_d12', code: 'D12', name: '12-hour Day', type: '12h', start: '08:00', end: '20:00', breaks: [{ label: 'Meal break', minutes: 60, paid: false }], ot_threshold_minutes: 15 }),
    mkShift({
      id: 'shf_n12',
      code: 'N12',
      name: '12-hour Night',
      type: '12h',
      start: '20:00',
      end: '08:00',
      crosses_midnight: true,
      breaks: [{ label: 'Meal break', minutes: 60, paid: false }],
      night_window: { start: '22:00', end: '06:00' },
      differential: true,
      differentials: [{ kind: 'night', component_code: 'NIGHT_ALW' }],
    }),
    mkShift({ id: 'shf_onc', code: 'ONC', name: 'On-call (standby)', type: 'on_call', start: '20:00', end: '08:00', crosses_midnight: true, breaks: [], grace_minutes: 0, differential: true, differentials: [{ kind: 'on_call', component_code: 'ONCALL_ALW' }] }),
    mkShift({ id: 'shf_hlf', code: 'HLF', name: 'Half-day', type: 'half_day', start: '08:00', end: '12:00', breaks: [], grace_minutes: 5 }),
  ];
}

const nurseSenior = ['des_ns', 'des_cn'];

function rule(id: string, dep: string, shift: string, day_type: CoverageRule['day_type'], min: number, skill: CoverageRule['skill_mix'] = [], ratio?: string, beds?: number): CoverageRule {
  return { id, department_id: dep, shift_code: shift, day_type, min_headcount: min, skill_mix: skill, nurse_bed_ratio: ratio ?? null, beds: beds ?? null, effective_from: '2026-01-01', created_at: T0, updated_at: T0 };
}

function seedCoverage(): CoverageRule[] {
  return [
    rule('cov_icu_m', 'dep_icu', 'MOR', 'weekday', 2, [{ label: 'Senior nurse', designation_ids: nurseSenior, count: 1 }], '1:2', 4),
    rule('cov_icu_m_we', 'dep_icu', 'MOR', 'weekend', 1, [], '1:2', 4),
    rule('cov_icu_e', 'dep_icu', 'EVE', 'all', 1, [], '1:2', 4),
    rule('cov_icu_n', 'dep_icu', 'NGT', 'all', 1, [{ label: 'Staff nurse', designation_ids: ['des_sn', 'des_cn', 'des_ns'], count: 1 }]),
    rule('cov_ward_m', 'dep_ward', 'MOR', 'all', 1, [], '1:6', 12),
    rule('cov_ward_n', 'dep_ward', 'NGT', 'all', 1),
    rule('cov_er_d', 'dep_er', 'D12', 'all', 1, [{ label: 'Doctor', cadre: 'doctor', count: 1 }]),
    // Weekend ER nights are covered by the on-call consultant (see on-call schedule), so the rostered night rule is weekday-only.
    rule('cov_er_n', 'dep_er', 'N12', 'weekday', 1, [{ label: 'Doctor', cadre: 'doctor', count: 1 }]),
  ];
}

function seedFatigue(): FatigueRules[] {
  return [
    {
      id: 'default',
      min_rest_hours: 11,
      max_consecutive_nights: 3,
      weekly_hour_cap: 48,
      legal_weekly_hour_cap: 60,
      max_consecutive_days: 6,
      overridable: { rest: true, consecutive_nights: true, hour_cap: true, coverage: true },
      updated_at: T0,
      updated_by: null,
    },
  ];
}

function seedPatterns(): RotationPattern[] {
  return [
    {
      id: 'rot_icu_8',
      name: 'ICU 8-day rotation (2M · 2E · 2N · 2 Off)',
      sequence: ['MOR', 'MOR', 'EVE', 'EVE', 'NGT', 'NGT', 'OFF', 'OFF'],
      cycle_length: 8,
      department_scope: ['dep_icu', 'dep_ward'],
      description: 'Forward-rotating pattern; staff are staggered so every shift is covered daily.',
      created_at: T0,
    },
    {
      id: 'rot_721',
      name: '7 Mornings → 7 Evenings → 7 Nights → Off',
      sequence: [...Array(7).fill('MOR'), ...Array(7).fill('EVE'), ...Array(7).fill('NGT'), 'OFF', 'OFF', 'OFF', 'OFF', 'OFF', 'OFF', 'OFF'],
      cycle_length: 28,
      department_scope: ['dep_icu'],
      description: 'Long-block rotation used for monthly ICU rosters.',
      created_at: T0,
    },
    {
      id: 'rot_er_12',
      name: 'ER 12-hour (2D · 2N · 3 Off)',
      sequence: ['D12', 'D12', 'N12', 'N12', 'OFF', 'OFF', 'OFF'],
      cycle_length: 7,
      department_scope: ['dep_er'],
      created_at: T0,
    },
  ];
}

/** Staff whose clinical credential has lapsed — cannot be rostered (Compliance feed, simulated here). */
function seedBlocks() {
  return [{ id: 'blk_015', employee_id: 'emp_015', reason: 'BLS certification expired on 20 Nov 2026 — renewal pending verification', since: '2026-11-20' }];
}

type Pat = Record<string, string[]>; // employee -> 7 codes ('-' = off)

function seedRosterSet() {
  const mon = weekStart(todayStr());
  const next = addDays(mon, 7);
  const rosters: Roster[] = [];
  const assigns: Assignment[] = [];
  const pubAt = dayjs(mon).subtract(4, 'day').hour(10).toISOString();
  const mk = (id: string, dep: string, start: string, status: Roster['status'], p: Pat, override?: string) => {
    rosters.push({
      id,
      department_id: dep,
      facility_id: 'fac_main',
      period_type: 'week',
      start_date: start,
      end_date: addDays(start, 6),
      status,
      version: status === 'published' ? 3 : 1,
      published_at: status === 'published' ? pubAt : null,
      published_by: status === 'published' ? (dep === 'dep_icu' ? 'emp_004' : dep === 'dep_er' ? 'emp_003' : 'emp_005') : null,
      override_reason: override ?? null,
      created_at: dayjs(start).subtract(10, 'day').toISOString(),
      updated_at: dayjs(start).subtract(4, 'day').toISOString(),
    });
    Object.entries(p).forEach(([emp, codes]) =>
      codes.forEach((code, i) => {
        if (code === '-') return;
        assigns.push({
          id: `asg_${id}_${emp}_${i}`,
          roster_id: id,
          employee_id: emp,
          date: addDays(start, i),
          shift_code: code,
          status: 'scheduled',
          source: status === 'published' ? 'manual' : 'auto',
          oncall: false,
          created_at: dayjs(start).subtract(8, 'day').toISOString(),
        });
      }),
    );
  };
  // ICU — current week (published). emp_008 is the only night nurse Thu/Fri → her pending sick leave hits coverage.
  mk('ros_icu_cur', 'dep_icu', mon, 'published', {
    emp_004: ['MOR', 'MOR', 'MOR', 'MOR', 'MOR', '-', '-'],
    emp_008: ['EVE', 'EVE', '-', 'NGT', 'NGT', 'NGT', '-'],
    emp_011: ['NGT', 'NGT', 'NGT', '-', '-', 'MOR', 'MOR'],
    emp_023: ['MOR', 'MOR', 'EVE', 'EVE', 'EVE', '-', 'NGT'],
    emp_025: ['-', 'MOR', 'MOR', 'MOR', 'MOR', 'EVE', 'EVE'],
  });
  // ICU — next week (draft) with a Saturday-night gap and a rest violation to fix before publishing.
  mk('ros_icu_next', 'dep_icu', next, 'draft', {
    emp_004: ['MOR', 'MOR', 'MOR', 'MOR', 'MOR', '-', '-'],
    emp_008: ['-', 'MOR', 'MOR', 'EVE', 'EVE', '-', 'NGT'],
    emp_011: ['EVE', 'EVE', 'EVE', '-', 'NGT', '-', '-'],
    emp_023: ['NGT', 'NGT', 'NGT', '-', '-', 'MOR', 'MOR'],
    emp_025: ['MOR', 'EVE', 'MOR', 'MOR', 'MOR', 'EVE', 'EVE'],
  });
  // General Ward
  mk('ros_ward_cur', 'dep_ward', mon, 'published', {
    emp_005: ['MOR', 'MOR', 'MOR', 'MOR', 'MOR', '-', '-'],
    emp_017: ['NGT', 'NGT', '-', '-', 'MOR', 'MOR', 'MOR'],
    emp_022: ['-', '-', 'NGT', 'NGT', 'NGT', '-', '-'],
  }, 'Weekend nights short-staffed during notice period of S. Babu; float-pool nurse requested from nursing office.');
  mk('ros_ward_next', 'dep_ward', next, 'draft', {
    emp_005: ['MOR', 'MOR', 'MOR', 'MOR', 'MOR', '-', '-'],
    emp_017: ['-', 'NGT', 'NGT', 'NGT', '-', 'MOR', 'MOR'],
  });
  // Emergency (12-hour)
  mk('ros_er_cur', 'dep_er', mon, 'published', {
    emp_003: ['D12', 'D12', 'N12', '-', 'D12', '-', '-'],
    emp_009: ['N12', 'N12', '-', 'D12', '-', 'D12', '-'],
    emp_024: ['-', '-', 'D12', 'N12', 'N12', '-', 'D12'],
  });
  // Next week draft: Thursday night left uncovered.
  mk('ros_er_next', 'dep_er', next, 'draft', {
    emp_003: ['D12', 'D12', 'N12', '-', 'D12', '-', '-'],
    emp_009: ['N12', 'N12', '-', 'D12', '-', 'D12', '-'],
    emp_024: ['-', '-', 'D12', '-', 'N12', '-', 'D12'],
  });
  return { rosters, assigns };
}

let rosterSeedCache: ReturnType<typeof seedRosterSet> | null = null;
const rosterSeed = () => (rosterSeedCache ??= seedRosterSet());

function seedSwaps(): SwapRequest[] {
  const mon = weekStart(todayStr());
  const next = addDays(mon, 7);
  // emp_011 (Lakshmi) asks emp_023 (Divya) to swap her Saturday morning ↔ Divya's Friday evening (requested, awaiting Divya).
  return [
    {
      id: 'swp_001',
      from_emp: 'emp_011',
      to_emp: 'emp_023',
      from_assignment_id: `asg_ros_icu_cur_emp_011_5`,
      to_assignment_id: `asg_ros_icu_cur_emp_023_4`,
      from_date: addDays(mon, 5),
      from_shift: 'MOR',
      to_date: addDays(mon, 4),
      to_shift: 'EVE',
      department_id: 'dep_icu',
      reason: 'Family function on Saturday morning',
      status: 'requested',
      approval_id: null,
      history: [{ at: dayjs().subtract(5, 'hour').toISOString(), actor: 'Lakshmi Pillai', action: 'requested' }],
      created_at: dayjs().subtract(5, 'hour').toISOString(),
    },
    {
      id: 'swp_000',
      from_emp: 'emp_017',
      to_emp: 'emp_005',
      from_assignment_id: 'asg_ros_ward_cur_emp_017_0',
      to_assignment_id: 'asg_ros_ward_cur_emp_005_0',
      from_date: mon,
      from_shift: 'NGT',
      to_date: mon,
      to_shift: 'MOR',
      department_id: 'dep_ward',
      reason: 'Doctor appointment',
      status: 'rejected',
      approval_id: null,
      decision_comment: 'Would leave the ward without a charge nurse on the morning shift.',
      history: [
        { at: dayjs(next).subtract(14, 'day').toISOString(), actor: 'Neha Joshi', action: 'requested' },
        { at: dayjs(next).subtract(13, 'day').toISOString(), actor: 'Joseph Mathew', action: 'rejected', note: 'Would leave the ward without a charge nurse on the morning shift.' },
      ],
      created_at: dayjs(next).subtract(14, 'day').toISOString(),
    },
  ];
}

function seedOpenShifts(): OpenShift[] {
  const mon = weekStart(todayStr());
  return [
    {
      id: 'ops_001',
      roster_id: 'ros_ward_cur',
      department_id: 'dep_ward',
      date: addDays(mon, 3),
      shift_code: 'MOR',
      eligibility: { cadre: 'nurse', designation_ids: [] },
      note: 'Cover needed — staff nurse called off sick.',
      status: 'open',
      volunteers: [{ employee_id: 'emp_029', at: dayjs().subtract(2, 'hour').toISOString() }],
      filled_by: null,
      created_by: 'emp_005',
      created_at: dayjs().subtract(6, 'hour').toISOString(),
    },
    {
      id: 'ops_002',
      roster_id: 'ros_icu_cur',
      department_id: 'dep_icu',
      date: addDays(mon, 6),
      shift_code: 'EVE',
      eligibility: { cadre: 'nurse', designation_ids: ['des_sn', 'des_cn'] },
      note: 'Extra hand for Sunday evening — high census expected.',
      status: 'open',
      volunteers: [],
      filled_by: null,
      created_by: 'emp_004',
      created_at: dayjs().subtract(1, 'day').toISOString(),
    },
  ];
}

function seedOnCall(): OnCallSchedule[] {
  const mon = weekStart(todayStr());
  const at = (d: string, hhmm: string) => dayjs.tz(`${d} ${hhmm}`, 'Asia/Kolkata').toISOString();
  const sat = addDays(mon, 5);
  const nextSat = addDays(mon, 12);
  return [
    { id: 'onc_1', department_id: 'dep_icu', employee_id: 'emp_030', start: at(sat, '08:00'), end: at(addDays(sat, 2), '08:00'), status: 'cancelled', note: 'Cancelled — employee suspended', created_at: T0 },
    { id: 'onc_2', department_id: 'dep_icu', employee_id: 'emp_004', start: at(sat, '20:00'), end: at(addDays(sat, 2), '08:00'), status: 'scheduled', note: 'Weekend ICU standby', created_at: T0 },
    { id: 'onc_3', department_id: 'dep_er', employee_id: 'emp_003', start: at(sat, '08:00'), end: at(addDays(sat, 1), '08:00'), status: 'scheduled', note: 'Consultant on-call (trauma)', created_at: T0 },
    { id: 'onc_4', department_id: 'dep_icu', employee_id: 'emp_008', start: at(nextSat, '20:00'), end: at(addDays(nextSat, 1), '08:00'), status: 'scheduled', created_at: T0 },
    { id: 'onc_5', department_id: 'dep_er', employee_id: 'emp_009', start: at(addDays(mon, -2), '20:00'), end: at(addDays(mon, -1), '08:00'), status: 'called_in', note: 'Called in 02:10 for RTA trauma', created_at: T0 },
  ];
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */
export const rc = {
  shifts: () => db.collection<Shift>('roster_shifts', seedShifts),
  coverage: () => db.collection<CoverageRule>('roster_coverage_rules', seedCoverage),
  fatigue: () => db.collection<FatigueRules>('roster_fatigue_rules', seedFatigue),
  patterns: () => db.collection<RotationPattern>('roster_rotation_patterns', seedPatterns),
  rosters: () => db.collection<Roster>('roster_rosters', () => rosterSeed().rosters),
  assignments: () => db.collection<Assignment>('roster_assignments', () => rosterSeed().assigns),
  swaps: () => db.collection<SwapRequest>('roster_swaps', seedSwaps),
  openShifts: () => db.collection<OpenShift>('roster_open_shifts', seedOpenShifts),
  onCall: () => db.collection<OnCallSchedule>('roster_oncall', seedOnCall),
  jobs: () => db.collection<GenerateProposal>('roster_jobs', () => []),
  blocks: () => db.collection<{ id: string; employee_id: string; reason: string; since: string }>('roster_blocks', seedBlocks),
  changes: () => db.collection<{ id: string; roster_id: string; at: string; actor: string; summary: string }>('roster_changes', () => []),
};

export const fatigue = () => rc.fatigue()[0]!;
export const shiftByCode = (code: string) => rc.shifts().find((s) => s.code === code && s.status === 'active') ?? rc.shifts().find((s) => s.code === code);

/** Staff pool for a department roster (excludes exited / pre-joining). */
export function departmentStaff(departmentId: string): Emp[] {
  return col
    .employees()
    .filter((e) => e.department_id === departmentId && !['exited', 'pre_joining'].includes(e.status))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

export function blockedReason(e?: Emp): string | null {
  if (!e) return 'Unknown employee';
  if (e.status === 'suspended') return 'Employee is suspended — cannot be rostered';
  const b = rc.blocks().find((x) => x.employee_id === e.id);
  if (b) return b.reason;
  return null;
}

/* ------------------------------------------------------------------ */
/* Coverage                                                            */
/* ------------------------------------------------------------------ */
function dayTypeOf(facilityId: string, date: string): 'holiday' | 'weekend' | 'weekday' {
  if (holidayOn(facilityId, date)) return 'holiday';
  return isWeekend(date) ? 'weekend' : 'weekday';
}

export function ruleFor(departmentId: string, shiftCode: string, date: string): CoverageRule | undefined {
  const dep = col.departments().find((d: any) => d.id === departmentId) as { facility_id: string } | undefined;
  const dt = dayTypeOf(dep?.facility_id ?? 'fac_main', date);
  const rules = rc.coverage().filter((r) => r.department_id === departmentId && r.shift_code === shiftCode && r.effective_from <= date);
  return (
    rules.find((r) => r.day_type === dt) ??
    (dt === 'holiday' ? rules.find((r) => r.day_type === 'weekend') : undefined) ??
    rules.find((r) => r.day_type === 'all')
  );
}

function matchesSkill(e: Emp, req: { designation_ids?: string[]; cadre?: string }) {
  if (req.designation_ids?.length && !req.designation_ids.includes(e.designation_id)) return false;
  if (req.cadre && e.cadre !== req.cadre) return false;
  return true;
}

/** Coverage for one dept/date/shift using `list` (defaults to live scheduled assignments of the department). */
export function coverageCell(departmentId: string, date: string, shiftCode: string, opts: { excludeEmployeeIds?: string[]; list?: { employee_id: string; date: string; shift_code: string }[] } = {}): CoverageCell {
  const r = ruleFor(departmentId, shiftCode, date);
  const pool = opts.list ?? scheduledFor(departmentId, date, date);
  const people = pool
    .filter((a) => a.date === date && a.shift_code === shiftCode && !(opts.excludeEmployeeIds ?? []).includes(a.employee_id))
    .map((a) => empById(a.employee_id))
    .filter((e): e is Emp => !!e);
  const assigned = people.length;
  if (!r) return { date, shift_code: shiftCode, required: 0, assigned, state: 'none', missing_skills: [] };
  const missing = r.skill_mix.filter((s) => people.filter((p) => matchesSkill(p, s)).length < s.count).map((s) => `${s.count} × ${s.label}`);
  let ratioRequired: number | null = null;
  if (r.nurse_bed_ratio && r.beds) {
    const [n, b] = r.nurse_bed_ratio.split(':').map(Number);
    if (n && b) ratioRequired = Math.ceil((r.beds / b) * n);
  }
  const nurses = people.filter((p) => p.cadre === 'nurse').length;
  let state: CoverageCell['state'] = 'ok';
  let message = `${assigned} of ${r.min_headcount} required`;
  if (assigned < r.min_headcount) {
    state = 'below_min';
    message = `Below minimum: ${assigned} of ${r.min_headcount}`;
  } else if (missing.length) {
    state = 'below_min';
    message = `Missing required role: ${missing.join(', ')}`;
  } else if (ratioRequired !== null && nurses < ratioRequired) {
    state = 'warning';
    message = `Nurse-to-bed ratio ${r.nurse_bed_ratio} needs ${ratioRequired} nurses for ${r.beds} beds (${nurses} rostered)`;
  }
  return { date, shift_code: shiftCode, required: r.min_headcount, assigned, state, missing_skills: missing, ratio_required: ratioRequired, message };
}

/** Scheduled assignments of a department's rosters in a date range (draft + published). */
export function scheduledFor(departmentId: string, from: string, to: string) {
  const rosterIds = new Set(rc.rosters().filter((r) => r.department_id === departmentId).map((r) => r.id));
  return rc.assignments().filter((a) => rosterIds.has(a.roster_id) && a.status === 'scheduled' && a.date >= from && a.date <= to);
}

/** Shift codes that need a coverage evaluation for a department (have a rule). */
export function ruledShiftCodes(departmentId: string) {
  return Array.from(new Set(rc.coverage().filter((r) => r.department_id === departmentId).map((r) => r.shift_code)));
}

export function rosterCoverage(roster: Roster, list?: { employee_id: string; date: string; shift_code: string }[]): CoverageCell[] {
  const items = list ?? rc.assignments().filter((a) => a.roster_id === roster.id && a.status === 'scheduled');
  const codes = ruledShiftCodes(roster.department_id);
  const out: CoverageCell[] = [];
  datesBetween(roster.start_date, roster.end_date).forEach((d) => codes.forEach((code) => out.push(coverageCell(roster.department_id, d, code, { list: items }))));
  return out;
}

/* ------------------------------------------------------------------ */
/* Fatigue / rule validation for one employee                          */
/* ------------------------------------------------------------------ */
type Slot = { employee_id: string; date: string; shift_code: string; id?: string };

/** All scheduled slots of an employee across every roster (so cross-roster rest is checked). */
export function employeeSlots(employeeId: string): Slot[] {
  return rc.assignments().filter((a) => a.employee_id === employeeId && a.status === 'scheduled');
}

/**
 * Validate placing `cand` given the employee's other slots (candidate excluded from `others`).
 * Returns issues; `blocker` severity ones prevent saving unless overridable + reason.
 */
export function validateSlot(cand: Slot, others: Slot[], opts: { checkLeave?: boolean } = { checkLeave: true }): RuleIssue[] {
  const issues: RuleIssue[] = [];
  const e = empById(cand.employee_id);
  const name = e?.full_name;
  const f = fatigue();
  const s = shiftByCode(cand.shift_code);
  const base = { date: cand.date, shift_code: cand.shift_code, employee_id: cand.employee_id, employee_name: name };
  if (!s) return [{ ...base, code: 'DOUBLE_BOOKED', message: `Unknown shift ${cand.shift_code}`, severity: 'blocker', overridable: false }];
  const blocked = blockedReason(e);
  if (blocked) issues.push({ ...base, code: 'BLOCKED', message: `${name} cannot be rostered: ${blocked}`, severity: 'blocker', overridable: false });
  if (opts.checkLeave !== false && approvedLeaveDates(cand.employee_id, cand.date, cand.date).size > 0)
    issues.push({ ...base, code: 'ON_LEAVE', message: `${name} is on approved leave on ${dayjs(cand.date).format('DD MMM')}`, severity: 'blocker', overridable: false });

  const mine = interval(cand.date, s);
  // Double booking + rest gap against neighbouring shifts
  for (const o of others) {
    if (Math.abs(dayjs(o.date).diff(cand.date, 'day')) > 2) continue;
    const os = shiftByCode(o.shift_code);
    if (!os) continue;
    if (o.date === cand.date && o.shift_code === cand.shift_code) {
      issues.push({ ...base, code: 'DOUBLE_BOOKED', message: `${name} is already on ${s.name} on ${dayjs(cand.date).format('DD MMM')}`, severity: 'blocker', overridable: false });
      continue;
    }
    const iv = interval(o.date, os);
    if (iv.start < mine.end && mine.start < iv.end) {
      issues.push({ ...base, code: 'DOUBLE_BOOKED', message: `${name} already works ${os.name} (${os.start}–${os.end}) on ${dayjs(o.date).format('DD MMM')}, which overlaps this shift`, severity: 'blocker', overridable: false });
      continue;
    }
    if (s.type === 'on_call' || os.type === 'on_call') continue; // standby does not count toward rest
    const otherFirst = iv.end <= mine.start;
    const gap = otherFirst ? mine.start - iv.end : iv.start - mine.end;
    if (gap >= 0 && gap < f.min_rest_hours * 60) {
      const a = `${os.name} (${dayjs(o.date).format('DD MMM')})`;
      const b = `${s.name} (${dayjs(cand.date).format('DD MMM')})`;
      issues.push({
        ...base,
        code: 'REST_VIOLATION',
        message: `${name}: only ${Math.round((gap / 60) * 10) / 10} h rest between ${otherFirst ? a : b} and ${otherFirst ? b : a}; minimum is ${f.min_rest_hours} h`,
        severity: 'blocker',
        overridable: f.overridable.rest,
      });
    }
  }
  const all = [...others.filter((o) => !(o.date === cand.date && o.shift_code === cand.shift_code)), cand];
  const byDate = new Map<string, Slot[]>();
  all.forEach((x) => byDate.set(x.date, [...(byDate.get(x.date) ?? []), x]));
  // Consecutive nights
  if (isNightShift(s)) {
    let run = 1;
    for (let d = addDays(cand.date, -1); (byDate.get(d) ?? []).some((x) => isNightShift(shiftByCode(x.shift_code))); d = addDays(d, -1)) run++;
    for (let d = addDays(cand.date, 1); (byDate.get(d) ?? []).some((x) => isNightShift(shiftByCode(x.shift_code))); d = addDays(d, 1)) run++;
    if (run > f.max_consecutive_nights)
      issues.push({ ...base, code: 'CONSECUTIVE_NIGHTS_EXCEEDED', message: `${name} would work ${run} consecutive nights (max ${f.max_consecutive_nights})`, severity: 'blocker', overridable: f.overridable.consecutive_nights });
  }
  // Consecutive working days
  if (s.type !== 'on_call') {
    const works = (d: string) => (byDate.get(d) ?? []).some((x) => shiftByCode(x.shift_code)?.type !== 'on_call');
    let run = 1;
    for (let d = addDays(cand.date, -1); works(d); d = addDays(d, -1)) run++;
    for (let d = addDays(cand.date, 1); works(d); d = addDays(d, 1)) run++;
    if (run > f.max_consecutive_days)
      issues.push({ ...base, code: 'CONSECUTIVE_DAYS_EXCEEDED', message: `${name} would work ${run} days in a row without a weekly off (max ${f.max_consecutive_days})`, severity: 'warning', overridable: true });
  }
  // Weekly hour cap (Mon–Sun week of the date)
  const ws = weekStart(cand.date);
  const we = addDays(ws, 6);
  const hours = all.filter((x) => x.date >= ws && x.date <= we).reduce((a, x) => {
    const xs = shiftByCode(x.shift_code);
    return a + (xs && xs.type !== 'on_call' ? xs.hours : 0);
  }, 0);
  if (hours > f.legal_weekly_hour_cap)
    issues.push({ ...base, code: 'HOUR_CAP_EXCEEDED', message: `${name} would be rostered ${hours} h in the week of ${dayjs(ws).format('DD MMM')} — above the legal maximum of ${f.legal_weekly_hour_cap} h (not overridable)`, severity: 'blocker', overridable: false });
  else if (hours > f.weekly_hour_cap)
    issues.push({ ...base, code: 'HOUR_CAP_EXCEEDED', message: `${name} would be rostered ${hours} h in the week of ${dayjs(ws).format('DD MMM')} (policy cap ${f.weekly_hour_cap} h)`, severity: 'blocker', overridable: f.overridable.hour_cap });
  return issues;
}

/** Validate a whole roster: per-assignment rule checks + coverage. */
export function validateRoster(roster: Roster, list?: Slot[]): { blockers: RuleIssue[]; warnings: RuleIssue[] } {
  const items: Slot[] = list ?? rc.assignments().filter((a) => a.roster_id === roster.id && a.status === 'scheduled');
  const blockers: RuleIssue[] = [];
  const warnings: RuleIssue[] = [];
  const seen = new Set<string>();
  const byEmp = new Map<string, Slot[]>();
  items.forEach((a) => byEmp.set(a.employee_id, [...(byEmp.get(a.employee_id) ?? []), a]));
  byEmp.forEach((slots, empId) => {
    // include the employee's slots in other rosters (adjacent weeks) for rest/consecutive checks
    const external = employeeSlots(empId).filter((x) => !items.some((i) => i.employee_id === x.employee_id && i.date === x.date && i.shift_code === x.shift_code) && rc.assignments().find((a) => a.id === x.id)?.roster_id !== roster.id);
    slots.forEach((a) => {
      const others = [...slots.filter((x) => x !== a), ...external];
      const overridden = !!(a as Assignment).override_reason;
      validateSlot(a, others).forEach((i) => {
        // report each pair-wise issue once
        const key = `${i.code}|${i.employee_id}|${i.code === 'REST_VIOLATION' || i.code === 'CONSECUTIVE_NIGHTS_EXCEEDED' || i.code === 'HOUR_CAP_EXCEEDED' || i.code === 'CONSECUTIVE_DAYS_EXCEEDED' ? weekStart(i.date!) + (i.code === 'REST_VIOLATION' ? i.message : '') : i.date}`;
        if (seen.has(key)) return;
        seen.add(key);
        const issue = { ...i, overridden: overridden && i.overridable };
        (i.severity === 'blocker' && !issue.overridden ? blockers : warnings).push(issue);
      });
    });
  });
  rosterCoverage(roster, items).forEach((c) => {
    if (c.state === 'below_min')
      blockers.push({ code: 'COVERAGE_BELOW_MIN', message: `${dayjs(c.date).format('ddd DD MMM')} · ${shiftByCode(c.shift_code)?.name ?? c.shift_code}: ${c.message}`, severity: 'blocker', overridable: fatigue().overridable.coverage, date: c.date, shift_code: c.shift_code });
    else if (c.state === 'warning')
      warnings.push({ code: 'COVERAGE_BELOW_MIN', message: `${dayjs(c.date).format('ddd DD MMM')} · ${shiftByCode(c.shift_code)?.name ?? c.shift_code}: ${c.message}`, severity: 'warning', overridable: true, date: c.date, shift_code: c.shift_code });
  });
  return { blockers, warnings };
}

/* ------------------------------------------------------------------ */
/* Roster impact helpers used by the Leave module                       */
/* ------------------------------------------------------------------ */
export interface RosterImpactShift {
  assignment_id: string;
  roster_id: string;
  roster_status: Roster['status'];
  date: string;
  shift_code: string;
  shift_name: string;
  time: string;
  coverage_after: CoverageCell;
}

/** Applicant's rostered shifts in [from, to] + coverage if they were removed. */
export function rosterImpact(employeeId: string, from: string, to: string): { shifts: RosterImpactShift[]; below_min: RosterImpactShift[]; warnings: RosterImpactShift[]; has_roster: boolean } {
  const e = empById(employeeId);
  const slots = rc.assignments().filter((a) => a.employee_id === employeeId && a.date >= from && a.date <= to && a.status === 'scheduled');
  const shifts = slots
    .map((a) => {
      const r = rc.rosters().find((x) => x.id === a.roster_id);
      const s = shiftByCode(a.shift_code);
      return {
        assignment_id: a.id,
        roster_id: a.roster_id,
        roster_status: r?.status ?? 'draft',
        date: a.date,
        shift_code: a.shift_code,
        shift_name: s?.name ?? a.shift_code,
        time: s ? `${s.start}–${s.second_end ?? s.end}` : '',
        coverage_after: coverageCell(r?.department_id ?? e?.department_id ?? '', a.date, a.shift_code, { excludeEmployeeIds: [employeeId] }),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  const has_roster = rc.rosters().some((r) => r.department_id === e?.department_id && r.start_date <= to && r.end_date >= from);
  return { shifts, below_min: shifts.filter((s) => s.coverage_after.state === 'below_min'), warnings: shifts.filter((s) => s.coverage_after.state === 'warning'), has_roster };
}

/** Called when leave is approved: release shifts (gaps) and optionally raise open shifts. */
export function releaseShiftsForLeave(employeeId: string, from: string, to: string, leaveRequestId: string, opts: { raiseOpenShifts?: boolean; actorEmployeeId?: string } = {}) {
  const released: Assignment[] = [];
  rc.assignments()
    .filter((a) => a.employee_id === employeeId && a.date >= from && a.date <= to && a.status === 'scheduled')
    .forEach((a) => {
      a.status = 'released';
      a.released_reason = 'Approved leave';
      a.leave_request_id = leaveRequestId;
      released.push(a);
      const r = rc.rosters().find((x) => x.id === a.roster_id);
      if (r) {
        r.version += 1;
        r.updated_at = nowIso();
        rc.changes().unshift({ id: newId('rch'), roster_id: r.id, at: nowIso(), actor: 'Leave approval', summary: `${empById(employeeId)?.full_name} released from ${a.shift_code} on ${a.date} (approved leave)` });
        if (opts.raiseOpenShifts && a.date >= todayStr()) {
          const emp = empById(employeeId);
          db.insert<OpenShift>('roster_open_shifts', {
            id: newId('ops'),
            roster_id: r.id,
            department_id: r.department_id,
            date: a.date,
            shift_code: a.shift_code,
            eligibility: { cadre: emp?.cadre ?? null, designation_ids: [] },
            note: `Cover for ${emp?.full_name ?? 'colleague'} (approved leave)`,
            status: 'open',
            volunteers: [],
            filled_by: null,
            created_by: opts.actorEmployeeId ?? 'system',
            created_at: nowIso(),
          });
        }
      }
    });
  return released;
}

/** Called when approved leave is cancelled: restore released shifts if the slot is still free. */
export function restoreShiftsForLeave(leaveRequestId: string) {
  const restored: Assignment[] = [];
  rc.assignments()
    .filter((a) => a.leave_request_id === leaveRequestId && a.status === 'released')
    .forEach((a) => {
      const clash = rc.assignments().some((x) => x.id !== a.id && x.employee_id === a.employee_id && x.date === a.date && x.status === 'scheduled');
      if (clash) return;
      a.status = 'scheduled';
      a.released_reason = null;
      a.leave_request_id = null;
      restored.push(a);
      rc.openShifts()
        .filter((o) => o.roster_id === a.roster_id && o.date === a.date && o.shift_code === a.shift_code && o.status === 'open' && o.note?.includes('approved leave'))
        .forEach((o) => (o.status = 'cancelled'));
    });
  return restored;
}

/** Is a date a working day for the employee per a PUBLISHED roster? undefined = no published roster covers it. */
export function rosteredWorkingDay(employeeId: string, date: string): boolean | undefined {
  const e = empById(employeeId);
  if (!e) return undefined;
  const r = rc.rosters().find((x) => x.department_id === e.department_id && x.status === 'published' && x.start_date <= date && x.end_date >= date);
  if (!r) return undefined;
  return rc.assignments().some((a) => a.roster_id === r.id && a.employee_id === employeeId && a.date === date && (a.status === 'scheduled' || a.status === 'released'));
}
