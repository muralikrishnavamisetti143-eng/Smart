/**
 * Real-backend (FastAPI) record shapes for Attendance & Devices and their mappers to this module's frontend types.
 * Used only by api.ts through `viaBackend(...)`; pages never see these shapes.
 */
import { http } from '@/lib/http';
import { orgDictionaries } from '@/api/beShapes';
import { DAILY_CELL, WORK_MODE_LABEL } from './constants';
import { isoToLocalHm, orgToday } from './time';
import type {
  AccessCard,
  AttendanceException,
  AttendancePeriod,
  AttendanceSummary,
  CaptureLog,
  DailyRecord,
  DailyStatus,
  Device,
  DeviceAlert,
  DeviceHealth,
  EmployeeRef,
  Enrollment,
  EnrollmentChannel,
  GeoFence,
  GeoFencePayload,
  KioskConfig,
  LiveBoard,
  LiveDepartment,
  LiveStaff,
  LiveStatus,
  LocationStatus,
  MapAggregate,
  PunchEvent,
  PunchReason,
  PunchSource,
  Regularization,
  ReportColumn,
  ReportKey,
  ReportResult,
  ReviewStatus,
  ShiftInfo,
  TeamCell,
  TeamRow,
  TokenIssue,
  WorkMode,
  WorkModeAssignment,
  WorkModePolicy,
} from './types';

/* ------------------------------------------------------------------ */
/* Shared                                                              */
/* ------------------------------------------------------------------ */

/** Employee brief as returned by the attendance/devices endpoints. */
export interface BeRef {
  id: string | null;
  name: string;
  employee_code?: string | null;
  department_id?: string | null;
  designation_id?: string | null;
  facility_id?: string | null;
}

export type RefFn = (b?: BeRef | null) => (EmployeeRef & { department_id: string; facility_id: string }) | null;

/** Resolves department / designation names through the cached org dictionaries. */
export async function refMapper(): Promise<RefFn> {
  const { dept, desig } = await orgDictionaries();
  return (b) =>
    b
      ? {
          id: b.id ?? '',
          name: b.name,
          employee_code: b.employee_code ?? '',
          department: b.department_id ? dept.get(b.department_id)?.name : undefined,
          designation: b.designation_id ? desig.get(b.designation_id)?.name : undefined,
          photo_url: null,
          department_id: b.department_id ?? '',
          facility_id: b.facility_id ?? '',
        }
      : null;
}

/** Error in the backend envelope shape so apiErrorMessage / apiErrorCode read it. */
export function feError(code: string, message: string) {
  return Object.assign(new Error(message), { response: { status: 422, data: { error: { code, message } } } });
}

const review = (s?: string | null): ReviewStatus | null => (s === 'approved' ? 'accepted' : (s as ReviewStatus | null) ?? null);

/* ------------------------------------------------------------------ */
/* Daily records & punches                                             */
/* ------------------------------------------------------------------ */

export interface BeDaily {
  id: string;
  employee_id: string;
  work_date: string;
  shift_code?: string | null;
  shift?: ShiftInfo | null;
  first_in: string | null;
  last_out: string | null;
  worked_minutes: number;
  status: string;
  late_minutes: number;
  early_out_minutes: number;
  night_minutes: number;
  ot_candidate_minutes: number;
  ot_approved_minutes: number;
  source?: string;
  exceptions?: string[];
  correction_reason?: string | null;
  locked?: boolean;
}

export function dailyStatus(status: string, workDate: string, firstIn: string | null, lastOut: string | null): DailyStatus {
  const today = orgToday();
  if (status === 'not_marked') return firstIn ? 'in_progress' : 'not_yet_in';
  if (workDate === today && firstIn && !lastOut && ['present', 'late', 'early_out'].includes(status)) return 'in_progress';
  return (status in DAILY_CELL ? status : 'no_shift') as DailyStatus;
}

function dailyFlags(exceptions: string[] = [], source: string | undefined, workDate: string): string[] {
  const out: string[] = [];
  if (exceptions.includes('MISSING_CHECKOUT') && workDate < orgToday()) out.push('missing_out');
  if (exceptions.includes('FLAGGED_PUNCH_PENDING')) out.push('flagged_pending');
  if (source === 'regularization') out.push('regularized');
  if (source === 'hr_correction') out.push('corrected');
  return out;
}

