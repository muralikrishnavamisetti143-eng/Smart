/**
 * Attendance mock engine: collections, shift/rule evaluation, punch validation pipeline,
 * daily derivation and deterministic seed data. Mirrors the backend's business rules
 * (docs/specs/03 + 04) closely enough to build real screens against.
 */
import { db, newId, nowIso } from '@/lib/mock/db';
import { col, createApproval, empById, empRef, approverFor, type Ctx, type Emp } from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import { env } from '@/config/env';
import { fenceCenter, offsetMeters, testFence } from '../geo';
import type {
  DailyRecord,
  DailyStatus,
  DeviceLifecycle,
  DeviceType,
  GeoFence,
  KioskConfig,
  LocationStatus,
  PunchDirection,
  PunchEvent,
  PunchReason,
  PunchSource,
  PunchValidation,
  Regularization,
  RegularizationStatus,
  RegularizationType,
  ReviewStatus,
  ShiftInfo,
  WorkMode,
  WorkModePolicy,
} from '../types';

export const TZ = env.timezone;

/* ------------------------------------------------------------------ */
/* Config (would come from Company Administration in production)       */
/* ------------------------------------------------------------------ */

export const RULES = {
  grace_minutes: 10,
  half_day_minutes: 240,
  ot_threshold_minutes: 30,
  regularization_monthly_limit: 5,
  dedup_window_seconds: 120,
  event_retention_days: 10,
  clock_skew_seconds: 300,
  pin_max_attempts: 5,
  pin_lock_minutes: 10,
  offline_after_minutes: 10,
  degraded_after_minutes: 3,
  stale_sync_minutes: 30,
  large_buffer: 50,
  low_battery: 20,
};

export const LATEST_DEVICE_VERSION = '3.4.2';

export const SHIFTS: Record<string, ShiftInfo> = {
  M: { code: 'M', name: 'Morning', start: '07:00', end: '15:00', crosses_midnight: false },
  G: { code: 'G', name: 'General', start: '09:00', end: '17:30', crosses_midnight: false },
  E: { code: 'E', name: 'Evening', start: '15:00', end: '23:00', crosses_midnight: false },
  N: { code: 'N', name: 'Night', start: '21:00', end: '07:00', crosses_midnight: true },
};

/** Required headcount per department per shift (from the Shifts roster in production). */
export const REQUIRED: Record<string, Record<string, number>> = {
  dep_icu: { M: 3, E: 2, N: 2 },
  dep_er: { M: 2, E: 2, N: 1 },
  dep_ward: { M: 2, E: 1, N: 1 },
  dep_ot: { M: 2, G: 1 },
  dep_nicu: { M: 2, E: 1, N: 1 },
  dep_lab: { M: 1, E: 1, N: 1 },
  dep_hk: { M: 1, E: 1, N: 1 },
  dep_sec: { M: 1, E: 1, N: 1 },
};

export const REASON_TEXT: Record<PunchReason, string> = {
  OUTSIDE_GEOFENCE: 'Your location is outside the permitted geo-fence.',
  LOW_ACCURACY: 'GPS accuracy is worse than the allowed threshold. Move to an open area and retry, or use the kiosk.',
  MOCK_LOCATION: 'A mock-location app or spoofed GPS signal was detected. Punch rejected and logged.',
  LOCATION_REQUIRED: 'Location is required for your work mode. Allow location access, or use the kiosk.',
  SOURCE_NOT_ALLOWED: 'This punch channel is not allowed for your work mode.',
  HOME_NOT_REGISTERED: 'No home location is registered for your work-from-home mode. The punch needs approval.',
  CLOCK_SKEW: 'Device time differs significantly from server time. Flagged for review.',
  MANUAL_RESOLUTION: 'Resolved manually from the capture quarantine.',
};

/* ------------------------------------------------------------------ */
/* Documents & collections                                             */
/* ------------------------------------------------------------------ */

export interface EventDoc {
  id: string;
  employee_id: string;
  timestamp: string;
  work_date: string;
  direction: PunchDirection;
  source: PunchSource;
  validation: PunchValidation;
  reason_code: PunchReason | null;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  mock_flag: boolean;
  fence_id: string | null;
  inside: boolean | null;
  distance_m: number | null;
  client_punch_id: string | null;
  device_id: string | null;
  capture_id: string | null;
  review_status: ReviewStatus | null;
  review_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  approval_id: string | null;
}

export interface DailyDoc {
  id: string;
  employee_id: string;
  work_date: string;
  shift_code: string | null;
  first_in: string | null;
  last_out: string | null;
  status: DailyStatus;
  worked_minutes: number;
  late_minutes: number;
  early_minutes: number;
  ot_minutes: number;
  ot_approved: boolean;
  night_minutes: number;
  flags: string[];
  regularized: boolean;
  corrected: boolean;
  correction_reason: string | null;
  override_times: boolean;
  override_status: DailyStatus | null;
}

export interface RegDoc {
  id: string;
  employee_id: string;
  work_date: string;
  type: RegularizationType;
  original: { first_in: string | null; last_out: string | null; status: DailyStatus | null; location_status: LocationStatus | null };
  requested_in: string | null;
  requested_out: string | null;
  reason: string;
  evidence_ref: string | null;
  status: RegularizationStatus;
  approver_id: string | null;
  approval_id: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  raised_by: string;
  created_at: string;
}

export type FenceDoc = Omit<GeoFence, 'facility_name' | 'employee'>;
export type PolicyDoc = WorkModePolicy & { id: string };

export interface ModeDoc {
  id: string;
  employee_id: string;
  mode: WorkMode;
  home_fence_id: string | null;
  zone_fence_ids: string[];
  office_days: number[];
  effective_from: string;
  assigned_by: string | null;
  created_at: string;
}

export interface PeriodDoc {
  id: string;
  period: string;
  facility_scope: string;
  status: 'open' | 'locked';
  locked_at: string | null;
  locked_by: string | null;
  unlocked_at: string | null;
  unlock_reason: string | null;
}

export interface LeaveDoc {
  id: string;
  employee_id: string;
  date: string;
  leave_type: string;
}

export interface MetaDoc {
  id: string;
  seeded_at: string;
  last_sim_date: string;
}

export interface DeviceDoc {
  id: string;
  device_code: string;
  name: string;
  type: DeviceType;
  facility_id: string | null;
  entry_point: string | null;
  assigned_employee_id: string | null;
  status: DeviceLifecycle;
  token_hash: string | null;
  token_ref: string | null;
  token_issued_at: string | null;
  app_version: string | null;
  last_heartbeat: string | null;
  last_sync: string | null;
  pending_count: number;
  battery: number | null;
  kiosk_config: KioskConfig | null;
  /** Mock-only: how the simulated device behaves. */
  sim: 'healthy' | 'offline' | 'stale' | 'none';
  created_at: string;
  decommissioned_at: string | null;
}

export interface EnrollDoc {
  id: string;
  employee_id: string;
  channel: 'pin' | 'qr' | 'mobile' | 'web';
  pin_hash: string | null;
  qr_secret: string | null;
  status: 'active' | 'revoked';
  enrolled_at: string;
  enrolled_by: string | null;
  failed_attempts: number;
  locked_until: string | null;
}

export interface CardDoc {
  id: string;
  card_uid: string;
  employee_id: string;
  status: 'active' | 'revoked';
  issued_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
}

export interface CaptureDoc {
  id: string;
  client_punch_id: string;
  device_id: string | null;
  channel: PunchSource;
  employee_id: string | null;
  direction: PunchDirection;
  device_time: string;
  server_time: string;
  dedup_key: string | null;
  status: 'ingested' | 'duplicate' | 'quarantined';
  reason: string | null;
  identifier_masked: string | null;
  clock_skew_s: number | null;
  event_id: string | null;
  resolution: { status: 'resolved' | 'discarded'; employee_id: string | null; note: string; by: string | null; at: string } | null;
}

export interface AckDoc {
  id: string;
  acknowledged_by: string;
  acknowledged_at: string;
}

