/** Company Settings: shifts, rotations, employee shifts, work schedules and attendance timings (real backend). */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { rk } from '@/modules/roster/api';

/* ---------- types ---------- */
export const SHIFT_TYPES = ['general', 'morning', 'evening', 'night', 'split', 'twelve_hour', 'on_call', 'half_day', 'flexible'] as const;
export type ShiftType = (typeof SHIFT_TYPES)[number];
export const SHIFT_TYPE_LABEL: Record<string, string> = {
  general: 'General',
  morning: 'Morning',
  evening: 'Evening',
  night: 'Night',
  split: 'Split',
  twelve_hour: '12 hour',
  on_call: 'On call',
  half_day: 'Half day',
  flexible: 'Flexible',
};

export interface ShiftBlock {
  start: string;
  end: string;
}

export interface ShiftDoc {
  id: string;
  code: string;
  name: string;
  type: string;
  blocks: ShiftBlock[];
  break_minutes: number;
  grace_minutes: number;
  early_out_grace_minutes: number;
  ot_threshold_minutes: number;
  description?: string | null;
  flex_latest_start?: string | null;
  min_work_minutes?: number | null;
  effective_from: string;
  active: boolean;
  version?: number;
  duration_minutes?: number;
  employee_count?: number;
  color?: string | null;
}

export interface ShiftInput {
  code: string;
  name: string;
  type: string;
  blocks: ShiftBlock[];
  grace_minutes: number;
  early_out_grace_minutes: number;
  break_minutes: number;
  ot_threshold_minutes: number;
  effective_from: string;
  description: string | null;
  flex_latest_start?: string | null;
  min_work_minutes?: number | null;
}

export interface Rotation {
  id: string;
  name: string;
  sequence: string[];
  unit?: 'day' | 'week';
  description?: string | null;
  cycle_length: number;
}

export type AssignMode = 'fixed' | 'rotational' | 'none';
export interface ShiftAssignment {
  employee_id: string;
  employee_code: string | null;
  name: string;
  department_id: string | null;
  mode: AssignMode;
  shift_code: string | null;
  rotation_id: string | null;
  rotation_name: string | null;
  rotation_start: string | null;
}

export type DayKind = 'full' | 'half' | 'off';
export interface WorkSchedule {
  id: string;
  name: string;
  description?: string | null;
  facility_id: string;
  applies_to: string;
  days: number[];
  schedule: DayKind[][];
  status: 'active' | 'inactive';
}

export interface Facility {
  id: string;
  name: string;
  code?: string;
}

export interface TimingShift {
  code: string;
  name: string;
  type: string;
  blocks: ShiftBlock[];
  break_minutes: number;
  duration_minutes: number;
  ot_threshold_minutes: number;
  min_work_minutes?: number | null;
  flex_latest_start?: string | null;
}

export interface AttendanceTimings {
  default_shift_code: string | null;
  hour_rules: boolean;
  full_day_minutes: number;
  absent_below_minutes: number;
  half_day_minutes: number;
  grace_minutes: number;
  early_out_grace_minutes: number;
  mark_late: boolean;
  mark_early_out: boolean;
  overtime_requires_approval: boolean;
  regularization_monthly_cap: number;
  shifts: TimingShift[];
  updated_at?: string | null;
}
export type AttendanceTimingsInput = Omit<AttendanceTimings, 'shifts' | 'updated_at'>;