export const toDaily = (d: BeDaily): DailyRecord => ({
  id: d.id,
  employee_id: d.employee_id,
  work_date: d.work_date,
  shift: d.shift ?? null,
  first_in: d.first_in,
  last_out: d.last_out,
  worked_minutes: d.worked_minutes ?? 0,
  late_minutes: d.late_minutes ?? 0,
  early_minutes: d.early_out_minutes ?? 0,
  ot_minutes: d.ot_candidate_minutes ?? 0,
  ot_approved: !!d.ot_candidate_minutes && (d.ot_approved_minutes ?? 0) >= d.ot_candidate_minutes,
  night_minutes: d.night_minutes ?? 0,
  status: dailyStatus(d.status, d.work_date, d.first_in, d.last_out),
  flags: dailyFlags(d.exceptions, d.source, d.work_date),
  regularized: d.source === 'regularization',
  corrected: d.source === 'hr_correction',
  correction_reason: d.source === 'hr_correction' ? d.correction_reason ?? null : null,
  locked: !!d.locked,
});

export function summarize(days: DailyRecord[], raw: BeDaily[]): AttendanceSummary {
  const n = (...s: DailyStatus[]) => days.filter((d) => s.includes(d.status)).length;
  const sum = (f: (d: BeDaily) => number) => raw.reduce((a, d) => a + (f(d) || 0), 0);
  const h = (m: number) => Math.round((m / 60) * 10) / 10;
  return {
    present: n('present', 'late', 'early_out', 'in_progress'),
    late: n('late'),
    early_out: n('early_out'),
    half_day: n('half_day'),
    absent: n('absent'),
    on_leave: n('on_leave'),
    weekly_off: n('weekly_off'),
    holiday: n('holiday'),
    worked_hours: h(sum((d) => d.worked_minutes)),
    ot_hours: h(sum((d) => d.ot_approved_minutes)),
    ot_pending_hours: h(sum((d) => Math.max(0, d.ot_candidate_minutes - d.ot_approved_minutes))),
    late_minutes: sum((d) => d.late_minutes),
    regularized: days.filter((d) => d.regularized).length,
  };
}

export interface BeEvent {
  id: string;
  employee_id: string;
  work_date: string;
  timestamp: string;
  direction: 'in' | 'out';
  source: PunchSource;
  mode?: string | null;
  inside_fence: boolean | null;
  validation: 'accepted' | 'flagged';
  flags?: string[];
  review_status?: string | null;
  review_reason?: string | null;
  reviewed_at?: string | null;
  fence_name?: string | null;
  accuracy_m?: number | null;
  mock_flag?: boolean;
  client_punch_id?: string | null;
  reason_code?: string | null;
  duplicate?: boolean;
}

export const toEvent = (e: BeEvent, employee?: EmployeeRef | null): PunchEvent => ({
  id: e.id,
  employee_id: e.employee_id,
  employee: employee ?? null,
  timestamp: e.timestamp,
  work_date: e.work_date,
  direction: e.direction,
  source: e.source,
  validation: e.validation,
  reason_code: (e.reason_code as PunchReason | null) ?? null,
  reason_message: e.flags?.length ? e.flags.join(', ') : null,
  location_status: (e.inside_fence === true ? 'inside' : e.inside_fence === false ? 'outside' : e.mode === 'anywhere' ? 'not_required' : 'unknown') as LocationStatus,
  fence_name: e.fence_name ?? null,
  accuracy_m: e.accuracy_m ?? null,
  location: null,
  location_masked: true,
  mock_flag: !!e.mock_flag,
  client_punch_id: e.client_punch_id ?? null,
  device_name: null,
  review_status: review(e.review_status),
  review_reason: e.review_reason ?? null,
  reviewed_by: null,
  reviewed_at: e.reviewed_at ?? null,
});

export const punchMessage = (e: BeEvent) =>
  e.duplicate
    ? 'This punch was already recorded.'
    : e.validation === 'flagged'
      ? `Recorded and sent for review (${(e.flags ?? []).join(', ') || 'flagged'}).`
      : e.inside_fence
        ? `Recorded${e.fence_name ? ` inside ${e.fence_name}` : ''}.`
        : 'Recorded.';

/* ------------------------------------------------------------------ */
/* Regularisations                                                      */
/* ------------------------------------------------------------------ */

export interface BeReg {
  id: string;
  employee_id: string;
  employee: BeRef | null;
  work_date: string;
  type?: Regularization['type'] | null;
  original?: { first_in: string | null; last_out: string | null; status: string | null };
  requested_in: string | null;
  requested_out: string | null;
  reason: string;
  evidence_ref?: string | null;
  status: Regularization['status'];
  approver: BeRef | null;
  workflow_instance_id?: string | null;
  decided_by_ref?: BeRef | null;
  decided_at?: string | null;
  decision_reason?: string | null;
  raised_by_ref?: BeRef | null;
  on_behalf: boolean;
  created_at: string;
  can_decide: boolean;
  period_locked: boolean;
}

