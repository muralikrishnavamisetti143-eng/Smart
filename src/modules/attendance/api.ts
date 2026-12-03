/** Typed API functions + React Query hooks for Attendance & Devices. Paths follow docs/specs/03 and 04.
 *  Each call has the mock implementation and a real-backend implementation (viaBackend, see be.ts for mappers). */
import { useQuery } from '@tanstack/react-query';
import { http, idempotencyKey } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { viaBackend, mapPage, type BePage } from '@/lib/backend';
import { orgDictionaries } from '@/api/beShapes';
import type { Paginated } from '@/types/common';
import {
  CHANNEL_TO_BE,
  deviceCode,
  dowToBe,
  feError,
  fenceBody,
  mapAggregates,
  punchMessage,
  refMapper,
  runReport,
  summarize,
  toAssignment,
  toCapture,
  toCard,
  toDaily,
  toDevice,
  toEnrollment,
  toEvent,
  toException,
  toFence,
  toKioskConfig,
  toLiveBoard,
  toPeriod,
  toPolicies,
  toReg,
  toTeamRows,
  toToken,
  type BeAlert,
  type BeAssignment,
  type BeCapture,
  type BeCard,
  type BeDaily,
  type BeDevice,
  type BeEnrollment,
  type BeEvent,
  type BeException,
  type BeFence,
  type BeGrid,
  type BeKiosk,
  type BeLive,
  type BeMapRow,
  type BeModePolicy,
  type BePeriod,
  type BeRef,
  type BeReg,
} from './be';
import { isoToLocalHm } from './time';
import type {
  AccessCard,
  AttendanceException,
  AttendancePeriod,
  CaptureLog,
  DailyStatus,
  DayDetail,
  Device,
  DeviceAlert,
  DeviceHealthSummary,
  DevicePayload,
  Enrollment,
  EnrollmentChannel,
  EmployeeRef,
  ExceptionType,
  GeoFence,
  GeoFencePayload,
  IdentificationMethod,
  KioskConfig,
  KioskIdentity,
  KioskPunchResult,
  KioskSession,
  LiveBoard,
  MyAttendance,
  MyToday,
  PunchEvent,
  PunchPayload,
  PunchResult,
  PunchDirection,
  PunchMap,
  Regularization,
  RegularizationPayload,
  ReportKey,
  ReportResult,
  ShiftInfo,
  TeamAttendance,
  TokenIssue,
  WorkModeAssignPayload,
  WorkModeAssignment,
  WorkModePolicy,
} from './types';

type Q = Record<string, string | number | boolean | undefined>;
const clean = (q: Q) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== ''));
const facilityNamer = async () => {
  const { fac } = await orgDictionaries();
  return (id: string) => fac.get(id)?.name;
};

export const keys = {
  all: ['attendance'] as const,
  today: ['attendance', 'me', 'today'] as const,
  me: (q: Q) => ['attendance', 'me', 'days', q] as const,
  myRegs: (q: Q) => ['attendance', 'me', 'regs', q] as const,
  day: (emp: string, date: string) => ['attendance', 'day', emp, date] as const,
  team: (q: Q) => ['attendance', 'team', q] as const,
  live: (q: Q) => ['attendance', 'live', q] as const,
  exceptions: (q: Q) => ['attendance', 'exceptions', q] as const,
  regs: (q: Q) => ['attendance', 'regs', q] as const,
  fences: (q: Q) => ['attendance', 'fences', q] as const,
  policies: ['attendance', 'policies'] as const,
  assignments: (q: Q) => ['attendance', 'assignments', q] as const,
  map: (q: Q) => ['attendance', 'map', q] as const,
  periods: ['attendance', 'periods'] as const,
  report: (key: string, q: Q) => ['attendance', 'report', key, q] as const,
  devices: ['devices'] as const,
  deviceList: (q: Q) => ['devices', 'list', q] as const,
  health: ['devices', 'health'] as const,
  alerts: (q: Q) => ['devices', 'alerts', q] as const,
  enrollments: (q: Q) => ['devices', 'enrollments', q] as const,
  coverage: ['devices', 'coverage'] as const,
  cards: (q: Q) => ['devices', 'cards', q] as const,
  captures: (q: Q) => ['devices', 'captures', q] as const,
  quarantine: (q: Q) => ['devices', 'quarantine', q] as const,
};

/* ------------------------------------------------------------------ */
/* Self service                                                        */
/* ------------------------------------------------------------------ */

interface BeToday {
  work_date: string;
  employee: BeRef;
  shift: ShiftInfo | null;
  work_mode: MyToday['work_mode'];
  record: BeDaily | null;
  events: BeEvent[];
  next_direction: PunchDirection;
  period_locked: boolean;
  accuracy_threshold_m: number;
  fences: MyToday['fences'];
}

const fetchMyToday = () =>
  viaBackend(
    async () => (await http.get<MyToday>('/attendance/me/today')).data,
    async () => {
      const [{ data }, ref] = await Promise.all([http.get<BeToday>('/attendance/me/today'), refMapper()]);
      return { ...data, employee: ref(data.employee)!, record: data.record ? toDaily(data.record) : null, events: data.events.map((e) => toEvent(e)) };
    },
  );

export const useMyToday = () => useQuery({ queryKey: keys.today, queryFn: fetchMyToday, refetchInterval: 60_000 });

