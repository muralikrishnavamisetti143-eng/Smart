/** Geo attendance screens: Policy Attendance, Geo Reports, Monthly Attendance (backend: attendance/geo_views.py). */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';

const ROOT = '/attendance/geo';

export interface PolicyOption {
  id: string;
  name: string;
  mode: string;
  mode_label: string;
  status?: string;
  kind: 'geo' | 'mode';
}

export interface PolicyLocation {
  id: string;
  name: string;
  radius_m?: number | null;
}

export interface PolicyInfo {
  id: string;
  name: string;
  mode: string;
  mode_label: string;
  kind: 'geo' | 'mode';
  version?: number | null;
  locations: PolicyLocation[];
}

export interface EmpBrief {
  id: string;
  name: string;
  employee_code?: string;
  department?: string;
  designation?: string;
}

export type DayStatus = 'present' | 'absent' | 'half_day' | 'week_off' | 'holiday' | 'in_progress' | 'on_leave' | 'late' | string;

export interface PolicyAttendanceRow {
  employee_id: string;
  name: string;
  code?: string;
  employee?: EmpBrief;
  punch_in_count: number;
  punch_out_count: number;
  worked_minutes: number;
  out_of_location_minutes: number;
  status: DayStatus;
  late_minutes: number;
}

export interface PolicyAttendance {
  policy: PolicyInfo;
  date: string;
  items: PolicyAttendanceRow[];
}

export interface Session {
  n: number;
  date: string;
  in: string | null;
  out: string | null;
  minutes: number;
  auto: boolean;
  in_inside?: boolean | null;
  out_inside?: boolean | null;
}

export interface LocationCheck {
  inside?: boolean | null;
  distance_m?: number | null;
}

export interface GeoDay {
  employee?: EmpBrief;
  date: string;
  first_in: string | null;
  in_location: LocationCheck;
  last_out: string | null;
  out_auto: boolean;
  out_location: LocationCheck;
  punches: string;
  hours: number;
  worked_minutes: number;
  out_of_location_minutes: number;
  schedule: 'home' | 'office' | null;
  status: DayStatus;
  late_minutes: number;
  in_progress: boolean;
  correction_reason?: string | null;
  sessions: Session[];
}

export interface ReportRow {
  employee_id: string;
  employee: string;
  code?: string;
  date: string;
  day: string;
  records: string;
  punch_in_count: number;
  punch_out_count: number;
  first_in: string;
  last_out: string;
  worked: string;
  worked_minutes: number;
  out_of_location: string;
  out_of_location_minutes: number;
  status: DayStatus;
}

export interface GeoReport {
  policy: PolicyInfo;
  from: string;
  to: string;
  items: ReportRow[];
}

export type MonthCode = 'P' | 'HD' | 'A' | 'IP' | 'WO' | 'H' | 'PL' | 'PLN' | 'UL';
export type TotalField = 'lop' | 'P' | 'A' | 'HD' | 'PL' | 'PLN' | 'UL' | 'used' | 'balance';

export interface MonthlyRow {
  employee_id: string;
  employee?: EmpBrief;
  name: string;
  code?: string;
  codes: Record<string, MonthCode | null>;
  totals: Record<string, number>;
  monthly_leaves: number;
  used: number;
  balance: number;
  lop: number | null;
  lop_estimate: number;
  lop_calculated: boolean;
  calculated_at?: string | null;
  stale: boolean;
  overrides: Record<string, { value: number; previous?: number | null; reason: string }>;
  changed_days: Record<string, string>;
}

export interface Monthly {
  month: string;
  policy: PolicyInfo | null;
  days: { d: number; date: string; dow: string }[];
  rows: MonthlyRow[];
  lop_calculated: boolean;
  can_calculate: boolean;
  reasons_count: number;
}

export interface MonthlyReason {
  id: string;
  employee?: EmpBrief;
  employee_id: string;
  kind: 'day' | 'total';
  date?: string | null;
  field?: string | null;
  value: string | number;
  previous?: string | number | null;
  reason: string;
  by?: string | null;
  at: string;
}

const clean = <T extends Record<string, unknown>>(p: T) =>
  Object.fromEntries(Object.entries(p).filter(([, v]) => v !== '' && v !== undefined && v !== null)) as Partial<T>;