export const toReg = (r: BeReg, ref: RefFn): Regularization => ({
  id: r.id,
  employee_id: r.employee_id,
  employee: ref(r.employee),
  work_date: r.work_date,
  type: r.type ?? (r.requested_in && r.requested_out ? 'missed_both' : r.requested_in ? 'missed_in' : 'missed_out'),
  original: {
    first_in: r.original?.first_in ?? null,
    last_out: r.original?.last_out ?? null,
    status: r.original?.status ? dailyStatus(r.original.status, r.work_date, r.original.first_in, r.original.last_out) : null,
  },
  requested_in: r.requested_in,
  requested_out: r.requested_out,
  reason: r.reason,
  evidence_ref: r.evidence_ref ?? null,
  status: r.status,
  approver: ref(r.approver),
  approval_id: r.workflow_instance_id ?? null,
  decided_by: ref(r.decided_by_ref),
  decided_at: r.decided_at ?? null,
  decision_reason: r.decision_reason ?? null,
  raised_by: ref(r.raised_by_ref),
  on_behalf: r.on_behalf,
  created_at: r.created_at,
  can_decide: r.can_decide,
  period_locked: r.period_locked,
});

/* ------------------------------------------------------------------ */
/* Geo-fences & work modes                                              */
/* ------------------------------------------------------------------ */

export interface BeFence {
  id: string;
  type: GeoFence['type'];
  name: string;
  facility_id: string | null;
  employee_id: string | null;
  shape_type: 'circle' | 'polygon';
  center: { lat: number; lng: number } | null;
  radius_m: number | null;
  geometry?: { type: string; coordinates: unknown };
  effective_from: string;
  active: boolean;
  accuracy_threshold_m?: number | null;
  low_accuracy_action?: 'reject' | 'flag' | null;
  reject_mock_location?: boolean | null;
  updated_at?: string;
  updated_by?: string | null;
}

export function toFence(f: BeFence, facilityName?: (id: string) => string | undefined, defaultAccuracy = 100): GeoFence {
  let polygon: [number, number][] | null = null;
  if (f.shape_type === 'polygon' && f.geometry?.type === 'Polygon') {
    const ring = (f.geometry.coordinates as number[][][])[0] ?? [];
    polygon = ring.slice(0, ring.length > 1 ? -1 : undefined).map(([lng, lat]) => [lat, lng] as [number, number]);
  }
  return {
    id: f.id,
    name: f.name,
    type: f.type,
    facility_id: f.facility_id,
    facility_name: f.facility_id ? facilityName?.(f.facility_id) ?? null : null,
    employee_id: f.employee_id,
    employee: null,
    shape: f.shape_type,
    center: f.center ?? null,
    radius_m: f.radius_m ?? null,
    polygon,
    accuracy_threshold_m: f.accuracy_threshold_m ?? defaultAccuracy,
    low_accuracy_action: f.low_accuracy_action ?? 'flag',
    reject_mock_location: f.reject_mock_location ?? true,
    effective_from: f.effective_from,
    status: f.active === false ? 'inactive' : 'active',
    updated_at: f.updated_at ?? '',
    updated_by: f.updated_by ?? null,
  };
}

export function fenceBody(d: Partial<GeoFencePayload>) {
  return {
    name: d.name,
    type: d.type,
    facility_id: d.facility_id ?? undefined,
    employee_id: d.employee_id ?? undefined,
    center: d.shape === 'circle' ? d.center ?? undefined : undefined,
    radius_m: d.shape === 'circle' ? d.radius_m ?? undefined : undefined,
    polygon: d.shape === 'polygon' && d.polygon ? d.polygon.map(([lat, lng]) => [lng, lat]) : undefined,
    effective_from: d.effective_from,
    status: d.status,
    accuracy_threshold_m: d.accuracy_threshold_m,
    low_accuracy_action: d.low_accuracy_action,
    reject_mock_location: d.reject_mock_location,
  };
}

const MODE_ORDER: WorkMode[] = ['office', 'work_from_home', 'hybrid', 'field', 'anywhere'];
const LOCATION_RULE: Record<WorkMode, string> = {
  office: 'Inside a facility geo-fence',
  work_from_home: 'Inside the registered home fence',
  hybrid: 'Office days: facility fence · other days: home fence',
  field: 'Inside an assigned field zone',
  anywhere: 'No location check',
};