const fetchMyAttendance = (q: { from?: string; to?: string }) =>
  viaBackend(
    async () => (await http.get<MyAttendance>('/attendance/me', { params: clean(q) })).data,
    async () => {
      const { data } = await http.get<{ dailies: BeDaily[]; regularization_cap: number; regularizations_used: number }>('/attendance/me', {
        params: clean({ date_from: q.from, date_to: q.to }),
      });
      const days = data.dailies.map(toDaily);
      return { from: q.from ?? '', to: q.to ?? '', days, summary: summarize(days, data.dailies), regularizations_this_month: data.regularizations_used, regularization_limit: data.regularization_cap };
    },
  );

export const useMyAttendance = (q: { from?: string; to?: string }) => useQuery({ queryKey: keys.me(q), queryFn: () => fetchMyAttendance(q) });

const fetchRegs = (q: Q & { mine?: boolean }) =>
  viaBackend(
    async () => (await http.get<Paginated<Regularization> & { pending_count: number }>(q.mine ? '/attendance/me/regularizations' : '/attendance/regularizations', { params: clean({ page_size: 20, ...q, mine: undefined }) })).data,
    async () => {
      const [{ data }, ref] = await Promise.all([
        http.get<BePage<BeReg> & { pending_count: number }>('/attendance/regularizations', { params: clean({ page_size: 20, ...q, status: q.status === 'all' ? undefined : q.status }) }),
        refMapper(),
      ]);
      return { ...mapPage(data, (r) => toReg(r, ref)), pending_count: data.pending_count };
    },
  );

export const useMyRegularizations = (q: { status?: string; page?: number }) => useQuery({ queryKey: keys.myRegs(q), queryFn: () => fetchRegs({ ...q, mine: true }) });

/** Web punch — always sends Idempotency-Key + client_punch_id (a retry re-uses the same id). */
export async function submitPunch(payload: PunchPayload): Promise<PunchResult> {
  const headers = { 'Idempotency-Key': payload.client_punch_id || idempotencyKey() };
  return viaBackend(
    async () => (await http.post<PunchResult>('/attendance/punch', payload, { headers })).data,
    async () => {
      const { data } = await http.post<BeEvent>(
        '/attendance/punch',
        { client_punch_id: payload.client_punch_id, direction: payload.direction, source: payload.source, lat: payload.location?.lat, lng: payload.location?.lng, accuracy_m: payload.location?.accuracy_m, mock_location: !!payload.mock_flag },
        { headers },
      );
      return { result: data.validation, reason_code: toEvent(data).reason_code, message: punchMessage(data), duplicate: !!data.duplicate, event: toEvent(data), next_direction: data.direction === 'in' ? 'out' : 'in' };
    },
  );
}

const fetchDay = (employeeId: string, date: string) =>
  viaBackend(
    async () => (await http.get<DayDetail>(`/attendance/days/${employeeId}/${date}`)).data,
    async () => {
      const [{ data }, ref] = await Promise.all([
        http.get<{ employee: BeRef; record: BeDaily | null; events: BeEvent[]; regularizations: BeReg[]; location_masked: boolean; events_retained: boolean }>(`/attendance/days/${employeeId}/${date}`),
        refMapper(),
      ]);
      const emp = ref(data.employee)!;
      return { employee: emp, record: data.record ? toDaily(data.record) : null, events: data.events.map((e) => toEvent(e, emp)), regularizations: data.regularizations.map((r) => toReg(r, ref)), location_masked: data.location_masked, events_retained: data.events_retained };
    },
  );

export const useDayDetail = (employeeId?: string, date?: string) =>
  useQuery({ queryKey: keys.day(employeeId ?? '', date ?? ''), queryFn: () => fetchDay(employeeId!, date!), enabled: !!employeeId && !!date });

export const useCreateRegularization = (onSuccess?: (r: Regularization) => void) =>
  useApiMutation(
    (p: RegularizationPayload) =>
      viaBackend(
        async () => (await http.post<Regularization>('/attendance/regularizations', p)).data,
        async () => {
          const { data } = await http.post<BeReg & { in_at?: string; out_at?: string }>('/attendance/regularizations', p);
          return toReg({ ...data, requested_in: data.in_at ?? null, requested_out: data.out_at ?? null, employee: null, approver: null, on_behalf: !!p.employee_id, can_decide: false, period_locked: false }, await refMapper());
        },
      ),
    { success: 'Regularisation submitted for approval', invalidate: [keys.all], onSuccess },
  );

const regAction = (path: string) =>
  viaBackend(
    async () => (await http.post<Regularization>(path)).data,
    async () => toReg((await http.post<BeReg>(path)).data, await refMapper()),
  );

export const useCancelRegularization = () =>
  useApiMutation((id: string) => regAction(`/attendance/regularizations/${id}/cancel`), { success: 'Request withdrawn', invalidate: [keys.all, ['approvals']] });

/* ------------------------------------------------------------------ */
/* Team / live / exceptions                                            */
/* ------------------------------------------------------------------ */

export interface TeamQuery extends Q {
  from?: string;
  to?: string;
  department_id?: string;
  facility_id?: string;
  q?: string;
  status?: DailyStatus | '';
  page?: number;
}

const fetchTeam = (q: TeamQuery) =>
  viaBackend(
    async () => (await http.get<TeamAttendance>('/attendance/team', { params: clean(q) })).data,
    async () => {
      const [{ data }, ref] = await Promise.all([
        http.get<BeGrid>('/attendance/team/grid', { params: clean({ date_from: q.from, date_to: q.to, department_id: q.department_id, facility_id: q.facility_id, q: q.q, status: q.status, page: q.page }) }),
        refMapper(),
      ]);
      return { from: data.from, to: data.to, dates: data.dates, rows: toTeamRows(data, ref), total: data.total };
    },
  );