/* ---------- helpers ---------- */
/** One row per shift code: the version with the latest effective_from. */
export function latestPerCode(rows: ShiftDoc[]): ShiftDoc[] {
  const by = new Map<string, ShiftDoc>();
  for (const r of rows) {
    const cur = by.get(r.code);
    if (!cur || r.effective_from > cur.effective_from || (r.effective_from === cur.effective_from && (r.version ?? 0) > (cur.version ?? 0))) by.set(r.code, r);
  }
  return [...by.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** Minutes covered by the blocks (handles blocks that cross midnight). */
export function blocksMinutes(blocks: ShiftBlock[]): number {
  return blocks.reduce((sum, b) => {
    let d = toMin(b.end) - toMin(b.start);
    if (d <= 0) d += 24 * 60;
    return sum + d;
  }, 0);
}

/** "8h" / "7.5h" / "45m". */
export function hrs(min: number | null | undefined): string {
  if (min == null) return '—';
  if (min < 60) return `${min}m`;
  const h = Math.round((min / 60) * 100) / 100;
  return `${h}h`;
}

/** HH:MM (24h) → "07:00 AM". */
export function time12(hhmm?: string | null): string {
  if (!hhmm) return '—';
  const [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 || 12;
  return `${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ap}`;
}

const get = async <T>(url: string, params?: Record<string, unknown>) => (await http.get<T>(url, { params })).data;

/* ---------- keys ---------- */
export const ck = {
  shifts: ['company-settings', 'shifts'] as const,
  rotations: ['company-settings', 'rotations'] as const,
  assignments: (p: Record<string, string | undefined>) => ['company-settings', 'shift-assignments', p] as const,
  assignmentsAll: ['company-settings', 'shift-assignments'] as const,
  schedules: ['company-settings', 'work-schedules'] as const,
  facilities: ['company-settings', 'facilities'] as const,
  timings: ['company-settings', 'attendance-timings'] as const,
};

/* ---------- shifts ---------- */
export const useShiftDocs = () => useQuery({ queryKey: ck.shifts, queryFn: () => get<ShiftDoc[]>('/shifts', { include_inactive: true }) });

/** Latest version of each active shift code (for selects). */
export const useActiveShifts = () => {
  const q = useShiftDocs();
  return { ...q, data: q.data ? latestPerCode(q.data).filter((s) => s.active) : undefined };
};

const shiftInvalidate = [ck.shifts, rk.shifts, ck.timings, ck.assignmentsAll];

export const useCreateShift = () =>
  useApiMutation((b: ShiftInput) => http.post<ShiftDoc>('/shifts', b).then((r) => r.data), {
    success: (s) => `Shift ${s.name} added`,
    invalidate: shiftInvalidate,
    silentError: true,
  });

export const useUpdateShift = () =>
  useApiMutation((v: { id: string; data: Partial<ShiftInput> & { active?: boolean } }) => http.patch<ShiftDoc>(`/shifts/${v.id}`, v.data).then((r) => r.data), {
    success: (s) => `Shift ${s.name} saved`,
    invalidate: shiftInvalidate,
    silentError: true,
  });

/* ---------- rotations ---------- */
export const useRotations = () => useQuery({ queryKey: ck.rotations, queryFn: () => get<Rotation[]>('/rotation-patterns') });

const rotInvalidate = [ck.rotations, rk.patterns, ck.assignmentsAll];

export const useSaveRotation = () =>
  useApiMutation(
    (v: { id?: string; data: { name: string; sequence: string[]; unit: 'day' | 'week'; description: string | null } }) =>
      (v.id ? http.patch<Rotation>(`/rotation-patterns/${v.id}`, v.data) : http.post<Rotation>('/rotation-patterns', v.data)).then((r) => r.data),
    { success: (r) => `${r.name} saved`, invalidate: rotInvalidate, silentError: true },
  );

export const useDeleteRotation = () =>
  useApiMutation((id: string) => http.delete(`/rotation-patterns/${id}`).then((r) => r.data), { success: 'Rotation deleted', invalidate: rotInvalidate });

/* ---------- employee shifts ---------- */
export const useShiftAssignments = (p: { q?: string; shift_code?: string; rotation_id?: string } = {}, enabled = true) =>
  useQuery({
    queryKey: ck.assignments(p),
    queryFn: () => get<ShiftAssignment[]>('/shift-assignments', { q: p.q || undefined, shift_code: p.shift_code || undefined, rotation_id: p.rotation_id || undefined }),
    enabled,
  });

export const useAssignShifts = () =>
  useApiMutation(
    (b: { employee_ids: string[]; mode: AssignMode; shift_code?: string; rotation_id?: string; rotation_start?: string }) =>
      http.put<{ updated: number }>('/shift-assignments', b).then((r) => r.data),
    { success: (r) => `${r.updated} employee(s) updated`, invalidate: [ck.assignmentsAll, ck.shifts], silentError: true },
  );

/* ---------- work schedules (weekly offs) ---------- */
export const useWorkSchedules = () => useQuery({ queryKey: ck.schedules, queryFn: () => get<WorkSchedule[]>('/holidays/weekly-offs') });

export const useFacilities = () =>
  useQuery({ queryKey: ck.facilities, queryFn: async () => (await get<{ items: Facility[] }>('/admin/facilities', { page_size: 200 })).items, staleTime: 5 * 60_000 });

export const useSaveSchedule = () =>
  useApiMutation(
    (v: { id?: string; data: { name?: string; description?: string | null; facility_id?: string; applies_to?: string; schedule?: DayKind[][]; status?: 'active' | 'inactive' } }) =>
      (v.id ? http.patch<WorkSchedule>(`/holidays/weekly-offs/${v.id}`, v.data) : http.post<WorkSchedule>('/holidays/weekly-offs', v.data)).then((r) => r.data),
    { success: (s) => `${s.name} saved`, invalidate: [ck.schedules, ['leave']], silentError: true },
  );

/* ---------- attendance timings ---------- */
export const useAttendanceTimings = () => useQuery({ queryKey: ck.timings, queryFn: () => get<AttendanceTimings>('/settings/attendance-timings') });

export const useSaveAttendanceTimings = () =>
  useApiMutation((b: AttendanceTimingsInput) => http.put<AttendanceTimings>('/settings/attendance-timings', b).then((r) => r.data), {
    success: 'Attendance timings saved',
    invalidate: [ck.timings],
    silentError: true,
  });