export interface BeModePolicy {
  allowed_sources: PunchSource[];
  on_failure: 'reject' | 'flag' | 'accept';
  home_day_on_failure?: 'reject' | 'flag' | 'accept' | null;
  require_selfie?: boolean;
}

export const toPolicies = (m: Record<string, BeModePolicy>): WorkModePolicy[] =>
  MODE_ORDER.filter((k) => m[k]).map((k) => ({
    mode: k,
    label: WORK_MODE_LABEL[k],
    location_rule: LOCATION_RULE[k],
    allowed_sources: m[k]!.allowed_sources,
    on_failure: m[k]!.on_failure === 'reject' ? 'reject' : 'flag',
    selfie_required: !!m[k]!.require_selfie,
  }));

/** Frontend weekday index (0 = Sunday) <-> backend (0 = Monday). */
export const dowToBe = (d: number) => (d + 6) % 7;
export const dowFromBe = (d: number) => (d + 1) % 7;

export interface BeAssignment {
  employee: BeRef;
  mode: WorkMode;
  home_fence_id: string | null;
  home_fence_name?: string | null;
  zone_fence_ids: string[];
  office_days: number[];
  effective_from: string | null;
  assigned_by?: string | null;
  updated_at?: string | null;
  is_default: boolean;
  scheduled_change?: { mode: WorkMode; effective_from: string } | null;
}

export const toAssignment = (a: BeAssignment, ref: RefFn): WorkModeAssignment => ({
  employee: ref(a.employee)!,
  mode: a.mode,
  home_fence_id: a.home_fence_id,
  home_fence_name: a.home_fence_name ?? null,
  zone_fence_ids: a.zone_fence_ids ?? [],
  office_days: (a.office_days ?? []).map(dowFromBe).sort(),
  effective_from: a.effective_from,
  assigned_by: a.assigned_by ?? null,
  updated_at: a.updated_at ?? null,
  is_default: a.is_default,
  scheduled_change: a.scheduled_change ?? null,
});

/* ------------------------------------------------------------------ */
/* Team grid, live board, exceptions                                    */
/* ------------------------------------------------------------------ */

export interface BeGrid {
  from: string;
  to: string;
  dates: string[];
  rows: { employee: BeRef; days: Record<string, { status: string; first_in: string | null; last_out: string | null; exceptions: string[]; source?: string; ot_minutes?: number }> }[];
  total: number;
}

export function toTeamRows(g: BeGrid, ref: RefFn): TeamRow[] {
  return g.rows.map((r) => {
    const days: Record<string, TeamCell> = {};
    let ot = 0;
    for (const [date, c] of Object.entries(r.days)) {
      const status = dailyStatus(c.status, date, c.first_in, c.last_out);
      days[date] = { status, code: DAILY_CELL[status].code, first_in: c.first_in, last_out: c.last_out, flags: dailyFlags(c.exceptions, c.source, date) };
      ot += c.ot_minutes ?? 0;
    }
    const cnt = (...s: DailyStatus[]) => Object.values(days).filter((d) => s.includes(d.status)).length;
    return {
      employee: ref(r.employee)!,
      days,
      totals: { present: cnt('present', 'late', 'early_out', 'in_progress'), late: cnt('late'), absent: cnt('absent'), on_leave: cnt('on_leave'), weekly_off: cnt('weekly_off'), ot_hours: Math.round((ot / 60) * 10) / 10 },
    };
  });
}

export interface BeLive {
  date: string;
  board: { employee_id: string; employee: BeRef | null; shift_code: string; department_id: string; facility_id?: string | null; status: string; shift: ShiftInfo | null; first_in?: string | null; last_out?: string | null; late_minutes?: number; work_mode?: WorkMode; source?: PunchSource | null; flagged?: boolean }[];
  coverage: { department_id: string; shift_code: string; rostered: number; present: number; required: number | null; below_min: boolean | null; facility_id?: string | null; shift?: ShiftInfo | null; active?: boolean }[];
}