export const useTeamAttendance = (q: TeamQuery) => useQuery({ queryKey: keys.team(q), queryFn: () => fetchTeam(q), placeholderData: (p) => p });

type CorrectPayload = { employee_id: string; work_date: string; status?: DailyStatus | ''; first_in?: string | null; last_out?: string | null; reason: string };

export const useCorrectAttendance = (onSuccess?: () => void) =>
  useApiMutation(
    (p: CorrectPayload) =>
      viaBackend(
        async () => (await http.post('/attendance/correct', { ...p, status: p.status || undefined })).data,
        async () =>
          (await http.post('/attendance/correct', { employee_ids: [p.employee_id], work_dates: [p.work_date], in_at: p.first_in || undefined, out_at: p.last_out || undefined, status: p.status || undefined, reason: p.reason })).data,
      ),
    { success: 'Attendance corrected (audited)', invalidate: [keys.all], onSuccess },
  );

const fetchLive = (q: Q) =>
  viaBackend(
    async () => (await http.get<LiveBoard>('/attendance/live', { params: clean(q) })).data,
    async () => {
      const [{ data }, ref] = await Promise.all([http.get<BeLive>('/attendance/live', { params: clean({ facility_id: q.facility_id, department_id: q.department_id }) }), refMapper()]);
      return toLiveBoard(data, ref, { shift: q.shift as string | undefined, work_mode: q.work_mode as string | undefined });
    },
  );

export const useLiveBoard = (q: Q, intervalMs: number | false = 30_000) =>
  useQuery({ queryKey: keys.live(q), queryFn: () => fetchLive(q), refetchInterval: intervalMs, placeholderData: (p) => p });

type ExceptionsResult = { date: string; items: AttendanceException[]; counts: Record<string, number> };
const fetchExceptions = (q: { date?: string; type?: ExceptionType | ''; department_id?: string }) =>
  viaBackend(
    async () => (await http.get<ExceptionsResult>('/attendance/exceptions', { params: clean(q) })).data,
    async () => {
      const [{ data }, ref] = await Promise.all([http.get<{ date: string; items: BeException[]; counts: Record<string, number> }>('/attendance/exceptions', { params: clean(q) }), refMapper()]);
      return { date: data.date, items: data.items.map((x) => toException(x, ref)), counts: data.counts };
    },
  );

export const useExceptions = (q: { date?: string; type?: ExceptionType | ''; department_id?: string }) =>
  useQuery({ queryKey: keys.exceptions(q), queryFn: () => fetchExceptions(q), refetchInterval: 60_000, placeholderData: (p) => p });

export const useReviewPunch = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { id: string; decision: 'accept' | 'reject'; reason?: string }) =>
      viaBackend(
        async () => (await http.post<PunchEvent>(`/attendance/events/${p.id}/review`, p)).data,
        async () => toEvent((await http.post<BeEvent>(`/attendance/events/${p.id}/review`, { approve: p.decision === 'accept', reason: p.reason || undefined })).data),
      ),
    { success: (e) => (e.review_status === 'accepted' ? 'Punch accepted' : 'Punch rejected'), invalidate: [keys.all, ['approvals']], onSuccess },
  );

/* ------------------------------------------------------------------ */
/* Regularisation inbox                                                */
/* ------------------------------------------------------------------ */

export const useRegularizationInbox = (q: { status?: string; q?: string; department_id?: string; page?: number }) =>
  useQuery({ queryKey: keys.regs(q), queryFn: () => fetchRegs(q), placeholderData: (p) => p });

export const useDecideRegularization = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { id: string; decision: 'approve' | 'reject'; reason?: string }) =>
      viaBackend(
        async () => (await http.post<Regularization>(`/attendance/regularizations/${p.id}/approve`, p)).data,
        async () => toReg((await http.post<BeReg>(`/attendance/regularizations/${p.id}/approve`, { approve: p.decision === 'approve', reason: p.reason || undefined })).data, await refMapper()),
      ),
    { success: (r) => `Regularisation ${r.status}`, invalidate: [keys.all, ['approvals']], onSuccess },
  );

/* ------------------------------------------------------------------ */
/* Geo-fences & work modes                                             */
/* ------------------------------------------------------------------ */

const fetchFences = (q: { facility_id?: string; type?: string }) =>
  viaBackend(
    async () => (await http.get<GeoFence[]>('/attendance/geofences', { params: clean(q) })).data,
    async () => {
      const [{ data }, name] = await Promise.all([http.get<BeFence[]>('/attendance/geofences', { params: clean({ ...q, include_inactive: true }) }), facilityNamer()]);
      return data.map((f) => toFence(f, name));
    },
  );

export const useGeoFences = (q: { facility_id?: string; type?: string } = {}) => useQuery({ queryKey: keys.fences(q), queryFn: () => fetchFences(q) });

export const useSaveGeoFence = (onSuccess?: (f: GeoFence) => void) =>
  useApiMutation(
    (p: { id?: string; data: Partial<GeoFencePayload> }) =>
      viaBackend(
        async () => (p.id ? (await http.patch<GeoFence>(`/attendance/geofences/${p.id}`, p.data)).data : (await http.post<GeoFence>('/attendance/geofences', p.data)).data),
        async () => {
          const body = fenceBody(p.data);
          let f: BeFence;
          if (p.id) f = (await http.patch<BeFence>(`/attendance/geofences/${p.id}`, body)).data;
          else {
            f = (await http.post<BeFence>('/attendance/geofences', { ...body, status: undefined })).data;
            if (p.data.status === 'inactive') f = (await http.patch<BeFence>(`/attendance/geofences/${f.id}`, { status: 'inactive' })).data;
          }
          return toFence(f, await facilityNamer());
        },
      ),
    { success: 'Geo-fence saved', invalidate: [keys.all], onSuccess },
  );