/** Excel download through the authenticated http client. */
async function download(path: string, params: Record<string, unknown>, filename: string) {
  const res = await http.get<Blob>(path, { params: { ...clean(params), format: 'xlsx' }, responseType: 'blob' });
  const href = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

export const geoViewsApi = {
  /** Geo policies (G1) for the selector; falls back to work modes when no geo policy exists. */
  policyOptions: async (): Promise<PolicyOption[]> => {
    try {
      const { data } = await http.get<{ id: string; name: string; mode: string; mode_label?: string; status?: string }[]>('/attendance/geo-policies');
      if (Array.isArray(data) && data.length)
        return data.map((p) => ({ id: p.id, name: p.name, mode: p.mode, mode_label: p.mode_label ?? p.mode, status: p.status, kind: 'geo' as const }));
    } catch {
      /* not available: use the attendance-view list below */
    }
    return (await http.get<PolicyOption[]>(`${ROOT}/policy-options`)).data;
  },
  policyAttendance: async (p: { policy_id: string; date: string; department_id?: string }) =>
    (await http.get<PolicyAttendance>(`${ROOT}/policy-attendance`, { params: clean(p) })).data,
  day: async (employeeId: string, date: string) => (await http.get<GeoDay>(`${ROOT}/day/${employeeId}/${date}`)).data,
  report: async (p: { policy_id: string; from: string; to: string; department_id?: string }) =>
    (await http.get<GeoReport>(`${ROOT}/report`, { params: clean(p) })).data,
  reportExcel: (p: { policy_id: string; from: string; to: string; department_id?: string }) =>
    download(`${ROOT}/report`, p, `geo-report-${p.from}-${p.to}.xlsx`),
  monthly: async (p: { month: string; policy_id?: string; department_id?: string }) =>
    (await http.get<Monthly>(`${ROOT}/monthly`, { params: clean(p) })).data,
  monthlyExcel: (p: { month: string; policy_id?: string; department_id?: string }) =>
    download(`${ROOT}/monthly`, p, `monthly-attendance-${p.month}.xlsx`),
  setDay: async (b: { employee_id: string; date: string; code: MonthCode; reason: string }) => (await http.post(`${ROOT}/monthly/day`, b)).data,
  calculateLop: async (b: { month: string; policy_id?: string; department_id?: string }) =>
    (await http.post<{ month: string; calculated: number; lop_total: number }>(`${ROOT}/monthly/calculate-lop`, clean(b))).data,
  setTotal: async (b: { employee_id: string; month: string; field: TotalField; value: number; reason: string }) =>
    (await http.post(`${ROOT}/monthly/total`, b)).data,
  reasons: async (month: string) => (await http.get<MonthlyReason[]>(`${ROOT}/monthly/reasons`, { params: { month } })).data,
  /** HR correction of one day (status and/or times) — existing endpoint. */
  correctDay: async (b: { employee_id: string; work_date: string; status?: string; in_at?: string; out_at?: string; reason: string }) =>
    (await http.post('/attendance/correct', { employee_ids: [b.employee_id], work_dates: [b.work_date], status: b.status || undefined, in_at: b.in_at || undefined, out_at: b.out_at || undefined, reason: b.reason })).data,
};

export const usePolicyOptions = () => useQuery({ queryKey: ['attendance', 'geo', 'policy-options'], queryFn: geoViewsApi.policyOptions, staleTime: 60_000 });

export const usePolicyAttendance = (p: { policy_id: string; date: string; department_id?: string } | null) =>
  useQuery({ queryKey: ['attendance', 'geo', 'policy-attendance', p], queryFn: () => geoViewsApi.policyAttendance(p!), enabled: !!p?.policy_id, placeholderData: keepPreviousData });

export const useGeoDay = (employeeId: string | null, date: string) =>
  useQuery({ queryKey: ['attendance', 'geo', 'day', employeeId, date], queryFn: () => geoViewsApi.day(employeeId!, date), enabled: !!employeeId });

export const useGeoReport = (p: { policy_id: string; from: string; to: string; department_id?: string } | null) =>
  useQuery({ queryKey: ['attendance', 'geo', 'report', p], queryFn: () => geoViewsApi.report(p!), enabled: !!p?.policy_id, placeholderData: keepPreviousData });

export const useMonthly = (p: { month: string; policy_id?: string; department_id?: string } | null) =>
  useQuery({ queryKey: ['attendance', 'geo', 'monthly', p], queryFn: () => geoViewsApi.monthly(p!), enabled: !!p?.month, placeholderData: keepPreviousData });

export const useMonthlyReasons = (month: string, enabled: boolean) =>
  useQuery({ queryKey: ['attendance', 'geo', 'monthly-reasons', month], queryFn: () => geoViewsApi.reasons(month), enabled });

const GEO = ['attendance', 'geo'];
export const useSetDayCode = () => useApiMutation(geoViewsApi.setDay, { success: 'Day updated', invalidate: [GEO] });
export const useCalculateLop = () => useApiMutation(geoViewsApi.calculateLop, { success: (d) => `LOP calculated for ${d.calculated} employees`, invalidate: [GEO] });
export const useSetTotal = () => useApiMutation(geoViewsApi.setTotal, { success: 'Total updated', invalidate: [GEO] });
export const useCorrectDay = () => useApiMutation(geoViewsApi.correctDay, { success: 'Attendance corrected', invalidate: [GEO, ['attendance']] });

/** "Mode: Office · Geofences: 1 (HYD Office (100m))" */
export function policySummary(p?: PolicyInfo | null) {
  if (!p) return '';
  const locs = p.locations.map((l) => `${l.name}${l.radius_m ? ` (${Math.round(l.radius_m)}m)` : ''}`).join(', ');
  return `Mode: ${p.mode_label} · Geofences: ${p.locations.length}${locs ? ` (${locs})` : ''}`;
}

/** 125 -> "02:05:00" */
export const hms = (minutes?: number | null) => {
  const m = Math.max(0, Math.round(minutes ?? 0));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
};

export const STATUS_LABEL: Record<string, string> = {
  present: 'Present',
  absent: 'Absent',
  half_day: 'Half Day',
  week_off: 'Week Off',
  holiday: 'Holiday',
  in_progress: 'In Progress',
  on_leave: 'On Leave',
  late: 'Late',
};

export const CODE_META: Record<MonthCode, { label: string; cls: string }> = {
  P: { label: 'Present', cls: 'bg-emerald-100 text-emerald-800' },
  HD: { label: 'Half Day', cls: 'bg-amber-100 text-amber-800' },
  A: { label: 'Absent', cls: 'bg-red-100 text-red-700' },
  IP: { label: 'In Progress', cls: 'bg-sky-100 text-sky-800' },
  WO: { label: 'Week Off', cls: 'bg-slate-100 text-slate-600' },
  H: { label: 'Holiday', cls: 'bg-purple-100 text-purple-800' },
  PL: { label: 'Paid Leave', cls: 'bg-indigo-100 text-indigo-800' },
  PLN: { label: 'Planned Leave (monthly allowance)', cls: 'bg-teal-100 text-teal-800' },
  UL: { label: 'Unplanned Leave', cls: 'bg-orange-100 text-orange-800' },
};