export async function toLiveBoard(b: BeLive, ref: RefFn, filter: { shift?: string; work_mode?: string }): Promise<LiveBoard> {
  const { dept } = await orgDictionaries();
  const staff: LiveStaff[] = b.board
    .map((s) => ({
      employee: ref(s.employee) ?? { id: s.employee_id, name: s.employee_id, employee_code: '' },
      department_id: s.department_id,
      facility_id: s.facility_id ?? '',
      status: (s.status === 'present' && (s.late_minutes ?? 0) > 0 ? 'late' : s.status) as LiveStatus,
      shift: s.shift,
      first_in: s.first_in ?? null,
      last_out: s.last_out ?? null,
      late_minutes: s.late_minutes ?? 0,
      work_mode: s.work_mode ?? 'office',
      source: s.source ?? null,
      flagged: !!s.flagged,
    }))
    .filter((s) => (!filter.shift || s.shift?.code === filter.shift) && (!filter.work_mode || s.work_mode === filter.work_mode));
  const byDept = new Map<string, BeLive['coverage']>();
  b.coverage.forEach((c) => byDept.set(c.department_id, [...(byDept.get(c.department_id) ?? []), c]));
  const departments: LiveDepartment[] = [...byDept.entries()].map(([id, slots]) => {
    const active = slots.filter((s) => s.active);
    const use = active.length ? active : slots;
    const mine = staff.filter((s) => s.department_id === id && (!active.length || active.some((a) => a.shift_code === s.shift?.code)));
    const reqs = use.map((s) => s.required).filter((x): x is number => x !== null && x !== undefined);
    const c = (st: LiveStatus) => mine.filter((s) => s.status === st).length;
    return {
      department_id: id,
      department_name: dept.get(id)?.name ?? id,
      facility_id: use[0]?.facility_id ?? dept.get(id)?.facility_id ?? '',
      active_shift: (active[0] ?? use[0])?.shift ?? null,
      required: reqs.length ? reqs.reduce((a, x) => a + x, 0) : null,
      on_duty: use.reduce((a, s) => a + s.rostered, 0),
      present: c('present'),
      late: c('late'),
      absent: c('absent'),
      on_leave: c('on_leave'),
      not_yet_in: c('not_yet_in'),
      checked_out: c('checked_out'),
      below_minimum: use.some((s) => s.below_min === true),
    };
  });
  const totals = Object.fromEntries((['present', 'late', 'absent', 'on_leave', 'not_yet_in', 'checked_out', 'off_duty'] as LiveStatus[]).map((k) => [k, staff.filter((s) => s.status === k).length])) as Record<LiveStatus, number>;
  return { as_of: new Date().toISOString(), departments, staff, totals };
}

export interface BeException {
  id: string;
  type: AttendanceException['type'];
  severity: AttendanceException['severity'];
  employee_id: string;
  employee: BeRef | null;
  work_date: string;
  timestamp: string | null;
  detail: string;
  event_id: string | null;
  review_status: string | null;
  can_review: boolean;
}

export const toException = (x: BeException, ref: RefFn): AttendanceException => ({
  id: x.id,
  type: x.type,
  severity: x.severity,
  employee: ref(x.employee) ?? { id: x.employee_id, name: x.employee_id, employee_code: '' },
  work_date: x.work_date,
  timestamp: x.timestamp,
  detail: x.detail,
  event_id: x.event_id,
  review_status: review(x.review_status),
  can_review: x.can_review,
});

/* ------------------------------------------------------------------ */
/* Map, periods, reports                                               */
/* ------------------------------------------------------------------ */

export interface BeMapRow {
  id: string;
  employee_id: string;
  employee: BeRef | null;
  timestamp: string;
  direction: 'in' | 'out';
  location: { type: 'Point'; coordinates: [number, number] };
  inside_fence: boolean | null;
  validation: 'accepted' | 'flagged';
  source: PunchSource;
  facility_id?: string | null;
}

export function mapAggregates(rows: BeMapRow[], fences: GeoFence[], facilityName: (id: string) => string): MapAggregate[] {
  const by = new Map<string, BeMapRow[]>();
  rows.forEach((r) => r.facility_id && by.set(r.facility_id, [...(by.get(r.facility_id) ?? []), r]));
  return [...by.entries()].map(([fid, rs]) => {
    const fence = fences.find((f) => f.facility_id === fid && f.type === 'facility' && f.center);
    const lat = fence?.center?.lat ?? rs.reduce((a, r) => a + r.location.coordinates[1], 0) / rs.length;
    const lng = fence?.center?.lng ?? rs.reduce((a, r) => a + r.location.coordinates[0], 0) / rs.length;
    return {
      facility_id: fid,
      facility_name: facilityName(fid),
      lat,
      lng,
      inside: rs.filter((r) => r.inside_fence === true).length,
      outside: rs.filter((r) => r.inside_fence === false).length,
      flagged: rs.filter((r) => r.validation === 'flagged').length,
      total: rs.length,
    };
  });
}

export type BePeriod = Omit<AttendancePeriod, 'locked_by'> & { locked_by: BeRef | null };
export const toPeriod = (p: BePeriod, ref: RefFn): AttendancePeriod => ({ ...p, locked_by: ref(p.locked_by) });