const fetchPolicies = () =>
  viaBackend(
    async () => (await http.get<WorkModePolicy[]>('/attendance/work-modes')).data,
    async () => toPolicies((await http.get<Record<string, BeModePolicy>>('/attendance/work-modes')).data),
  );

export const useWorkModePolicies = () => useQuery({ queryKey: keys.policies, queryFn: fetchPolicies, staleTime: 60_000 });

export const useUpdatePolicy = () =>
  useApiMutation(
    (p: Partial<WorkModePolicy> & { mode: string }) =>
      viaBackend(
        async () => (await http.patch<WorkModePolicy>(`/attendance/work-modes/${p.mode}`, p)).data,
        async () => {
          // Backend stores a full override per mode (POST /attendance/work-modes): merge with the current values.
          const cur = (await http.get<Record<string, BeModePolicy>>('/attendance/work-modes')).data[p.mode]!;
          const body = {
            mode: p.mode,
            allowed_sources: p.allowed_sources ?? cur.allowed_sources,
            on_failure: p.mode === 'anywhere' ? cur.on_failure : p.on_failure ?? cur.on_failure,
            home_day_on_failure: cur.home_day_on_failure ?? undefined,
            require_selfie: p.selfie_required ?? !!cur.require_selfie,
          };
          await http.post('/attendance/work-modes', body);
          return toPolicies({ [p.mode]: body })[0]!;
        },
      ),
    { success: 'Policy updated', invalidate: [keys.policies] },
  );

type AssignmentPage = Paginated<WorkModeAssignment> & { counts: Record<string, number> };
const fetchAssignments = (q: { q?: string; department_id?: string; facility_id?: string; mode?: string; page?: number }) =>
  viaBackend(
    async () => (await http.get<AssignmentPage>('/work-modes/assignments', { params: clean({ page_size: 25, ...q }) })).data,
    async () => {
      const [{ data }, ref] = await Promise.all([http.get<BePage<BeAssignment> & { counts: Record<string, number> }>('/work-modes/assignments', { params: clean({ page_size: 25, ...q }) }), refMapper()]);
      return { ...mapPage(data, (a) => toAssignment(a, ref)), counts: data.counts };
    },
  );

export const useWorkModeAssignments = (q: { q?: string; department_id?: string; facility_id?: string; mode?: string; page?: number }) =>
  useQuery({ queryKey: keys.assignments(q), queryFn: () => fetchAssignments(q), placeholderData: (p) => p });

export const useAssignWorkMode = (onSuccess?: () => void) =>
  useApiMutation(
    (p: WorkModeAssignPayload & { employee_id?: string }) =>
      viaBackend(
        async () => (p.employee_id ? (await http.put(`/work-modes/assignments/${p.employee_id}`, p)).data : (await http.post('/work-modes/assignments/bulk', p)).data),
        async () => {
          const officeDays = (p.office_days ?? []).map(dowToBe).sort();
          if (p.employee_id)
            return (
              await http.put(`/employees/${p.employee_id}/work-mode`, {
                mode: p.mode,
                home_fence_id: p.home_fence_id || null,
                zone_fence_ids: p.zone_fence_ids ?? [],
                schedule: p.mode === 'hybrid' ? { office_days: officeDays } : null,
                effective_from: p.effective_from,
              })
            ).data;
          const { data } = await http.post<{ assigned: number; skipped: { employee_id: string; reason: string }[] }>('/work-modes/assignments/bulk', {
            employee_ids: p.employee_ids ?? [],
            department_id: p.department_id,
            mode: p.mode,
            zone_fence_ids: p.zone_fence_ids ?? [],
            office_days: officeDays,
            effective_from: p.effective_from,
          });
          if (!data.assigned && data.skipped.length) throw feError('VALIDATION_ERROR', `Not assigned: ${data.skipped[0]!.reason} (${data.skipped.length} employee(s)).`);
          return data;
        },
      ),
    { success: 'Work mode assigned', invalidate: [keys.all], onSuccess },
  );

/* ------------------------------------------------------------------ */
/* Map, periods, reports                                               */
/* ------------------------------------------------------------------ */

const fetchMap = (q: { date?: string; facility_id?: string; department_id?: string }) =>
  viaBackend(
    async () => (await http.get<PunchMap>('/attendance/map', { params: clean(q) })).data,
    async () => {
      const [{ data }, ref, name] = await Promise.all([http.get<BeMapRow[]>('/attendance/map', { params: clean(q) }), refMapper(), facilityNamer()]);
      const fences = await http
        .get<BeFence[]>('/attendance/geofences', { params: clean({ facility_id: q.facility_id }) })
        .then((r) => r.data.map((f) => toFence(f, name)))
        .catch(() => [] as GeoFence[]);
      return {
        date: q.date ?? '',
        precise: true,
        points: data.map((r) => ({ id: r.id, employee: ref(r.employee), timestamp: r.timestamp, direction: r.direction, validation: r.validation, source: r.source, inside: r.inside_fence, lat: r.location.coordinates[1], lng: r.location.coordinates[0] })),
        aggregates: mapAggregates(data, fences, (id) => name(id) ?? id),
        fences,
      };
    },
  );

export const usePunchMap = (q: { date?: string; facility_id?: string; department_id?: string }) =>
  useQuery({ queryKey: keys.map(q), queryFn: () => fetchMap(q), refetchInterval: 120_000 });