export const ac = {
  meta: () => db.collection<MetaDoc>('attendance_meta', () => []),
  events: () => db.collection<EventDoc>('attendance_events', () => []),
  daily: () => db.collection<DailyDoc>('attendance_daily', () => []),
  regs: () => db.collection<RegDoc>('attendance_regularizations', () => []),
  fences: () => db.collection<FenceDoc>('attendance_geofences', () => []),
  policies: () => db.collection<PolicyDoc>('attendance_work_mode_policies', () => []),
  modes: () => db.collection<ModeDoc>('attendance_work_mode_assignments', () => []),
  periods: () => db.collection<PeriodDoc>('attendance_periods', () => []),
  leaves: () => db.collection<LeaveDoc>('attendance_leave_days', () => []),
  devices: () => db.collection<DeviceDoc>('devices', () => []),
  enrollments: () => db.collection<EnrollDoc>('device_enrollments', () => []),
  cards: () => db.collection<CardDoc>('device_access_cards', () => []),
  captures: () => db.collection<CaptureDoc>('capture_logs', () => []),
  acks: () => db.collection<AckDoc>('device_alert_acks', () => []),
};

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

export function hashStr(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic PRNG (mulberry32) so seeds are stable. */
export function rng(seed: string) {
  let a = hashStr(seed);
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mock "hash" — the real backend uses a slow salted hash; plaintext is never stored. */
export const secretHash = (kind: string, value: string) => `h_${hashStr(`${kind}:${value}`).toString(36)}`;

export const todayLocal = () => dayjs().tz(TZ).format('YYYY-MM-DD');
export const addDays = (date: string, n: number) => dayjs.utc(date).add(n, 'day').format('YYYY-MM-DD');
export const localMs = (date: string, hm: string) => dayjs.tz(`${date} ${hm}`, TZ).valueOf();
export const localDate = (iso: string) => dayjs.utc(iso).tz(TZ).format('YYYY-MM-DD');
export const dayOfWeek = (date: string) => dayjs.utc(date).day();
const dayIndex = (date: string) => Math.floor(dayjs.utc(date).valueOf() / 86_400_000);
const MIN = 60_000;

export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  let d = from;
  let guard = 0;
  while (d <= to && guard++ < 400) {
    out.push(d);
    d = addDays(d, 1);
  }
  return out;
}

export const empNum = (id: string) => Number(id.replace(/\D/g, '')) || 0;

/** Employees that attendance applies to (suspended / exited / pre-joining excluded). */
export function attEmployees(): Emp[] {
  return col.employees().filter((e) => ['active', 'probation', 'notice'].includes(e.status));
}

export function deptName(id?: string | null) {
  return col.departments().find((d: any) => d.id === id)?.name ?? '—';
}
export function facilityName(id?: string | null) {
  return id ? (col.facilities().find((f: any) => f.id === id)?.name ?? id) : null;
}

/* ------------------------------------------------------------------ */
/* Shifts                                                              */
/* ------------------------------------------------------------------ */

/** Rostered shift code for an employee on a date; null = weekly off. (Roster module is the source in production.) */
export function shiftCodeFor(emp: Emp, date: string): string | null {
  const n = empNum(emp.id);
  const dow = dayOfWeek(date);
  if (emp.cadre === 'admin' || emp.staff_category === 'non_clinical') return dow === 0 ? null : 'G';
  if (emp.cadre === 'doctor') return (dayIndex(date) + n) % 7 === 0 ? null : n % 2 ? 'M' : 'G';
  if (emp.department_id === 'dep_pha') return dow === 0 ? null : 'G';
  const cycle: (string | null)[] = ['M', 'M', 'E', 'E', 'N', 'N', null];
  return cycle[(dayIndex(date) + n) % 7] ?? null;
}

export function shiftWindow(date: string, code: string) {
  const s = SHIFTS[code]!;
  const start = localMs(date, s.start);
  let end = localMs(date, s.end);
  if (end <= start) end += 86_400_000;
  return { start, end };
}

/** Business date of a punch: early-morning check-outs belong to the previous day's night shift. */
export function workDateFor(emp: Emp, iso: string, direction: PunchDirection) {
  const local = dayjs.utc(iso).tz(TZ);
  const d = local.format('YYYY-MM-DD');
  const prev = addDays(d, -1);
  if (shiftCodeFor(emp, prev) === 'N' && ((direction === 'out' && local.hour() < 12) || (direction === 'in' && local.hour() < 3))) return prev;
  return d;
}

export function isOnLeave(empId: string, date: string) {
  return ac.leaves().some((l) => l.employee_id === empId && l.date === date);
}

/* ------------------------------------------------------------------ */
/* Periods                                                             */
/* ------------------------------------------------------------------ */

export function isLocked(date: string, facilityId?: string | null) {
  return ac.periods().some((p) => p.status === 'locked' && date.startsWith(p.period) && (p.facility_scope === 'all' || p.facility_scope === facilityId));
}

/* ------------------------------------------------------------------ */
/* Work modes                                                          */
/* ------------------------------------------------------------------ */

export function effectiveMode(empId: string, date: string): ModeDoc & { is_default: boolean } {
  const rows = ac
    .modes()
    .filter((m) => m.employee_id === empId && m.effective_from <= date)
    .sort((a, b) => (a.effective_from < b.effective_from ? 1 : a.effective_from > b.effective_from ? -1 : b.created_at.localeCompare(a.created_at)));
  if (rows[0]) return { ...rows[0], is_default: false };
  return { id: 'default', employee_id: empId, mode: 'office', home_fence_id: null, zone_fence_ids: [], office_days: [1, 2, 3, 4, 5], effective_from: '2000-01-01', assigned_by: null, created_at: '2000-01-01T00:00:00Z', is_default: true };
}

export function policyFor(mode: WorkMode): PolicyDoc {
  return ac.policies().find((p) => p.mode === mode) ?? DEFAULT_POLICIES.find((p) => p.mode === mode)!;
}

export function activeFences(date: string) {
  return ac.fences().filter((f) => f.status === 'active' && f.effective_from <= date);
}

export interface LocationVerdict {
  validation: PunchValidation;
  reason: PunchReason | null;
  fence: FenceDoc | null;
  inside: boolean | null;
  distance_m: number | null;
  message: string;
}

/**
 * Punch validation pipeline (spec §6): anti-spoof → resolve work mode + fence(s) for the punch date →
 * location test (distance ≤ radius / point-in-polygon) → on-failure policy.
 */
export function evaluatePunch(emp: Emp, date: string, source: PunchSource, loc: { lat: number; lng: number; accuracy_m: number } | null, mockFlag: boolean): LocationVerdict {
  const m = effectiveMode(emp.id, date);
  const policy = policyFor(m.mode);
  let rule: 'office' | 'home' | 'zone' | 'none' = m.mode === 'office' ? 'office' : m.mode === 'work_from_home' ? 'home' : m.mode === 'field' ? 'zone' : m.mode === 'anywhere' ? 'none' : 'office';
  let onFailure = policy.on_failure;
  if (m.mode === 'hybrid') {
    const officeDay = m.office_days.includes(dayOfWeek(date));
    rule = officeDay ? 'office' : 'home';
    onFailure = officeDay ? 'reject' : 'flag';
  }
  const verdict = (validation: PunchValidation, reason: PunchReason | null, fence: FenceDoc | null = null, inside: boolean | null = null, distance: number | null = null): LocationVerdict => ({
    validation,
    reason,
    fence,
    inside,
    distance_m: distance,
    message: reason ? REASON_TEXT[reason] : validation === 'accepted' ? 'Punch accepted.' : 'Punch recorded.',
  });

  // Fixed on-site devices: the device's location is known, no GPS test.
  if (source === 'kiosk' || source === 'card') {
    if (!policy.allowed_sources.includes(source)) return verdict('flagged', 'SOURCE_NOT_ALLOWED');
    return verdict('accepted', null);
  }
  if (!policy.allowed_sources.includes(source)) return verdict('rejected', 'SOURCE_NOT_ALLOWED');

  const fences = activeFences(date);
  const candidates =
    rule === 'office'
      ? fences.filter((f) => f.type === 'facility' && f.facility_id === emp.facility_id)
      : rule === 'home'
        ? fences.filter((f) => f.id === m.home_fence_id)
        : rule === 'zone'
          ? fences.filter((f) => m.zone_fence_ids.includes(f.id))
          : [];
  const primary = candidates[0] ?? fences.find((f) => f.type === 'facility' && f.facility_id === emp.facility_id) ?? null;
  const threshold = primary?.accuracy_threshold_m ?? 100;
  const rejectMock = primary?.reject_mock_location ?? true;

  if (mockFlag && rejectMock) return verdict('rejected', 'MOCK_LOCATION');
  if (rule === 'none') return verdict('accepted', null);
  if (!loc) return verdict('rejected', 'LOCATION_REQUIRED');
  if (loc.accuracy_m > threshold) return verdict(primary?.low_accuracy_action === 'reject' ? 'rejected' : 'flagged', 'LOW_ACCURACY', primary, null, null);
  if (rule === 'home' && candidates.length === 0) return verdict('flagged', 'HOME_NOT_REGISTERED');
  if (candidates.length === 0) return verdict(onFailure === 'reject' ? 'rejected' : 'flagged', 'OUTSIDE_GEOFENCE');

  let best: { f: FenceDoc; inside: boolean; d: number } | null = null;
  for (const f of candidates) {
    const t = testFence(f, loc);
    if (t.inside) return verdict('accepted', null, f, true, 0);
    if (!best || t.distance_m < best.d) best = { f, inside: false, d: t.distance_m };
  }
  const v = verdict(onFailure === 'reject' ? 'rejected' : 'flagged', 'OUTSIDE_GEOFENCE', best!.f, false, best!.d);
  v.message = `You are about ${best!.d} m outside ${best!.f.name}.${onFailure === 'flag' ? ' The punch was recorded and sent to your manager for approval.' : ''}`;
  return v;
}

/* ------------------------------------------------------------------ */
/* Events & daily derivation                                           */
/* ------------------------------------------------------------------ */

export const visibleEvents = () => {
  const now = nowIso();
  return ac.events().filter((e) => e.timestamp <= now);
};

/** Events that count for attendance: accepted, or flagged and not rejected on review. */
export const counts = (e: EventDoc) => e.validation === 'accepted' || (e.validation === 'flagged' && e.review_status !== 'rejected');

export function eventsFor(empId: string, date: string, all = visibleEvents()) {
  return all.filter((e) => e.employee_id === empId && e.work_date === date).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

const retentionCutoff = () => addDays(todayLocal(), -RULES.event_retention_days);

export function dailyIndex() {
  return new Map(ac.daily().map((d) => [d.id, d] as const));
}

/** Derive a daily record (spec §8 rules 5, 7, 8, 9). */
export function deriveDaily(emp: Emp, date: string, base: Partial<DailyDoc>, firstIn: string | null, lastOut: string | null, extraFlags: string[]): DailyDoc {
  const code = shiftCodeFor(emp, date);
  const now = Date.now();
  const today = todayLocal();
  const flags = [...extraFlags];
  const doc: DailyDoc = {
    id: `${emp.id}_${date}`,
    employee_id: emp.id,
    work_date: date,
    shift_code: code,
    first_in: firstIn,
    last_out: lastOut,
    status: 'absent',
    worked_minutes: 0,
    late_minutes: 0,
    early_minutes: 0,
    ot_minutes: 0,
    ot_approved: base.ot_approved ?? false,
    night_minutes: 0,
    flags,
    regularized: base.regularized ?? false,
    corrected: base.corrected ?? false,
    correction_reason: base.correction_reason ?? null,
    override_times: base.override_times ?? false,
    override_status: base.override_status ?? null,
  };
  if (doc.regularized) flags.push('regularized');
  if (doc.corrected) flags.push('corrected');

  if (isOnLeave(emp.id, date) && !firstIn) {
    doc.status = 'on_leave';
  } else if (!code && !firstIn) {
    doc.status = 'weekly_off';
  } else {
    const shiftCode = code ?? 'G';
    if (!code) flags.push('worked_on_off');
    const w = shiftWindow(date, shiftCode);
    const shiftLen = (w.end - w.start) / MIN;
    if (!firstIn) {
      doc.status = date > today || (date === today && now < w.start + RULES.grace_minutes * MIN) ? 'not_yet_in' : 'absent';
      if (doc.status === 'absent' && date <= today) flags.push('no_show');
    } else {
      const fi = Date.parse(firstIn);
      const late = Math.round((fi - w.start) / MIN);
      doc.late_minutes = late > RULES.grace_minutes ? late : 0;
      if (!lastOut) {
        if (date >= addDays(today, -1) && now < w.end + 2 * 60 * MIN) doc.status = 'in_progress';
        else {
          flags.push('missing_out');
          doc.status = doc.late_minutes ? 'late' : 'present';
        }
      } else {
        const lo = Date.parse(lastOut);
        doc.worked_minutes = Math.max(0, Math.round((lo - fi) / MIN));
        const early = Math.round((w.end - lo) / MIN);
        doc.early_minutes = early > RULES.grace_minutes ? early : 0;
        const extra = doc.worked_minutes - shiftLen;
        doc.ot_minutes = extra > RULES.ot_threshold_minutes ? Math.round(extra) : 0;
        if (!doc.ot_minutes) doc.ot_approved = false;
        // Night hours (22:00–06:00 local) overlap
        const ns = localMs(date, '22:00');
        const ne = ns + 8 * 60 * MIN;
        doc.night_minutes = Math.max(0, Math.round((Math.min(lo, ne) - Math.max(fi, ns)) / MIN));
        doc.status = doc.worked_minutes < RULES.half_day_minutes ? 'half_day' : doc.late_minutes ? 'late' : doc.early_minutes ? 'early_out' : 'present';
      }
    }
  }
  if (doc.override_status) doc.status = doc.override_status;
  doc.flags = Array.from(new Set(flags));
  return doc;
}

/** Recompute (and for past dates persist) the daily record for one employee/date. */
export function recomputeDaily(emp: Emp, date: string, idx?: Map<string, DailyDoc>, all?: EventDoc[]): DailyDoc {
  const id = `${emp.id}_${date}`;
  const stored = idx ? idx.get(id) : ac.daily().find((d) => d.id === id);
  const evs = eventsFor(emp.id, date, all);
  const valid = evs.filter(counts);
  const hasEvents = evs.length > 0 || date >= retentionCutoff();
  let firstIn: string | null = null;
  let lastOut: string | null = null;
  if (hasEvents) {
    firstIn = valid.find((e) => e.direction === 'in')?.timestamp ?? null;
    const outs = valid.filter((e) => e.direction === 'out' && (!firstIn || e.timestamp > firstIn));
    lastOut = outs.length ? outs[outs.length - 1]!.timestamp : null;
  } else if (stored) {
    firstIn = stored.first_in;
    lastOut = stored.last_out;
  }
  if (stored?.override_times) {
    firstIn = stored.first_in;
    lastOut = stored.last_out;
  }
  const flags: string[] = [];
  if (evs.some((e) => e.validation === 'flagged' && e.review_status === 'pending')) flags.push('flagged_pending');
  if (evs.some((e) => e.inside === false)) flags.push('out_of_fence');
  if (!hasEvents && stored) stored.flags.filter((f) => ['flagged_pending', 'out_of_fence'].includes(f)).forEach((f) => flags.push(f));
  const doc = deriveDaily(emp, date, stored ?? {}, firstIn, lastOut, flags);
  if (date < todayLocal() || stored) {
    if (stored) Object.assign(stored, doc);
    else {
      ac.daily().push(doc);
      idx?.set(doc.id, doc);
    }
  }
  return stored ?? doc;
}

/** Daily record for display: past dates from store, today/future derived live. */
export function getDaily(emp: Emp, date: string, idx?: Map<string, DailyDoc>, all?: EventDoc[]): DailyDoc {
  if (date >= todayLocal()) return recomputeDaily(emp, date, idx, all);
  const stored = idx ? idx.get(`${emp.id}_${date}`) : ac.daily().find((d) => d.id === `${emp.id}_${date}`);
  return stored ?? recomputeDaily(emp, date, idx, all);
}

export function upsertDailyOverride(emp: Emp, date: string, patch: Partial<DailyDoc>) {
  const id = `${emp.id}_${date}`;
  let stored = ac.daily().find((d) => d.id === id);
  if (!stored) {
    stored = { ...getDaily(emp, date) };
    ac.daily().push(stored);
  }
  Object.assign(stored, patch);
  return recomputeDaily(emp, date);
}

export const STATUS_CODE: Record<DailyStatus, string> = {
  present: 'P',
  late: 'P',
  early_out: 'P',
  half_day: 'HD',
  absent: 'A',
  on_leave: 'L',
  holiday: 'H',
  weekly_off: 'WO',
  not_yet_in: '·',
  in_progress: 'P',
  no_shift: '?',
};

export function serializeDaily(d: DailyDoc, emp: Emp): DailyRecord {
  return {
    id: d.id,
    employee_id: d.employee_id,
    work_date: d.work_date,
    shift: d.shift_code ? SHIFTS[d.shift_code] ?? null : null,
    first_in: d.first_in,
    last_out: d.last_out,
    worked_minutes: d.worked_minutes,
    late_minutes: d.late_minutes,
    early_minutes: d.early_minutes,
    ot_minutes: d.ot_minutes,
    ot_approved: d.ot_approved,
    night_minutes: d.night_minutes,
    status: d.status,
    flags: d.flags,
    regularized: d.regularized,
    corrected: d.corrected,
    correction_reason: d.correction_reason,
    locked: isLocked(d.work_date, emp.facility_id),
  };
}

/* ------------------------------------------------------------------ */
/* Serializers with masking                                            */
/* ------------------------------------------------------------------ */

/** Precise coordinates only for roles that manage geo-fences (HR / Super Admin). */
export const canSeeLocation = (c: Ctx) => c.can('attendance.geofence.manage');

export function locationStatusOf(e: EventDoc): LocationStatus {
  if (e.source === 'kiosk' || e.source === 'card') return 'not_required';
  if (e.inside === true) return 'inside';
  if (e.inside === false) return 'outside';
  return e.lat === null ? 'unknown' : 'not_required';
}

export function serializeEvent(e: EventDoc, precise: boolean): PunchEvent {
  const fence = e.fence_id ? ac.fences().find((f) => f.id === e.fence_id) : null;
  const dev = e.device_id ? ac.devices().find((d) => d.id === e.device_id) : null;
  return {
    id: e.id,
    employee_id: e.employee_id,
    employee: empRef(e.employee_id),
    timestamp: e.timestamp,
    work_date: e.work_date,
    direction: e.direction,
    source: e.source,
    validation: e.validation,
    reason_code: e.reason_code,
    reason_message: e.reason_code ? REASON_TEXT[e.reason_code] : null,
    location_status: locationStatusOf(e),
    fence_name: fence?.name ?? null,
    accuracy_m: e.accuracy_m,
    location: precise && e.lat !== null && e.lng !== null ? { lat: e.lat, lng: e.lng } : null,
    location_masked: !precise && e.lat !== null,
    mock_flag: e.mock_flag,
    client_punch_id: e.client_punch_id,
    device_name: dev?.name ?? null,
    review_status: e.review_status,
    review_reason: e.review_reason,
    reviewed_by: empRef(e.reviewed_by),
    reviewed_at: e.reviewed_at,
  };
}

export function serializeReg(r: RegDoc, c: Ctx | null): Regularization {
  const emp = empById(r.employee_id);
  const approval = r.approval_id ? col.approvals().find((a) => a.id === r.approval_id) : null;
  let canDecide = false;
  if (c && r.status === 'pending' && r.employee_id !== c.employee.id && emp) {
    canDecide = c.role === 'super_admin' || approval?.approver_id === c.employee.id || (c.can('attendance.regularization.approve') && scopeAllows(c, emp));
  }
  return {
    id: r.id,
    employee_id: r.employee_id,
    employee: empRef(r.employee_id),
    work_date: r.work_date,
    type: r.type,
    original: r.original,
    requested_in: r.requested_in,
    requested_out: r.requested_out,
    reason: r.reason,
    evidence_ref: r.evidence_ref,
    status: r.status,
    approver: empRef(r.approver_id),
    approval_id: r.approval_id,
    decided_by: empRef(r.decided_by),
    decided_at: r.decided_at,
    decision_reason: r.decision_reason,
    raised_by: empRef(r.raised_by),
    on_behalf: r.raised_by !== r.employee_id,
    created_at: r.created_at,
    can_decide: canDecide,
    period_locked: emp ? isLocked(r.work_date, emp.facility_id) : false,
  };
}

/** Data scope for attendance views; 'self' scope roles only ever see themselves. */
export function scopeAllows(c: Ctx, emp: Emp) {
  switch (c.scope) {
    case 'all':
      return true;
    case 'facility':
      return emp.facility_id === c.employee.facility_id;
    case 'department':
      return emp.department_id === c.employee.department_id || emp.id === c.employee.id;
    case 'team':
      return emp.reporting_manager_id === c.employee.id || emp.id === c.employee.id;
    default:
      return emp.id === c.employee.id;
  }
}

/* ------------------------------------------------------------------ */
/* Approvals glue                                                      */
/* ------------------------------------------------------------------ */

export const REG_ENTITY = 'attendance_regularization';
export const FLAG_ENTITY = 'attendance_flagged_punch';

export const REG_TYPE_LABEL: Record<RegularizationType, string> = {
  missed_in: 'Missed check-in',
  missed_out: 'Missed check-out',
  missed_both: 'Missed check-in and check-out',
  wrong_time: 'Wrong time recorded',
  off_site: 'Approved off-site work',
};

const fmtLocal = (iso: string | null) => (iso ? dayjs.utc(iso).tz(TZ).format('hh:mm A') : '—');

export function raiseRegApproval(r: RegDoc) {
  const emp = empById(r.employee_id)!;
  const approver = r.approver_id;
  const a = createApproval({
    entity_type: REG_ENTITY,
    entity_id: r.id,
    module: 'attendance',
    title: `Attendance regularisation — ${emp.full_name}`,
    summary: `${REG_TYPE_LABEL[r.type]} on ${dayjs.utc(r.work_date).format('DD MMM YYYY')}: requested ${fmtLocal(r.requested_in)} – ${fmtLocal(r.requested_out)}. ${r.reason}`,
    link: '/attendance/regularizations',
    requester_id: r.employee_id,
    approver_id: approver,
    approver_role: approver ? null : 'hr_manager',
    meta: { work_date: r.work_date, type: r.type },
  });
  r.approval_id = a.id;
  return a;
}

export function raiseFlagApproval(e: EventDoc) {
  const emp = empById(e.employee_id)!;
  const approver = approverFor(emp.id);
  const a = createApproval({
    entity_type: FLAG_ENTITY,
    entity_id: e.id,
    module: 'attendance',
    title: `Flagged punch — ${emp.full_name}`,
    summary: `${e.direction === 'in' ? 'Check-in' : 'Check-out'} at ${fmtLocal(e.timestamp)} on ${dayjs.utc(e.work_date).format('DD MMM YYYY')} (${e.reason_code ? REASON_TEXT[e.reason_code] : 'needs review'})`,
    link: '/attendance/exceptions',
    requester_id: emp.id,
    approver_id: approver,
    approver_role: approver ? null : 'hr_manager',
    meta: { work_date: e.work_date, reason_code: e.reason_code },
  });
  e.approval_id = a.id;
  return a;
}

/* ------------------------------------------------------------------ */
/* Seed                                                                */
/* ------------------------------------------------------------------ */

const DEFAULT_POLICIES: PolicyDoc[] = [
  { id: 'wmp_office', mode: 'office', label: 'Office', location_rule: 'Inside the assigned facility geo-fence', allowed_sources: ['mobile', 'kiosk', 'web', 'card'], on_failure: 'flag', selfie_required: false },
  { id: 'wmp_wfh', mode: 'work_from_home', label: 'Work from home', location_rule: 'At or near the registered home location', allowed_sources: ['mobile', 'web'], on_failure: 'flag', selfie_required: false },
  { id: 'wmp_hybrid', mode: 'hybrid', label: 'Hybrid', location_rule: 'Office fence on office days, home on home days (reject on office day, flag on home day)', allowed_sources: ['mobile', 'kiosk', 'web', 'card'], on_failure: 'reject', selfie_required: false },
  { id: 'wmp_field', mode: 'field', label: 'Field', location_rule: 'Within an assigned field zone', allowed_sources: ['mobile'], on_failure: 'flag', selfie_required: false },
  { id: 'wmp_any', mode: 'anywhere', label: 'Anywhere', location_rule: 'No restriction — location is logged', allowed_sources: ['mobile', 'web'], on_failure: 'flag', selfie_required: false },
];

function seedFences(): FenceDoc[] {
  const facs = col.facilities() as any[];
  const t = '2026-01-01';
  const base = { accuracy_threshold_m: 50, low_accuracy_action: 'flag' as const, reject_mock_location: true, status: 'active' as const, effective_from: t, updated_at: '2026-06-01T05:00:00Z', updated_by: 'emp_001', employee_id: null };
  const fences: FenceDoc[] = facs.map((f) => ({
    ...base,
    id: `gf_${f.id.replace('fac_', '')}`,
    name: `${f.name} campus`,
    type: 'facility',
    facility_id: f.id,
    shape: f.geofence?.type === 'polygon' ? 'polygon' : 'circle',
    center: f.geofence?.center ?? null,
    radius_m: f.geofence?.radius_m ?? 200,
    polygon: f.geofence?.polygon ?? null,
    accuracy_threshold_m: f.id === 'fac_clinic' ? 40 : 50,
  }));
  fences.push({
    ...base,
    id: 'gf_main_annex',
    name: 'CGH Annex & Staff Quarters',
    type: 'facility',
    facility_id: 'fac_main',
    shape: 'polygon',
    center: null,
    radius_m: null,
    polygon: [
      [12.9771, 77.6093],
      [12.9774, 77.6117],
      [12.9757, 77.6121],
      [12.9753, 77.6097],
    ],
  });
  fences.push({ ...base, id: 'gf_home_006', name: 'Home — Rahul Kapoor', type: 'home', facility_id: null, employee_id: 'emp_006', shape: 'circle', center: { lat: 12.9352, lng: 77.6245 }, radius_m: 150, polygon: null, accuracy_threshold_m: 80 });
  fences.push({ ...base, id: 'gf_home_010', name: 'Home — Kavya Sharma', type: 'home', facility_id: null, employee_id: 'emp_010', shape: 'circle', center: { lat: 12.9116, lng: 77.6474 }, radius_m: 150, polygon: null, accuracy_threshold_m: 80 });
  fences.push({
    ...base,
    id: 'gf_zone_hebbal',
    name: 'Hebbal outreach camp (field zone)',
    type: 'zone',
    facility_id: 'fac_north',
    shape: 'polygon',
    center: null,
    radius_m: null,
    polygon: [
      [13.0402, 77.5884],
      [13.0418, 77.5931],
      [13.0381, 77.5949],
      [13.0369, 77.5899],
    ],
    accuracy_threshold_m: 80,
  });
  return fences;
}

function seedModes(): ModeDoc[] {
  const mk = (employee_id: string, mode: WorkMode, extra: Partial<ModeDoc> = {}): ModeDoc => ({
    id: `wma_${employee_id}`,
    employee_id,
    mode,
    home_fence_id: null,
    zone_fence_ids: [],
    office_days: [1, 2, 3, 4, 5],
    effective_from: '2026-04-01',
    assigned_by: 'emp_001',
    created_at: '2026-03-25T06:00:00Z',
    ...extra,
  });
  return [
    mk('emp_006', 'work_from_home', { home_fence_id: 'gf_home_006' }),
    mk('emp_010', 'hybrid', { home_fence_id: 'gf_home_010', office_days: [1, 3, 5] }),
    mk('emp_007', 'anywhere'),
    mk('emp_024', 'field', { zone_fence_ids: ['gf_zone_hebbal'] }),
  ];
}

function monthKey(date: string) {
  return date.slice(0, 7);
}

function seedPeriods(today: string): PeriodDoc[] {
  const m0 = monthKey(today);
  const m1 = dayjs.utc(`${m0}-01`).subtract(1, 'month').format('YYYY-MM');
  const m2 = dayjs.utc(`${m0}-01`).subtract(2, 'month').format('YYYY-MM');
  return [
    { id: `${m2}:all`, period: m2, facility_scope: 'all', status: 'locked', locked_at: dayjs.utc(`${m1}-03`).hour(11).toISOString(), locked_by: 'emp_001', unlocked_at: null, unlock_reason: null },
    { id: `${m1}:all`, period: m1, facility_scope: 'all', status: 'open', locked_at: null, locked_by: null, unlocked_at: null, unlock_reason: null },
    { id: `${m0}:all`, period: m0, facility_scope: 'all', status: 'open', locked_at: null, locked_by: null, unlocked_at: null, unlock_reason: null },
  ];
}

function seedLeaves(today: string): LeaveDoc[] {
  const L = (emp: string, offset: number, type = 'Casual leave'): LeaveDoc => ({ id: `lv_${emp}_${offset}`, employee_id: emp, date: addDays(today, offset), leave_type: type });
  return [L('emp_011', -6, 'Sick leave'), L('emp_011', -5, 'Sick leave'), L('emp_017', -12), L('emp_017', -11), L('emp_017', -10), L('emp_021', -3), L('emp_023', 0, 'Earned leave'), L('emp_013', -8), L('emp_019', -1, 'Sick leave'), L('emp_029', 0), L('emp_029', 1)];
}

function seedDevices(now: number): DeviceDoc[] {
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const kiosk = (entry: string, methods: KioskConfig['identification_methods'] = ['pin', 'qr', 'card']): KioskConfig => ({ identification_methods: methods, lockdown: true, display_photo: true, assigned_entry_point: entry, auto_reset_seconds: 6 });
  const d = (x: Partial<DeviceDoc> & Pick<DeviceDoc, 'id' | 'device_code' | 'name' | 'type'>): DeviceDoc => ({
    facility_id: 'fac_main',
    entry_point: null,
    assigned_employee_id: null,
    status: 'active',
    token_hash: secretHash('tok', `${x.id}-seed`),
    token_ref: `…${x.id.slice(-2).toUpperCase()}7F`,
    token_issued_at: '2026-09-01T05:30:00Z',
    app_version: LATEST_DEVICE_VERSION,
    last_heartbeat: ago(1),
    last_sync: ago(2),
    pending_count: 0,
    battery: null,
    kiosk_config: null,
    sim: 'healthy',
    created_at: '2026-03-15T06:00:00Z',
    decommissioned_at: null,
    ...x,
  });
  return [
    d({ id: 'dev_k01', device_code: 'ICU-ENTRY-01', name: 'ICU Main Entrance Kiosk', type: 'kiosk', entry_point: 'ICU Main Entrance', battery: 88, kiosk_config: kiosk('ICU Main Entrance'), token_hash: secretHash('tok', 'KIOSK-DEMO-ICU01'), token_ref: '…CU01' }),
    d({ id: 'dev_k02', device_code: 'ICU-ENTRY-02', name: 'ICU Back Corridor Kiosk', type: 'kiosk', entry_point: 'ICU Back Corridor', battery: 54, kiosk_config: kiosk('ICU Back Corridor'), last_heartbeat: ago(25), last_sync: ago(27), pending_count: 14, sim: 'offline' }),
    d({ id: 'dev_k03', device_code: 'ER-ENTRY-01', name: 'Emergency Bay Kiosk', type: 'kiosk', entry_point: 'Emergency Bay', battery: 71, kiosk_config: kiosk('Emergency Bay', ['pin', 'card']), last_sync: ago(48), pending_count: 63, sim: 'stale' }),
    d({ id: 'dev_k04', device_code: 'OT-ENTRY-01', name: 'OT Complex Kiosk', type: 'kiosk', entry_point: 'OT Complex', battery: 92, app_version: '3.2.0', kiosk_config: kiosk('OT Complex') }),
    d({ id: 'dev_k05', device_code: 'NWC-MAIN-01', name: 'Northside Lobby Kiosk', type: 'kiosk', facility_id: 'fac_north', entry_point: 'Main Lobby', battery: 14, kiosk_config: kiosk('Main Lobby', ['pin', 'qr']) }),
    d({ id: 'dev_r01', device_code: 'CGH-GATE-RDR1', name: 'Staff Gate A Card Reader', type: 'reader', entry_point: 'Staff Gate A', app_version: '2.8.1' }),
    d({ id: 'dev_r02', device_code: 'WFC-RDR-01', name: 'Whitefield Clinic Card Reader', type: 'reader', facility_id: 'fac_clinic', entry_point: 'Clinic Entrance', status: 'provisioned', last_heartbeat: null, last_sync: null, app_version: null, sim: 'none', created_at: ago(60 * 26) }),
    d({ id: 'dev_a01', device_code: 'APP-CGH0008', name: 'Mobile app — Priya Nair', type: 'app', facility_id: null, entry_point: null, assigned_employee_id: 'emp_008', battery: 63, app_version: '3.4.2' }),
    d({ id: 'dev_k06', device_code: 'WARD-ENTRY-01', name: 'General Ward Kiosk (old)', type: 'kiosk', entry_point: 'General Ward', status: 'decommissioned', token_hash: null, token_ref: null, app_version: '2.9.0', last_heartbeat: '2026-08-30T10:00:00Z', last_sync: '2026-08-30T10:00:00Z', kiosk_config: kiosk('General Ward'), sim: 'none', decommissioned_at: '2026-08-30T10:30:00Z' }),
  ];
}

/** Kiosk PIN for seeded employees = last 4 digits of the employee code (demo only). */
export const demoPinFor = (code: string) => code.slice(-4);

function seedEnrollments(emps: Emp[]): { enr: EnrollDoc[]; cards: CardDoc[] } {
  const enr: EnrollDoc[] = [];
  const cards: CardDoc[] = [];
  const at = '2026-04-02T06:00:00Z';
  emps.forEach((e) => {
    const n = empNum(e.id);
    if (e.id !== 'emp_025') enr.push({ id: `enr_${e.id}_pin`, employee_id: e.id, channel: 'pin', pin_hash: secretHash('pin', `${e.id}:${demoPinFor(e.employee_code)}`), qr_secret: null, status: 'active', enrolled_at: at, enrolled_by: 'emp_001', failed_attempts: 0, locked_until: null });
    if (n % 3 !== 0) enr.push({ id: `enr_${e.id}_qr`, employee_id: e.id, channel: 'qr', pin_hash: null, qr_secret: `qs${hashStr(e.id).toString(36)}`, status: 'active', enrolled_at: at, enrolled_by: 'emp_001', failed_attempts: 0, locked_until: null });
    enr.push({ id: `enr_${e.id}_mobile`, employee_id: e.id, channel: 'mobile', pin_hash: null, qr_secret: null, status: 'active', enrolled_at: at, enrolled_by: 'system', failed_attempts: 0, locked_until: null });
    if (e.cadre === 'admin') enr.push({ id: `enr_${e.id}_web`, employee_id: e.id, channel: 'web', pin_hash: null, qr_secret: null, status: 'active', enrolled_at: at, enrolled_by: 'system', failed_attempts: 0, locked_until: null });
    if (n <= 22) cards.push({ id: `card_${e.id}`, card_uid: `04A${(0x1000 + n * 37).toString(16).toUpperCase()}${(n * 7) % 10}C`, employee_id: e.id, status: 'active', issued_at: '2026-04-05T06:00:00Z', revoked_at: null, revoke_reason: null });
  });
  const lost = cards.find((c) => c.employee_id === 'emp_017');
  if (lost) {
    cards.push({ ...lost, id: 'card_emp_017_old', card_uid: '04A0F9E21C', status: 'revoked', issued_at: '2025-06-10T06:00:00Z', revoked_at: '2026-04-05T05:50:00Z', revoke_reason: 'Reported lost' });
  }
  return { enr, cards };
}

/** Simulate one day of punches for an employee (deterministic). */
function simulateDay(emp: Emp, date: string, devices: DeviceDoc[], hasCard: boolean): EventDoc[] {
  const r = rng(`${emp.id}|${date}`);
  const code = shiftCodeFor(emp, date);
  if (!code || isOnLeave(emp.id, date)) return [];
  if (r() < 0.05) return []; // absent / no-show
  const w = shiftWindow(date, code);
  const inTs = w.start + (r() < 0.14 ? 11 + r() * 35 : -15 + r() * 22) * MIN;
  const missingOut = r() < 0.05;
  const early = r() < 0.05;
  const outTs = w.end + (early ? -(30 + r() * 80) : -3 + r() * 50) * MIN;
  const mode = effectiveMode(emp.id, date);
  const kiosks = devices.filter((d) => d.type === 'kiosk' && d.status === 'active' && d.facility_id === emp.facility_id);
  const reader = devices.find((d) => d.type === 'reader' && d.status === 'active' && d.facility_id === emp.facility_id);

  const pickSource = (): PunchSource => {
    if (mode.mode === 'work_from_home' || mode.mode === 'anywhere') return r() < 0.6 ? 'web' : 'mobile';
    if (mode.mode === 'field') return 'mobile';
    if (mode.mode === 'hybrid' && !mode.office_days.includes(dayOfWeek(date))) return 'web';
    const x = r();
    if (emp.cadre === 'admin') return x < 0.5 ? 'web' : x < 0.8 && kiosks.length ? 'kiosk' : 'mobile';
    if (x < 0.5 && kiosks.length) return 'kiosk';
    if (x < 0.62 && hasCard && reader) return 'card';
    return 'mobile';
  };

  const out: EventDoc[] = [];
  const make = (dir: PunchDirection, ts: number, i: number) => {
    const source = pickSource();
    let loc: { lat: number; lng: number; accuracy_m: number } | null = null;
    let mockFlag = false;
    if (source === 'mobile' || source === 'web') {
      const fences = activeFences(date);
      const target =
        mode.mode === 'work_from_home' || (mode.mode === 'hybrid' && !mode.office_days.includes(dayOfWeek(date)))
          ? fences.find((f) => f.id === mode.home_fence_id)
          : mode.mode === 'field'
            ? fences.find((f) => mode.zone_fence_ids.includes(f.id))
            : fences.find((f) => f.type === 'facility' && f.facility_id === emp.facility_id && f.shape === 'circle') ?? fences.find((f) => f.type === 'facility' && f.facility_id === emp.facility_id);
      const c = target ? fenceCenter(target) : { lat: 12.9716, lng: 77.5946 };
      const radius = target?.radius_m ?? 80;
      const angle = r() * Math.PI * 2;
      const outside = r() < 0.06;
      const dist = outside ? radius + 40 + r() * 320 : r() * radius * 0.6;
      const p = offsetMeters(c!, Math.cos(angle) * dist, Math.sin(angle) * dist);
      const lowAcc = r() < 0.03;
      loc = { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), accuracy_m: lowAcc ? 70 + Math.round(r() * 60) : 6 + Math.round(r() * 28) };
      mockFlag = r() < 0.012;
    }
    const v = evaluatePunch(emp, date, source, loc, mockFlag);
    const dev = source === 'kiosk' ? kiosks[Math.floor(r() * kiosks.length)] : source === 'card' ? reader : source === 'mobile' && emp.id === 'emp_008' ? devices.find((d) => d.id === 'dev_a01') : undefined;
    const ev: EventDoc = {
      id: `ev_${empNum(emp.id)}_${date.replace(/-/g, '')}_${i}`,
      employee_id: emp.id,
      timestamp: new Date(Math.round(ts / 1000) * 1000).toISOString(),
      work_date: date,
      direction: dir,
      source,
      validation: v.validation,
      reason_code: v.reason,
      lat: loc?.lat ?? null,
      lng: loc?.lng ?? null,
      accuracy_m: loc?.accuracy_m ?? null,
      mock_flag: mockFlag,
      fence_id: v.fence?.id ?? null,
      inside: v.inside,
      distance_m: v.distance_m,
      client_punch_id: `seed-${empNum(emp.id)}-${date}-${i}`,
      device_id: dev?.id ?? null,
      capture_id: null,
      review_status: v.validation === 'flagged' ? 'pending' : null,
      review_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      approval_id: null,
    };
    out.push(ev);
    if (v.validation === 'rejected') {
      // Rejected attempts are logged; the employee then punches at a kiosk a few minutes later.
      const retry: EventDoc = { ...ev, id: `${ev.id}r`, timestamp: new Date(ts + 4 * MIN).toISOString(), source: kiosks.length ? 'kiosk' : 'web', validation: 'accepted', reason_code: null, lat: null, lng: null, accuracy_m: null, mock_flag: false, fence_id: null, inside: null, distance_m: null, client_punch_id: `${ev.client_punch_id}r`, device_id: kiosks[0]?.id ?? null, review_status: null };
      out.push(retry);
    }
  };
  make('in', inTs, 1);
  if (!missingOut) make('out', outTs, 2);
  return out;
}

function forceScenario(empId: string, pick: (emp: Emp, date: string) => boolean, today: string, minBack: number, maxBack: number) {
  const emp = empById(empId);
  if (!emp) return null;
  for (let back = minBack; back <= maxBack; back++) {
    const date = addDays(today, -back);
    if (pick(emp, date)) return { emp, date };
  }
  return null;
}

let seeding = false;

/** Idempotent: seeds all attendance + device data on first use and rolls the simulation forward each new day. */
export function ensureSeeded() {
  if (seeding) return;
  const meta = ac.meta();
  const today = todayLocal();
  if (meta[0] && ac.fences().length) {
    if (meta[0].last_sim_date < today) rollForward(meta[0], today);
    return;
  }
  seeding = true;
  try {
    seedAll(today);
  } finally {
    seeding = false;
  }
}

function demoEmployeeIds() {
  return new Set(col.users().map((u) => u.employee_id));
}

function seedAll(today: string) {
  const now = Date.now();
  // Reset own collections (in case of a partial earlier seed).
  [ac.events(), ac.daily(), ac.regs(), ac.fences(), ac.policies(), ac.modes(), ac.periods(), ac.leaves(), ac.devices(), ac.enrollments(), ac.cards(), ac.captures(), ac.acks(), ac.meta()].forEach((a) => a.splice(0, a.length));

  ac.policies().push(...DEFAULT_POLICIES.map((p) => ({ ...p })));
  ac.fences().push(...seedFences());
  ac.modes().push(...seedModes());
  ac.periods().push(...seedPeriods(today));
  ac.leaves().push(...seedLeaves(today));
  const devices = seedDevices(now);
  ac.devices().push(...devices);
  const emps = attEmployees();
  const { enr, cards } = seedEnrollments(emps);
  ac.enrollments().push(...enr);
  ac.cards().push(...cards);

  const demo = demoEmployeeIds();
  const cutoff = addDays(today, -RULES.event_retention_days);
  const events: EventDoc[] = [];
  const dailyDocs: DailyDoc[] = [];
  for (let back = 30; back >= 0; back--) {
    const date = addDays(today, -back);
    emps.forEach((emp) => {
      if (date === today && demo.has(emp.id)) return; // demo users punch for themselves today
      const evs = simulateDay(emp, date, devices, cards.some((c) => c.employee_id === emp.id && c.status === 'active'));
      if (date >= cutoff) events.push(...evs);
      if (date < today) {
        const valid = evs.filter(counts);
        const fi = valid.find((e) => e.direction === 'in')?.timestamp ?? null;
        const outs = valid.filter((e) => e.direction === 'out' && (!fi || e.timestamp > fi));
        const flags: string[] = [];
        if (evs.some((e) => e.inside === false)) flags.push('out_of_fence');
        const d = deriveDaily(emp, date, {}, fi, outs.length ? outs[outs.length - 1]!.timestamp : null, flags);
        d.ot_approved = d.ot_minutes > 0 && rng(`ot|${emp.id}|${date}`)() < 0.7;
        dailyDocs.push(d);
      }
    });
  }
  ac.events().push(...events);
  ac.daily().push(...dailyDocs);

  // Older flagged punches were reviewed; the last 4 days stay pending for the demo.
  const reviewCut = addDays(today, -4);
  ac.events().forEach((e) => {
    if (e.validation !== 'flagged') return;
    if (e.work_date < reviewCut) {
      e.review_status = 'accepted';
      e.reviewed_by = approverFor(e.employee_id) ?? 'emp_001';
      e.reviewed_at = new Date(Date.parse(e.timestamp) + 6 * 60 * MIN).toISOString();
      e.review_reason = 'Verified with ward in-charge';
    }
  });

  // Forced flagged punch for the demo (ICU nurse just outside the fence yesterday).
  const flagEmp = empById('emp_015');
  const yd = addDays(today, -1);
  if (flagEmp) {
    const fence = ac.fences().find((f) => f.id === 'gf_main')!;
    const p = offsetMeters(fence.center!, 0, (fence.radius_m ?? 250) + 85);
    const code = shiftCodeFor(flagEmp, yd) ?? 'M';
    const ts = new Date(shiftWindow(yd, code).start - 6 * MIN).toISOString();
    const v = evaluatePunch(flagEmp, yd, 'mobile', { lat: p.lat, lng: p.lng, accuracy_m: 18 }, false);
    ac.events()
      .filter((e) => e.employee_id === flagEmp.id && e.work_date === yd && e.direction === 'in')
      .forEach((e) => ac.events().splice(ac.events().indexOf(e), 1));
    ac.events().push({
      id: `ev_15_${yd.replace(/-/g, '')}_f`,
      employee_id: flagEmp.id,
      timestamp: ts,
      work_date: yd,
      direction: 'in',
      source: 'mobile',
      validation: v.validation,
      reason_code: v.reason,
      lat: +p.lat.toFixed(6),
      lng: +p.lng.toFixed(6),
      accuracy_m: 18,
      mock_flag: false,
      fence_id: v.fence?.id ?? 'gf_main',
      inside: false,
      distance_m: v.distance_m,
      client_punch_id: `seed-15-${yd}-f`,
      device_id: null,
      capture_id: null,
      review_status: v.validation === 'flagged' ? 'pending' : null,
      review_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      approval_id: null,
    });
    if (yd < today) recomputeDaily(flagEmp, yd);
  }

  // Shared approvals for pending flagged punches.
  ac.events()
    .filter((e) => e.validation === 'flagged' && e.review_status === 'pending' && e.timestamp <= nowIso())
    .forEach((e) => raiseFlagApproval(e));

  seedRegularizations(today);
  seedCaptures(today, devices);

  ac.meta().push({ id: 'state', seeded_at: nowIso(), last_sim_date: today });
}

function seedRegularizations(today: string) {
  const mkReg = (emp: Emp, date: string, type: RegularizationType, reqIn: string | null, reqOut: string | null, reason: string, status: RegularizationStatus, extra: Partial<RegDoc> = {}): RegDoc => {
    const d = getDaily(emp, date);
    const reg: RegDoc = {
      id: newId('reg'),
      employee_id: emp.id,
      work_date: date,
      type,
      original: { first_in: d.first_in, last_out: d.last_out, status: d.status, location_status: null },
      requested_in: reqIn,
      requested_out: reqOut,
      reason,
      evidence_ref: null,
      status,
      approver_id: approverFor(emp.id),
      approval_id: null,
      decided_by: null,
      decided_at: null,
      decision_reason: null,
      raised_by: emp.id,
      created_at: new Date(localMs(addDays(date, 1), '10:15')).toISOString(),
      ...extra,
    };
    ac.regs().push(reg);
    return reg;
  };
  const shiftDay = (emp: Emp, date: string) => {
    const c = shiftCodeFor(emp, date);
    return !!c && c !== 'N' && !isOnLeave(emp.id, date);
  };

  // 1. Priya Nair (emp_008) forgot to punch out → pending, approver Meera Iyer (emp_004).
  const s1 = forceScenario('emp_008', shiftDay, today, 2, 9);
  if (s1) {
    const { emp, date } = s1;
    const w = shiftWindow(date, shiftCodeFor(emp, date)!);
    ac.events()
      .filter((e) => e.employee_id === emp.id && e.work_date === date)
      .forEach((e) => ac.events().splice(ac.events().indexOf(e), 1));
    ac.events().push({
      id: `ev_8_${date.replace(/-/g, '')}_1`, employee_id: emp.id, timestamp: new Date(w.start - 7 * MIN).toISOString(), work_date: date, direction: 'in', source: 'kiosk', validation: 'accepted', reason_code: null,
      lat: null, lng: null, accuracy_m: null, mock_flag: false, fence_id: null, inside: null, distance_m: null, client_punch_id: `seed-8-${date}-1`, device_id: 'dev_k01', capture_id: null, review_status: null, review_reason: null, reviewed_by: null, reviewed_at: null, approval_id: null,
    });
    recomputeDaily(emp, date);
    const r = mkReg(emp, date, 'missed_out', null, new Date(w.end + 12 * MIN).toISOString(), 'Handover to night staff ran late; kiosk queue at the ICU exit and I forgot to punch out.', 'pending');
    raiseRegApproval(r);
  }
  // 2. Lakshmi Pillai (emp_011) wrong time — kiosk was offline.
  const s2 = forceScenario('emp_011', shiftDay, today, 3, 12);
  if (s2) {
    const w = shiftWindow(s2.date, shiftCodeFor(s2.emp, s2.date)!);
    raiseRegApproval(mkReg(s2.emp, s2.date, 'wrong_time', new Date(w.start - 5 * MIN).toISOString(), new Date(w.end + 5 * MIN).toISOString(), 'ICU-ENTRY-02 kiosk was offline; punched later on the mobile app. Charge nurse can confirm.', 'pending'));
  }
  // 3. Divya Krishnan (emp_023) missed check-in.
  const s3 = forceScenario('emp_023', shiftDay, today, 2, 10);
  if (s3) {
    const w = shiftWindow(s3.date, shiftCodeFor(s3.emp, s3.date)!);
    raiseRegApproval(mkReg(s3.emp, s3.date, 'missed_in', new Date(w.start - 3 * MIN).toISOString(), null, 'Came straight to a code blue on arrival; could not punch in.', 'pending'));
  }
  // 4. Neha Joshi (emp_017) → approver Joseph Mathew (emp_005).
  const s4 = forceScenario('emp_017', shiftDay, today, 2, 9);
  if (s4) {
    const w = shiftWindow(s4.date, shiftCodeFor(s4.emp, s4.date)!);
    raiseRegApproval(mkReg(s4.emp, s4.date, 'missed_out', null, new Date(w.end + 20 * MIN).toISOString(), 'Patient transfer to radiology at shift end.', 'pending'));
  }
  // 5. Pooja Hegde (emp_021) off-site training.
  const s5 = forceScenario('emp_021', shiftDay, today, 4, 14);
  if (s5) {
    const w = shiftWindow(s5.date, shiftCodeFor(s5.emp, s5.date)!);
    raiseRegApproval(mkReg(s5.emp, s5.date, 'off_site', new Date(w.start).toISOString(), new Date(w.end).toISOString(), 'Neonatal resuscitation (NRP) training at the main campus.', 'pending'));
  }
  // History: approved (emp_008) and rejected (emp_009).
  const h1 = forceScenario('emp_008', shiftDay, today, 14, 24);
  if (h1) {
    const w = shiftWindow(h1.date, shiftCodeFor(h1.emp, h1.date)!);
    const r = mkReg(h1.emp, h1.date, 'missed_in', new Date(w.start - 4 * MIN).toISOString(), null, 'Mobile app crashed at punch-in.', 'approved', {
      decided_by: 'emp_004', decided_at: new Date(localMs(addDays(h1.date, 1), '16:00')).toISOString(), decision_reason: 'Confirmed with handover log.',
    });
    upsertDailyOverride(h1.emp, h1.date, { regularized: true, override_times: true, first_in: r.requested_in, last_out: getDaily(h1.emp, h1.date).last_out ?? new Date(w.end).toISOString() });
  }
  const h2 = forceScenario('emp_009', shiftDay, today, 8, 20);
  if (h2) {
    const w = shiftWindow(h2.date, shiftCodeFor(h2.emp, h2.date)!);
    mkReg(h2.emp, h2.date, 'wrong_time', new Date(w.start - 30 * MIN).toISOString(), new Date(w.end).toISOString(), 'Arrived early for handover.', 'rejected', {
      decided_by: 'emp_003', decided_at: new Date(localMs(addDays(h2.date, 2), '11:00')).toISOString(), decision_reason: 'Kiosk log shows arrival at the recorded time.',
    });
  }
}

function seedCaptures(today: string, devices: DeviceDoc[]) {
  const from = addDays(today, -3);
  const now = nowIso();
  const caps: CaptureDoc[] = [];
  ac.events()
    .filter((e) => (e.source === 'kiosk' || e.source === 'card') && e.work_date >= from && e.timestamp <= now)
    .forEach((e) => {
      const id = `cap_${e.id.slice(3)}`;
      e.capture_id = id;
      caps.push({
        id,
        client_punch_id: e.client_punch_id ?? id,
        device_id: e.device_id,
        channel: e.source,
        employee_id: e.employee_id,
        direction: e.direction,
        device_time: new Date(Date.parse(e.timestamp) - 2000).toISOString(),
        server_time: e.timestamp,
        dedup_key: `${e.employee_id}|${e.direction}|${Math.round(Date.parse(e.timestamp) / 120_000)}`,
        status: 'ingested',
        reason: null,
        identifier_masked: e.source === 'card' ? '••••' + (ac.cards().find((c) => c.employee_id === e.employee_id && c.status === 'active')?.card_uid.slice(-4) ?? '') : null,
        clock_skew_s: 2,
        event_id: e.id,
        resolution: null,
      });
    });
  // Duplicates (double taps at shift change)
  caps.slice(0, 6).forEach((c, i) => caps.push({ ...c, id: `${c.id}_d${i}`, client_punch_id: `${c.client_punch_id}-retry`, server_time: new Date(Date.parse(c.server_time) + 20_000).toISOString(), status: 'duplicate', event_id: null }));
  const t = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const q = (id: string, device: string, channel: PunchSource, reason: string, ident: string, h: number, dir: PunchDirection = 'in'): CaptureDoc => ({
    id, client_punch_id: `q-${id}`, device_id: device, channel, employee_id: null, direction: dir, device_time: t(h), server_time: t(h), dedup_key: null, status: 'quarantined', reason, identifier_masked: ident, clock_skew_s: 1, event_id: null, resolution: null,
  });
  caps.push(q('cap_q1', 'dev_r01', 'card', 'UNMAPPED_CARD', '••••7E2C', 3));
  caps.push(q('cap_q2', 'dev_r01', 'card', 'UNMAPPED_CARD', '••••7E2C', 3.02));
  caps.push(q('cap_q3', 'dev_r01', 'card', 'REVOKED_CARD', '••••E21C', 20));
  caps.push(q('cap_q4', 'dev_k03', 'kiosk', 'IDENTIFY_FAILED', 'Code CGH-0O44', 9, 'out'));
  caps.push({ ...q('cap_q5', 'dev_k02', 'kiosk', 'CLOCK_SKEW', 'CGH-0011', 27), employee_id: 'emp_011', clock_skew_s: 540, device_time: t(27.15) });
  caps.push({ ...q('cap_q6', 'dev_k03', 'kiosk', 'UNMAPPED_CARD', '••••0B19', 50), resolution: { status: 'discarded', employee_id: null, note: 'Visitor card tapped by mistake.', by: 'emp_007', at: t(46) } });
  void devices;
  ac.captures().push(...caps.sort((a, b) => b.server_time.localeCompare(a.server_time)));
}

/** New day(s) since last simulation: finalise past dailies and simulate the new day's punches. */
function rollForward(meta: MetaDoc, today: string) {
  const emps = attEmployees();
  const devices = ac.devices();
  const demo = demoEmployeeIds();
  let d = addDays(meta.last_sim_date, 1);
  const idx = dailyIndex();
  // Finalise the previously-live day.
  emps.forEach((e) => recomputeDaily(e, meta.last_sim_date, idx));
  let guard = 0;
  while (d <= today && guard++ < 40) {
    const date = d;
    emps.forEach((emp) => {
      if (date === today && demo.has(emp.id)) return;
      if (ac.events().some((e) => e.employee_id === emp.id && e.work_date === date)) return;
      const hasCard = ac.cards().some((c) => c.employee_id === emp.id && c.status === 'active');
      ac.events().push(...simulateDay(emp, date, devices, hasCard));
    });
    if (date < today) emps.forEach((e) => recomputeDaily(e, date, idx));
    d = addDays(d, 1);
  }
  // Retention: drop raw events beyond the demo window (dailies are kept).
  const cutoff = addDays(today, -RULES.event_retention_days);
  const evs = ac.events();
  for (let i = evs.length - 1; i >= 0; i--) if (evs[i]!.work_date < cutoff) evs.splice(i, 1);
  // New flagged punches get approvals.
  evs.filter((e) => e.validation === 'flagged' && e.review_status === 'pending' && !e.approval_id && e.timestamp <= nowIso()).forEach((e) => raiseFlagApproval(e));
  // Ensure a period exists for the current month.
  const m = monthKey(today);
  if (!ac.periods().some((p) => p.period === m)) ac.periods().push({ id: `${m}:all`, period: m, facility_scope: 'all', status: 'open', locked_at: null, locked_by: null, unlocked_at: null, unlock_reason: null });
  meta.last_sim_date = today;
}

/** Flagged events that became visible since seeding (planned for later today) get approvals lazily. */
export function syncFlagApprovals() {
  const now = nowIso();
  ac.events()
    .filter((e) => e.validation === 'flagged' && e.review_status === 'pending' && !e.approval_id && e.timestamp <= now)
    .forEach((e) => raiseFlagApproval(e));
}