const BE_REPORT: Record<ReportKey, string> = {
  daily_register: 'daily',
  muster_roll: 'muster',
  late_early: 'late-early',
  absenteeism: 'absenteeism',
  overtime: 'overtime',
  work_mode_summary: 'work-mode',
  geofence_exceptions: 'geofence',
  regularizations: 'regularizations',
};
const TITLE: Record<ReportKey, string> = {
  daily_register: 'Daily register',
  muster_roll: 'Muster roll',
  late_early: 'Late / early',
  absenteeism: 'Absenteeism',
  overtime: 'Overtime',
  work_mode_summary: 'Work-mode summary',
  geofence_exceptions: 'Geo-fence exceptions',
  regularizations: 'Regularisations',
};

type Row = Record<string, string | number | null>;
const hrs = (m?: number | null) => Math.round(((m ?? 0) / 60) * 10) / 10;
const col = (key: string, label: string, align?: ReportColumn['align']): ReportColumn => ({ key, label, align });

/** Run an attendance report on the backend and shape it as columns + rows. */
export async function runReport(key: ReportKey, q: Record<string, string | number | boolean | undefined>): Promise<ReportResult> {
  const from = String(q.from ?? orgToday());
  const to = String(q.to ?? from);
  const params = { date_from: from, date_to: to, facility_id: q.facility_id || undefined, department_id: q.department_id || undefined };
  const { data } = await http.get<unknown[]>(`/attendance/reports/${BE_REPORT[key]}`, { params });
  const ref = await refMapper();
  const emp = (b?: BeRef | null) => ref(b);
  let columns: ReportColumn[] = [];
  let rows: Row[] = [];
  const base = (b?: BeRef | null) => {
    const e = emp(b);
    return { employee: e?.name ?? '—', code: e?.employee_code ?? '', department: e?.department ?? '' };
  };
  const baseCols = [col('employee', 'Employee'), col('code', 'Code'), col('department', 'Department')];

  if (key === 'daily_register' || key === 'late_early') {
    const ds = data as (BeDaily & { employee: BeRef | null })[];
    columns = [...baseCols, ...(key === 'late_early' ? [col('date', 'Date')] : []), col('status', 'Status'), col('first_in', 'In'), col('last_out', 'Out'), col('worked', 'Worked (h)', 'right'), col('late', 'Late (min)', 'right'), col('early', 'Early (min)', 'right')];
    rows = ds.map((d) => ({ ...base(d.employee), date: d.work_date, status: dailyStatus(d.status, d.work_date, d.first_in, d.last_out), first_in: isoToLocalHm(d.first_in) || null, last_out: isoToLocalHm(d.last_out) || null, worked: hrs(d.worked_minutes), late: d.late_minutes ?? 0, early: d.early_out_minutes ?? 0 }));
  } else if (key === 'muster_roll') {
    const ds = data as { employee_id: string; employee: BeRef | null; days: Record<string, string> }[];
    const dates: string[] = [];
    for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) dates.push(d.toISOString().slice(0, 10));
    columns = [col('employee', 'Employee'), col('code', 'Code'), ...dates.map((d) => col(d, d.slice(8), 'center')), col('p', 'P', 'right'), col('a', 'A', 'right')];
    rows = ds.map((r) => {
      const vals = dates.map((d) => r.days[d] ?? '');
      return { ...base(r.employee), ...Object.fromEntries(dates.map((d, i) => [d, vals[i] || '-'])), p: vals.filter((v) => v === 'P').length + vals.filter((v) => v === 'HD').length * 0.5, a: vals.filter((v) => v === 'A').length };
    });
  } else if (key === 'absenteeism' || key === 'overtime') {
    const ds = data as (BeDaily & { employee: BeRef | null })[];
    const by = new Map<string, (BeDaily & { employee: BeRef | null })[]>();
    ds.forEach((d) => by.set(d.employee_id, [...(by.get(d.employee_id) ?? []), d]));
    if (key === 'absenteeism') {
      columns = [...baseCols, col('absent_days', 'Absent days (LOP)', 'right'), col('dates', 'Dates')];
      rows = [...by.values()].map((g) => ({ ...base(g[0]!.employee), absent_days: g.length, dates: g.map((d) => d.work_date.slice(5)).join(', ') }));
    } else {
      columns = [...baseCols, col('days', 'OT days', 'right'), col('candidate', 'OT worked (h)', 'right'), col('approved', 'Approved (h)', 'right'), col('pending', 'Pending (h)', 'right'), col('night', 'Night (h)', 'right')];
      rows = [...by.values()].map((g) => {
        const s = (f: (d: BeDaily) => number) => g.reduce((a, d) => a + (f(d) || 0), 0);
        return { ...base(g[0]!.employee), days: g.length, candidate: hrs(s((d) => d.ot_candidate_minutes)), approved: hrs(s((d) => d.ot_approved_minutes)), pending: hrs(s((d) => d.ot_candidate_minutes - d.ot_approved_minutes)), night: hrs(s((d) => d.night_minutes)) };
      });
    }
  } else if (key === 'work_mode_summary') {
    const ds = data as { _id: { mode: string | null; validation: string }; count: number }[];
    const by = new Map<string, Row>();
    ds.forEach((r) => {
      const m = r._id.mode ?? 'office';
      const row = by.get(m) ?? { mode: WORK_MODE_LABEL[m as WorkMode] ?? m, accepted: 0, flagged: 0, total: 0 };
      row[r._id.validation] = Number(row[r._id.validation] ?? 0) + r.count;
      row.total = Number(row.total) + r.count;
      by.set(m, row);
    });
    columns = [col('mode', 'Work mode'), col('accepted', 'Accepted', 'right'), col('flagged', 'Flagged', 'right'), col('total', 'Total punches', 'right')];
    rows = [...by.values()];
  } else if (key === 'geofence_exceptions') {
    const ds = data as (BeEvent & { employee: BeRef | null; outcome: string })[];
    columns = [...baseCols, col('time', 'Time'), col('direction', 'Direction'), col('source', 'Source'), col('reason', 'Reason'), col('result', 'Result'), col('review', 'Review')];
    rows = ds.map((e) => ({ ...base(e.employee), time: e.timestamp ? `${e.timestamp.slice(0, 10)} ${isoToLocalHm(e.timestamp)}` : null, direction: e.direction, source: e.source, reason: e.reason_code ?? (e.flags ?? []).join(', '), result: e.outcome, review: review(e.review_status) ?? '' }));
  } else {
    const ds = data as BeReg[];
    columns = [...baseCols, col('date', 'Work date'), col('type', 'Type'), col('status', 'Status'), col('approver', 'Approver'), col('decided', 'Decided'), col('reason', 'Reason')];
    rows = ds.map((r) => { const x = toReg(r, ref); return { ...base(r.employee), date: x.work_date, type: x.type.replace(/_/g, ' '), status: x.status, approver: x.approver?.name ?? '', decided: x.decided_at ? x.decided_at.slice(0, 10) : '', reason: x.reason }; });
  }
  return { key, title: TITLE[key], from, to, columns, rows, generated_at: new Date().toISOString() };
}