const fetchPeriods = () =>
  viaBackend(
    async () => (await http.get<AttendancePeriod[]>('/attendance/periods')).data,
    async () => {
      const [{ data }, ref] = await Promise.all([http.get<BePeriod[]>('/attendance/periods'), refMapper()]);
      return data.map((p) => toPeriod(p, ref));
    },
  );

export const usePeriods = () => useQuery({ queryKey: keys.periods, queryFn: fetchPeriods });

export const useLockPeriod = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { period: string; facility_scope: string; force?: boolean }) =>
      viaBackend(
        async () => (await http.post<AttendancePeriod>(`/attendance/periods/${p.period}/lock`, p)).data,
        async () => {
          await http.post(`/attendance/periods/${p.period}/lock`, { facility_id: p.facility_scope === 'all' ? null : p.facility_scope, force: !!p.force });
          const rows = await fetchPeriods();
          return rows.find((r) => r.period === p.period && r.facility_scope === p.facility_scope) ?? ({ ...rows[0]!, period: p.period, label: p.period } as AttendancePeriod);
        },
      ),
    { success: (p) => `${p.label} locked`, invalidate: [keys.all], onSuccess, silentError: true },
  );

export const useUnlockPeriod = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { period: string; facility_scope: string; reason: string }) =>
      viaBackend(
        async () => (await http.post<AttendancePeriod>(`/attendance/periods/${p.period}/unlock`, p)).data,
        async () => toPeriod((await http.post<BePeriod>(`/attendance/periods/${p.period}/unlock`, { facility_id: p.facility_scope === 'all' ? null : p.facility_scope, reason: p.reason })).data, await refMapper()),
      ),
    { success: (p) => `${p.label} re-opened`, invalidate: [keys.all], onSuccess },
  );

export const useReport = (key: ReportKey, q: Q, enabled = true) =>
  useQuery({
    queryKey: keys.report(key, q),
    queryFn: () => viaBackend(async () => (await http.get<ReportResult>(`/attendance/reports/${key}`, { params: clean(q) })).data, () => runReport(key, q)),
    enabled,
  });

/* ------------------------------------------------------------------ */
/* Devices                                                             */
/* ------------------------------------------------------------------ */

const deviceMapper = async () => {
  const [ref, name] = await Promise.all([refMapper(), facilityNamer()]);
  return (d: BeDevice) => toDevice(d, ref, name);
};

const fetchDevices = (q: { facility_id?: string; type?: string; status?: string; q?: string }) =>
  viaBackend(
    async () => (await http.get<Paginated<Device>>('/devices', { params: clean(q) })).data,
    async () => {
      const status = q.status === 'provisioned' ? 'active' : q.status;
      const [{ data }, map] = await Promise.all([http.get<BePage<BeDevice>>('/devices', { params: clean({ ...q, status, page_size: 200 }) }), deviceMapper()]);
      const page = mapPage(data, map);
      return q.status ? { ...page, items: page.items.filter((d) => d.status === q.status) } : page;
    },
  );

export const useDevices = (q: { facility_id?: string; type?: string; status?: string; q?: string }) =>
  useQuery({ queryKey: keys.deviceList(q), queryFn: () => fetchDevices(q), placeholderData: (p) => p });

const fetchHealth = () =>
  viaBackend(
    async () => (await http.get<DeviceHealthSummary>('/devices/health')).data,
    async () => {
      const [{ data }, map] = await Promise.all([
        http.get<{ items: BeDevice[]; as_of: string; latest_version: string | null; channel_volume: { channel: string; count: number }[] }>('/devices/health'),
        deviceMapper(),
      ]);
      const devices = data.items.map(map);
      const count = (h: string) => devices.filter((d) => d.health === h).length;
      return { as_of: data.as_of, latest_version: data.latest_version ?? '', devices, counts: { online: count('online'), offline: count('offline'), degraded: count('degraded'), never_seen: count('never_seen') }, channel_volume: data.channel_volume };
    },
  );

export const useDeviceHealth = (intervalMs = 20_000) => useQuery({ queryKey: keys.health, queryFn: fetchHealth, refetchInterval: intervalMs });

export const useDeviceAlerts = (q: { acknowledged?: string } = {}) =>
  useQuery({
    queryKey: keys.alerts(q),
    queryFn: () => viaBackend(async () => (await http.get<DeviceAlert[]>('/devices/alerts', { params: clean(q) })).data, async () => (await http.get<BeAlert[]>('/devices/alerts', { params: clean(q) })).data),
    refetchInterval: 30_000,
  });

export const useAckAlert = () =>
  useApiMutation(async (id: string) => (await http.post(`/devices/alerts/${encodeURIComponent(id)}/ack`)).data, { success: 'Alert acknowledged', invalidate: [keys.devices] });

export const useRegisterDevice = (onSuccess?: (r: { device: Device; token: TokenIssue }) => void) =>
  useApiMutation(
    (p: DevicePayload) =>
      viaBackend(
        async () => (await http.post<{ device: Device; token: TokenIssue }>('/devices', p)).data,
        async () => {
          const { data } = await http.post<BeDevice & { device_token: string }>('/devices', {
            name: p.name,
            type: p.type,
            serial_no: p.device_code,
            facility_id: p.facility_id || undefined,
            entry_point: p.entry_point || undefined,
            employee_id: p.assigned_employee_id || undefined,
          });
          return { device: (await deviceMapper())(data), token: toToken(data.id, data.device_token) };
        },
      ),
    { success: 'Device registered', invalidate: [keys.devices], onSuccess },
  );

export const useUpdateDevice = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { id: string } & Partial<DevicePayload>) =>
      viaBackend(
        async () => (await http.patch<Device>(`/devices/${p.id}`, p)).data,
        async () => {
          const cur = (await http.get<BeDevice & { department_id?: string | null; geo_fence_ids?: string[] }>(`/devices/${p.id}`)).data;
          if (p.assigned_employee_id !== undefined && p.assigned_employee_id !== (cur.employee_id ?? null))
            throw feError('NOT_SUPPORTED', 'An app install cannot be re-assigned to another employee; register a new app device instead.');
          let d: BeDevice = cur;
          if (p.name && p.name !== cur.name) d = (await http.patch<BeDevice>(`/devices/${p.id}`, { name: p.name })).data;
          const facility = p.facility_id ?? cur.facility_id;
          if (facility && (p.facility_id !== undefined || p.entry_point !== undefined) && (facility !== cur.facility_id || (p.entry_point ?? null) !== (cur.entry_point ?? null))) {
            const same = facility === cur.facility_id;
            d = (await http.put<BeDevice>(`/devices/${p.id}/assignment`, { facility_id: facility, entry_point: p.entry_point ?? cur.entry_point, department_id: same ? cur.department_id : null, geo_fence_ids: same ? cur.geo_fence_ids ?? [] : [] })).data;
          }
          return (await deviceMapper())(d);
        },
      ),
    { success: 'Device updated', invalidate: [keys.devices], onSuccess },
  );

export const useKioskConfig = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { id: string } & KioskConfig) =>
      viaBackend(
        async () => (await http.patch<Device>(`/devices/${p.id}/kiosk-config`, p)).data,
        async () => {
          await http.put<BeKiosk>(`/devices/${p.id}/kiosk`, { identification_methods: p.identification_methods, lockdown: p.lockdown, display_photo: p.display_photo, require_confirmation: true, assigned_entry_point: p.assigned_entry_point || null, auto_reset_seconds: p.auto_reset_seconds });
          return (await deviceMapper())((await http.get<BeDevice>(`/devices/${p.id}`)).data);
        },
      ),
    { success: 'Kiosk configuration saved', invalidate: [keys.devices], onSuccess },
  );

export const useRotateToken = (onSuccess?: (t: TokenIssue) => void) =>
  useApiMutation(
    (id: string) =>
      viaBackend(
        async () => (await http.post<TokenIssue>(`/devices/${id}/token`)).data,
        async () => toToken(id, (await http.post<{ device_token: string }>(`/devices/${id}/token`)).data.device_token),
      ),
    { success: 'New token issued — the old token is revoked', invalidate: [keys.devices], onSuccess },
  );

export const useDecommission = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { id: string; reason: string }) =>
      viaBackend(
        async () => (await http.post<Device>(`/devices/${p.id}/decommission`, p)).data,
        async () => (await deviceMapper())((await http.post<BeDevice>(`/devices/${p.id}/decommission`, { reason: p.reason })).data),
      ),
    { success: 'Device decommissioned; token revoked', invalidate: [keys.devices], onSuccess },
  );

export const useDeviceCommand = () =>
  useApiMutation(async (p: { id: string; command: 'resync' | 'push-config' }) => (await http.post(`/devices/${p.id}/${p.command}`)).data, {
    success: (_d) => 'Command sent',
    invalidate: [keys.devices],
  });

/* Enrolment & cards */

const fetchEnrollments = (q: { channel?: string; status?: string; q?: string; page?: number }) =>
  viaBackend(
    async () => (await http.get<Paginated<Enrollment>>('/enrollments', { params: clean({ page_size: 20, ...q }) })).data,
    async () => {
      if (q.channel && !CHANNEL_TO_BE[q.channel as EnrollmentChannel]) return { items: [], total: 0, page: 1, page_size: 20 };
      const [{ data }, ref] = await Promise.all([
        http.get<BePage<BeEnrollment>>('/channel-enrollments', { params: clean({ page_size: 20, ...q, channel: q.channel ? CHANNEL_TO_BE[q.channel as EnrollmentChannel] : undefined }) }),
        refMapper(),
      ]);
      return mapPage(data, (e) => toEnrollment(e, ref));
    },
  );

export const useEnrollments = (q: { channel?: string; status?: string; q?: string; page?: number }) =>
  useQuery({ queryKey: keys.enrollments(q), queryFn: () => fetchEnrollments(q), placeholderData: (p) => p });

type Coverage = { headcount: number; channels: { channel: string; enrolled: number }[]; missing_pin: EmployeeRef[] };
export const useEnrollmentCoverage = () =>
  useQuery({
    queryKey: keys.coverage,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Coverage>('/enrollments/coverage')).data,
        async () => {
          const [{ data }, ref] = await Promise.all([http.get<{ headcount: number; channels: { channel: string; enrolled: number }[]; missing_pin: BeRef[] }>('/channel-enrollments/coverage'), refMapper()]);
          return { headcount: data.headcount, channels: data.channels.map((c) => ({ ...c, channel: c.channel === 'kiosk_pin' ? 'pin' : c.channel })), missing_pin: data.missing_pin.map((m) => ref(m)!) };
        },
      ),
  });

export const useEnroll = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { employee_id: string; channel: EnrollmentChannel; pin?: string }) =>
      viaBackend(
        async () => (await http.post<Enrollment>('/enrollments', p)).data,
        async () => {
          const channel = CHANNEL_TO_BE[p.channel];
          if (!channel) throw feError('NOT_SUPPORTED', 'Mobile and web punching need no enrolment: every employee with an active login can punch from the app or web.');
          return toEnrollment({ ...(await http.post<BeEnrollment>('/channel-enrollments', { employee_id: p.employee_id, channel, pin: p.pin })).data, employee: null }, await refMapper());
        },
      ),
    { success: 'Employee enrolled', invalidate: [keys.devices], onSuccess },
  );