/* ------------------------------------------------------------------ */
/* Devices                                                             */
/* ------------------------------------------------------------------ */

export interface BeKiosk {
  identification_methods: KioskConfig['identification_methods'];
  lockdown: boolean;
  display_photo: boolean;
  assigned_entry_point?: string | null;
  auto_reset_seconds?: number | null;
}

export interface BeDevice {
  id: string;
  name: string;
  type: Device['type'];
  serial_no?: string | null;
  facility_id: string | null;
  entry_point: string | null;
  employee_id?: string | null;
  employee?: BeRef | null;
  status: 'active' | 'decommissioned';
  token_ref?: string | null;
  token_issued_at?: string | null;
  app_version?: string | null;
  created_at: string;
  decommissioned_at?: string | null;
  health_state?: DeviceHealth;
  issues?: { type: string; message: string }[];
  health?: { online?: boolean; last_heartbeat?: string | null; last_sync?: string | null; pending_count?: number | null; battery?: number | null; version?: string | null };
  kiosk?: BeKiosk | null;
}

export const deviceCode = (d: { id: string; serial_no?: string | null }) => d.serial_no || d.id.slice(-6).toUpperCase();

export const toKioskConfig = (k: BeKiosk): KioskConfig => ({
  identification_methods: k.identification_methods,
  lockdown: k.lockdown,
  display_photo: k.display_photo,
  assigned_entry_point: k.assigned_entry_point ?? '',
  auto_reset_seconds: k.auto_reset_seconds ?? 6,
});