export const useRevokeEnrollment = () =>
  useApiMutation(
    (p: { id: string; reason?: string }) =>
      viaBackend(
        async () => (await http.post<Enrollment>(`/enrollments/${p.id}/revoke`, p)).data,
        async () => toEnrollment({ ...(await http.post<BeEnrollment>(`/channel-enrollments/${p.id}/revoke`, { reason: p.reason?.trim() || 'Revoked by administrator' })).data, employee: null }, await refMapper()),
      ),
    { success: 'Enrolment revoked', invalidate: [keys.devices] },
  );

export const useResetPin = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { id: string; pin: string }) =>
      viaBackend(
        async () => (await http.post<Enrollment>(`/enrollments/${p.id}/reset-pin`, p)).data,
        async () => toEnrollment({ ...(await http.post<BeEnrollment>(`/channel-enrollments/${p.id}/reset-pin`, { pin: p.pin })).data, employee: null }, await refMapper()),
      ),
    { success: 'PIN reset', invalidate: [keys.devices], onSuccess },
  );

const fetchCards = (q: { status?: string; q?: string; page?: number }) =>
  viaBackend(
    async () => (await http.get<Paginated<AccessCard>>('/access-cards', { params: clean({ page_size: 20, ...q }) })).data,
    async () => {
      const [{ data }, ref] = await Promise.all([http.get<BePage<BeCard>>('/access-cards', { params: clean({ page_size: 20, ...q }) }), refMapper()]);
      return mapPage(data, (c) => toCard(c, ref));
    },
  );

export const useAccessCards = (q: { status?: string; q?: string; page?: number }) =>
  useQuery({ queryKey: keys.cards(q), queryFn: () => fetchCards(q), placeholderData: (p) => p });

export const useMapCard = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { card_uid: string; employee_id: string }) =>
      viaBackend(
        async () => (await http.post<AccessCard>('/access-cards', p)).data,
        async () => toCard((await http.post<BeCard>('/access-cards', p)).data, await refMapper()),
      ),
    { success: 'Card mapped', invalidate: [keys.devices], onSuccess },
  );

/** `id` is used by the real backend (list UIDs are masked); the mock revokes by `uid`. */
export const useRevokeCard = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { uid: string; id?: string; reason: string }) =>
      viaBackend(
        async () => (await http.post<AccessCard>(`/access-cards/${encodeURIComponent(p.uid)}/revoke`, p)).data,
        async () => toCard((await http.post<BeCard>(`/access-cards/${encodeURIComponent(p.id ?? p.uid)}/revoke`, { reason: p.reason })).data, await refMapper()),
      ),
    { success: 'Card revoked', invalidate: [keys.devices], onSuccess },
  );

/* Capture logs */

const fetchCaptures = (path: string, q: Q) =>
  viaBackend(
    async () => (await http.get<Paginated<CaptureLog>>(path, { params: clean({ page_size: 25, ...q }) })).data,
    async () => {
      const [{ data }, ref] = await Promise.all([http.get<BePage<BeCapture>>(path, { params: clean({ page_size: 25, ...q, channel: q.channel === 'mobile' ? 'app' : q.channel }) }), refMapper()]);
      return mapPage(data, (c) => toCapture(c, ref));
    },
  );

export const useCaptureLogs = (q: { status?: string; device_id?: string; channel?: string; q?: string; page?: number }) =>
  useQuery({ queryKey: keys.captures(q), queryFn: () => fetchCaptures('/capture/logs', q), placeholderData: (p) => p });

export const useQuarantine = (q: { resolved?: boolean; page?: number }) =>
  useQuery({ queryKey: keys.quarantine(q), queryFn: () => fetchCaptures('/capture/quarantine', q), placeholderData: (p) => p });

export const useResolveCapture = (onSuccess?: () => void) =>
  useApiMutation(
    (p: { id: string; action: 'assign' | 'discard'; employee_id?: string; note: string }) =>
      viaBackend(
        async () => (await http.post<CaptureLog>(`/capture/quarantine/${p.id}/resolve`, p)).data,
        async () =>
          toCapture((await http.post<BeCapture>(`/capture/quarantine/${p.id}/resolve`, { action: p.action === 'discard' ? 'dismiss' : 'assign', employee_id: p.employee_id, notes: p.note })).data, await refMapper()),
      ),
    { success: (c) => (c.resolution?.status === 'resolved' ? 'Capture assigned and forwarded to attendance' : 'Capture discarded'), invalidate: [keys.devices, keys.all], onSuccess },
  );

/* ------------------------------------------------------------------ */
/* Kiosk (public; device token auth, no user session)                  */
/* ------------------------------------------------------------------ */

/* Backend: device-token capture API (header X-Device-Token) — /capture/config, /capture/identify, /capture/punch,
   /capture/sync, /devices/{id}/heartbeat. Identification results are cached per token for the punch confirmation. */
const dev = (token: string) => ({ headers: { 'X-Device-Token': token } });
const kioskDeviceId = new Map<string, string>();
const kioskNames = new Map<string, string>();

interface BeCaptureConfig {
  device_id: string;
  name: string;
  serial_no?: string | null;
  facility_name?: string | null;
  org_name?: string | null;
  entry_point: string | null;
  server_time: string;
  identification_methods: IdentificationMethod[];
  kiosk: BeKiosk | null;
}