export function toDevice(d: BeDevice, ref: RefFn, facilityName: (id: string) => string | undefined): Device {
  const h = d.health ?? {};
  const health: DeviceHealth =
    d.status === 'decommissioned' ? 'decommissioned' : d.health_state ?? (h.online ? 'online' : h.last_heartbeat || h.last_sync ? 'offline' : 'never_seen');
  return {
    id: d.id,
    device_code: deviceCode(d),
    name: d.name,
    type: d.type,
    facility_id: d.facility_id ?? null,
    facility_name: d.facility_id ? facilityName(d.facility_id) ?? null : null,
    entry_point: d.entry_point ?? null,
    assigned_employee: ref(d.employee),
    status: d.status === 'decommissioned' ? 'decommissioned' : health === 'never_seen' && d.type !== 'app' ? 'provisioned' : 'active',
    health,
    token_ref: d.token_ref ?? null,
    token_issued_at: d.token_issued_at ?? null,
    app_version: h.version ?? d.app_version ?? null,
    outdated: !!d.issues?.some((i) => i.type === 'outdated_version'),
    last_heartbeat: h.last_heartbeat ?? null,
    last_sync: h.last_sync ?? null,
    pending_count: h.pending_count ?? 0,
    battery: h.battery ?? null,
    kiosk_config: d.kiosk ? toKioskConfig(d.kiosk) : null,
    issues: (d.issues ?? []).map((i) => i.message),
    created_at: d.created_at,
    decommissioned_at: d.decommissioned_at ?? null,
  };
}

export const toToken = (deviceId: string, token: string): TokenIssue => ({ device_id: deviceId, token, token_ref: token.slice(-4), issued_at: new Date().toISOString() });

export type BeAlert = DeviceAlert;

/* Enrolment, cards, captures */

export const CHANNEL_TO_BE: Partial<Record<EnrollmentChannel, string>> = { pin: 'kiosk_pin', qr: 'qr' };

export interface BeEnrollment {
  id: string;
  employee_id: string;
  employee: BeRef | null;
  channel: 'kiosk_pin' | 'qr';
  status: 'active' | 'revoked';
  pin_set: boolean;
  locked?: boolean;
  locked_until?: string | null;
  created_at: string;
  enrolled_by_name?: string | null;
}

export const toEnrollment = (e: BeEnrollment, ref: RefFn): Enrollment => ({
  id: e.id,
  employee: ref(e.employee),
  employee_id: e.employee_id,
  channel: e.channel === 'kiosk_pin' ? 'pin' : 'qr',
  status: e.status === 'active' && (e.locked || (e.locked_until && e.locked_until > new Date().toISOString())) ? 'locked' : e.status,
  pin_set: e.pin_set,
  enrolled_at: e.created_at,
  enrolled_by: e.enrolled_by_name ?? null,
  locked_until: e.locked_until ?? null,
});

export interface BeCard {
  id: string;
  card_uid: string;
  employee_id: string;
  employee?: BeRef | null;
  status: 'active' | 'revoked';
  issued_at: string;
  revoked_at?: string | null;
  revoked_reason?: string | null;
}

export const toCard = (c: BeCard, ref: RefFn): AccessCard => ({
  id: c.id,
  card_uid: c.card_uid,
  employee: ref(c.employee),
  employee_id: c.employee_id,
  status: c.status,
  issued_at: c.issued_at,
  revoked_at: c.revoked_at ?? null,
  revoke_reason: c.revoked_reason ?? null,
});

export interface BeCapture {
  id: string;
  client_punch_id: string;
  device_id: string | null;
  device_name?: string | null;
  channel: 'kiosk' | 'card' | 'app';
  employee?: BeRef | null;
  direction: 'in' | 'out';
  device_time: string;
  server_time: string;
  status: CaptureLog['status'];
  reason?: string | null;
  card_uid?: string | null;
  attempted_employee_code?: string | null;
  skew_seconds?: number | null;
  resolution?: { status: 'resolved' | 'dismissed'; employee?: BeRef | null; notes: string; by_name?: string | null; at: string } | null;
}

export const toCapture = (c: BeCapture, ref: RefFn): CaptureLog => ({
  id: c.id,
  client_punch_id: c.client_punch_id,
  device_id: c.device_id,
  device_name: c.device_name ?? null,
  channel: c.channel === 'app' ? 'mobile' : c.channel,
  employee: ref(c.employee),
  direction: c.direction,
  device_time: c.device_time,
  server_time: c.server_time,
  status: c.status,
  reason: c.reason ?? null,
  identifier_masked: c.card_uid ?? c.attempted_employee_code ?? null,
  clock_skew_s: c.skew_seconds ?? null,
  resolution: c.resolution
    ? { status: c.resolution.status === 'dismissed' ? 'discarded' : 'resolved', employee: ref(c.resolution.employee), note: c.resolution.notes, by: c.resolution.by_name ?? null, at: c.resolution.at }
    : null,
});