async function kioskConfig(token: string): Promise<BeCaptureConfig> {
  const { data } = await http.get<BeCaptureConfig>('/capture/config', dev(token));
  kioskDeviceId.set(token, data.device_id);
  return data;
}

const toKioskSession = (c: BeCaptureConfig): KioskSession => ({
  device: { id: c.device_id, name: c.name, device_code: deviceCode({ id: c.device_id, serial_no: c.serial_no }), facility_name: c.facility_name ?? null, entry_point: c.entry_point },
  config: toKioskConfig({ lockdown: true, display_photo: true, ...(c.kiosk ?? {}), identification_methods: c.identification_methods, assigned_entry_point: c.kiosk?.assigned_entry_point ?? c.entry_point }),
  server_time: c.server_time,
  org_name: c.org_name ?? '',
});

const hm = (iso?: string | null) => isoToLocalHm(iso);

export const kioskApi = {
  session: (token: string) =>
    viaBackend(
      async () => (await http.get<KioskSession>('/kiosk/session', { params: { token } })).data,
      async () => toKioskSession(await kioskConfig(token)),
    ),
  heartbeat: (token: string, pending_count: number) =>
    viaBackend(
      async () => (await http.post<{ server_time: string; config: KioskConfig }>('/kiosk/heartbeat', { token, pending_count, app_version: 'web-3.4.2' })).data,
      async () => {
        const id = kioskDeviceId.get(token) ?? (await kioskConfig(token)).device_id;
        const { data } = await http.post<{ server_time: string; config_push_requested?: boolean }>(`/devices/${id}/heartbeat`, { pending_count, app_version: 'web-3.4.2', device_time: new Date().toISOString() }, dev(token));
        const cfg = toKioskSession(await kioskConfig(token)).config;
        return { server_time: data.server_time, config: cfg };
      },
    ),
  identify: (token: string, body: { method: IdentificationMethod; employee_code?: string; pin?: string; code?: string }) =>
    viaBackend(
      async () => (await http.post<KioskIdentity>('/kiosk/identify', { token, ...body })).data,
      async () => {
        const { data } = await http.post<{
          ref: string;
          employee: { name: string; employee_code: string; today_shift: { shift_code?: string; start_at?: string; end_at?: string; type?: string } | null };
          next_direction: PunchDirection;
          last_punch: { direction: PunchDirection; timestamp: string } | null;
          department?: string | null;
          designation?: string | null;
        }>(
          '/capture/identify',
          { method: body.method, employee_code: body.employee_code, pin: body.pin, qr_token: body.method === 'qr' ? body.code?.replace(/^HRMSQR:/, '') : undefined, card_uid: body.method === 'card' ? body.code : undefined },
          dev(token),
        );
        kioskNames.set(data.ref, data.employee.name);
        const s = data.employee.today_shift;
        return {
          identify_token: data.ref,
          employee: { id: '', name: data.employee.name, employee_code: data.employee.employee_code, department: data.department ?? undefined, designation: data.designation ?? undefined, photo_url: null },
          shift: s && s.type !== 'off' && s.start_at ? { code: s.shift_code ?? '', name: s.shift_code ?? '', start: hm(s.start_at), end: hm(s.end_at), crosses_midnight: !!s.end_at && hm(s.end_at) < hm(s.start_at) } : null,
          next_direction: data.next_direction,
          last_punch: data.last_punch,
        };
      },
    ),
  punch: (token: string, body: { identify_token: string; direction: PunchDirection; client_punch_id: string; device_time: string }) =>
    viaBackend(
      async () => (await http.post<KioskPunchResult>('/kiosk/punch', { token, ...body }, { headers: { 'Idempotency-Key': body.client_punch_id } })).data,
      async () => {
        const { data } = await http.post<{ capture_id: string; status: KioskPunchResult['status']; attendance: { outcome: string; validation?: 'accepted' | 'flagged'; flags?: string[]; message?: string } | null; reason?: string | null }>(
          '/capture/punch',
          { client_punch_id: body.client_punch_id, direction: body.direction, device_time: body.device_time, identify: { method: 'ref', ref: body.identify_token } },
          { headers: { 'X-Device-Token': token, 'Idempotency-Key': body.client_punch_id } },
        );
        const att = data.attendance;
        if (att?.outcome === 'rejected') throw feError('REJECTED', att.message ?? 'The punch was not accepted.');
        return {
          capture_id: data.capture_id,
          status: data.status,
          validation: att?.validation ?? (data.status === 'quarantined' ? 'flagged' : 'accepted'),
          direction: body.direction,
          timestamp: body.device_time,
          employee_name: kioskNames.get(body.identify_token) ?? '',
          message:
            data.status === 'duplicate'
              ? 'This punch was already recorded a moment ago.'
              : data.status === 'quarantined'
                ? `Held for review (${data.reason ?? 'check'}).`
                : att?.validation === 'flagged'
                  ? `Recorded — flagged for review (${(att.flags ?? []).join(', ')}).`
                  : 'Recorded.',
        };
      },
    ),
  sync: (token: string, punches: unknown[]) =>
    viaBackend(
      async () => (await http.post<{ results: { client_punch_id: string; status: string; error?: string }[] }>('/kiosk/sync', { token, punches })).data,
      async () => {
        const { data } = await http.post<{ results: { client_punch_id: string; status: string; message?: string }[] }>('/capture/sync', { punches, sent_at: new Date().toISOString() }, dev(token));
        return { results: data.results.map((r) => ({ client_punch_id: r.client_punch_id, status: r.status, error: r.message })) };
      },
    ),
};
